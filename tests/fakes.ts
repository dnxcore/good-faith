// An in-memory ledger and facilitator with the contract's rules, to test request handling without a
// network. The rules themselves are tested on the real contract in contracts/inbox/tests.
import { createHash, randomBytes } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';
import type { Facilitator } from '../server/facilitator.ts';
import { FaucetRefused, type Ledger } from '../server/ledger.ts';
import type { Inbox, Report, Tally } from '../shared/inbox.ts';

export const PRICE = 10_000_000n;
export const account = () => Keypair.random().publicKey();
export const contractAddress = (seed: string) => `C${createHash('sha256').update(seed).digest('hex').toUpperCase().slice(0, 55)}`;

export function fakeChain(clock: () => number) {
  const asset = contractAddress('asset');
  const inboxes = new Map<string, Inbox>();
  const reports = new Map<string, Report>();
  const balances = new Map<string, bigint>();
  const calls = { settle: 0, file: 0, release: 0 };
  const faults = { file: 0, settleAfterPaying: false, release: new Set<string>() };

  const reportId = (maintainer: string, hash: string, reporter: string) =>
    createHash('sha256').update(`${maintainer}|${hash}|${reporter}`).digest('hex');
  const depositAddress = (maintainer: string, hash: string, reporter: string) =>
    contractAddress(`slot ${reportId(maintainer, hash, reporter)}`);
  const move = (to: string, amount: bigint) => balances.set(to, (balances.get(to) ?? 0n) + amount);
  const tally = (maintainer: string): Tally => {
    const mine = [...reports.values()].filter((report) => report.maintainer === maintainer);
    const count = (status: Report['status']) => mine.filter((report) => report.status === status).length;
    return { filed: mine.length, returned: count('Returned'), kept: count('Kept'), timedOut: count('TimedOut') };
  };

  const ledger: Ledger = {
    inbox: async (maintainer) => inboxes.get(maintainer) ?? null,
    tally: async (maintainer) => tally(maintainer),
    report: async (id) => reports.get(id) ?? null,
    reports: async (maintainer) => [...reports.values()].filter((report) => report.maintainer === maintainer),
    reportId: async (...args) => reportId(...args),
    depositAddress: async (...args) => depositAddress(...args),
    balance: async (_asset, holder) => balances.get(holder) ?? 0n,
    async file(maintainer, hash, reporter) {
      calls.file += 1;
      if (faults.file > 0) {
        faults.file -= 1;
        throw new Error('RPC unreachable');
      }
      const id = reportId(maintainer, hash, reporter);
      const slot = depositAddress(maintainer, hash, reporter);
      const inbox = inboxes.get(maintainer)!;
      if (reports.has(id)) throw new Error('Error(Contract, #5)');
      if ((balances.get(slot) ?? 0n) < inbox.price) throw new Error('Error(Contract, #4)');
      move(slot, -inbox.price);
      reports.set(id, {
        id,
        maintainer,
        reporter,
        hash,
        filedAt: clock(),
        deadline: clock() + inbox.window,
        status: 'Held',
      });
      return { hash: randomBytes(32).toString('hex') };
    },
    async release(ids) {
      calls.release += 1;
      if (ids.some((id) => faults.release.has(id))) throw new Error('resource limit');
      for (const id of ids) {
        const report = reports.get(id)!;
        if (report.status === 'Held' && clock() >= report.deadline) {
          reports.set(id, { ...report, status: 'TimedOut' });
          move(report.reporter, inboxes.get(report.maintainer)!.price);
        }
      }
      return { hash: 'release-tx' };
    },
    async faucet(address) {
      if ((balances.get(address) ?? 0n) >= 5n * PRICE) throw new FaucetRefused('enough already');
      balances.set(address, 5n * PRICE);
      return { hash: 'faucet-tx', amount: 5n * PRICE };
    },
  };

  /** A stand-in payment: the payload just names who pays. */
  const facilitator: Facilitator = {
    async verify(payload) {
      const from = (payload.payload as { from?: string }).from;
      return from ? { isValid: true, payer: from } : { isValid: false, invalidReason: 'unsigned' };
    },
    async settle(_payload, requirements) {
      calls.settle += 1;
      move(requirements.payTo, BigInt(requirements.amount));
      const success = !faults.settleAfterPaying;
      return { success, transaction: success ? 'payment-tx' : '', network: requirements.network };
    },
  };

  return {
    asset,
    ledger,
    facilitator,
    calls,
    faults,
    balances,
    reports,
    open(maintainer: string, window = 600) {
      inboxes.set(maintainer, { asset, price: PRICE, window });
    },
  };
}

export const paymentHeader = (accepted: PaymentRequirements, from: string) =>
  Buffer.from(
    JSON.stringify({ x402Version: 2, accepted, payload: { from } } satisfies PaymentPayload),
  ).toString('base64');
