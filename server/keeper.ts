// Nothing on Stellar runs by itself. This loop is what submits the two transactions nobody else
// may get round to: filing a deposit that was paid, and sending overdue deposits back. Both can
// also be submitted by anyone else, so nobody depends on this server for their money.
import { explain } from '../shared/inbox.ts';
import type { Ledger } from './ledger.ts';
import type { Exclusively } from './queue.ts';
import type { Store, StoredReport } from './store.ts';

/** Ledger time trails the clock by a few seconds; releasing a moment late avoids a refused call. */
const DEADLINE_MARGIN_SECONDS = 6;
/** A payment that never reached the ledger is dropped after this long. */
const ABANDON_AFTER_SECONDS = 10 * 60;

export function createKeeper({
  ledger,
  store,
  exclusively,
  now,
  log,
}: {
  ledger: Ledger;
  store: Store;
  exclusively: Exclusively;
  /** Seconds since 1970. */
  now: () => number;
  log: (line: string) => void;
}) {
  async function finishFiling(entry: StoredReport) {
    let report = await ledger.report(entry.id);
    let filingTx = entry.filingTx;
    if (!report) {
      const inbox = await ledger.inbox(entry.maintainer);
      if (!inbox) return;
      const address = await ledger.depositAddress(entry.maintainer, entry.hash, entry.reporter);
      if ((await ledger.balance(inbox.asset, address)) < inbox.price) {
        // Never paid, or taken back by the reporter.
        if (now() - entry.receivedAt > ABANDON_AFTER_SECONDS) store.remove(entry.id);
        return;
      }
      filingTx = (await ledger.file(entry.maintainer, entry.hash, entry.reporter)).hash;
      report = await ledger.report(entry.id);
      if (!report) return;
      log(`keeper: filed a paid report ${entry.id.slice(0, 8)}`);
    }
    store.put({ ...entry, stage: 'filed', deadline: report.deadline, filingTx });
  }

  async function releaseOverdue(entries: StoredReport[]) {
    const due: StoredReport[] = [];
    for (const entry of entries) {
      const report = await ledger.report(entry.id);
      if (report?.status === 'Held') due.push(entry);
      else if (report) store.put({ ...entry, stage: 'closed' });
    }
    if (due.length === 0) return;
    const submit = async (batch: StoredReport[]) => {
      const { hash } = await ledger.release(batch.map((entry) => entry.id));
      for (const entry of batch) {
        // A deposit its reporter cannot receive stays held and is tried again later.
        if ((await ledger.report(entry.id))?.status === 'TimedOut') {
          store.put({ ...entry, stage: 'closed', releaseTx: hash });
        }
      }
      log(`keeper: sent back ${batch.length} overdue deposit(s), transaction ${hash}`);
    };
    for (let start = 0; start < due.length; start += 20) {
      const batch = due.slice(start, start + 20);
      try {
        await submit(batch);
      } catch (error) {
        log(`keeper: release failed, retrying one by one: ${explain(error)}`);
        for (const entry of batch) await submit([entry]).catch((e) => log(`keeper: ${explain(e)}`));
      }
    }
  }

  return async function tick() {
    await exclusively(async () => {
      for (const entry of store.all().filter((e) => e.stage === 'paying' || e.stage === 'paid')) {
        await finishFiling(entry).catch((error) => log(`keeper: ${explain(error)}`));
      }
      const overdue = store
        .all()
        .filter((e) => e.stage === 'filed' && e.deadline! + DEADLINE_MARGIN_SECONDS <= now());
      await releaseOverdue(overdue).catch((error) => log(`keeper: ${explain(error)}`));
    });
  };
}
