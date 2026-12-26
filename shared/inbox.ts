// Typed access to the Good Faith contract. The interface is read from the contract's own on-chain
// spec, so there is no generated code to fall out of date.
import { contract, rpc } from '@stellar/stellar-sdk';
import { fromHex, toHex } from './bytes.ts';
import { PASSPHRASE, RPC_URL } from './network.ts';
import type { Wallet } from './wallet.ts';

export interface Inbox {
  asset: string;
  price: bigint;
  window: number;
}

export interface Tally {
  filed: number;
  returned: number;
  kept: number;
  timedOut: number;
}

export type ReportStatus = 'Held' | 'Returned' | 'Kept' | 'TimedOut';

export interface Report {
  id: string;
  maintainer: string;
  reporter: string;
  hash: string;
  filedAt: number;
  deadline: number;
  status: ReportStatus;
}

/** The contract's error numbers, as words a user can act on. */
export const CONTRACT_ERRORS: Record<number, string> = {
  1: 'this inbox is already open',
  2: 'there is no inbox at this address',
  3: 'those terms are not allowed (a price above zero, and 60 seconds to 14 days to answer)',
  4: 'the deposit has not arrived at the report address',
  5: 'this report is already filed',
  6: 'no such report',
  7: 'this deposit was already settled',
  8: 'the deadline has passed: the deposit can only go back to the reporter',
  9: 'nothing is overdue',
  10: 'there is nothing to take back',
  11: 'choose between 1 and 20 reports at a time',
  12: 'that report belongs to another inbox',
  13: 'a maintainer cannot file in their own inbox',
};

export function contractError(error: unknown): { code: number; message: string } | null {
  const text = error instanceof Error ? error.message : String(error);
  const match = /Error\(Contract, #(\d+)\)/.exec(text);
  if (!match) return null;
  const code = Number(match[1]);
  return { code, message: CONTRACT_ERRORS[code] ?? `contract error ${code}` };
}

/** A readable message for anything a contract call can throw. */
export const explain = (error: unknown) =>
  contractError(error)?.message ?? (error instanceof Error ? error.message : String(error));

interface RawReport {
  id: Uint8Array;
  maintainer: string;
  reporter: string;
  hash: Uint8Array;
  filed_at: bigint;
  deadline: bigint;
  status: { tag: ReportStatus };
}

const toReport = (raw: RawReport): Report => ({
  id: toHex(raw.id),
  maintainer: raw.maintainer,
  reporter: raw.reporter,
  hash: toHex(raw.hash),
  filedAt: Number(raw.filed_at),
  deadline: Number(raw.deadline),
  status: raw.status.tag,
});

type Method = (args?: Record<string, unknown>) => Promise<contract.AssembledTransaction<unknown>>;

export interface Sent<T> {
  hash: string;
  result: T;
}

const specs = new Map<string, Promise<contract.Spec>>();

function specOf(contractId: string) {
  let spec = specs.get(contractId);
  if (!spec) {
    spec = contract.Client.from({ contractId, rpcUrl: RPC_URL, networkPassphrase: PASSPHRASE }).then(
      (client) => client.spec,
    );
    spec.catch(() => specs.delete(contractId));
    specs.set(contractId, spec);
  }
  return spec;
}

/** The contract at `contractId`; pass a wallet to be able to change anything. */
export function goodFaith(contractId: string, wallet?: Wallet) {
  async function prepare(method: string, args: Record<string, unknown>) {
    const client = new contract.Client(await specOf(contractId), {
      contractId,
      rpcUrl: RPC_URL,
      networkPassphrase: PASSPHRASE,
      publicKey: wallet?.address,
      signTransaction: wallet?.signTransaction,
    });
    return (client as unknown as Record<string, Method>)[method]!(args);
  }

  async function read<T>(method: string, args: Record<string, unknown>): Promise<T> {
    const tx = await prepare(method, args);
    if (tx.simulation && rpc.Api.isSimulationError(tx.simulation)) throw new Error(tx.simulation.error);
    return tx.result as T;
  }

  async function write<T>(method: string, args: Record<string, unknown>): Promise<Sent<T>> {
    if (!wallet) throw new Error('a wallet is needed to change the contract');
    const tx = await prepare(method, args);
    if (tx.simulation && rpc.Api.isSimulationError(tx.simulation)) throw new Error(tx.simulation.error);
    const sent = await tx.signAndSend();
    const hash = sent.sendTransactionResponse?.hash;
    if (!hash || sent.getTransactionResponse?.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`${method} did not succeed${hash ? ` (transaction ${hash})` : ''}`);
    }
    return { hash, result: sent.result as T };
  }

  const reportKey = (maintainer: string, hash: string, reporter: string) => ({
    maintainer,
    hash: fromHex(hash),
    reporter,
  });

  return {
    contractId,

    async inbox(maintainer: string): Promise<Inbox | null> {
      const raw = await read<{ asset: string; price: bigint; window: bigint } | undefined>('get_inbox', {
        maintainer,
      });
      return raw ? { asset: raw.asset, price: raw.price, window: Number(raw.window) } : null;
    },

    async tally(maintainer: string): Promise<Tally> {
      const raw = await read<{ filed: number; returned: number; kept: number; timed_out: number }>('tally', {
        maintainer,
      });
      return { filed: raw.filed, returned: raw.returned, kept: raw.kept, timedOut: raw.timed_out };
    },

    async report(id: string): Promise<Report | null> {
      const raw = await read<RawReport | undefined>('get_report', { id: fromHex(id) });
      return raw ? toReport(raw) : null;
    },

    /** Every report in an inbox, oldest first. */
    async reports(maintainer: string): Promise<Report[]> {
      const all: Report[] = [];
      for (let start = 0; ; start += 20) {
        const page = await read<RawReport[]>('reports', { maintainer, start, limit: 20 });
        all.push(...page.map(toReport));
        if (page.length < 20) return all;
      }
    },

    async reportId(maintainer: string, hash: string, reporter: string): Promise<string> {
      return toHex(await read<Uint8Array>('report_id', reportKey(maintainer, hash, reporter)));
    },

    depositAddress: (maintainer: string, hash: string, reporter: string) =>
      read<string>('deposit_address', reportKey(maintainer, hash, reporter)),

    openInbox: (maintainer: string, asset: string, price: bigint, window?: number) =>
      write('open_inbox', {
        maintainer,
        asset,
        price,
        window: window === undefined ? undefined : BigInt(window),
      }),

    file: (maintainer: string, hash: string, reporter: string) =>
      write('file', reportKey(maintainer, hash, reporter)),

    settle: (maintainer: string, verdicts: { id: string; spam: boolean }[]) =>
      write('settle', {
        maintainer,
        verdicts: verdicts.map(({ id, spam }) => ({ id: fromHex(id), spam })),
      }),

    release: (ids: string[]) => write<number>('release', { ids: ids.map(fromHex) }),

    reclaim: (maintainer: string, hash: string, reporter: string) =>
      write<bigint>('reclaim', reportKey(maintainer, hash, reporter)),
  };
}

export type GoodFaithContract = ReturnType<typeof goodFaith>;
