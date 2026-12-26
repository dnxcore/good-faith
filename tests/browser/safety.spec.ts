// The two things a reporter can do without anybody's help, checked against testnet: here the
// server never saw the payments, so nothing but the contract stands between the reporter and
// their money.
import { readFileSync } from 'node:fs';
import { Address, Keypair, Operation, nativeToScVal } from '@stellar/stellar-sdk';
import { expect, test } from '@playwright/test';
import { fund } from '../../cli/reporter.ts';
import { addTrustline, friendbot, sendOperations } from '../../shared/chain.ts';
import { goodFaith } from '../../shared/inbox.ts';
import { DEFAULT_PRICE } from '../../shared/network.ts';
import { reportHash } from '../../shared/report.ts';
import { keypairWallet } from '../../shared/wallet.ts';

test('a reporter takes back an unfiled payment, and sends an overdue deposit back themselves', async ({
  page,
  baseURL,
}) => {
  const { contract: contractId, asset, issuer } = JSON.parse(
    readFileSync('.testnet-e2e/deployment.json', 'utf8'),
  ) as { contract: string; asset: string; issuer: string };

  const maintainer = keypairWallet(Keypair.random().secret());
  await friendbot(maintainer.address);
  await addTrustline(maintainer, issuer);
  // Sixty seconds is the shortest the contract allows.
  await goodFaith(contractId, maintainer).openInbox(maintainer.address, asset, DEFAULT_PRICE, 60);

  const secret = Keypair.random().secret();
  const reporter = keypairWallet(secret);
  await fund(reporter, baseURL!, issuer, asset, DEFAULT_PRICE);
  const contract = goodFaith(contractId, reporter);

  /** Pay a report's deposit address directly, as an x402 payment does, without telling the server. */
  async function pay(title: string) {
    const hash = await reportHash({
      inbox: maintainer.address,
      reporter: reporter.address,
      title,
      body: 'body',
      nonce: 'nonce',
    });
    const to = await contract.depositAddress(maintainer.address, hash, reporter.address);
    await sendOperations(
      reporter,
      [
        Operation.invokeContractFunction({
          contract: asset,
          function: 'transfer',
          args: [
            new Address(reporter.address).toScVal(),
            new Address(to).toScVal(),
            nativeToScVal(DEFAULT_PRICE, { type: 'i128' }),
          ],
        }),
      ],
      { soroban: true },
    );
    const id = await contract.reportId(maintainer.address, hash, reporter.address);
    return { maintainer: maintainer.address, reporter: reporter.address, id, hash, title, nonce: 'nonce' };
  }

  const stranded = await pay('Paid but never filed');
  const forgotten = await pay('Filed and never answered');
  await contract.file(maintainer.address, forgotten.hash, reporter.address);

  await page.addInitScript(
    ([key, sent]) => {
      localStorage.setItem('good-faith.reporter.testnet-secret', key!);
      localStorage.setItem('good-faith.sent', sent!);
    },
    [secret, JSON.stringify([stranded, forgotten])],
  );
  await page.goto(`/r/${maintainer.address}`);
  await expect(page.getByTestId('reporter-balance')).toHaveText('$3.00');

  const row = (title: string) => page.getByRole('listitem').filter({ hasText: title });
  await row('Paid but never filed').getByRole('button', { name: 'Take back a paid deposit' }).click();
  await expect(page.getByTestId('reporter-balance')).toHaveText('$4.00');

  // The server never journalled this report, so only the reporter's own click moves it.
  await row('Filed and never answered').getByRole('button', { name: 'Send my deposit back' }).click({
    timeout: 3 * 60_000,
  });
  await expect(row('Filed and never answered').getByTestId('sent-status')).toHaveText(
    'sent back: no answer in time',
  );
  await expect(page.getByTestId('reporter-balance')).toHaveText('$5.00');
  await expect(page.getByTestId('record-never-answered')).toHaveText('1');
});
