// The reporter's command line: what an agent runs.
//
//   npm run report -- send <report address> --title "…" --body "…"
//   npm run report -- status <report id>
//   npm run report -- send-back <report id>                      an overdue deposit, by anyone
//   npm run report -- reclaim <report address> --title --body --nonce   a paid but unfiled one
import { parseArgs } from 'node:util';
import { explain, goodFaith } from '../shared/inbox.ts';
import { explorer } from '../shared/network.ts';
import { reportHash } from '../shared/report.ts';
import { keypairWallet } from '../shared/wallet.ts';
import { fileReport } from './reporter.ts';
import { PUBLISHED, localKey, readJson, statePath, type LocalDeployment } from './state.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    title: { type: 'string' },
    body: { type: 'string' },
    nonce: { type: 'string' },
    key: { type: 'string', default: 'agent' },
    contract: { type: 'string' },
  },
});

const usage = 'usage: npm run report -- send|status|send-back|reclaim <address or id> [--title --body]';

async function main() {
  const [command, target] = positionals;
  if (!command || !target) throw new Error(usage);
  const contractId =
    values.contract ??
    readJson<LocalDeployment>(statePath('deployment.json'))?.contract ??
    readJson<{ contract: string }>(PUBLISHED)?.contract;
  if (!contractId) throw new Error('no contract known: pass --contract C…');
  const wallet = keypairWallet(localKey(values.key).secret());

  if (command === 'status') {
    const report = await goodFaith(contractId).report(target);
    console.log(report ?? 'no such report on chain');
  } else if (command === 'send-back') {
    const { hash } = await goodFaith(contractId, wallet).release([target]);
    console.log(`Sent back: ${explorer.tx(hash)}`);
  } else if (command === 'send' || command === 'reclaim') {
    const { title, body } = values;
    if (!title || !body) throw new Error('--title and --body are needed');
    if (command === 'send') {
      console.log(`Reporter account ${wallet.address}`);
      const filed = await fileReport({
        reportUrl: target,
        title,
        body,
        wallet,
        contractId,
        nonce: values.nonce,
        log: console.log,
      });
      console.log(filed.message ?? 'Filed.');
      console.log(`Report id ${filed.id}\nNonce     ${filed.nonce}`);
      if (filed.paymentTx) console.log(`Payment   ${explorer.tx(filed.paymentTx)}`);
      if (filed.filingTx) console.log(`Filing    ${explorer.tx(filed.filingTx)}`);
    } else {
      if (!values.nonce) throw new Error('--nonce is needed: it was printed when you sent the report');
      const maintainer = new URL(target).pathname.split('/').filter(Boolean).at(-1)!;
      const hash = await reportHash({
        inbox: maintainer,
        reporter: wallet.address,
        title,
        body,
        nonce: values.nonce,
      });
      const sent = await goodFaith(contractId, wallet).reclaim(maintainer, hash, wallet.address);
      console.log(`Taken back: ${explorer.tx(sent.hash)}`);
    }
  } else {
    throw new Error(usage);
  }
}

await main().catch((error: unknown) => {
  console.error(explain(error));
  process.exitCode = 1;
});
