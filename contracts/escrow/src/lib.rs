#![no_std]
//! Sellar escrow: holds a buyer's payment until the trade settles.
//!
//! The contract can only ever pay an order's own buyer and supplier, plus the
//! platform fee recipient fixed at deployment. See docs/DESIGN.md for the rules.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token::TokenClient,
    Address, BytesN, Env,
};

const DAY_LEDGERS: u32 = 17_280; // at ~5s each
const TTL_MIN: u32 = 60 * DAY_LEDGERS;
const TTL_MAX: u32 = 120 * DAY_LEDGERS;
const BPS: i128 = 10_000;
const MAX_FEE_BPS: u32 = 500;
/// Orders must fit well inside the storage lifetime above.
const MAX_DELIVERY_SECS: u64 = 90 * 86_400;
const MAX_INSPECTION_SECS: u64 = 14 * 86_400;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    OrderNotFound = 1,
    WrongStatus = 2,
    NotAParty = 3,
    InvalidAmount = 4,
    InvalidDeadline = 5,
    SameParty = 6,
    FeeTooHigh = 7,
    TooEarly = 8,
    DeadlinePassed = 9,
    // Starts at 20 to stay clear of the stablecoin contract's own codes.
    OrderExists = 20,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Status {
    Funded = 0,
    Accepted = 1,
    Shipped = 2,
    Disputed = 3,
    Released = 4,
    Refunded = 5,
    Resolved = 6,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Order {
    pub id: u64,
    pub buyer: Address,
    pub supplier: Address,
    pub amount: i128,
    pub fee_bps: u32,
    /// SHA-256 of the exact terms text both parties agreed to.
    pub terms_hash: BytesN<32>,
    /// SHA-256 of the shipment details, once shipped.
    pub shipment_hash: Option<BytesN<32>>,
    pub deliver_by: u64,
    pub inspection_secs: u64,
    pub created_at: u64,
    pub updated_at: u64,
    pub status: Status,
    /// What each side was finally paid. Zero until the order closes.
    pub paid_supplier: i128,
    pub paid_buyer: i128,
    pub paid_fee: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub token: Address,
    pub arbiter: Address,
    pub fee_recipient: Address,
    pub fee_bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Reputation {
    pub completed: u32,
    pub disputed: u32,
    pub missed: u32,
    /// Total order value that settled to the supplier without a dispute.
    pub volume: i128,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Config,
    Order(u64),
    Reputation(Address),
}

/// Published on every status change, so anyone can index the trade history.
#[contractevent]
pub struct OrderChanged {
    #[topic]
    pub order_id: u64,
    #[topic]
    pub buyer: Address,
    #[topic]
    pub supplier: Address,
    pub status: Status,
    pub amount: i128,
}

#[contract]
pub struct Escrow;

fn config(e: &Env) -> Config {
    e.storage().instance().extend_ttl(TTL_MIN, TTL_MAX);
    // Always present: written by the constructor.
    e.storage().instance().get(&Key::Config).unwrap()
}

/// An order's number is the first 48 bits of its terms hash. A shared counter
/// would not work: a Stellar transaction declares what it will write before it
/// runs, so of two orders placed at the same moment one would always fail.
/// 48 bits fit exactly in a JavaScript number. A clash is refused, not overwritten.
fn order_id(terms_hash: &BytesN<32>) -> u64 {
    terms_hash.to_array()[..6]
        .iter()
        .fold(0, |id, byte| id << 8 | *byte as u64)
}

fn load(e: &Env, id: u64) -> Result<Order, Error> {
    e.storage()
        .persistent()
        .get(&Key::Order(id))
        .ok_or(Error::OrderNotFound)
}

fn save(e: &Env, order: &mut Order, status: Status) {
    order.status = status;
    order.updated_at = e.ledger().timestamp();
    let key = Key::Order(order.id);
    e.storage().persistent().set(&key, order);
    e.storage().persistent().extend_ttl(&key, TTL_MIN, TTL_MAX);
    e.storage().instance().extend_ttl(TTL_MIN, TTL_MAX);
    OrderChanged {
        order_id: order.id,
        buyer: order.buyer.clone(),
        supplier: order.supplier.clone(),
        status,
        amount: order.amount,
    }
    .publish(e);
}

fn expect(order: &Order, status: Status) -> Result<(), Error> {
    if order.status == status {
        Ok(())
    } else {
        Err(Error::WrongStatus)
    }
}

/// Close an order: give the buyer `to_buyer`, the rest to the supplier less fee.
/// State is saved before any transfer.
fn close(e: &Env, mut order: Order, to_buyer: i128, status: Status) {
    let cfg = config(e);
    let gross = order.amount - to_buyer;
    let fee = gross * order.fee_bps as i128 / BPS;
    order.paid_buyer = to_buyer;
    order.paid_fee = fee;
    order.paid_supplier = gross - fee;
    save(e, &mut order, status);

    let token = TokenClient::new(e, &cfg.token);
    let me = e.current_contract_address();
    for (to, amount) in [
        (&order.buyer, order.paid_buyer),
        (&order.supplier, order.paid_supplier),
        (&cfg.fee_recipient, order.paid_fee),
    ] {
        if amount > 0 {
            token.transfer(&me, to, &amount);
        }
    }
}

fn update_reputation(e: &Env, supplier: &Address, change: impl FnOnce(&mut Reputation)) {
    let key = Key::Reputation(supplier.clone());
    let mut rep: Reputation = e.storage().persistent().get(&key).unwrap_or_default();
    change(&mut rep);
    e.storage().persistent().set(&key, &rep);
    e.storage().persistent().extend_ttl(&key, TTL_MIN, TTL_MAX);
}

fn release(e: &Env, order: Order) {
    let amount = order.amount;
    update_reputation(e, &order.supplier, |r| {
        r.completed += 1;
        r.volume += amount;
    });
    close(e, order, 0, Status::Released);
}

#[contractimpl]
impl Escrow {
    pub fn __constructor(
        e: Env,
        token: Address,
        arbiter: Address,
        fee_recipient: Address,
        fee_bps: u32,
    ) -> Result<(), Error> {
        if fee_bps > MAX_FEE_BPS {
            return Err(Error::FeeTooHigh);
        }
        e.storage().instance().set(
            &Key::Config,
            &Config {
                token,
                arbiter,
                fee_recipient,
                fee_bps,
            },
        );
        Ok(())
    }

    /// Buyer creates an order and locks the payment in one transaction.
    pub fn create_order(
        e: Env,
        buyer: Address,
        supplier: Address,
        amount: i128,
        terms_hash: BytesN<32>,
        deliver_by: u64,
        inspection_secs: u64,
    ) -> Result<u64, Error> {
        buyer.require_auth();
        let cfg = config(&e);
        let now = e.ledger().timestamp();
        if buyer == supplier || buyer == cfg.arbiter || supplier == cfg.arbiter {
            return Err(Error::SameParty);
        }
        if amount <= 0 || amount > i128::MAX / BPS {
            return Err(Error::InvalidAmount);
        }
        if deliver_by <= now
            || deliver_by - now > MAX_DELIVERY_SECS
            || inspection_secs > MAX_INSPECTION_SECS
        {
            return Err(Error::InvalidDeadline);
        }

        let id = order_id(&terms_hash);
        if e.storage().persistent().has(&Key::Order(id)) {
            return Err(Error::OrderExists);
        }
        let mut order = Order {
            id,
            buyer: buyer.clone(),
            supplier,
            amount,
            fee_bps: cfg.fee_bps,
            terms_hash,
            shipment_hash: None,
            deliver_by,
            inspection_secs,
            created_at: now,
            updated_at: now,
            status: Status::Funded,
            paid_supplier: 0,
            paid_buyer: 0,
            paid_fee: 0,
        };
        save(&e, &mut order, Status::Funded);
        TokenClient::new(&e, &cfg.token).transfer(&buyer, e.current_contract_address(), &amount);
        Ok(id)
    }

    /// Supplier commits to the order. The buyer can no longer cancel freely.
    pub fn accept(e: Env, id: u64) -> Result<(), Error> {
        let mut order = load(&e, id)?;
        order.supplier.require_auth();
        expect(&order, Status::Funded)?;
        if e.ledger().timestamp() > order.deliver_by {
            return Err(Error::DeadlinePassed);
        }
        save(&e, &mut order, Status::Accepted);
        Ok(())
    }

    /// Before acceptance, the buyer may cancel or the supplier may decline.
    pub fn cancel(e: Env, caller: Address, id: u64) -> Result<(), Error> {
        caller.require_auth();
        let order = load(&e, id)?;
        if caller != order.buyer && caller != order.supplier {
            return Err(Error::NotAParty);
        }
        expect(&order, Status::Funded)?;
        let all = order.amount;
        close(&e, order, all, Status::Refunded);
        Ok(())
    }

    /// Supplier records dispatch. Must happen before the delivery deadline.
    pub fn ship(e: Env, id: u64, shipment_hash: BytesN<32>) -> Result<(), Error> {
        let mut order = load(&e, id)?;
        order.supplier.require_auth();
        expect(&order, Status::Accepted)?;
        if e.ledger().timestamp() > order.deliver_by {
            return Err(Error::DeadlinePassed);
        }
        order.shipment_hash = Some(shipment_hash);
        save(&e, &mut order, Status::Shipped);
        Ok(())
    }

    /// Buyer confirms the goods arrived; the supplier is paid at once.
    pub fn confirm_delivery(e: Env, id: u64) -> Result<(), Error> {
        let order = load(&e, id)?;
        order.buyer.require_auth();
        expect(&order, Status::Shipped)?;
        release(&e, order);
        Ok(())
    }

    /// Supplier accepted but never shipped: buyer takes the money back.
    pub fn refund_expired(e: Env, id: u64) -> Result<(), Error> {
        let order = load(&e, id)?;
        order.buyer.require_auth();
        expect(&order, Status::Accepted)?;
        if e.ledger().timestamp() <= order.deliver_by {
            return Err(Error::TooEarly);
        }
        update_reputation(&e, &order.supplier, |r| r.missed += 1);
        let all = order.amount;
        close(&e, order, all, Status::Refunded);
        Ok(())
    }

    /// Buyer went silent: supplier claims after deadline + inspection window.
    pub fn claim(e: Env, id: u64) -> Result<(), Error> {
        let order = load(&e, id)?;
        order.supplier.require_auth();
        expect(&order, Status::Shipped)?;
        if e.ledger().timestamp() <= order.deliver_by + order.inspection_secs {
            return Err(Error::TooEarly);
        }
        release(&e, order);
        Ok(())
    }

    /// Either party freezes a shipped order for the arbiter to decide.
    pub fn dispute(e: Env, caller: Address, id: u64) -> Result<(), Error> {
        caller.require_auth();
        let mut order = load(&e, id)?;
        if caller != order.buyer && caller != order.supplier {
            return Err(Error::NotAParty);
        }
        expect(&order, Status::Shipped)?;
        update_reputation(&e, &order.supplier, |r| r.disputed += 1);
        save(&e, &mut order, Status::Disputed);
        Ok(())
    }

    /// Arbiter splits a disputed payment between its buyer and supplier.
    pub fn resolve(e: Env, id: u64, to_buyer: i128) -> Result<(), Error> {
        config(&e).arbiter.require_auth();
        let order = load(&e, id)?;
        expect(&order, Status::Disputed)?;
        if to_buyer < 0 || to_buyer > order.amount {
            return Err(Error::InvalidAmount);
        }
        close(&e, order, to_buyer, Status::Resolved);
        Ok(())
    }

    pub fn get_order(e: Env, id: u64) -> Result<Order, Error> {
        load(&e, id)
    }

    pub fn get_config(e: Env) -> Config {
        config(&e)
    }

    pub fn reputation(e: Env, supplier: Address) -> Reputation {
        e.storage()
            .persistent()
            .get(&Key::Reputation(supplier))
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod test;
