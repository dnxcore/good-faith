// A reporter that is a program: what an agent does to file a bug report.
import { wrapFetchWithPayment } from '@x402/fetch';
import { decodePaymentRequiredHeader } from '@x402/core/http';
import { accountExists, addTrustline, friendbot, tokenBalance } from '../shared/chain.ts';
import { goodFaith } from '../shared/inbox.ts';
import { reporterClient } from '../shared/pay.ts';
import { randomNonce, type ReportText } from '../shared/report.ts';
import type { Wallet } from '../shared/wallet.ts';

export interface FiledResponse {
  status: 'filed' | 'paid';
  id: string;
  deadline?: number;
  paymentTx?: string;
  filingTx?: string;
  message?: string;
}

async function json<T>(response: Response): Promise<T> {
  const body = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? `the server answered ${response.status}`);
  return body;
}

/** Get `wallet` enough test money for one deposit: an account, a trustline and test dollars. */
export async function fund(wallet: Wallet, origin: string, issuer: string, asset: string, price: bigint) {
  if (!(await accountExists(wallet.address))) await friendbot(wallet.address);
  if ((await tokenBalance(asset, wallet.address)) === null) await addTrustline(wallet, issuer);
  if ((await tokenBalance(asset, wallet.address))! < price) {
    await json(
      await fetch(`${origin}/api/faucet`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address: wallet.address }),
      }),
    );
  }
}

/**
 * File a report at `reportUrl` (…/r/G…), paying the deposit over x402.
 *
 * @param contractId The Good Faith contract the reporter trusts. It comes from the reporter's own
 *   copy of the deployment, never from the server being paid.
 */
export async function fileReport({
  reportUrl,
  title,
  body,
  wallet,
  contractId,
  nonce = randomNonce(),
  log = () => undefined,
}: {
  reportUrl: string;
  title: string;
  body: string;
  wallet: Wallet;
  contractId: string;
  nonce?: string;
  log?: (line: string) => void;
}): Promise<FiledResponse & { nonce: string }> {
  const url = new URL(reportUrl);
  const maintainer = url.pathname.split('/').filter(Boolean).at(-1)!;
  const report: ReportText = { inbox: maintainer, reporter: wallet.address, title, body, nonce };
  const request = {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title, body, reporter: wallet.address, nonce }),
  };

  const config = await json<{ contract: string; issuer: string }>(await fetch(`${url.origin}/api/config`));
  if (config.contract !== contractId) {
    throw new Error(`that server uses contract ${config.contract}, not the one you trust (${contractId})`);
  }

  // Ask without paying: the answer is 402 with the price and the maintainer's record.
  const asked = await fetch(reportUrl, request);
  if (asked.status !== 402) return { ...(await json<FiledResponse>(asked)), nonce };
  const terms = (await asked.json()) as {
    price: string;
    rule: string;
    maintainerRecord: { filed: number; returned: number; kept: number; timedOut: number };
  };
  const quoted = decodePaymentRequiredHeader(asked.headers.get('payment-required')!).accepts[0]!;
  const record = terms.maintainerRecord;
  log(`402 Payment Required: ${terms.price} deposit. ${terms.rule}`);
  log(
    `This maintainer so far: ${record.filed} filed, ${record.returned} returned, ${record.kept} kept, ${record.timedOut} never answered.`,
  );

  const inbox = await goodFaith(contractId).inbox(maintainer);
  if (!inbox) throw new Error('there is no inbox at this address');
  await fund(wallet, url.origin, config.issuer, inbox.asset, BigInt(quoted.amount));

  // A standard x402 client. It refuses to sign unless the quote matches the chain.
  const client = await reporterClient(goodFaith(contractId), report, wallet);
  const response = await wrapFetchWithPayment(fetch, client)(reportUrl, request);
  return { ...(await json<FiledResponse>(response)), nonce };
}
