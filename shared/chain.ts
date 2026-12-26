// The few things the app does on Stellar outside its own contract.
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { ASSET_CODE, FRIENDBOT_URL, PASSPHRASE, RPC_URL } from './network.ts';
import type { Wallet } from './wallet.ts';

export const server = new rpc.Server(RPC_URL);

export interface Submitted {
  hash: string;
  returnValue?: xdr.ScVal;
}

/** Build, sign, send and wait. Throws unless the transaction succeeded. */
export async function sendOperations(
  wallet: Wallet,
  operations: xdr.Operation[],
  { soroban = false, fee = BASE_FEE }: { soroban?: boolean; fee?: string } = {},
): Promise<Submitted> {
  const builder = new TransactionBuilder(await server.getAccount(wallet.address), {
    fee,
    networkPassphrase: PASSPHRASE,
  });
  for (const operation of operations) builder.addOperation(operation);
  let tx = builder.setTimeout(120).build();
  if (soroban) tx = await server.prepareTransaction(tx);
  const signed = await wallet.signTransaction(tx.toXdr(), { networkPassphrase: PASSPHRASE });
  if (signed.error) throw new Error(signed.error.message);
  const sent = await server.sendTransaction(TransactionBuilder.fromXdr(signed.signedTxXdr, PASSPHRASE));
  if (sent.status !== 'PENDING') {
    throw new Error(`transaction was not accepted (${sent.status})`);
  }
  const result = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`transaction ${sent.hash} ${result.status.toLowerCase()}`);
  }
  return { hash: sent.hash, returnValue: result.returnValue };
}

export const testDollar = (issuer: string) => new Asset(ASSET_CODE, issuer);
export const assetContractId = (issuer: string) => testDollar(issuer).contractId(PASSPHRASE);

export async function accountExists(address: string): Promise<boolean> {
  try {
    await server.getAccount(address);
    return true;
  } catch (error) {
    if (error instanceof Error && /not found/i.test(error.message)) return false;
    throw error;
  }
}

/** Testnet XLM from Friendbot, for a new account. */
export async function friendbot(address: string): Promise<void> {
  if (await accountExists(address)) return;
  const response = await fetch(`${FRIENDBOT_URL}?addr=${encodeURIComponent(address)}`);
  if (!response.ok && !(await accountExists(address))) {
    throw new Error(`Friendbot could not fund ${address} (${response.status}); try again in a minute`);
  }
}

/**
 * The network's clock, in seconds: the close time of the latest ledger. This is the time a contract
 * sees, and it trails a computer's clock by a few seconds. A deadline it has passed has passed.
 */
export async function ledgerTime(): Promise<number> {
  return Number((await server.getLatestLedger()).closeTime);
}

/** A token balance, or null when the account cannot hold the token yet (no trustline). */
export async function tokenBalance(asset: string, holder: string): Promise<bigint | null> {
  // A simulation is never submitted, so any well-formed source account will do.
  const source = new Account(Keypair.random().publicKey(), '0');
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(asset).call('balance', new Address(holder).toScVal()))
    .setTimeout(30)
    .build();
  const simulation = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(simulation)) {
    // The asset contract's own errors: #6 account missing, #13 trustline missing.
    if (/Error\(Contract, #(6|13)\)/.test(simulation.error)) return null;
    throw new Error(simulation.error);
  }
  return BigInt(scValToNative(simulation.result!.retval));
}

/** Let `wallet` hold the test dollar. A classic Stellar account has to say so first. */
export const addTrustline = (wallet: Wallet, issuer: string) =>
  sendOperations(wallet, [Operation.changeTrust({ asset: testDollar(issuer) })]);
