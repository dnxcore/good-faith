// A maintainer reads their report texts after signing a one-time challenge with their account key.
import { randomBytes } from 'node:crypto';
import { StrKey } from '@stellar/stellar-sdk';
import { signinMessage, verifyMessage } from '../shared/signin.ts';

const CHALLENGE_SECONDS = 5 * 60;
const SESSION_SECONDS = 60 * 60;

export function createAuth(now: () => number) {
  const challenges = new Map<string, { address: string; expires: number }>();
  const sessions = new Map<string, { address: string; expires: number }>();
  const sweep = () => {
    for (const map of [challenges, sessions]) {
      for (const [key, value] of map) if (value.expires <= now()) map.delete(key);
    }
  };
  return {
    challenge(address: string): string | null {
      if (!StrKey.isValidEd25519PublicKey(address)) return null;
      sweep();
      const message = signinMessage(address, randomBytes(16).toString('hex'));
      challenges.set(message, { address, expires: now() + CHALLENGE_SECONDS });
      return message;
    },
    async signIn(message: string, signature: string): Promise<{ token: string; address: string } | null> {
      sweep();
      const challenge = challenges.get(message);
      if (!challenge) return null;
      if (!(await verifyMessage(challenge.address, message, signature))) return null;
      challenges.delete(message);
      const token = randomBytes(32).toString('hex');
      sessions.set(token, { address: challenge.address, expires: now() + SESSION_SECONDS });
      return { token, address: challenge.address };
    },
    /** The account behind a session token, if it is still valid. */
    account(token: string): string | null {
      sweep();
      return sessions.get(token)?.address ?? null;
    },
  };
}
