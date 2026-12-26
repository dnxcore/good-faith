// Getting a browser account ready to pay a deposit or to receive one.
import { accountExists, addTrustline, friendbot, tokenBalance } from '../../shared/chain.ts';
import type { Wallet } from '../../shared/wallet.ts';
import { post, type PublicConfig } from './api.ts';

/** An account on testnet that can hold `asset`. Each step is skipped if already done. */
export async function ensureAccount(
  wallet: Wallet,
  config: PublicConfig,
  asset: string,
  progress: (step: string) => void,
) {
  if (!(await accountExists(wallet.address))) {
    progress('Funding the account with testnet XLM (Friendbot)…');
    await friendbot(wallet.address);
  }
  if ((await tokenBalance(asset, wallet.address)) === null) {
    progress('Letting the account hold the test dollar (trustline)…');
    await addTrustline(wallet, config.issuer);
  }
}

/** ensureAccount, then top up with test dollars. */
export async function getTestMoney(
  wallet: Wallet,
  config: PublicConfig,
  asset: string,
  progress: (step: string) => void,
) {
  await ensureAccount(wallet, config, asset, progress);
  progress('Sending test dollars…');
  await post('/api/faucet', { address: wallet.address });
}
