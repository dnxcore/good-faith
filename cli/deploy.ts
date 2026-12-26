// Putting the contracts and the test dollar on testnet.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  Address,
  Contract,
  Operation,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { assetContractId, sendOperations, server, testDollar } from '../shared/chain.ts';
import { PASSPHRASE } from '../shared/network.ts';
import type { Wallet } from '../shared/wallet.ts';
import { ROOT } from './state.ts';

/** 120 days of ledgers: how long code and contract are paid for at deployment. */
export const TTL_LEDGERS = 120 * 17_280;

export const wasm = (name: 'good_faith_inbox' | 'deposit_slot') =>
  readFileSync(join(ROOT, 'contracts', 'wasm', `${name}.wasm`));
export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest();

/** True when `contractId` is live on testnet and runs the code in this repository. */
export async function runsOurCode(contractId: string): Promise<boolean> {
  try {
    const code = await server.getContractWasmByContractId(contractId);
    return sha256(code).equals(sha256(wasm('good_faith_inbox')));
  } catch {
    return false;
  }
}

/** Create the test dollar's token contract, once per issuer. Returns its contract id. */
export async function ensureTestDollar(issuer: Wallet): Promise<{ asset: string; tx?: string }> {
  const asset = assetContractId(issuer.address);
  const found = await server.getLedgerEntries(new Contract(asset).getFootprint());
  if (found.entries.length > 0) return { asset };
  const { hash } = await sendOperations(
    issuer,
    [Operation.createStellarAssetContract({ asset: testDollar(issuer.address) })],
    { soroban: true },
  );
  return { asset, tx: hash };
}

async function extendTtl(deployer: Wallet, keys: xdr.LedgerKey[]) {
  const builder = new TransactionBuilder(await server.getAccount(deployer.address), {
    fee: '10000',
    networkPassphrase: PASSPHRASE,
  })
    .addOperation(Operation.extendFootprintTtl({ extendTo: TTL_LEDGERS }))
    .setSorobanData(new SorobanDataBuilder().setReadOnly(keys).build())
    .setTimeout(120);
  const prepared = await server.prepareTransaction(builder.build());
  const signed = await deployer.signTransaction(prepared.toXdr(), { networkPassphrase: PASSPHRASE });
  const sent = await server.sendTransaction(TransactionBuilder.fromXdr(signed.signedTxXdr, PASSPHRASE));
  const result = await server.pollTransaction(sent.hash, { attempts: 60 });
  if (result.status !== 'SUCCESS') throw new Error(`could not extend lifetimes (${sent.hash})`);
  return sent.hash;
}

const codeKey = (hash: Buffer) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));

/** Upload both contracts and deploy the inbox contract. Every step's transaction is returned. */
export async function deployContract(deployer: Wallet, log: (line: string) => void) {
  const steps: { step: string; tx: string }[] = [];
  const run = async (step: string, operation: xdr.Operation) => {
    const sent = await sendOperations(deployer, [operation], { soroban: true, fee: '10000' });
    steps.push({ step, tx: sent.hash });
    log(`  ${step}: ${sent.hash}`);
    return sent;
  };
  const slot = wasm('deposit_slot');
  const inbox = wasm('good_faith_inbox');
  await run('upload deposit-slot code', Operation.uploadContractWasm({ wasm: slot }));
  await run('upload inbox code', Operation.uploadContractWasm({ wasm: inbox }));
  const deployed = await run(
    'deploy inbox contract',
    Operation.createCustomContract({
      address: Address.fromString(deployer.address),
      wasmHash: sha256(inbox),
      salt: randomBytes(32),
      constructorArgs: [xdr.ScVal.scvBytes(sha256(slot))],
    }),
  );
  const contract = Address.fromScVal(deployed.returnValue!).toString();
  if (!StrKey.isValidContract(contract)) throw new Error('deployment returned no contract');
  const tx = await extendTtl(deployer, [
    codeKey(sha256(slot)),
    codeKey(sha256(inbox)),
    new Contract(contract).getFootprint(),
  ]);
  steps.push({ step: 'keep code and contract alive for 120 days', tx });
  return { contract, steps };
}
