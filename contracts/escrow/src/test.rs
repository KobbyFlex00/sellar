use super::{Error, Escrow, EscrowClient, Status};
use core::cell::Cell;
use soroban_sdk::{
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env, IntoVal,
};

const NOW: u64 = 1_800_000_000;
const DAY: u64 = 86_400;
const DEADLINE: u64 = NOW + 7 * DAY;
const INSPECTION: u64 = 3 * DAY;
const START: i128 = 2_000_0000000;
const AMOUNT: i128 = 400_0000000;

struct T {
    e: Env,
    c: EscrowClient<'static>,
    token: TokenClient<'static>,
    buyer: Address,
    supplier: Address,
    arbiter: Address,
    fees: Address,
    next: Cell<u8>,
}

fn setup() -> T {
    let e = Env::default();
    e.mock_all_auths();
    e.ledger().set_timestamp(NOW);
    let sac = e.register_stellar_asset_contract_v2(Address::generate(&e));
    let token = TokenClient::new(&e, &sac.address());
    let (buyer, supplier) = (Address::generate(&e), Address::generate(&e));
    let (arbiter, fees) = (Address::generate(&e), Address::generate(&e));
    StellarAssetClient::new(&e, &sac.address()).mint(&buyer, &START);
    let id = e.register(Escrow, (&sac.address(), &arbiter, &fees, 100u32));
    let c = EscrowClient::new(&e, &id);
    T {
        e,
        c,
        token,
        buyer,
        supplier,
        arbiter,
        fees,
        next: Cell::new(100),
    }
}

impl T {
    fn hash(&self, b: u8) -> BytesN<32> {
        BytesN::from_array(&self.e, &[b; 32])
    }
    /// Every order has its own terms, as in real use.
    fn order(&self) -> u64 {
        self.next.set(self.next.get() + 1);
        self.c.create_order(
            &self.buyer,
            &self.supplier,
            &AMOUNT,
            &self.hash(self.next.get()),
            &DEADLINE,
            &INSPECTION,
        )
    }
    fn shipped(&self) -> u64 {
        let id = self.order();
        self.c.accept(&id);
        self.c.ship(&id, &self.hash(2));
        id
    }
    fn at(&self, t: u64) {
        self.e.ledger().set_timestamp(t);
    }
    /// (buyer, supplier, fees, escrow)
    fn balances(&self) -> (i128, i128, i128, i128) {
        let b = |a: &Address| self.token.balance(a);
        (
            b(&self.buyer),
            b(&self.supplier),
            b(&self.fees),
            b(&self.c.address),
        )
    }
}

#[test]
fn happy_path_pays_supplier_less_fee() {
    let t = setup();
    let id = t.order();
    assert_eq!(id, 0x6565_6565_6565); // the start of its terms hash
    assert_eq!(t.balances(), (START - AMOUNT, 0, 0, AMOUNT));
    t.c.accept(&id);
    t.c.ship(&id, &t.hash(2));
    t.c.confirm_delivery(&id);
    assert_eq!(
        t.balances(),
        (START - AMOUNT, 396_0000000, 4_0000000, 0)
    );
    let o = t.c.get_order(&id);
    assert_eq!(o.status, Status::Released);
    assert_eq!(o.shipment_hash, Some(t.hash(2)));
    assert_eq!(o.paid_supplier + o.paid_fee + o.paid_buyer, AMOUNT);
    let r = t.c.reputation(&t.supplier);
    assert_eq!((r.completed, r.volume, r.disputed), (1, AMOUNT, 0));
}

#[test]
fn buyer_can_cancel_and_supplier_can_decline_before_acceptance() {
    let t = setup();
    t.c.cancel(&t.buyer, &t.order());
    t.c.cancel(&t.supplier, &t.order());
    assert_eq!(t.balances(), (START, 0, 0, 0));
}

