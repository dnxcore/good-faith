//! Good Faith: a small refundable deposit for every bug report.
//!
//! * A maintainer **opens an inbox**: which token, how much, and how long they have to answer.
//!   The terms never change afterwards. The default, and the longest allowed, is fourteen days.
//! * A reporter pays the deposit to the report's own **deposit address** with an ordinary token
//!   `transfer`, which is exactly what an x402 `exact` payment is. **file** then moves it into this
//!   contract. Until it is filed, the reporter can take it back with **reclaim**.
//! * The maintainer **settles** reports together: honest deposits go back to their reporters, spam
//!   deposits go to the maintainer.
//! * After the deadline the maintainer can no longer keep a deposit, and **release** sends it back.
//!   Nothing on Stellar runs by itself: somebody has to submit `release`. Anyone may.
//! * Every maintainer has a public **tally** of what they returned, kept and left unanswered.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype,
    panic_with_error, token, xdr::ToXdr, Address, BytesN, ContractExecutable, Env, Vec,
};

/// The real rule: a maintainer has fourteen days, then the deposit can only go back.
pub const DEFAULT_WINDOW: u64 = 14 * 24 * 60 * 60;
/// No inbox may hold a deposit for longer than the default. Shorter windows only favour reporters;
/// the app labels them as demo clocks.
pub const MAX_WINDOW: u64 = DEFAULT_WINDOW;
pub const MIN_WINDOW: u64 = 60;
/// Reports in one `settle` or `release`, kept well inside one transaction's resource limits.
pub const MAX_BATCH: u32 = 20;

const DAY_IN_LEDGERS: u32 = 17_280;
/// Contract, code and records are kept alive for about 120 days from their last write.
pub const TTL_LEDGERS: u32 = 120 * DAY_IN_LEDGERS;
const TTL_THRESHOLD: u32 = TTL_LEDGERS - DAY_IN_LEDGERS;

