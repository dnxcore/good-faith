// The reporter's side of x402. Before signing, the quote is checked against the chain, so the
// server that quotes the price cannot redirect the money or raise it.
import { x402Client } from '@x402/core/client';
import { ExactStellarScheme } from '@x402/stellar/exact/client';
import type { PaymentRequired, PaymentRequirements } from '@x402/core/types';
import type { GoodFaithContract } from './inbox.ts';
import { NETWORK } from './network.ts';
import { reportHash, type ReportText } from './report.ts';
import type { Wallet } from './wallet.ts';

/** Why this quote must not be paid, or null when it matches the inbox on chain. */
export async function quoteProblem(
  contract: GoodFaithContract,
  report: ReportText,
  quoted: PaymentRequirements,
): Promise<string | null> {
  const inbox = await contract.inbox(report.inbox);
  if (!inbox) return 'there is no inbox at this address';
  if (quoted.network !== NETWORK) return `the quote is for ${quoted.network}, not testnet`;
  if (quoted.asset !== inbox.asset) return 'the quote asks for a different token than the inbox takes';
  if (BigInt(quoted.amount) !== inbox.price) return 'the quoted price is not the inbox price';
  const expected = await contract.depositAddress(report.inbox, await reportHash(report), report.reporter);
  if (quoted.payTo !== expected) return 'the quote pays an address that is not this report’s deposit address';
  return null;
}

/** An x402 client that will pay exactly this inbox's price, in its token, to the checked address. */
export async function reporterClient(contract: GoodFaithContract, report: ReportText, wallet: Wallet) {
  const inbox = await contract.inbox(report.inbox);
  if (!inbox) throw new Error('there is no inbox at this address');
  const client = new x402Client()
    .setSpendControls({
      allowedAssets: [{ network: NETWORK, asset: inbox.asset, maxAmountPerPayment: String(inbox.price) }],
    })
    .register(NETWORK, new ExactStellarScheme(wallet));
  client.onBeforePaymentCreation(async ({ selectedRequirements }) => {
    const problem = await quoteProblem(contract, report, selectedRequirements);
    return problem ? { abort: true, reason: problem } : undefined;
  });
  return client;
}

export type { PaymentRequired };
