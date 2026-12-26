use good_faith_inbox::{
    Error, GoodFaith, GoodFaithClient, Status, Tally, Verdict, DEFAULT_WINDOW, MAX_BATCH,
    TTL_LEDGERS,
};
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, IssuerFlags, Ledger as _,
    },
    token, Address, BytesN, Env, Vec,
};

const SLOT_WASM: &[u8] = include_bytes!("../../wasm/deposit_slot.wasm");
const INBOX_WASM: &[u8] = include_bytes!("../../wasm/good_faith_inbox.wasm");
const PRICE: i128 = 10_000_000;
const DAY: u64 = 86_400;

struct World {
    env: Env,
    contract: Address,
    asset: Address,
    maintainer: Address,
}

#[derive(Clone, Copy)]
enum Build {
    Native,
    Wasm,
}

impl World {
    fn new() -> Self {
        Self::with(Build::Native, None)
    }

    fn with(build: Build, window: Option<u64>) -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(1_000_000);
        let slot = env.deployer().upload_contract_wasm(SLOT_WASM);
        let contract = match build {
            Build::Native => env.register(GoodFaith, (slot,)),
            Build::Wasm => env.register(INBOX_WASM, (slot,)),
        };
        let issuer = env.register_stellar_asset_contract_v2(Address::generate(&env));
        issuer.issuer().set_flag(IssuerFlags::RevocableFlag);
        let asset = issuer.address();
        let maintainer = Address::generate(&env);
        let world = World {
            env,
            contract,
            asset,
            maintainer,
        };
        world
            .client()
            .open_inbox(&world.maintainer, &world.asset, &PRICE, &window);
        world
    }

    fn client(&self) -> GoodFaithClient<'_> {
        GoodFaithClient::new(&self.env, &self.contract)
    }

    fn balance(&self, of: &Address) -> i128 {
        token::TokenClient::new(&self.env, &self.asset).balance(of)
    }

    fn mint(&self, to: &Address, amount: i128) {
        token::StellarAssetClient::new(&self.env, &self.asset).mint(to, &amount);
    }

    fn hash(&self, byte: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[byte; 32])
    }

    fn address_for(&self, byte: u8, reporter: &Address) -> Address {
        self.client()
            .deposit_address(&self.maintainer, &self.hash(byte), reporter)
    }

    /// What an x402 payment does: a plain transfer to the report's deposit address.
    fn pay(&self, byte: u8, reporter: &Address, amount: i128) {
        let to = self.address_for(byte, reporter);
        token::TokenClient::new(&self.env, &self.asset).transfer(reporter, &to, &amount);
    }

    fn reporter(&self) -> Address {
        let reporter = Address::generate(&self.env);
        self.mint(&reporter, 3 * PRICE);
        reporter
    }

    /// Pay and file one report, returning its id.
    fn filed(&self, byte: u8, reporter: &Address) -> BytesN<32> {
        self.pay(byte, reporter, PRICE);
        self.client()
            .file(&self.maintainer, &self.hash(byte), reporter)
            .id
    }

    fn verdicts(&self, list: &[(&BytesN<32>, bool)]) -> Vec<Verdict> {
        let mut verdicts = Vec::new(&self.env);
        for (id, spam) in list {
            verdicts.push_back(Verdict {
                id: (*id).clone(),
                spam: *spam,
            });
        }
        verdicts
    }

    fn ids(&self, list: &[&BytesN<32>]) -> Vec<BytesN<32>> {
        let mut ids = Vec::new(&self.env);
        for id in list {
            ids.push_back((*id).clone());
        }
        ids
    }

    fn advance(&self, seconds: u64) {
        let now = self.env.ledger().timestamp();
        self.env.ledger().set_timestamp(now + seconds);
    }
}

fn main_flow(build: Build) {
    let w = World::with(build, None);
    let honest = w.reporter();
    let spammer = w.reporter();
    let good = w.filed(1, &honest);
    let bad = w.filed(2, &spammer);
    assert_eq!(w.balance(&w.contract), 2 * PRICE);
    assert_eq!(w.balance(&honest), 2 * PRICE);

    w.client()
        .settle(&w.maintainer, &w.verdicts(&[(&good, false), (&bad, true)]));

    assert_eq!(w.balance(&honest), 3 * PRICE);
    assert_eq!(w.balance(&spammer), 2 * PRICE);
    assert_eq!(w.balance(&w.maintainer), PRICE);
    assert_eq!(w.balance(&w.contract), 0);
    assert_eq!(
        w.client().tally(&w.maintainer),
        Tally {
            filed: 2,
            returned: 1,
            kept: 1,
            timed_out: 0
        }
    );
    assert_eq!(
        w.client().get_report(&good).unwrap().status,
        Status::Returned
    );
    assert_eq!(w.client().get_report(&bad).unwrap().status, Status::Kept);
}

