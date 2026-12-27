# Good Faith

**Sending a bug report costs a small deposit. It comes back if the report was honest, and goes to
the maintainer if it was spam.**

https://github.com/user-attachments/assets/e3f6b94b-7ffd-48a6-be9a-cbcc893215cd

A report address answers `402 Payment Required`. The deposit is paid with x402 on Stellar testnet
and held by a Soroban contract. The maintainer settles a batch of reports in one transaction. If
they do nothing for fourteen days, they can no longer keep anything.

## The problem

A maintainer has to read a bug report to find out that it is wrong, and an AI can write a convincing wrong one.

- curl ended its bug bounty on 31 January 2026. Its author reports that in earlier years more than
  15% of submissions ended up confirmed vulnerabilities, that starting in 2025 "the confirmed-rate
  plummeted to below 5%", that AI-written junk surged, and that such reports can sometimes take a long
  time to debunk
  ([Daniel Stenberg, 26 January 2026](https://daniel.haxx.se/blog/2026/01/26/the-end-of-the-curl-bug-bounty/)).
- The same post rejects, for now, charging researchers a small amount to submit a report: charging
  money internationally is complicated and a maintenance burden, charge-backs and returns add work,
  and it would limit who submits. It says curl may need to do it later.

A refundable deposit is not the entrance fee the post describes, and Good Faith only partly meets its
objections. A contract holds the deposit and pays it back, so nobody refunds reporters by hand, and a
token transfer has no charge-back. It still asks something of everyone (a server to run, a Stellar
account and token for each reporter), and it does nothing for the people a deposit shuts out. See
[Limits](#limits).

**Who it is for:** a maintainer who reads their own security and bug reports, and the reporters,
human or agent, who send them. No maintainer or reporter has been interviewed, and nobody uses it
yet.

## This is not a new idea

- [Slop](https://slop.cash/how-it-works) already does the closest thing. A private security report
  filed through it needs a refundable deposit of about 5 US dollars of its SLOP token on Robinhood
  Chain, unless the project's owner turns that off. The deposit goes back at the first response that
  is not a spam, duplicate or out-of-scope close, or after 14 days with no response. It is burned
  only if such a close stands for 7 days with no open appeal. Slop also has a refundable fee for
  outside pull requests.
- [Sherlock](https://docs.sherlock.xyz/bug-bounties/post-launch-bounty/platform-rules) says most of
  its bug bounty programs ask for a deposit with each report (250 USDC by default). When Sherlock
  triages, the deposit is refunded unless the report is invalid and spam, AI-generated or low
  quality, or the reporter broke the platform rules. When an outside triager does, the triager gets
  it.
- [OrbitToll](https://github.com/crypto-mma/orbittoll) locks an agent's x402 payment to an API in
  escrow on Stellar, and lets it be returned if the API does not deliver.

So neither a deposit on reports nor returning it after 14 days of silence is new. What Good Faith
does differently:

| | |
|---|---|
| **402 at the report address** | `POST` the report. The answer names the price and where to pay, and an x402 client with Stellar support can pay it, with no sign-up on this service (for the test dollar, the client has to be told to allow that token). Slop's deposit is paid through a page linked from the reporter's Slop inbox. |
| **A contract holds the money** | A Soroban contract returns it, pays it out or lets anyone send it back after the deadline, and nothing else. No platform lists you or has to admit you: a maintainer opens an inbox and runs the server. |
| **The record comes with the price** | How many deposits this maintainer returned, kept and left unanswered is on chain and inside the 402, before anyone pays. |
| **A paid report cannot be stranded** | Each report has its own deposit address. Money there can only go into escrow for that report, or back to its payer. |

One difference cuts the other way. Here a kept deposit goes to the maintainer, whose time the report
cost, which gives them a reason to call a report spam, and there is no appeal. Slop burns a kept
deposit and allows an appeal.

## Run it

Needs Node 22.12 or later and an internet connection. No wallet, account, key, Docker or Rust.

```bash
npm ci && npm run demo
```

The first start takes about a minute. It makes throwaway testnet keys in `.testnet/`, funds them
with Friendbot, creates a test dollar, opens a demo maintainer's inbox on the published contract and
files two reports through the report address. Then it prints two links:

- **Lena's inbox** (the maintainer). Tick one report *Honest*, the other *Spam*, press *Settle*.
- **Report address**. Open it in another browser profile or window to file your own.

`npm run dev` does the same without filing the two reports. Both accept `--port N --strictPort`.

The demo inbox has a **demo clock of 10 minutes**, labelled on every page that shows it. The real
rule is 14 days: it is the contract's default, the longest it allows, and
[testnet has an inbox on it](deployments/testnet.json). To watch the deadline pass, open your own
inbox from the page with the 2-minute clock.

### As an agent

```bash
npm run report -- send http://localhost:5215/r/G... --title "Crash on empty input" --body "Steps to reproduce"
```

It prints the 402, the price and the maintainer's record, gets test money, pays and files. Plain
HTTP shows the 402 itself (for a quote, any Stellar account id but the maintainer's works as `reporter`):

```bash
curl -i -X POST http://localhost:5215/r/G... -H 'content-type: application/json' -d '{"title":"t","body":"b","reporter":"G..."}'
```

`npm run report` also has `status`, `send-back` (an overdue deposit) and `reclaim` (a paid but
unfiled one).

## How it works

```mermaid
sequenceDiagram
    participant R as Reporter
    participant S as Report server
    participant C as GoodFaith contract
    R->>S: POST /r/G… (report, no payment)
    S-->>R: 402: price, deposit address, maintainer's record
    R->>C: reads terms and deposit address, checks the quote
    R->>S: POST again with a signed transfer (x402)
    S->>S: own facilitator verifies and submits it
    S->>C: file(maintainer, report hash, reporter)
    Note over C: deposit moves from the report's address into escrow
    alt maintainer answers in time
        C->>R: settle: honest, deposit returned
        Note over C: settle: spam, deposit goes to the maintainer
    else deadline passes
        S->>C: release (anyone may submit it)
        C->>R: deposit returned
    end
```

- **Nothing on Stellar runs by itself.** After a deadline, somebody has to submit `release`. The
  report server does it within seconds; if it is down, the reporter's page, `npm run report --
  send-back` or anyone else can. The deadline itself is enforced by the contract: after it, `settle`
  refuses that report.
- **Only a hash of the report goes on chain.** The text is stored by the report server and shown to
  whoever can sign for the inbox's account.
- **Facilitator.** x402 runs through a facilitator built from `@x402/stellar` inside the server, so
  there is no hosted service or API key. The server pays the network fees.
- **The payment goes straight to a contract address**, the report's own deposit address. A plain
  token transfer runs no contract code, so `file` is a second transaction. If it fails, the report
  text is already saved, the server retries, sending the same report again files it without a second
  charge, and the reporter can `reclaim` the money.
- **The reporter need not trust the server's quote.** The web page and the agent command check the
  quoted address, price and token against the contract before signing.

The two contracts, explained for someone who knows Solidity, are in
[docs/contracts.md](docs/contracts.md).

## Check it on testnet

Contract
[`CDOJIS6ZIIVYZBDE6FTYOMUYYE7P5W2I6G5PDVPQGI2IW7GPIPVJ5OTR`](https://stellar.expert/explorer/testnet/contract/CDOJIS6ZIIVYZBDE6FTYOMUYYE7P5W2I6G5PDVPQGI2IW7GPIPVJ5OTR)

| What happened | Transaction |
|---|---|
| x402 payment of $1 to a report's deposit address | [362c9bcb…](https://stellar.expert/explorer/testnet/tx/362c9bcb79346d13c6a33761f0035628f899cef748ca0ec0f2fa76f8ab222dd6) |
| That deposit filed into escrow | [5461565c…](https://stellar.expert/explorer/testnet/tx/5461565ceb597dd8171e9a5864b06715105ffbfd154e9c956d7498ac3406d37c) |
| Two reports settled at once: $1 back, $1 to the maintainer | [376065fb…](https://stellar.expert/explorer/testnet/tx/376065fb0f52ff8543bf83a6a6f832f1d88ae646e2e6abfc5ccf2a4abedd07af) |
| Unanswered deposit sent back after a 60-second demo clock | [41b5bcec…](https://stellar.expert/explorer/testnet/tx/41b5bcecf523954852f0c87ce96747c029f5b6de83957d8ad95c62a78299ff2c) |
| Inbox opened with no window given, so fourteen days | [41b0f4dd…](https://stellar.expert/explorer/testnet/tx/41b0f4ddf47273eae37e0e1ab753ddc70b5b3c6aa2ff752bca50ca8c45628074) |

Every transaction and id is in [deployments/testnet.json](deployments/testnet.json). This checks them,
and that the deployed code is the wasm in this repository:

```bash
npm ci && npm run verify
```

Testnet is reset from time to time. After a reset these links stop working; `npm run demo` then
deploys a fresh copy, and `npm run publish-evidence` rewrites the table's source file.

## Tests

| Command | What it covers |
|---|---|
| `npm test` | 30 tests: the report address, payment failures and retries, the keeper, sign-in, the quote check, and that the dev server does not serve keys. No network. |
| `npm run contracts:test` | 21 contract tests, including a run against the built wasm, the 14-day boundary and lifetimes. |
| `npm run test:browser` | 3 end-to-end tests in Chromium on testnet, about 8 minutes. Needs `npx playwright install chromium` once. |

`npm run check` type-checks everything. `npm run contracts:build` rebuilds the wasm (Rust from
`rust-toolchain.toml` and Stellar CLI 30).

## What is mocked

- **The dollar.** `GFUSD` is a test token this app issues itself and hands out for free, because
  Circle's web faucet for test USDC is behind a reCAPTCHA. The contract works with any Stellar token
  contract; an inbox names its own.
- **The demo's people.** `npm run demo` creates "Lena" and files two reports from two local keys.
  They go through the same 402 address, payment and contract as anyone's.

Nothing else: payments, escrow, settlement and refunds are real testnet transactions.

## Limits

- Testnet only. The contracts are not audited.
- **The maintainer alone decides what is spam**, with no appeal. The public record is the only check
  on a greedy one.
- **The record can be padded.** A maintainer can file in their own inbox from other accounts and
  "return" the deposits. It costs them only fees. The contract refuses the inbox's own account, no
  more.
- **A deposit shuts some people out**, one of the objections in curl's post. Reporters also need a Stellar account
  that can hold the token.
- **The report server holds the texts**, unencrypted, in `.testnet/data/`. It can lose or withhold a
  report. It cannot take or redirect a deposit from a reporter who checks the quote; a generic x402
  client that does not check is trusting the server's `payTo`.
- **Fees.** Measured on testnet: the payment costs about 0.011 XLM and filing about 0.17 XLM, both
  paid by whoever runs the server, spam included. Filing deploys a small contract and pays 120 days
  of rent. Nothing here prices that for mainnet.
- **One paid report at a time**, about 15 seconds each.
- Contract data is paid for 120 days from its last write. Stellar archives expired entries rather
  than deleting them.
- **Varial (formerly Freighter) support is untested**: it was built against the published
  [`@stellar/varial-sdk`](https://www.npmjs.com/package/@stellar/varial-sdk), with no wallet
  installed here. The browser test key path is the tested one.
- The page runs on Vite's development server, bound to your machine. There is no hosted deployment.

## Layout

| Path | |
|---|---|
| `contracts/inbox`, `contracts/deposit-slot` | The two Soroban contracts and their tests |
| `contracts/wasm` | The built code that is deployed |
| `server/` | Report address, facilitator, keeper, inbox API |
| `shared/` | Report hashing, contract client and quote check, used by server, page and command line |
| `web/` | The page (React) |
| `cli/` | Setup, the agent command, testnet evidence |

MIT licence.
