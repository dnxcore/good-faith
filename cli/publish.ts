// The maintainer of this repository runs this once to leave evidence on testnet that anyone can
// check: the deployment, a full round through the report address, and an inbox on the real rule.
//
//   npm run publish-evidence        deploy (or reuse), run the round, write deployments/testnet.json
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { assemble } from '../server/assemble.ts';
import { addTrustline, friendbot } from '../shared/chain.ts';
import { goodFaith } from '../shared/inbox.ts';
import { DEFAULT_PRICE, NETWORK, explorer } from '../shared/network.ts';
import { keypairWallet, type Wallet } from '../shared/wallet.ts';
import { Keypair } from '@stellar/stellar-sdk';
import { deployContract, sha256, wasm } from './deploy.ts';
import { fileReport } from './reporter.ts';
import { SEED_REPORTS } from './seed.ts';
import { setup } from './setup.ts';
import { PUBLISHED, localKey, statePath, writeJson } from './state.ts';

const log = console.log;
const steps: { step: string; tx: string }[] = [];
const note = (step: string, tx: string | undefined) => {
  if (!tx) throw new Error(`no transaction for: ${step}`);
  steps.push({ step, tx });
  log(`  ${step}\n    ${explorer.tx(tx)}`);
};

const sponsor = keypairWallet(localKey('sponsor').secret());
await friendbot(sponsor.address);
log('Deploying a fresh contract:');
const deployed = await deployContract(sponsor, log);
for (const { step, tx } of deployed.steps) steps.push({ step, tx });
writeJson(statePath('deployment.json'), { contract: deployed.contract });
const deployment = await setup(log);
if (deployment.contract !== deployed.contract) throw new Error('setup did not pick up the new contract');

const { app, startKeeper } = assemble(deployment, (line) => log(`    ${line}`));
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const stopKeeper = startKeeper();
const contract = goodFaith(deployment.contract);

/** A brand-new maintainer with their own inbox, so the evidence does not depend on the demo's. */
async function newInbox(window?: number): Promise<Wallet> {
  const wallet = keypairWallet(Keypair.random().secret());
  await friendbot(wallet.address);
  await addTrustline(wallet, deployment.issuer);
  const opened = await goodFaith(deployment.contract, wallet).openInbox(
    wallet.address,
    deployment.asset,
    DEFAULT_PRICE,
    window,
  );
  note(`open an inbox (${window ? `${window} s demo clock` : 'default: 14 days'})`, opened.hash);
  return wallet;
}

async function file(inbox: Wallet, report: { title: string; body: string }, label: string) {
  const filed = await fileReport({
    reportUrl: `${origin}/r/${inbox.address}`,
    ...report,
    wallet: keypairWallet(Keypair.random().secret()),
    contractId: deployment.contract,
    nonce: randomBytes(16).toString('hex'),
  });
  note(`${label}: x402 payment of $1 to the report's deposit address`, filed.paymentTx);
  note(`${label}: filed into escrow`, filed.filingTx);
  return filed.id;
}

try {
  log('A settled round: two reports, one transaction.');
  const lena = await newInbox(10 * 60);
  const honest = await file(lena, SEED_REPORTS[0], 'honest report');
  const spam = await file(lena, SEED_REPORTS[1], 'spam report');
  const settled = await goodFaith(deployment.contract, lena).settle(lena.address, [
    { id: honest, spam: false },
    { id: spam, spam: true },
  ]);
  note('settle both: $1 back to the reporter, $1 to the maintainer', settled.hash);

  log('A silent maintainer (60-second demo clock).');
  const silent = await newInbox(60);
  const ignored = await file(silent, SEED_REPORTS[0], 'ignored report');
  const report = (await contract.report(ignored))!;
  log('    waiting for the deadline…');
  await new Promise((resolve) => setTimeout(resolve, (report.deadline + 8) * 1000 - Date.now()));
  let releaseTx: string | undefined;
  for (let attempt = 0; attempt < 12 && !releaseTx; attempt += 1) {
    // The keeper in this process submits the release; wait for it rather than racing it.
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const state = (await (await fetch(`${origin}/api/reports/${ignored}`)).json()) as { releaseTx?: string };
    releaseTx = state.releaseTx;
  }
  note('the keeper sends the unanswered deposit back', releaseTx);

  log('An inbox on the real rule, with one report waiting fourteen days.');
  const patient = await newInbox();
  const waiting = await file(patient, SEED_REPORTS[0], 'waiting report');
  const held = (await contract.report(waiting))!;

  writeJson(
    PUBLISHED,
    {
      network: NETWORK,
      contract: deployment.contract,
      testDollar: deployment.asset,
      contractWasmSha256: sha256(wasm('good_faith_inbox')).toString('hex'),
      depositSlotWasmSha256: sha256(wasm('deposit_slot')).toString('hex'),
      deployedAt: new Date().toISOString(),
      inboxes: {
        settled: lena.address,
        unanswered: silent.address,
        fourteenDays: patient.address,
      },
      reports: {
        honest,
        spam,
        unanswered: ignored,
        waiting: { id: waiting, deadline: new Date(held.deadline * 1000).toISOString() },
      },
      transactions: steps,
    },
    0o644,
  );
  log(`Wrote deployments/testnet.json: ${explorer.contract(deployment.contract)}`);
} finally {
  stopKeeper();
  server.close();
}