#[test]
fn honest_goes_back_and_spam_goes_to_the_maintainer_in_one_settlement() {
    main_flow(Build::Native);
}

#[test]
fn the_built_wasm_behaves_the_same() {
    main_flow(Build::Wasm);

    let w = World::with(Build::Wasm, None);
    let reporter = w.reporter();
    let id = w.filed(1, &reporter);
    w.advance(DEFAULT_WINDOW);
    assert_eq!(w.client().release(&w.ids(&[&id])), 1);
    assert_eq!(w.balance(&reporter), 3 * PRICE);
}

#[test]
fn the_default_window_is_fourteen_days() {
    let w = World::new();
    assert_eq!(DEFAULT_WINDOW, 14 * DAY);
    assert_eq!(
        w.client().get_inbox(&w.maintainer).unwrap().window,
        14 * DAY
    );
    let reporter = w.reporter();
    let report_id = w.filed(1, &reporter);
    let report = w.client().get_report(&report_id).unwrap();
    assert_eq!(report.deadline - report.filed_at, 14 * DAY);
}

#[test]
fn after_fourteen_silent_days_anyone_can_send_the_deposit_back() {
    let w = World::new();
    let reporter = w.reporter();
    let id = w.filed(1, &reporter);

    w.advance(14 * DAY - 1);
    assert_eq!(
        w.client().try_release(&w.ids(&[&id])),
        Err(Ok(Error::NothingDue.into()))
    );

    w.advance(1);
    // Nobody signs: the caller only pays the fee.
    w.env.set_auths(&[]);
    assert_eq!(w.client().release(&w.ids(&[&id])), 1);
    assert_eq!(w.balance(&reporter), 3 * PRICE);
    assert_eq!(w.client().get_report(&id).unwrap().status, Status::TimedOut);
    assert_eq!(w.client().tally(&w.maintainer).timed_out, 1);
}

#[test]
fn nothing_moves_without_somebody_submitting_release() {
    let w = World::new();
    let reporter = w.reporter();
    let id = w.filed(1, &reporter);
    w.advance(100 * DAY);
    assert_eq!(w.client().get_report(&id).unwrap().status, Status::Held);
    assert_eq!(w.balance(&w.contract), PRICE);
}

#[test]
fn the_maintainer_cannot_keep_a_deposit_after_the_deadline() {
    let w = World::new();
    let reporter = w.reporter();
    let early = w.filed(1, &reporter);
    let late = w.filed(2, &reporter);

    w.advance(14 * DAY - 1);
    w.client()
        .settle(&w.maintainer, &w.verdicts(&[(&early, true)]));
    w.advance(1);
    assert_eq!(
        w.client()
            .try_settle(&w.maintainer, &w.verdicts(&[(&late, true)])),
        Err(Ok(Error::TooLate.into()))
    );
    assert_eq!(w.client().release(&w.ids(&[&early, &late])), 1);
    assert_eq!(w.balance(&w.maintainer), PRICE);
    assert_eq!(w.balance(&reporter), 2 * PRICE);
}

#[test]
fn only_the_maintainer_settles() {
    let w = World::new();
    let reporter = w.reporter();
    let id = w.filed(1, &reporter);
    let verdicts = w.verdicts(&[(&id, true)]);
    w.env.set_auths(&[]);
    assert!(w.client().try_settle(&w.maintainer, &verdicts).is_err());
    assert_eq!(w.client().get_report(&id).unwrap().status, Status::Held);

    w.env.mock_all_auths();
    w.client().settle(&w.maintainer, &verdicts);
    assert_eq!(w.env.auths()[0].0, w.maintainer);
}

#[test]
fn a_maintainer_cannot_settle_another_inbox_report() {
    let w = World::new();
    let reporter = w.reporter();
    let id = w.filed(1, &reporter);
    let other = Address::generate(&w.env);
    w.client().open_inbox(&other, &w.asset, &PRICE, &None);
    assert_eq!(
        w.client().try_settle(&other, &w.verdicts(&[(&id, true)])),
        Err(Ok(Error::NotYourReport.into()))
    );
}

