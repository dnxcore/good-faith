import { readFileSync } from 'node:fs';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { fileReport } from '../../cli/reporter.ts';
import { tokenBalance } from '../../shared/chain.ts';
import { UNIT } from '../../shared/network.ts';
import { keypairWallet } from '../../shared/wallet.ts';
import { Keypair } from '@stellar/stellar-sdk';

const deployment = () =>
  JSON.parse(readFileSync('.testnet-e2e/deployment.json', 'utf8')) as { contract: string; asset: string };

/** A new browser profile that opens its own inbox with the chosen clock, and returns its address. */
async function openInbox(browser: Browser, clock: string) {
  const page = await (await browser.newContext()).newPage();
  await page.goto('/inbox');
  await page.getByRole('button', { name: 'Make a key' }).click();
  await page.getByLabel('How long you have to answer').selectOption({ label: clock });
  await page.getByRole('button', { name: 'Open inbox' }).click();
  const address = await page.getByTestId('report-address').getAttribute('href');
  expect(address).toMatch(/^\/r\/G[A-Z2-7]{55}$/);
  return { page, address: address! };
}

async function fileFromBrowser(page: Page, title: string, body: string) {
  await page.getByLabel('Title').fill(title);
  await page.getByLabel('What happens, and how to reproduce it').fill(body);
  await page.getByRole('button', { name: 'Send without a deposit' }).click();
  await expect(page.getByTestId('quote')).toContainText('402 Payment Required');
  await expect(page.getByTestId('quote')).toContainText('$1.00 test dollars');
  await page.getByRole('button', { name: 'Pay $1.00 and file' }).click();
  await expect(page.getByTestId('filed')).toContainText('Filed: it is in the inbox');
  await expect(page.getByTestId('filed').getByRole('link', { name: 'Payment' })).toHaveAttribute('href', /\/tx\/[0-9a-f]{64}$/);
}

test('a report is refused with 402, paid for, delivered, and settled in one transaction', async ({ browser }) => {
  const maintainer = await openInbox(browser, '10 minutes (demo clock)');
  await expect(maintainer.page.getByText('Demo clock.')).toBeVisible();

  const reporter = await (await browser.newContext()).newPage();
  await reporter.goto(maintainer.address);
  await expect(reporter.getByTestId('record-returned')).toHaveText('0');
  await reporter.getByRole('button', { name: 'Get test money' }).click();
  await expect(reporter.getByTestId('reporter-balance')).toHaveText('$5.00');
  await fileFromBrowser(reporter, 'Off by one in parse_range', 'parse_range("bytes=5-", 4) reads index 4.');
  await fileFromBrowser(reporter, 'URGENT critical vulnerability', 'Please fix the critical vulnerability.');
  await expect(reporter.getByTestId('reporter-balance')).toHaveText('$3.00');
  await expect(reporter.getByTestId('sent-status')).toHaveText(['$1.00 held', '$1.00 held']);
  await expect(reporter.getByRole('button', { name: 'Take back a paid deposit' })).toHaveCount(0);

  const reports = maintainer.page.getByTestId('report');
  await expect(reports).toHaveCount(2);
  await expect(reports.first()).toContainText('$1.00 held');
  await reports.filter({ hasText: 'URGENT' }).getByLabel('Spam').check();
  await reports.filter({ hasText: 'parse_range' }).getByLabel('Honest').check();
  await maintainer.page.getByRole('button', { name: 'Settle 2 reports' }).click();

  const settled = maintainer.page.getByTestId('settled');
  await expect(settled).toContainText('$0.00 → $1.00');
  await expect(settled.getByRole('link')).toHaveAttribute('href', /\/tx\/[0-9a-f]{64}$/);
  await expect(maintainer.page.getByTestId('record-returned')).toHaveText('1');
  await expect(maintainer.page.getByTestId('record-kept')).toHaveText('1');

  // The record is public, and the reporter has the honest deposit back.
  await reporter.reload();
  await expect(reporter.getByTestId('record-kept')).toHaveText('1');
  await expect(reporter.getByTestId('reporter-balance')).toHaveText('$4.00');
  await expect(reporter.getByTestId('sent-status')).toHaveText(['kept as spam', 'returned to you']);
});

test('an agent files from the command line, and a silent maintainer loses nothing but the report', async ({
  browser,
  baseURL,
}) => {
  const maintainer = await openInbox(browser, '2 minutes (demo clock)');
  const { contract, asset } = deployment();
  const agent = keypairWallet(Keypair.random().secret());
  const lines: string[] = [];
  const filed = await fileReport({
    reportUrl: `${baseURL}${maintainer.address}`,
    title: 'Filed by an agent',
    body: 'It paid over x402 with no person involved.',
    wallet: agent,
    contractId: contract,
    log: (line) => lines.push(line),
  });
  expect(filed.status).toBe('filed');
  expect(lines[0]).toContain('402 Payment Required: $1.00 deposit');
  expect(await tokenBalance(asset, agent.address)).toBe(4n * UNIT);

  await expect(maintainer.page.getByTestId('report')).toContainText('$1.00 held');
  // Two minutes of silence, then the server's keeper submits the release.
  await expect(maintainer.page.getByTestId('report')).toContainText('Unanswered: returned', {
    timeout: 4 * 60_000,
  });
  await expect(maintainer.page.getByTestId('record-never-answered')).toHaveText('1');
  expect(await tokenBalance(asset, agent.address)).toBe(5n * UNIT);
});
