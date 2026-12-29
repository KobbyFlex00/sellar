#![no_std]
//! Sellar Test Dollar: a free, worthless SEP-41 token for demos.
//! Anyone can call `faucet`. Never deploy this to mainnet; point the escrow at
//! a real stablecoin contract instead.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, Address,
    Env, MuxedAddress, String,
};

const DAY: u32 = 17_280; // ledgers, at ~5s each
const TTL_MIN: u32 = 30 * DAY;
const TTL_MAX: u32 = 60 * DAY;
/// 10,000 test dollars at 7 decimals.
const FAUCET_AMOUNT: i128 = 10_000 * 10_000_000;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    InsufficientBalance = 101,
    InsufficientAllowance = 102,
    InvalidAmount = 103,
    InvalidExpiration = 104,
}

#[contracttype]
#[derive(Clone)]
pub struct Allowance {
    pub amount: i128,
    pub expiration_ledger: u32,
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Balance(Address),
    Allowance(Address, Address),
}

#[contractevent(data_format = "single-value")]
pub struct Transfer {
    #[topic]
    pub from: Address,
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(data_format = "single-value")]
pub struct Mint {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(data_format = "single-value")]
pub struct Burn {
    #[topic]
    pub from: Address,
    pub amount: i128,
}

#[contractevent(data_format = "vec")]
pub struct Approve {
    #[topic]
    pub from: Address,
    #[topic]
    pub spender: Address,
    pub amount: i128,
    pub expiration_ledger: u32,
}

#[contract]
pub struct TestToken;

fn check_amount(e: &Env, amount: i128) {
    if amount < 0 {
        panic_with_error!(e, Error::InvalidAmount);
    }
}

fn read_balance(e: &Env, id: &Address) -> i128 {
    e.storage()
        .persistent()
        .get(&Key::Balance(id.clone()))
        .unwrap_or(0)
}

fn write_balance(e: &Env, id: &Address, amount: i128) {
    let key = Key::Balance(id.clone());
    e.storage().persistent().set(&key, &amount);
    e.storage().persistent().extend_ttl(&key, TTL_MIN, TTL_MAX);
    e.storage().instance().extend_ttl(TTL_MIN, TTL_MAX);
}

fn debit(e: &Env, from: &Address, amount: i128) {
    let balance = read_balance(e, from);
    if balance < amount {
        panic_with_error!(e, Error::InsufficientBalance);
    }
    write_balance(e, from, balance - amount);
}

fn credit(e: &Env, to: &Address, amount: i128) {
    write_balance(e, to, read_balance(e, to) + amount);
}

fn read_allowance(e: &Env, from: &Address, spender: &Address) -> Allowance {
    let none = Allowance {
        amount: 0,
        expiration_ledger: 0,
    };
    let found: Allowance = e
        .storage()
        .temporary()
        .get(&Key::Allowance(from.clone(), spender.clone()))
        .unwrap_or(none.clone());
    if found.expiration_ledger < e.ledger().sequence() {
        none
    } else {
        found
    }
}

fn write_allowance(e: &Env, from: &Address, spender: &Address, value: &Allowance) {
    let key = Key::Allowance(from.clone(), spender.clone());
    e.storage().temporary().set(&key, value);
    if value.amount > 0 {
        let live_for = value.expiration_ledger - e.ledger().sequence();
        e.storage().temporary().extend_ttl(&key, live_for, live_for);
    }
}

fn spend_allowance(e: &Env, from: &Address, spender: &Address, amount: i128) {
    let mut allowance = read_allowance(e, from, spender);
    if allowance.amount < amount {
        panic_with_error!(e, Error::InsufficientAllowance);
    }
    if amount > 0 {
        allowance.amount -= amount;
        write_allowance(e, from, spender, &allowance);
    }
}

#[contractimpl]
impl TestToken {
    /// Give `to` 10,000 test dollars. `to` signs, so nobody is spammed.
    pub fn faucet(e: Env, to: Address) -> i128 {
        to.require_auth();
        credit(&e, &to, FAUCET_AMOUNT);
        Mint {
            to,
            amount: FAUCET_AMOUNT,
        }
        .publish(&e);
        FAUCET_AMOUNT
    }

    pub fn allowance(e: Env, from: Address, spender: Address) -> i128 {
        read_allowance(&e, &from, &spender).amount
    }

    pub fn approve(e: Env, from: Address, spender: Address, amount: i128, expiration_ledger: u32) {
        from.require_auth();
        check_amount(&e, amount);
        if amount > 0 && expiration_ledger < e.ledger().sequence() {
            panic_with_error!(&e, Error::InvalidExpiration);
        }
        write_allowance(
            &e,
            &from,
            &spender,
            &Allowance {
                amount,
                expiration_ledger,
            },
        );
        Approve {
            from,
            spender,
            amount,
            expiration_ledger,
        }
        .publish(&e);
    }

    pub fn balance(e: Env, id: Address) -> i128 {
        read_balance(&e, &id)
    }

    pub fn transfer(e: Env, from: Address, to: MuxedAddress, amount: i128) {
        from.require_auth();
        check_amount(&e, amount);
        let to = to.address();
        debit(&e, &from, amount);
        credit(&e, &to, amount);
        Transfer { from, to, amount }.publish(&e);
    }

    pub fn transfer_from(e: Env, spender: Address, from: Address, to: Address, amount: i128) {
        spender.require_auth();
        check_amount(&e, amount);
        spend_allowance(&e, &from, &spender, amount);
        debit(&e, &from, amount);
        credit(&e, &to, amount);
        Transfer { from, to, amount }.publish(&e);
    }

    pub fn burn(e: Env, from: Address, amount: i128) {
        from.require_auth();
        check_amount(&e, amount);
        debit(&e, &from, amount);
        Burn { from, amount }.publish(&e);
    }

    pub fn burn_from(e: Env, spender: Address, from: Address, amount: i128) {
        spender.require_auth();
        check_amount(&e, amount);
        spend_allowance(&e, &from, &spender, amount);
        debit(&e, &from, amount);
        Burn { from, amount }.publish(&e);
    }

    pub fn decimals(_e: Env) -> u32 {
        7
    }

    pub fn name(e: Env) -> String {
        String::from_str(&e, "Sellar Test Dollar")
    }

    pub fn symbol(e: Env) -> String {
        String::from_str(&e, "tUSD")
    }
}

#[cfg(test)]
mod test;