/// A maintainer's terms. Set once.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Inbox {
    pub asset: Address,
    pub price: i128,
    /// Seconds the maintainer has to answer each report.
    pub window: u64,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Status {
    /// The deposit is in this contract, waiting for a verdict or the deadline.
    Held,
    /// The maintainer called it honest; the reporter has the money back.
    Returned,
    /// The maintainer called it spam and received the money.
    Kept,
    /// The maintainer did not answer in time; the reporter has the money back.
    TimedOut,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Report {
    pub id: BytesN<32>,
    pub maintainer: Address,
    pub reporter: Address,
    /// SHA-256 over the report. The text itself never goes on chain.
    pub hash: BytesN<32>,
    pub filed_at: u64,
    pub deadline: u64,
    pub status: Status,
}

/// Counts of deposits. Every amount is the count times the inbox price.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Tally {
    pub filed: u32,
    pub returned: u32,
    pub kept: u32,
    pub timed_out: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Verdict {
    pub id: BytesN<32>,
    pub spam: bool,
}

#[contracttype]
enum Key {
    SlotWasm,
    Inbox(Address),
    Tally(Address),
    Report(BytesN<32>),
    /// maintainer, position: the maintainer's reports in filing order.
    Index(Address, u32),
    /// Set once the deposit address of a report has a contract on it.
    Slot(BytesN<32>),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum Error {
    InboxExists = 1,
    NoInbox = 2,
    BadTerms = 3,
    NotPaid = 4,
    AlreadyFiled = 5,
    UnknownReport = 6,
    NotHeld = 7,
    /// The deadline passed: the deposit can only go back to the reporter.
    TooLate = 8,
    NothingDue = 9,
    NothingToReclaim = 10,
    BadBatch = 11,
    NotYourReport = 12,
    /// A maintainer may not file in their own inbox and pad their record.
    OwnInbox = 13,
}

#[contractevent]
pub struct InboxOpened {
    #[topic]
    pub maintainer: Address,
    pub asset: Address,
    pub price: i128,
    pub window: u64,
}

#[contractevent]
pub struct Filed {
    #[topic]
    pub maintainer: Address,
    #[topic]
    pub id: BytesN<32>,
    pub reporter: Address,
    pub hash: BytesN<32>,
    pub deadline: u64,
}

/// A held deposit left the contract.
#[contractevent]
pub struct Closed {
    #[topic]
    pub maintainer: Address,
    #[topic]
    pub id: BytesN<32>,
    pub status: Status,
}

#[contractevent]
pub struct Reclaimed {
    #[topic]
    pub maintainer: Address,
    pub reporter: Address,
    pub amount: i128,
}

#[contractclient(name = "SlotClient")]
pub trait Slot {
    fn sweep(env: Env, asset: Address, to: Address, amount: i128);
}

#[contract]
pub struct GoodFaith;

#[contractimpl]
impl GoodFaith {
    /// `slot_wasm` is the code of the deposit-slot contract.
    pub fn __constructor(env: Env, slot_wasm: BytesN<32>) {
        env.storage().instance().set(&Key::SlotWasm, &slot_wasm);
        keep_instance(&env);
    }

    /// Open `maintainer`'s inbox. `window` is in seconds; leave it out for the fourteen-day rule.
    pub fn open_inbox(
        env: Env,
        maintainer: Address,
        asset: Address,
        price: i128,
        window: Option<u64>,
    ) -> Inbox {
        maintainer.require_auth();
        let key = Key::Inbox(maintainer.clone());
        if env.storage().persistent().has(&key) {
            panic_with_error!(&env, Error::InboxExists);
        }
        let window = window.unwrap_or(DEFAULT_WINDOW);
        if price <= 0 || !(MIN_WINDOW..=MAX_WINDOW).contains(&window) {
            panic_with_error!(&env, Error::BadTerms);
        }
        // Fails for an account that cannot receive the token (no trustline), before anyone pays.
        token::TokenClient::new(&env, &asset).balance(&maintainer);

        let inbox = Inbox {
            asset: asset.clone(),
            price,
            window,
        };
        put(&env, &key, &inbox);
        put(&env, &Key::Tally(maintainer.clone()), &Tally::default());
        keep_instance(&env);
        InboxOpened {
            maintainer,
            asset,
            price,
            window,
        }
        .publish(&env);
        inbox
    }

    pub fn get_inbox(env: Env, maintainer: Address) -> Option<Inbox> {
        env.storage().persistent().get(&Key::Inbox(maintainer))
    }

    /// The public record, to read before paying anything.
    pub fn tally(env: Env, maintainer: Address) -> Tally {
        env.storage()
            .persistent()
            .get(&Key::Tally(maintainer))
            .unwrap_or_default()
    }

    /// One report's identity: who it is to, what it says and who pays.
    pub fn report_id(
        env: Env,
        maintainer: Address,
        hash: BytesN<32>,
        reporter: Address,
    ) -> BytesN<32> {
        let bytes = (maintainer, hash, reporter).to_xdr(&env);
        env.crypto().sha256(&bytes).into()
    }

    /// Where the deposit for this report is paid. Usable before anything is deployed there.
    pub fn deposit_address(
        env: Env,
        maintainer: Address,
        hash: BytesN<32>,
        reporter: Address,
    ) -> Address {
        let id = Self::report_id(env.clone(), maintainer, hash, reporter);
        env.deployer().with_current_contract(id).deployed_address()
    }

    /// Move a paid deposit from the report's address into escrow and start the maintainer's clock.
    /// Anyone may call: the address already fixes the inbox, the report and the reporter.
    pub fn file(env: Env, maintainer: Address, hash: BytesN<32>, reporter: Address) -> Report {
        let inbox = load_inbox(&env, &maintainer);
        if reporter == maintainer {
            panic_with_error!(&env, Error::OwnInbox);
        }
        let id = Self::report_id(
            env.clone(),
            maintainer.clone(),
            hash.clone(),
            reporter.clone(),
        );
        let key = Key::Report(id.clone());
        if env.storage().persistent().has(&key) {
            panic_with_error!(&env, Error::AlreadyFiled);
        }
        let token = token::TokenClient::new(&env, &inbox.asset);
        let slot = env
            .deployer()
            .with_current_contract(id.clone())
            .deployed_address();
        if token.balance(&slot) < inbox.price {
            panic_with_error!(&env, Error::NotPaid);
        }
        deploy_slot(&env, &id);
        SlotClient::new(&env, &slot).sweep(
            &inbox.asset,
            &env.current_contract_address(),
            &inbox.price,
        );

        let filed_at = env.ledger().timestamp();
        let report = Report {
            id: id.clone(),
            maintainer: maintainer.clone(),
            reporter: reporter.clone(),
            hash: hash.clone(),
            filed_at,
            deadline: filed_at + inbox.window,
            status: Status::Held,
        };
        put(&env, &key, &report);
        let mut tally = Self::tally(env.clone(), maintainer.clone());
        put(&env, &Key::Index(maintainer.clone(), tally.filed), &id);
        tally.filed += 1;
        put(&env, &Key::Tally(maintainer.clone()), &tally);
        keep(&env, &Key::Inbox(maintainer.clone()));
        keep_instance(&env);
        Filed {
            maintainer,
            id,
            reporter,
            hash,
            deadline: report.deadline,
        }
        .publish(&env);
        report
    }

    pub fn get_report(env: Env, id: BytesN<32>) -> Option<Report> {
        env.storage().persistent().get(&Key::Report(id))
    }

    /// A maintainer's reports, oldest first, at most twenty per call.
    pub fn reports(env: Env, maintainer: Address, start: u32, limit: u32) -> Vec<Report> {
        let filed = Self::tally(env.clone(), maintainer.clone()).filed;
        let end = filed.min(start.saturating_add(limit.min(MAX_BATCH)));
        let mut reports = Vec::new(&env);
        for position in start..end {
            let id: Option<BytesN<32>> = env
                .storage()
                .persistent()
                .get(&Key::Index(maintainer.clone(), position));
            if let Some(report) = id.and_then(|id| Self::get_report(env.clone(), id)) {
                reports.push_back(report);
            }
        }
        reports
    }

    /// The maintainer's verdicts, all in one transaction. Honest deposits go back to their
    /// reporters, spam deposits to the maintainer. Refused after a report's deadline.
    pub fn settle(env: Env, maintainer: Address, verdicts: Vec<Verdict>) {
        maintainer.require_auth();
        check_batch(&env, verdicts.len());
        let inbox = load_inbox(&env, &maintainer);
        let token = token::TokenClient::new(&env, &inbox.asset);
        let escrow = env.current_contract_address();
        let now = env.ledger().timestamp();
        for verdict in verdicts.iter() {
            let report = load_report(&env, &verdict.id);
            if report.maintainer != maintainer {
                panic_with_error!(&env, Error::NotYourReport);
            }
            if report.status != Status::Held {
                panic_with_error!(&env, Error::NotHeld);
            }
            if now >= report.deadline {
                panic_with_error!(&env, Error::TooLate);
            }
            if verdict.spam {
                token.transfer(&escrow, &maintainer, &inbox.price);
                close(&env, report, Status::Kept);
            } else if token
                // A reporter who can no longer receive must not block everyone else's settlement.
                // Their deposit stays held and can be released once they can.
                .try_transfer(&escrow, &report.reporter, &inbox.price)
                .is_ok()
            {
                close(&env, report, Status::Returned);
            }
        }
        keep_instance(&env);
    }

    /// Send overdue deposits back to their reporters. Anyone may call; whoever calls pays the fee.
    /// Reports that are not due are skipped, so a batch never fails on one that just closed.
    pub fn release(env: Env, ids: Vec<BytesN<32>>) -> u32 {
        check_batch(&env, ids.len());
        let escrow = env.current_contract_address();
        let now = env.ledger().timestamp();
        let mut released = 0;
        for id in ids.iter() {
            let report = load_report(&env, &id);
            if report.status != Status::Held || now < report.deadline {
                continue;
            }
            let inbox = load_inbox(&env, &report.maintainer);
            if token::TokenClient::new(&env, &inbox.asset)
                .try_transfer(&escrow, &report.reporter, &inbox.price)
                .is_ok()
            {
                close(&env, report, Status::TimedOut);
                released += 1;
            }
        }
        if released == 0 {
            panic_with_error!(&env, Error::NothingDue);
        }
        keep_instance(&env);
        released
    }

    /// Take back money that is still sitting at a report's deposit address: paid but never filed,
    /// or paid a second time. It can only go to the reporter, and only the reporter may ask.
    pub fn reclaim(env: Env, maintainer: Address, hash: BytesN<32>, reporter: Address) -> i128 {
        reporter.require_auth();
        let inbox = load_inbox(&env, &maintainer);
        let id = Self::report_id(env.clone(), maintainer.clone(), hash, reporter.clone());
        let slot = env
            .deployer()
            .with_current_contract(id.clone())
            .deployed_address();
        let amount = token::TokenClient::new(&env, &inbox.asset).balance(&slot);
        if amount <= 0 {
            panic_with_error!(&env, Error::NothingToReclaim);
        }
        deploy_slot(&env, &id);
        SlotClient::new(&env, &slot).sweep(&inbox.asset, &reporter, &amount);
        keep_instance(&env);
        Reclaimed {
            maintainer,
            reporter,
            amount,
        }
        .publish(&env);
        amount
    }
}

fn load_inbox(env: &Env, maintainer: &Address) -> Inbox {
    env.storage()
        .persistent()
        .get(&Key::Inbox(maintainer.clone()))
        .unwrap_or_else(|| panic_with_error!(env, Error::NoInbox))
}

fn load_report(env: &Env, id: &BytesN<32>) -> Report {
    env.storage()
        .persistent()
        .get(&Key::Report(id.clone()))
        .unwrap_or_else(|| panic_with_error!(env, Error::UnknownReport))
}

fn check_batch(env: &Env, len: u32) {
    if len == 0 || len > MAX_BATCH {
        panic_with_error!(env, Error::BadBatch);
    }
}

/// Record how a held deposit left the contract and count it in the maintainer's tally.
fn close(env: &Env, mut report: Report, status: Status) {
    report.status = status;
    put(env, &Key::Report(report.id.clone()), &report);
    let key = Key::Tally(report.maintainer.clone());
    let mut tally: Tally = env.storage().persistent().get(&key).unwrap_or_default();
    match status {
        Status::Returned => tally.returned += 1,
        Status::Kept => tally.kept += 1,
        Status::TimedOut => tally.timed_out += 1,
        Status::Held => {}
    }
    put(env, &key, &tally);
    keep(env, &Key::Inbox(report.maintainer.clone()));
    Closed {
        maintainer: report.maintainer,
        id: report.id,
        status,
    }
    .publish(env);
}

fn deploy_slot(env: &Env, id: &BytesN<32>) {
    let key = Key::Slot(id.clone());
    if env.storage().persistent().has(&key) {
        keep(env, &key);
        return;
    }
    let wasm: BytesN<32> = env.storage().instance().get(&Key::SlotWasm).unwrap();
    env.deployer()
        .with_current_contract(id.clone())
        .deploy_contract(
            ContractExecutable::Wasm(wasm),
            (env.current_contract_address(),),
        );
    put(env, &key, &true);
}

fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key, value: &V) {
    env.storage().persistent().set(key, value);
    keep(env, key);
}

fn keep(env: &Env, key: &Key) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_LEDGERS);
}

fn keep_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_LEDGERS);
}
