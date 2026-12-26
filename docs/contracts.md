# The two contracts, for a Solidity reader

## `deposit-slot` (20 lines of logic)

A CREATE2 proxy with one `onlyOwner` function. Its constructor stores the inbox contract's address;
`sweep(asset, to, amount)` transfers its token balance and only the inbox may call it.

The useful property is the same as CREATE2: **the address is known before the contract exists**, and
a Stellar token can be sent to it. The inbox derives it with the salt
`sha256(maintainer, report hash, reporter)`, so whatever arrives there is already tied to one inbox,
one report and one payer. That is why an ordinary x402 transfer, which carries no data, is enough.

## `inbox` (the escrow)

One deployment serves every maintainer.

| Function | Solidity equivalent | Who |
|---|---|---|
| `open_inbox(maintainer, asset, price, window?)` | sets `inbox[msg.sender]` once; `window` defaults to 14 days, allowed 60 s to 14 days | maintainer |
| `file(maintainer, hash, reporter)` | requires the slot holds `price`, deploys it, sweeps into escrow, records the report | anyone |
| `settle(maintainer, verdicts[])` | up to 20 at once; honest pays the reporter, spam pays the maintainer; reverts after a deadline | maintainer |
| `release(ids[])` | pays reporters of overdue reports; skips the rest | anyone |
| `reclaim(maintainer, hash, reporter)` | sweeps the slot back to the reporter | reporter |
| `tally`, `get_inbox`, `get_report`, `reports` | views | anyone |

Things that differ from Solidity:

- `require_auth()` replaces `msg.sender`: the named address must have authorised this call. `file` and
  `release` require nobody, so whoever submits them only pays the fee.
- There are no timers or callbacks. `release` is an ordinary transaction that somebody must send.
- Storage has a lifetime. Every write extends the entry, the contract and its code to 120 days.
- An account may be unable to receive a token (no trustline, or frozen by the issuer). `settle` and
  `release` use `try_transfer` for refunds, so one such reporter cannot block the others; their
  deposit stays held and can be released later.

## Invariants the tests check

- Escrow only leaves to the report's reporter, or, by `settle` before the deadline, to its maintainer.
- After the deadline the maintainer cannot keep a deposit, whether or not anyone has released it.
- A report is filed once and closed once.
- A second payment to a filed report comes back through `reclaim` without touching escrow.
- A maintainer cannot settle another inbox's report, or open their inbox twice.