#[test]
fn cancel_is_blocked_after_acceptance_and_for_strangers() {
    let t = setup();
    let id = t.order();
    let stranger = Address::generate(&t.e);
    assert_eq!(
        t.c.try_cancel(&stranger, &id),
        Err(Ok(Error::NotAParty))
    );
    t.c.accept(&id);
    assert_eq!(t.c.try_cancel(&t.buyer, &id), Err(Ok(Error::WrongStatus)));
}

#[test]
fn buyer_refunded_only_after_missed_deadline() {
    let t = setup();
    let id = t.order();
    t.c.accept(&id);
    t.at(DEADLINE);
    assert_eq!(t.c.try_refund_expired(&id), Err(Ok(Error::TooEarly)));
    t.at(DEADLINE + 1);
    assert_eq!(
        t.c.try_ship(&id, &t.hash(2)),
        Err(Ok(Error::DeadlinePassed))
    );
    t.c.refund_expired(&id);
    assert_eq!(t.balances(), (START, 0, 0, 0));
    assert_eq!(t.c.reputation(&t.supplier).missed, 1);
}

#[test]
fn supplier_cannot_accept_after_deadline() {
    let t = setup();
    let id = t.order();
    t.at(DEADLINE + 1);
    assert_eq!(t.c.try_accept(&id), Err(Ok(Error::DeadlinePassed)));
    t.c.cancel(&t.buyer, &id);
    assert_eq!(t.balances(), (START, 0, 0, 0));
}

#[test]
fn supplier_claims_only_after_inspection_window() {
    let t = setup();
    let id = t.shipped();
    t.at(DEADLINE + INSPECTION);
    assert_eq!(t.c.try_claim(&id), Err(Ok(Error::TooEarly)));
    t.at(DEADLINE + INSPECTION + 1);
    t.c.claim(&id);
    assert_eq!(t.balances().1, 396_0000000);
}

