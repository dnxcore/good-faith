// Check the published evidence against testnet: `npm run verify`. Needs no keys.
import { rpc } from '@stellar/stellar-sdk';
import { server } from '../shared/chain.ts';
import { goodFaith } from '../shared/inbox.ts';
import { DEFAULT_WINDOW_SECONDS, explorer } from '../shared/network.ts';
import { runsOurCode } from './deploy.ts';
import { PUBLISHED, readJson } from './state.ts';

interface Published {
  contract: string;
  inboxes: { settled: string; unanswered: string; fourteenDays: string };
  reports: { honest: string; spam: string; unanswered: string; waiting: { id: string } };
  transactions: { step: string; tx: string }[];
}

const published = readJson<Published>(PUBLISHED);
if (!published) throw new Error('deployments/testnet.json is missing');
let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures += 1;
};

console.log(explorer.contract(published.contract));
check(await runsOurCode(published.contract), 'the deployed code is the wasm in contracts/wasm/');

const contract = goodFaith(published.contract);
const { reports, inboxes } = published;
check((await contract.report(reports.honest))?.status === 'Returned', 'the honest deposit was returned');
check((await contract.report(reports.spam))?.status === 'Kept', 'the spam deposit was kept');
check((await contract.report(reports.unanswered))?.status === 'TimedOut', 'the unanswered deposit went back');
const tally = await contract.tally(inboxes.settled);
check(tally.returned === 1 && tally.kept === 1, 'the public tally says one returned, one kept');
check(
  (await contract.inbox(inboxes.fourteenDays))?.window === DEFAULT_WINDOW_SECONDS,
  'an inbox opened without a window has fourteen days',
);
const waiting = await contract.report(reports.waiting.id);
check(
  !!waiting && waiting.deadline - waiting.filedAt === DEFAULT_WINDOW_SECONDS,
  'its report has a fourteen-day deadline',
);

// Testnet RPC only remembers recent transactions; older ones are on the explorer.
let resolved = 0;
let forgotten = 0;
for (const { step, tx } of published.transactions) {
  const found = await server.getTransaction(tx);
  if (found.status === rpc.Api.GetTransactionStatus.SUCCESS) resolved += 1;
  else if (found.status === rpc.Api.GetTransactionStatus.NOT_FOUND) forgotten += 1;
  else check(false, `${step} failed: ${tx}`);
}
console.log(`ok   ${resolved} transactions confirmed by RPC` + (forgotten ? `, ${forgotten} too old for RPC (see the explorer)` : ''));
process.exitCode = failures ? 1 : 0;