#[test]
fn a_report_is_settled_once() {
    let w = World::new();
    let reporter = w.reporter();
    let id = w.filed(1, &reporter);
    assert_eq!(
        w.client()
            .try_settle(&w.maintainer, &w.verdicts(&[(&id, true), (&id, true)])),
        Err(Ok(Error::NotHeld.into()))
    );
    // The failed batch changed nothing.
    assert_eq!(w.balance(&w.maintainer), 0);
    w.client()
        .settle(&w.maintainer, &w.verdicts(&[(&id, false)]));
    w.advance(DEFAULT_WINDOW);
    assert_eq!(
        w.client().try_release(&w.ids(&[&id])),
        Err(Ok(Error::NothingDue.into()))
    );
}

#[test]
fn filing_needs_the_money_at_the_report_address() {
    let w = World::new();
    let reporter = w.reporter();
    let unpaid = w.client().try_file(&w.maintainer, &w.hash(1), &reporter);
    assert_eq!(unpaid, Err(Ok(Error::NotPaid.into())));
    w.pay(1, &reporter, PRICE - 1);
    let short = w.client().try_file(&w.maintainer, &w.hash(1), &reporter);
    assert_eq!(short, Err(Ok(Error::NotPaid.into())));
    // Paying for one report does not file another.
    w.pay(1, &reporter, 1);
    let other = w.client().try_file(&w.maintainer, &w.hash(2), &reporter);
    assert_eq!(other, Err(Ok(Error::NotPaid.into())));
}

#[test]
fn anyone_can_file_a_paid_report_but_only_once() {
    let w = World::new();
    let reporter = w.reporter();
    w.pay(1, &reporter, PRICE);
    w.env.set_auths(&[]);
    let report = w.client().file(&w.maintainer, &w.hash(1), &reporter);
    assert_eq!(report.reporter, reporter);
    assert_eq!(report.status, Status::Held);
    assert_eq!(
        w.client().try_file(&w.maintainer, &w.hash(1), &reporter),
        Err(Ok(Error::AlreadyFiled.into()))
    );
}

#[test]
fn the_same_text_from_two_reporters_is_two_reports() {
    let w = World::new();
    let first = w.reporter();
    let second = w.reporter();
    assert_ne!(w.address_for(1, &first), w.address_for(1, &second));
    assert_ne!(w.filed(1, &first), w.filed(1, &second));
    assert_eq!(w.client().tally(&w.maintainer).filed, 2);
}

#[test]
fn a_maintainer_cannot_file_in_their_own_inbox() {
    let w = World::new();
    w.mint(&w.maintainer, PRICE);
    w.pay(1, &w.maintainer, PRICE);
    assert_eq!(
        w.client()
            .try_file(&w.maintainer, &w.hash(1), &w.maintainer),
        Err(Ok(Error::OwnInbox.into()))
    );
}

#[test]
fn a_paid_but_unfiled_deposit_can_be_reclaimed_by_its_reporter_only() {
    let w = World::new();
    let reporter = w.reporter();
    w.pay(1, &reporter, PRICE);

    w.env.set_auths(&[]);
    assert!(w
        .client()
        .try_reclaim(&w.maintainer, &w.hash(1), &reporter)
        .is_err());

    w.env.mock_all_auths();
    assert_eq!(
        w.client().reclaim(&w.maintainer, &w.hash(1), &reporter),
        PRICE
    );
    assert_eq!(w.balance(&reporter), 3 * PRICE);
    assert_eq!(
        w.client().try_reclaim(&w.maintainer, &w.hash(1), &reporter),
        Err(Ok(Error::NothingToReclaim.into()))
    );
}

#[test]
fn a_second_payment_comes_back_and_the_escrow_is_untouched() {
    let w = World::new();
    let reporter = w.reporter();
    let id = w.filed(1, &reporter);
    w.pay(1, &reporter, PRICE);
    assert_eq!(
        w.client().reclaim(&w.maintainer, &w.hash(1), &reporter),
        PRICE
    );
    assert_eq!(w.balance(&w.contract), PRICE);
    assert_eq!(w.client().get_report(&id).unwrap().status, Status::Held);
}

