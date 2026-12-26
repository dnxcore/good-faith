// Local state: throwaway testnet keys and what this machine set up. Everything here is in
// .testnet/, which git ignores. No key is ever written anywhere else.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const STATE_DIR = process.env.GOOD_FAITH_STATE ?? join(ROOT, '.testnet');
export const statePath = (...parts: string[]) => join(STATE_DIR, ...parts);
export const PUBLISHED = join(ROOT, 'deployments', 'testnet.json');

export function readJson<T>(path: string): T | undefined {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : undefined;
}

export function writeJson(path: string, value: unknown, mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode });
}

/** The secret key stored under `name`, made on first use. */
export function localKey(name: string): Keypair {
  const path = statePath('keys.json');
  const keys = readJson<Record<string, string>>(path) ?? {};
  if (!keys[name]) {
    keys[name] = Keypair.random().secret();
    writeJson(path, keys);
  }
  return Keypair.fromSecret(keys[name]);
}

/** What the server needs to run. */
export interface LocalDeployment {
  contract: string;
  asset: string;
  issuer: string;
  demoInbox: string;
}
