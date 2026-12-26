// Wire the parts to testnet: one ledger, one facilitator, one journal and one queue between them.
import { randomBytes } from 'node:crypto';
import { localKey, readJson, statePath, writeJson, type LocalDeployment } from '../cli/state.ts';
import { keypairWallet } from '../shared/wallet.ts';
import { createApp } from './app.ts';
import { createFacilitator } from './facilitator.ts';
import { createKeeper } from './keeper.ts';
import { testnetLedger } from './ledger.ts';
import { createQueue } from './queue.ts';
import { createStore } from './store.ts';

const KEEPER_EVERY_MS = 10_000;

/** The same nonce for the same report across restarts. */
function nonceSecret() {
  const path = statePath('server.json');
  const saved = readJson<{ nonceSecret: string }>(path);
  if (saved) return saved.nonceSecret;
  const secret = randomBytes(32).toString('hex');
  writeJson(path, { nonceSecret: secret });
  return secret;
}

export function assemble(deployment: LocalDeployment, log: (line: string) => void) {
  const sponsor = localKey('sponsor');
  const now = () => Math.floor(Date.now() / 1000);
  const ledger = testnetLedger({
    contractId: deployment.contract,
    asset: deployment.asset,
    sponsor: keypairWallet(sponsor.secret()),
    issuer: keypairWallet(localKey('issuer').secret()),
  });
  // One journal per contract, so a new deployment does not inherit the old one's reports.
  const store = createStore(statePath('data', `${deployment.contract}.json`));
  const exclusively = createQueue();
  const app = createApp({
    ledger,
    facilitator: createFacilitator(sponsor.secret()),
    store,
    exclusively,
    nonceSecret: nonceSecret(),
    now,
    log,
    config: deployment,
  });
  const tick = createKeeper({ ledger, store, exclusively, now, log });

  function startKeeper() {
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      tick()
        .catch((error: Error) => log(`keeper: ${error.message}`))
        .finally(() => (busy = false));
    }, KEEPER_EVERY_MS);
    return () => clearInterval(timer);
  }

  return { app, startKeeper };
}