#[test]
fn dispute_freezes_funds_until_arbiter_splits_them() {
    let t = setup();
    let id = t.shipped();
    t.c.dispute(&t.buyer, &id);
    t.at(DEADLINE + INSPECTION + 1);
    assert_eq!(t.c.try_claim(&id), Err(Ok(Error::WrongStatus)));
    assert_eq!(
        t.c.try_confirm_delivery(&id),
        Err(Ok(Error::WrongStatus))
    );
    assert_eq!(
        t.c.try_resolve(&id, &(AMOUNT + 1)),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(t.c.try_resolve(&id, &-1), Err(Ok(Error::InvalidAmount)));
    t.c.resolve(&id, &100_0000000);
    // 300 goes the supplier's way, less 1%.
    assert_eq!(
        t.balances(),
        (START - 300_0000000, 297_0000000, 3_0000000, 0)
    );
    assert_eq!(t.c.reputation(&t.supplier).disputed, 1);
}

#[test]
fn full_refund_from_dispute_charges_no_fee() {
    let t = setup();
    let id = t.shipped();
    t.c.dispute(&t.supplier, &id);
    t.c.resolve(&id, &AMOUNT);
    assert_eq!(t.balances(), (START, 0, 0, 0));
}

#[test]
fn closed_orders_cannot_pay_twice() {
    let t = setup();
    let id = t.shipped();
    let other = t.order(); // more money sits in the contract to steal
    t.c.confirm_delivery(&id);
    let before = t.balances();
    t.at(DEADLINE + INSPECTION + 1);
    let wrong = Err(Ok(Error::WrongStatus));
    assert_eq!(t.c.try_confirm_delivery(&id), wrong);
    assert_eq!(t.c.try_claim(&id), wrong);
    assert_eq!(t.c.try_refund_expired(&id), wrong);
    assert_eq!(t.c.try_cancel(&t.buyer, &id), wrong);
    assert_eq!(t.c.try_dispute(&t.buyer, &id), wrong);
    assert_eq!(t.c.try_resolve(&id, &AMOUNT), wrong);
    assert_eq!(t.balances(), before);
    assert_eq!(t.c.get_order(&other).status, Status::Funded);
}

#[test]
fn rejects_bad_orders() {
    let t = setup();
    let go = |supplier: &Address, amount: i128, by: u64, insp: u64| {
        t.c.try_create_order(&t.buyer, supplier, &amount, &t.hash(1), &by, &insp)
    };
    let s = &t.supplier;
    assert_eq!(go(&t.buyer, AMOUNT, DEADLINE, 0), Err(Ok(Error::SameParty)));
    assert_eq!(
        go(&t.arbiter, AMOUNT, DEADLINE, 0),
        Err(Ok(Error::SameParty))
    );
    assert_eq!(go(s, 0, DEADLINE, 0), Err(Ok(Error::InvalidAmount)));
    assert_eq!(go(s, i128::MAX, DEADLINE, 0), Err(Ok(Error::InvalidAmount)));
    assert_eq!(go(s, AMOUNT, NOW, 0), Err(Ok(Error::InvalidDeadline)));
    assert_eq!(
        go(s, AMOUNT, NOW + 91 * DAY, 0),
        Err(Ok(Error::InvalidDeadline))
    );
    assert_eq!(
        go(s, AMOUNT, DEADLINE, u64::MAX),
        Err(Ok(Error::InvalidDeadline))
    );
    // More than the buyer owns: the token refuses and no order is left behind.
    assert!(go(s, START + 1, DEADLINE, 0).is_err());
    assert_eq!(
        t.c.try_get_order(&0x0101_0101_0101),
        Err(Ok(Error::OrderNotFound))
    );
}

#[test]
fn the_same_terms_cannot_be_paid_for_twice() {
    let t = setup();
    let id = t.order();
    let again = t.c.try_create_order(
        &t.buyer,
        &t.supplier,
        &AMOUNT,
        &t.hash(t.next.get()),
        &DEADLINE,
        &INSPECTION,
    );
    assert_eq!(again, Err(Ok(Error::OrderExists)));
    assert_eq!(t.c.get_order(&id).status, Status::Funded);
    assert_eq!(t.balances(), (START - AMOUNT, 0, 0, AMOUNT));
}

/// Each action, signed by the wrong person, must fail at the signature check.
/// `Err(Err(_))` is a refused signature; `Err(Ok(_))` would be a contract error.
#[test]
fn wrong_signer_is_rejected() {
    let t = setup();
    let funded = t.order();
    let shipped = t.shipped();
    let accepted = t.order();
    t.c.accept(&accepted);
    let disputed = t.shipped();
    t.c.dispute(&t.buyer, &disputed);
    t.at(DEADLINE + INSPECTION + 1);

    let as_ = |who: &Address, name: &'static str, args: soroban_sdk::Vec<soroban_sdk::Val>| {
        t.e.mock_auths(&[MockAuth {
            address: who,
            invoke: &MockAuthInvoke {
                contract: &t.c.address,
                fn_name: name,
                args,
                sub_invokes: &[],
            },
        }]);
    };
    as_(&t.buyer, "accept", (funded,).into_val(&t.e));
    assert!(matches!(t.c.try_accept(&funded), Err(Err(_))));
    as_(&t.supplier, "confirm_delivery", (shipped,).into_val(&t.e));
    assert!(matches!(t.c.try_confirm_delivery(&shipped), Err(Err(_))));
    as_(&t.buyer, "claim", (shipped,).into_val(&t.e));
    assert!(matches!(t.c.try_claim(&shipped), Err(Err(_))));
    as_(&t.supplier, "refund_expired", (accepted,).into_val(&t.e));
    assert!(matches!(t.c.try_refund_expired(&accepted), Err(Err(_))));
    as_(&t.supplier, "resolve", (disputed, 0i128).into_val(&t.e));
    assert!(matches!(t.c.try_resolve(&disputed, &0), Err(Err(_))));

    // Control: the same call signed by the right person works.
    as_(&t.buyer, "confirm_delivery", (shipped,).into_val(&t.e));
    t.c.confirm_delivery(&shipped);
}

#[test]
fn fee_is_capped() {
    let t = setup();
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        t.e.register(
            Escrow,
            (&t.token.address, &t.arbiter, &t.fees, 501u32),
        )
    }));
    assert!(r.is_err());
}

extern crate std;
