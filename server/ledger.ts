// Everything the server does on chain, behind one interface so the request handling can be tested
// without a network.
import { Operation } from '@stellar/stellar-sdk';
import { accountExists, sendOperations, testDollar, tokenBalance } from '../shared/chain.ts';
import { goodFaith, type Inbox, type Report, type Tally } from '../shared/inbox.ts';
import { UNIT } from '../shared/network.ts';
import type { Wallet } from '../shared/wallet.ts';

/** The test dollar faucet tops an account up to this. */
export const FAUCET_TARGET = 5n * UNIT;

export class FaucetRefused extends Error {}

export interface Ledger {
  inbox(maintainer: string): Promise<Inbox | null>;
  tally(maintainer: string): Promise<Tally>;
  report(id: string): Promise<Report | null>;
  reports(maintainer: string): Promise<Report[]>;
  reportId(maintainer: string, hash: string, reporter: string): Promise<string>;
  depositAddress(maintainer: string, hash: string, reporter: string): Promise<string>;
  balance(asset: string, holder: string): Promise<bigint>;
  file(maintainer: string, hash: string, reporter: string): Promise<{ hash: string }>;
  release(ids: string[]): Promise<{ hash: string }>;
  faucet(address: string): Promise<{ hash: string; amount: bigint }>;
}

export function testnetLedger({
  contractId,
  asset,
  sponsor,
  issuer,
}: {
  contractId: string;
  /** Contract id of the test dollar. */
  asset: string;
  /** Pays the fees of filing and releasing. */
  sponsor: Wallet;
  /** Issues the test dollar. */
  issuer: Wallet;
}): Ledger {
  const reader = goodFaith(contractId);
  const operator = goodFaith(contractId, sponsor);
  return {
    inbox: reader.inbox,
    tally: reader.tally,
    report: reader.report,
    reports: reader.reports,
    reportId: reader.reportId,
    depositAddress: reader.depositAddress,
    balance: async (token, holder) => (await tokenBalance(token, holder)) ?? 0n,
    file: (maintainer, hash, reporter) => operator.file(maintainer, hash, reporter),
    release: (ids) => operator.release(ids),
    async faucet(address) {
      if (!(await accountExists(address))) {
        throw new FaucetRefused('this account does not exist yet: fund it with Friendbot first');
      }
      const held = await tokenBalance(asset, address);
      if (held === null) throw new FaucetRefused('this account needs a trustline for the test dollar first');
      const amount = FAUCET_TARGET - held;
      if (amount <= 0n) throw new FaucetRefused('this account already holds five test dollars');
      const { hash } = await sendOperations(issuer, [
        Operation.payment({
          asset: testDollar(issuer.address),
          destination: address,
          amount: `${amount / UNIT}.${(amount % UNIT).toString().padStart(7, '0')}`,
        }),
      ]);
      return { hash, amount };
    },
  };
}
