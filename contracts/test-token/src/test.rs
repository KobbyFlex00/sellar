use super::{Error, TestToken, TestTokenClient};
use soroban_sdk::{testutils::Address as _, Address, Env};

const UNIT: i128 = 10_000_000;

fn setup() -> (Env, TestTokenClient<'static>, Address, Address) {
    let e = Env::default();
    e.mock_all_auths();
    let id = e.register(TestToken, ());
    let client = TestTokenClient::new(&e, &id);
    let (a, b) = (Address::generate(&e), Address::generate(&e));
    (e, client, a, b)
}

#[test]
fn faucet_and_transfer_move_balances() {
    let (_e, t, a, b) = setup();
    t.faucet(&a);
    t.transfer(&a, &b, &(300 * UNIT));
    assert_eq!(t.balance(&a), 9_700 * UNIT);
    assert_eq!(t.balance(&b), 300 * UNIT);
}

#[test]
fn self_transfer_does_not_create_money() {
    let (_e, t, a, _) = setup();
    t.faucet(&a);
    t.transfer(&a, &a, &(300 * UNIT));
    assert_eq!(t.balance(&a), 10_000 * UNIT);
}

#[test]
fn rejects_overdraft_and_negative_amounts() {
    let (_e, t, a, b) = setup();
    assert_eq!(
        t.try_transfer(&a, &b, &1),
        Err(Ok(Error::InsufficientBalance.into()))
    );
    assert_eq!(
        t.try_transfer(&a, &b, &-1),
        Err(Ok(Error::InvalidAmount.into()))
    );
}

#[test]
fn allowance_is_spent_once() {
    let (e, t, a, b) = setup();
    t.faucet(&a);
    t.approve(&a, &b, &(5 * UNIT), &(e.ledger().sequence() + 100));
    t.transfer_from(&b, &a, &b, &(5 * UNIT));
    assert_eq!(t.allowance(&a, &b), 0);
    assert_eq!(
        t.try_transfer_from(&b, &a, &b, &1),
        Err(Ok(Error::InsufficientAllowance.into()))
    );
}

#[test]
fn faucet_needs_the_recipient_signature() {
    let e = Env::default();
    let id = e.register(TestToken, ());
    let t = TestTokenClient::new(&e, &id);
    assert!(t.try_faucet(&Address::generate(&e)).is_err());
}
