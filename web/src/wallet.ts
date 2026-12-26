// Who signs in this browser: a testnet key kept in local storage, or Varial (formerly Freighter).
import varial from '@stellar/varial-sdk';
import { Keypair } from '@stellar/stellar-sdk';
import { toBase64 } from '../../shared/bytes.ts';
import { PASSPHRASE } from '../../shared/network.ts';
import { keypairWallet, type Wallet } from '../../shared/wallet.ts';

export type Role = 'reporter' | 'maintainer';

const slot = (role: Role) => `good-faith.${role}.testnet-secret`;

/** The test key of this browser for `role`, if there is one. Testnet only: worth nothing. */
export function browserWallet(role: Role): Wallet | null {
  const secret = localStorage.getItem(slot(role));
  return secret ? keypairWallet(secret) : null;
}

export function createBrowserWallet(role: Role): Wallet {
  localStorage.setItem(slot(role), Keypair.random().secret());
  return browserWallet(role)!;
}

/** Keep a secret key the user pasted or followed a demo link with. Throws if it is not one. */
export function importWallet(role: Role, secret: string): Wallet {
  const wallet = keypairWallet(secret.trim());
  localStorage.setItem(slot(role), secret.trim());
  return wallet;
}

export const forgetWallet = (role: Role) => localStorage.removeItem(slot(role));

function unwrap<T extends { error?: { message?: string } }>(result: T): T {
  if (result.error) throw new Error(result.error.message ?? 'Varial refused');
  return result;
}

export async function varialWallet(): Promise<Wallet> {
  if (!unwrap(await varial.isConnected()).isConnected) {
    throw new Error('Varial (formerly Freighter) is not installed in this browser');
  }
  const { address } = unwrap(await varial.requestAccess());
  if (unwrap(await varial.getNetworkDetails()).networkPassphrase !== PASSPHRASE) {
    throw new Error('switch Varial to Testnet first');
  }
  const options = { networkPassphrase: PASSPHRASE, address };
  return {
    address,
    signTransaction: (xdr) => varial.signTransaction(xdr, options),
    async signAuthEntry(entry) {
      const signed = unwrap(await varial.signAuthEntry(entry, options));
      if (!signed.signedAuthEntry) throw new Error('Varial did not sign the payment');
      return { signedAuthEntry: signed.signedAuthEntry, signerAddress: signed.signerAddress };
    },
    async signMessage(message) {
      const { signedMessage } = unwrap(await varial.signMessage(message, options));
      if (!signedMessage) throw new Error('Varial did not sign the message');
      return typeof signedMessage === 'string' ? signedMessage : toBase64(new Uint8Array(signedMessage));
    },
  };
}
