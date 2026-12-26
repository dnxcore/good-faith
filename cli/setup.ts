// From a fresh clone to a working testnet setup: keys, a test dollar, the contract (the published
// one when it is still there) and a demo maintainer's inbox. Safe to run again.
import { accountExists, addTrustline, friendbot, tokenBalance } from '../shared/chain.ts';
import { goodFaith } from '../shared/inbox.ts';
import { DEFAULT_PRICE } from '../shared/network.ts';
import { keypairWallet } from '../shared/wallet.ts';
import { deployContract, ensureTestDollar, runsOurCode } from './deploy.ts';
import { PUBLISHED, localKey, readJson, statePath, writeJson, type LocalDeployment } from './state.ts';

/** The demo inbox's clock. The real rule is fourteen days; the page labels this as a demo clock. */
export const DEMO_WINDOW_SECONDS = 10 * 60;

export async function setup(log: (line: string) => void = console.log): Promise<LocalDeployment> {
  const sponsor = keypairWallet(localKey('sponsor').secret());
  const issuer = keypairWallet(localKey('issuer').secret());
  const maintainer = keypairWallet(localKey('maintainer').secret());

  log('Setting up on Stellar testnet (throwaway keys, funded by Friendbot)…');
  for (const wallet of [sponsor, issuer, maintainer]) await friendbot(wallet.address);

  const { asset } = await ensureTestDollar(issuer);

  const previous = readJson<LocalDeployment>(statePath('deployment.json'));
  const published = readJson<{ contract: string }>(PUBLISHED);
  let contractId: string | undefined;
  for (const candidate of [previous?.contract, published?.contract]) {
    if (candidate && (await runsOurCode(candidate))) {
      contractId = candidate;
      break;
    }
  }
  if (!contractId) {
    log('No live copy of this contract found, deploying one:');
    contractId = (await deployContract(sponsor, log)).contract;
    // Remember it at once, so that a failure further down does not deploy a second copy.
    writeJson(statePath('deployment.json'), { contract: contractId });
  }

  if (!(await accountExists(maintainer.address))) throw new Error('the demo maintainer was not funded');
  if ((await tokenBalance(asset, maintainer.address)) === null) await addTrustline(maintainer, issuer.address);
  const contract = goodFaith(contractId, maintainer);
  if (!(await contract.inbox(maintainer.address))) {
    await contract.openInbox(maintainer.address, asset, DEFAULT_PRICE, DEMO_WINDOW_SECONDS);
  }

  const deployment = { contract: contractId, asset, issuer: issuer.address, demoInbox: maintainer.address };
  writeJson(statePath('deployment.json'), deployment);
  return deployment;
}
