// Stellar testnet only. There is no mainnet switch.
import { Networks } from '@stellar/stellar-sdk';

export const NETWORK = 'stellar:testnet';
export const PASSPHRASE: string = Networks.TESTNET;
export const RPC_URL = 'https://soroban-testnet.stellar.org';
export const FRIENDBOT_URL = 'https://friendbot.stellar.org';

/** The demo's own test dollar. It is a mock: it is worth nothing and anyone can get some. */
export const ASSET_CODE = 'GFUSD';
export const DECIMALS = 7;
export const UNIT = 10n ** BigInt(DECIMALS);
export const DEFAULT_PRICE = UNIT;

/** The contract's rule: fourteen days, unless an inbox asks for less. */
export const DEFAULT_WINDOW_SECONDS = 14 * 24 * 60 * 60;

export const explorer = {
  tx: (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`,
  contract: (id: string) => `https://stellar.expert/explorer/testnet/contract/${id}`,
  account: (id: string) => `https://stellar.expert/explorer/testnet/account/${id}`,
};
