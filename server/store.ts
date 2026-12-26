// The report texts, which never go on chain, and how far each one has got. A text is written here
// before its payment is submitted, so a crash between paying and filing loses nothing.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type Stage =
  /** The payment is about to be submitted. */
  | 'paying'
  /** The deposit is at the report's address, not yet in escrow. */
  | 'paid'
  /** In escrow: the maintainer's clock is running. */
  | 'filed'
  /** Settled, or sent back after the deadline. */
  | 'closed';

export interface StoredReport {
  id: string;
  maintainer: string;
  reporter: string;
  hash: string;
  title: string;
  body: string;
  nonce: string;
  receivedAt: number;
  stage: Stage;
  deadline?: number;
  paymentTx?: string;
  filingTx?: string;
  releaseTx?: string;
}

export interface Store {
  get(id: string): StoredReport | undefined;
  all(): StoredReport[];
  put(report: StoredReport): void;
  remove(id: string): void;
}

export function createStore(file?: string): Store {
  const reports = new Map<string, StoredReport>();
  if (file) {
    try {
      for (const report of JSON.parse(readFileSync(file, 'utf8')) as StoredReport[]) {
        reports.set(report.id, report);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  const save = () => {
    if (!file) return;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify([...reports.values()], null, 2), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  };
  return {
    get: (id) => reports.get(id),
    all: () => [...reports.values()],
    put(report) {
      reports.set(report.id, { ...report });
      save();
    },
    remove(id) {
      reports.delete(id);
      save();
    },
  };
}
