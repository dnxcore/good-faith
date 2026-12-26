import { Keypair, contract } from '@stellar/stellar-sdk';
import { PASSPHRASE } from './network.ts';
import { signMessage } from './signin.ts';

/** Anything that can sign for one account: a test key held locally, or the Varial wallet. */
export interface Wallet {
  address: string;
  signTransaction: contract.SignTransaction;
  signAuthEntry: contract.SignAuthEntry;
  signMessage(message: string): Promise<string>;
}

export function keypairWallet(secret: string): Wallet {
  const keypair = Keypair.fromSecret(secret);
  const { signTransaction, signAuthEntry } = contract.basicNodeSigner(keypair, PASSPHRASE);
  return {
    address: keypair.publicKey(),
    signTransaction,
    signAuthEntry,
    signMessage: (message) => signMessage(keypair, message),
  };
}
