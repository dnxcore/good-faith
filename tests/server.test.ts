import type { AddressInfo } from 'node:net';
import { Keypair } from '@stellar/stellar-sdk';
import { decodePaymentRequiredHeader } from '@x402/core/http';
import type { PaymentRequirements } from '@x402/core/types';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { createKeeper } from '../server/keeper.ts';
import { createQueue } from '../server/queue.ts';
import { createStore } from '../server/store.ts';
import { keypairWallet } from '../shared/wallet.ts';
import { account, contractAddress, fakeChain, paymentHeader, PRICE } from './fakes.ts';

const maintainer = Keypair.random();
const M = maintainer.publicKey();

async function start() {
  let time = 1_000_000;
  const clock = () => time;
  const chain = fakeChain(clock);
  chain.open(M);
  const store = createStore();
  const exclusively = createQueue();
  const app = createApp({
    ledger: chain.ledger,
    facilitator: chain.facilitator,
    store,
    exclusively,
    nonceSecret: 'test-secret',
    now: clock,
    log: () => undefined,
    config: { contract: contractAddress('contract'), asset: chain.asset, issuer: account(), demoInbox: M },
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const tick = createKeeper({ ledger: chain.ledger, store, exclusively, now: clock, log: () => undefined });

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const submission = (reporter = account()) => ({ title: 'Crash on empty input', body: 'Steps…', reporter });

  /** The two requests of x402: ask, then pay what was asked. */
  async function pay(report: ReturnType<typeof submission>, from = report.reporter) {
    const asked = await post(`/r/${M}`, report);
    const quoted = decodePaymentRequiredHeader(asked.headers.get('payment-required')!).accepts[0]!;
    return post(`/r/${M}`, report, { 'payment-signature': paymentHeader(quoted, from) });
  }

  return {
    chain,
    store,
    tick,
    post,
    pay,
    submission,
    get: (path: string, headers: Record<string, string> = {}) => fetch(origin + path, { headers }),
    advance: (seconds: number) => (time += seconds),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

let app: Awaited<ReturnType<typeof start>>;
beforeEach(async () => (app = await start()));
afterEach(() => app.close());

describe('the report address', () => {
  it('answers 402 with the price and the maintainer’s record, and keeps nothing', async () => {
    const response = await app.post(`/r/${M}`, app.submission());
    expect(response.status).toBe(402);
    const header = decodePaymentRequiredHeader(response.headers.get('payment-required')!);
    const [quoted] = header.accepts as PaymentRequirements[];
    expect(quoted).toMatchObject({
      scheme: 'exact',
      network: 'stellar:testnet',
      asset: app.chain.asset,
      amount: String(PRICE),
    });
    expect(quoted!.payTo).toMatch(/^C/);
    const body = await response.json();
    expect(body).toMatchObject({
      price: '$1.00',
      answerWithin: '10 minutes',
      demoClock: true,
      maintainerRecord: { filed: 0, returned: 0, kept: 0, timedOut: 0 },
    });
    expect(app.store.all()).toEqual([]);
  });

  it('gives the same report the same address, with or without a nonce', async () => {
    const report = app.submission();
    const first = await (await app.post(`/r/${M}`, report)).json();
    const second = await (await app.post(`/r/${M}`, report)).json();
    const other = await (await app.post(`/r/${M}`, { ...report, body: 'Different' })).json();
    expect(second.accepts[0].payTo).toBe(first.accepts[0].payTo);
    expect(other.accepts[0].payTo).not.toBe(first.accepts[0].payTo);
    expect(first.report.nonce).toMatch(/^[0-9a-f]{32}$/);
  });

  it('rejects malformed reports', async () => {
    for (const [body, message] of [
      [{ title: 'x', body: 'y' }, /reporter/],
      [{ ...app.submission(), title: ' ' }, /title/],
      [{ ...app.submission(), body: 'x'.repeat(20_001) }, /body/],
      [{ ...app.submission(), nonce: 'not-hex' }, /nonce/],
      [app.submission(M), /own inbox/],
    ] as const) {
      const response = await app.post(`/r/${M}`, body);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toMatch(message);
    }
    expect((await app.post(`/r/${M}`, '{not json')).status).toBe(400);
    expect((await app.post(`/r/${account()}`, app.submission())).status).toBe(404);
    expect((await app.post(`/r/${M}`, app.submission(), { 'payment-signature': '!!' })).status).toBe(400);
  });

  it('accepts a paid report, puts the deposit in escrow and delivers it', async () => {
    const report = app.submission();
    const response = await app.pay(report);
    expect(response.status).toBe(201);
    expect(response.headers.get('payment-response')).toBeTruthy();
    const { id, status } = await response.json();
    expect(status).toBe('filed');
    expect(app.chain.reports.get(id)!.status).toBe('Held');
    expect(app.store.get(id)).toMatchObject({ stage: 'filed', title: report.title, paymentTx: 'payment-tx' });
  });

  it('never charges twice for one report, even when asked in parallel', async () => {
    const report = app.submission();
    const [first, second] = await Promise.all([app.pay(report), app.pay(report)]);
    expect([first.status, second.status].sort()).toEqual([200, 201]);
    expect(app.chain.calls.settle).toBe(1);
    // Asking again is answered without a price.
    const later = await app.post(`/r/${M}`, report);
    expect(later.status).toBe(200);
    expect(app.chain.calls.settle).toBe(1);
  });

  it('refuses a payment for another address or from another account', async () => {
    const report = app.submission();
    const asked = await (await app.post(`/r/${M}`, report)).json();
    const elsewhere = { ...asked.accepts[0], payTo: contractAddress('elsewhere') };
    const wrong = await app.post(`/r/${M}`, report, {
      'payment-signature': paymentHeader(elsewhere, report.reporter),
    });
    expect(wrong.status).toBe(402);
    const stranger = await app.pay(report, account());
    expect(stranger.status).toBe(402);
    expect((await stranger.json()).error).toMatch(/reporter account/);
    expect(app.chain.calls.settle).toBe(0);
  });

  it('keeps a paid report when filing fails, and files it on the next request without a new charge', async () => {
    app.chain.faults.file = 1;
    const report = app.submission();
    const pending = await app.pay(report);
    expect(pending.status).toBe(202);
    const { id, message } = await pending.json();
    expect(message).toMatch(/reclaim/);
    expect(app.store.get(id)!.stage).toBe('paid');

    const again = await app.post(`/r/${M}`, report);
    expect(again.status).toBe(201);
    expect(app.chain.calls.settle).toBe(1);
  });

  it('files a paid report from the keeper if nobody asks again', async () => {
    app.chain.faults.file = 1;
    const { id } = await (await app.pay(app.submission())).json();
    await app.tick();
    expect(app.chain.reports.get(id)!.status).toBe('Held');
    expect(app.store.get(id)!.stage).toBe('filed');
  });

  it('trusts the ledger over a settlement that claims to have failed', async () => {
    app.chain.faults.settleAfterPaying = true;
    expect((await app.pay(app.submission())).status).toBe(201);
  });
});

describe('the keeper', () => {
  it('sends deposits back only once their deadline has passed', async () => {
    const report = app.submission();
    const { id } = await (await app.pay(report)).json();
    app.advance(599);
    await app.tick();
    expect(app.chain.calls.release).toBe(0);
    app.advance(30);
    await app.tick();
    expect(app.chain.reports.get(id)!.status).toBe('TimedOut');
    expect(app.chain.balances.get(report.reporter)).toBe(PRICE);
    expect(app.store.get(id)).toMatchObject({ stage: 'closed', releaseTx: 'release-tx' });
    await app.tick();
    expect(app.chain.calls.release).toBe(1);
  });

  it('releases the others when one deposit in the batch fails', async () => {
    const first = (await (await app.pay(app.submission())).json()).id;
    const second = (await (await app.pay(app.submission())).json()).id;
    app.chain.faults.release.add(first);
    app.advance(700);
    await app.tick();
    expect(app.chain.reports.get(first)!.status).toBe('Held');
    expect(app.chain.reports.get(second)!.status).toBe('TimedOut');
  });

  it('forgets a report whose payment never arrived, after a while', async () => {
    const report = app.submission();
    app.store.put({
      id: 'f'.repeat(64),
      maintainer: M,
      reporter: report.reporter,
      hash: 'a'.repeat(64),
      title: 't',
      body: 'b',
      nonce: 'n',
      receivedAt: 1_000_000,
      stage: 'paying',
    });
    await app.tick();
    expect(app.store.all()).toHaveLength(1);
    app.advance(601);
    await app.tick();
    expect(app.store.all()).toHaveLength(0);
  });
});

describe('the inbox', () => {
  const signIn = async (keypair: Keypair) => {
    const { message } = await (await app.post('/api/auth/challenge', { address: keypair.publicKey() })).json();
    const signature = await keypairWallet(keypair.secret()).signMessage(message);
    return { message, response: await app.post('/api/auth', { message, signature }) };
  };

  it('shows report texts only to the account that owns the inbox', async () => {
    await app.pay(app.submission());
    expect((await app.get('/api/inbox')).status).toBe(401);
    const { response } = await signIn(maintainer);
    const { token } = await response.json();
    const inbox = await (await app.get('/api/inbox', { authorization: `Bearer ${token}` })).json();
    expect(inbox.reports).toHaveLength(1);
    expect(inbox.reports[0].title).toBe('Crash on empty input');

    const other = await (await signIn(Keypair.random())).response.json();
    const theirs = await (await app.get('/api/inbox', { authorization: `Bearer ${other.token}` })).json();
    expect(theirs).toEqual({ inbox: null, reports: [] });
  });

  it('refuses a wrong or reused signature', async () => {
    const { message } = await (await app.post('/api/auth/challenge', { address: M })).json();
    const forged = await keypairWallet(Keypair.random().secret()).signMessage(message);
    expect((await app.post('/api/auth', { message, signature: forged })).status).toBe(401);
    const signature = await keypairWallet(maintainer.secret()).signMessage(message);
    expect((await app.post('/api/auth', { message, signature })).status).toBe(200);
    expect((await app.post('/api/auth', { message, signature })).status).toBe(401);
  });

  it('shows a report’s state without its text', async () => {
    const { id } = await (await app.pay(app.submission())).json();
    const state = await (await app.get(`/api/reports/${id}`)).json();
    expect(state).toMatchObject({ status: 'Held', paymentTx: 'payment-tx' });
    expect(state).not.toHaveProperty('title');
    expect(state).not.toHaveProperty('body');
  });

  it('serves the public record to anyone', async () => {
    const record = await (await app.get(`/api/inboxes/${M}`)).json();
    expect(record).toMatchObject({ price: String(PRICE), demoClock: true, tally: { filed: 0 } });
    expect((await app.get(`/api/inboxes/${account()}`)).status).toBe(404);
    expect((await app.get('/api/inboxes/nonsense')).status).toBe(400);
  });

  it('gives out test dollars up to a limit', async () => {
    const address = account();
    expect((await app.post('/api/faucet', { address })).status).toBe(200);
    expect((await app.post('/api/faucet', { address })).status).toBe(409);
  });
});
