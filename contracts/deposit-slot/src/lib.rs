//! A one-report deposit address.
//!
//! The inbox contract derives one of these addresses from (maintainer, report hash, reporter) and
//! quotes it as the x402 `payTo`. The token can arrive there before anything is deployed. When the
//! money has to move, the inbox deploys this contract at that address, and it obeys nobody else.
//!
//! In Solidity terms: a CREATE2 proxy whose only function is `onlyOwner` token transfer.
#![no_std]

use soroban_sdk::{contract, contractimpl, contracttype, token, Address, Env};

/// About 120 days at one ledger every five seconds.
const TTL_LEDGERS: u32 = 120 * 17_280;

#[contracttype]
enum Key {
    Inbox,
}

#[contract]
pub struct DepositSlot;

#[contractimpl]
impl DepositSlot {
    pub fn __constructor(env: Env, inbox: Address) {
        env.storage().instance().set(&Key::Inbox, &inbox);
        env.storage()
            .instance()
            .extend_ttl(TTL_LEDGERS, TTL_LEDGERS);
    }

    /// Send `amount` of `asset` from this address to `to`. Only the inbox contract may call.
    pub fn sweep(env: Env, asset: Address, to: Address, amount: i128) {
        let inbox: Address = env.storage().instance().get(&Key::Inbox).unwrap();
        inbox.require_auth();
        token::TokenClient::new(&env, &asset).transfer(
            &env.current_contract_address(),
            &to,
            &amount,
        );
    }
}
