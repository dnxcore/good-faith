// A maintainer proves who they are by signing a short message, never a transaction.
// The format is SEP-53, which is what the Varial (formerly Freighter) wallet's signMessage produces.
import { Keypair } from '@stellar/stellar-sdk';
import { fromBase64, toBase64 } from './bytes.ts';

const PREFIX = 'Stellar Signed Message:\n';

export const signinMessage = (address: string, challenge: string) =>
  `Sign in to the Good Faith inbox of ${address}\nchallenge ${challenge}`;

export async function messageDigest(message: string): Promise<Uint8Array> {
  const bytes = new TextEncoder().encode(PREFIX + message);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

export async function signMessage(keypair: Keypair, message: string): Promise<string> {
  return toBase64(keypair.sign((await messageDigest(message))));
}

export async function verifyMessage(address: string, message: string, signature: string) {
  try {
    return Keypair.fromPublicKey(address).verify(
      (await messageDigest(message)),
      fromBase64(signature),
    );
  } catch {
    return false;
  }
}
