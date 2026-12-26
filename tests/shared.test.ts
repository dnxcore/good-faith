import { Keypair } from '@stellar/stellar-sdk';
import type { PaymentRequirements } from '@x402/core/types';
import { describe, expect, it } from 'vitest';
import { countdown, duration, isDemoClock, money } from '../shared/format.ts';
import { contractError, type GoodFaithContract } from '../shared/inbox.ts';
import { quoteProblem } from '../shared/pay.ts';
import { reportHash, type ReportText } from '../shared/report.ts';
import { messageDigest, signinMessage, verifyMessage } from '../shared/signin.ts';
import { keypairWallet } from '../shared/wallet.ts';

const report: ReportText = { inbox: 'GA', reporter: 'GB', title: 't', body: 'b', nonce: 'n' };

describe('report hash', () => {
  it('covers every field and nothing else', async () => {
    const hash = await reportHash(report);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await reportHash({ ...report })).toBe(hash);
    for (const field of Object.keys(report) as (keyof ReportText)[]) {
      expect(await reportHash({ ...report, [field]: 'changed' })).not.toBe(hash);
    }
  });

  it('does not confuse where one field ends and the next begins', async () => {
    expect(await reportHash({ ...report, title: 'ab', body: 'c' })).not.toBe(
      await reportHash({ ...report, title: 'a', body: 'bc' }),
    );
  });
});

describe('the quote check a reporter runs before signing', () => {
  const contract = {
    inbox: async () => ({ asset: 'CASSET', price: 10_000_000n, window: 600 }),
    depositAddress: async () => 'CSLOT',
  } as unknown as GoodFaithContract;
  const good = {
    scheme: 'exact',
    network: 'stellar:testnet',
    asset: 'CASSET',
    amount: '10000000',
    payTo: 'CSLOT',
  } as unknown as PaymentRequirements;

  it('accepts the quote that matches the chain', async () => {
    expect(await quoteProblem(contract, report, good)).toBeNull();
  });

  it.each([
    [{ payTo: 'CTHIEF' }, /deposit address/],
    [{ amount: '20000000' }, /price/],
    [{ asset: 'COTHER' }, /token/],
    [{ network: 'stellar:pubnet' }, /testnet/],
  ])('refuses %o', async (change, reason) => {
    expect(await quoteProblem(contract, report, { ...good, ...change } as PaymentRequirements)).toMatch(reason);
  });
});

describe('words for money and time', () => {
  it('formats money from base units', () => {
    expect(money(10_000_000n)).toBe('$1.00');
    expect(money('25000000')).toBe('$2.50');
    expect(money(0)).toBe('$0.00');
    expect(money(1n)).toBe('$0.0000001');
  });

  it('formats durations and countdowns', () => {
    expect(duration(14 * 86_400)).toBe('14 days');
    expect(duration(600)).toBe('10 minutes');
    expect(duration(90)).toBe('90 seconds');
    expect(countdown(14 * 86_400 - 1)).toBe('13d 23h');
    expect(countdown(545)).toBe('9m 05s');
    expect(countdown(-5)).toBe('0s');
  });

  it('labels anything shorter than fourteen days as a demo clock', () => {
    expect(isDemoClock(14 * 86_400)).toBe(false);
    expect(isDemoClock(14 * 86_400 - 1)).toBe(true);
  });
});

describe('signing in', () => {
  it('signs the SEP-53 digest that wallets use', async () => {
    const keypair = Keypair.random();
    const message = signinMessage(keypair.publicKey(), 'abc');
    const signature = await keypairWallet(keypair.secret()).signMessage(message);
    expect(await verifyMessage(keypair.publicKey(), message, signature)).toBe(true);
    expect(await verifyMessage(keypair.publicKey(), `${message}!`, signature)).toBe(false);
    expect(await verifyMessage('not-an-address', message, signature)).toBe(false);
    expect(keypair.verify(Buffer.from(await messageDigest(message)), Buffer.from(signature, 'base64'))).toBe(true);
  });
});

it('turns contract error numbers into words', () => {
  expect(contractError(new Error('HostError: Error(Contract, #8)'))).toMatchObject({ code: 8 });
  expect(contractError(new Error('network down'))).toBeNull();
});