#[test]
fn a_report_can_still_be_filed_after_a_reclaim_and_a_new_payment() {
    let w = World::new();
    let reporter = w.reporter();
    w.pay(1, &reporter, PRICE);
    w.client().reclaim(&w.maintainer, &w.hash(1), &reporter);
    let id = w.filed(1, &reporter);
    assert_eq!(w.client().get_report(&id).unwrap().status, Status::Held);
}

#[test]
fn one_reporter_who_cannot_receive_does_not_block_the_others() {
    let w = World::new();
    let blocked = w.reporter();
    let fine = w.reporter();
    let first = w.filed(1, &blocked);
    let second = w.filed(2, &fine);
    let token_admin = token::StellarAssetClient::new(&w.env, &w.asset);
    token_admin.set_authorized(&blocked, &false);

    w.client().settle(
        &w.maintainer,
        &w.verdicts(&[(&first, false), (&second, false)]),
    );
    assert_eq!(w.client().get_report(&first).unwrap().status, Status::Held);
    assert_eq!(
        w.client().get_report(&second).unwrap().status,
        Status::Returned
    );

    w.advance(DEFAULT_WINDOW);
    assert!(w.client().try_release(&w.ids(&[&first])).is_err());
    token_admin.set_authorized(&blocked, &true);
    assert_eq!(w.client().release(&w.ids(&[&first])), 1);
    assert_eq!(w.balance(&blocked), 3 * PRICE);
}

#[test]
fn terms_are_bounded_and_fixed() {
    let w = World::new();
    let other = Address::generate(&w.env);
    let open = |price: i128, window: Option<u64>| {
        w.client().try_open_inbox(&other, &w.asset, &price, &window)
    };
    assert_eq!(open(0, None), Err(Ok(Error::BadTerms.into())));
    assert_eq!(open(PRICE, Some(59)), Err(Ok(Error::BadTerms.into())));
    assert_eq!(
        open(PRICE, Some(DEFAULT_WINDOW + 1)),
        Err(Ok(Error::BadTerms.into()))
    );
    assert!(open(PRICE, Some(60)).is_ok());
    assert_eq!(open(2 * PRICE, None), Err(Ok(Error::InboxExists.into())));
    assert_eq!(w.client().get_inbox(&other).unwrap().price, PRICE);
}

#[test]
fn batches_are_bounded() {
    let w = World::new();
    assert_eq!(
        w.client().try_settle(&w.maintainer, &Vec::new(&w.env)),
        Err(Ok(Error::BadBatch.into()))
    );
    let mut ids = Vec::new(&w.env);
    for _ in 0..=MAX_BATCH {
        ids.push_back(w.hash(9));
    }
    assert_eq!(
        w.client().try_release(&ids),
        Err(Ok(Error::BadBatch.into()))
    );
}

#[test]
fn reports_are_listed_in_filing_order() {
    let w = World::new();
    let reporter = w.reporter();
    let first = w.filed(1, &reporter);
    let second = w.filed(2, &reporter);
    let third = w.filed(3, &reporter);
    let listed = w.client().reports(&w.maintainer, &1, &10);
    assert_eq!(listed.len(), 2);
    assert_eq!(listed.get(0).unwrap().id, second);
    assert_eq!(listed.get(1).unwrap().id, third);
    assert_eq!(
        w.client().reports(&w.maintainer, &0, &1).get(0).unwrap().id,
        first
    );
    assert_eq!(w.client().reports(&w.maintainer, &7, &10).len(), 0);
}

#[test]
fn records_contract_and_deposit_address_live_about_120_days() {
    let w = World::new();
    let reporter = w.reporter();
    w.filed(1, &reporter);
    let slot = w.address_for(1, &reporter);
    const { assert!(TTL_LEDGERS >= 120 * 17_280) };
    w.env.as_contract(&w.contract, || {
        assert!(w.env.storage().instance().get_ttl() >= TTL_LEDGERS - 1);
    });
    w.env.as_contract(&slot, || {
        assert!(w.env.storage().instance().get_ttl() >= TTL_LEDGERS - 1);
    });
    w.env.as_contract(&w.contract, || {
        let storage = w.env.storage().persistent();
        // Inbox, tally, report, index and deposit-address flag.
        let mut checked = 0;
        for key in storage.all().keys() {
            if storage.has(&key) {
                assert!(storage.get_ttl(&key) >= TTL_LEDGERS - 1);
                checked += 1;
            }
        }
        assert_eq!(checked, 5);
    });
}
