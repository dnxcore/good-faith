import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http';
import type { PaymentRequired } from '@x402/core/types';
import { useState } from 'react';
import { ledgerTime, tokenBalance } from '../../../shared/chain.ts';
import { duration, money } from '../../../shared/format.ts';
import { explain, goodFaith } from '../../../shared/inbox.ts';
import { explorer } from '../../../shared/network.ts';
import { quoteProblem, reporterClient } from '../../../shared/pay.ts';
import { MAX_BODY, MAX_TITLE, randomNonce, reportHash, type ReportText } from '../../../shared/report.ts';
import type { Wallet } from '../../../shared/wallet.ts';
import { api, ApiError, type PublicConfig, type PublicInbox, type ReportState } from '../api.ts';
import { getTestMoney } from '../money.ts';
import { loadSent, saveSent, type SentReport } from '../sent.ts';
import {
  Account,
  DemoClock,
  Record,
  Status,
  TimeLeft,
  TxLink,
  useAction,
  useNow,
  usePolled,
} from '../ui/common.tsx';
import { browserWallet, createBrowserWallet, varialWallet } from '../wallet.ts';

interface Quote {
  report: ReportText;
  required: PaymentRequired;
}

const body = (report: ReportText) =>
  JSON.stringify({ title: report.title, body: report.body, reporter: report.reporter, nonce: report.nonce });

export function ReportPage({ config, maintainer }: { config: PublicConfig; maintainer: string }) {
  const inbox = usePolled(() => api<PublicInbox>(`/api/inboxes/${maintainer}`), maintainer);
  const [wallet, setWallet] = useState<Wallet | null>(() => browserWallet('reporter'));
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [quote, setQuote] = useState<Quote>();
  const [filed, setFiled] = useState<SentReport>();
  const [sent, setSent] = useState(() => loadSent(maintainer));
  /** The report whose deposit is on its way, so that its row does not offer to take the money back. */
  const [paying, setPaying] = useState<string>();
  const { busy, error, run } = useAction();

  const asset = inbox.data?.asset;
  const balance = usePolled(
    async () => (wallet && asset ? tokenBalance(asset, wallet.address) : null),
    `${wallet?.address} ${asset}`,
    15_000,
  );

  if (inbox.error && !inbox.data) {
    return (
      <section className="card">
        <h1>No inbox here</h1>
        <p className="error">{inbox.error}</p>
      </section>
    );
  }
  if (!inbox.data) return <p className="muted">Reading this inbox from testnet…</p>;
  const { price, window: answerWithin, demoClock, tally } = inbox.data;
  const contract = goodFaith(config.contract);
  const changed = () => {
    setQuote(undefined);
    setFiled(undefined);
  };

  const askPrice = () =>
    run('Sending the report without a deposit…', async (progress) => {
      const report: ReportText = {
        inbox: maintainer,
        reporter: wallet!.address,
        title: title.trim(),
        body: text.trim(),
        nonce: randomNonce(),
      };
      const response = await fetch(`/r/${maintainer}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: body(report),
      });
      const header = response.headers.get('payment-required');
      if (response.status !== 402 || !header) {
        const answer = (await response.json()) as { error?: string };
        throw new Error(answer.error ?? `expected 402, got ${response.status}`);
      }
      const required = decodePaymentRequiredHeader(header);
      progress('Checking the quote against the contract…');
      const problem = await quoteProblem(contract, report, required.accepts[0]!);
      if (problem) throw new Error(`Do not pay: ${problem}.`);
      setQuote({ report, required });
    });

  const pay = () =>
    run('Waiting for your signature…', async (progress) => {
      const { report, required } = quote!;
      const client = await reporterClient(contract, report, wallet!);
      const payload = await client.createPaymentPayload(required);
      const hash = await reportHash(report);
      // Kept before any money moves: these are what a reclaim needs.
      const record: SentReport = {
        maintainer,
        reporter: report.reporter,
        id: await contract.reportId(maintainer, hash, report.reporter),
        hash,
        title: report.title,
        nonce: report.nonce,
      };
      saveSent(record);
      setSent(loadSent(maintainer));
      setPaying(record.id);
      progress('Paying the deposit and filing (two testnet transactions, about 15 seconds)…');
      const response = await fetch(`/r/${maintainer}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'payment-signature': encodePaymentSignatureHeader(payload) },
        body: body(report),
      });
      const answer = (await response.json()) as ReportState & { error?: string; message?: string };
      if (response.status === 402) throw new Error(`The payment was not accepted: ${answer.error}`);
      if (!response.ok) throw new ApiError(response.status, answer.error ?? 'filing failed');
      setFiled({ ...record, paymentTx: answer.paymentTx, filingTx: answer.filingTx, message: answer.message });
      setQuote(undefined);
      setTitle('');
      setText('');
      await Promise.all([inbox.refresh(), balance.refresh()]);
    }).finally(() => setPaying(undefined));

  const getMoney = () =>
    run('Preparing a test account…', async (progress) => {
      const current = wallet ?? createBrowserWallet('reporter');
      setWallet(current);
      await getTestMoney(current, config, inbox.data!.asset, progress);
      await balance.refresh();
    });

  const connectVarial = () =>
    run('Asking Varial…', async () => {
      setWallet(await varialWallet());
      changed();
    });

  const funds = balance.data ?? 0n;
  const ready = wallet !== null && funds >= BigInt(price);

  return (
    <>
      <h1>
        Report a bug to <Account address={maintainer} />
      </h1>
      <p className="lead">
        Deposit <strong>{money(price)}</strong>. You get it back if the report is honest, or if there is no answer
        within {duration(answerWithin)}. The maintainer keeps it only by calling your report spam.
      </p>
      {demoClock && <DemoClock window={answerWithin} />}

      <section className="card">
        <h2>This maintainer's record</h2>
        <p className="muted">Read it before you pay. It comes from the contract and nobody can edit it.</p>
        <Record tally={tally} price={price} />
      </section>

      <section className="card">
        <h2>1. Your account</h2>
        {wallet ? (
          <p>
            <Account address={wallet.address} /> holds{' '}
            <strong data-testid="reporter-balance">{balance.data === undefined ? '…' : money(funds)}</strong> test
            dollars.
          </p>
        ) : (
          <p>A throwaway testnet key kept in this browser, or your Varial wallet (formerly Freighter).</p>
        )}
        <p className="actions">
          {!ready && (
            <button type="button" className="button primary" onClick={getMoney} disabled={!!busy}>
              Get test money
            </button>
          )}
          <button type="button" className="button" onClick={connectVarial} disabled={!!busy}>
            Use Varial (was Freighter)
          </button>
        </p>
      </section>

      <form
        className="card"
        onSubmit={(event) => {
          event.preventDefault();
          void askPrice();
        }}
      >
        <h2>2. The report</h2>
        <label>
          Title
          <input
            value={title}
            maxLength={MAX_TITLE}
            required
            onChange={(e) => {
              setTitle(e.target.value);
              changed();
            }}
          />
        </label>
        <label>
          What happens, and how to reproduce it
          <textarea
            value={text}
            maxLength={MAX_BODY}
            required
            rows={5}
            onChange={(e) => {
              setText(e.target.value);
              changed();
            }}
          />
        </label>
        <p className="muted">
          The text goes to this server for the maintainer. Only a fingerprint (hash) of it goes on chain.
        </p>
        {!quote && (
          <button type="submit" className="button primary" disabled={!!busy || !wallet || !title.trim() || !text.trim()}>
            Send without a deposit
          </button>
        )}
      </form>

      {quote && (
        <section className="card quote" data-testid="quote">
          <h2>
            <span className="code">402</span> Payment Required
          </h2>
          <dl>
            <dt>Deposit</dt>
            <dd>{money(quote.required.accepts[0]!.amount)} test dollars</dd>
            <dt>Pay to</dt>
            <dd className="mono wrap">{quote.required.accepts[0]!.payTo}</dd>
            <dt>Checked</dt>
            <dd>✓ That is this report's own deposit address, and the price is the inbox's, as read from the contract.</dd>
          </dl>
          <button type="button" className="button primary" onClick={pay} disabled={!!busy || !ready}>
            Pay {money(price)} and file
          </button>
          {!ready && <p className="muted">Get test money first.</p>}
        </section>
      )}

      <Status busy={busy} error={error} />

      {filed && (
        <section className="card success" data-testid="filed">
          <h2>{filed.filingTx ? 'Filed: it is in the inbox' : 'Paid'}</h2>
          <p>{filed.message ?? `Your ${money(price)} is held by the contract until the maintainer answers.`}</p>
          <p className="actions">
            {filed.paymentTx && <TxLink hash={filed.paymentTx}>Payment</TxLink>}
            {filed.filingTx && <TxLink hash={filed.filingTx}>Filing</TxLink>}
          </p>
        </section>
      )}

      {sent.length > 0 && (
        <section className="card">
          <h2>Your reports here</h2>
          <ul className="list">
            {sent.map((report) => (
              <SentRow
                key={report.id}
                report={report}
                config={config}
                asset={inbox.data!.asset}
                filing={paying === report.id}
                wallet={wallet}
                price={price}
                onChange={() => void Promise.all([inbox.refresh(), balance.refresh()])}
              />
            ))}
          </ul>
        </section>
      )}
      <p className="muted">
        For agents: <code>POST {location.origin}/r/{maintainer}</code> with <code>title</code>, <code>body</code> and{' '}
        <code>reporter</code>; answer the 402 with an x402 client that supports Stellar.{' '}
        <a href={explorer.contract(config.contract)} target="_blank" rel="noreferrer">
          Contract ↗
        </a>
      </p>
    </>
  );
}

const WORDS = {
  Held: 'held',
  Returned: 'returned to you',
  Kept: 'kept as spam',
  TimedOut: 'sent back: no answer in time',
};

/** One report this browser sent, with the two things its reporter can do about their money. */
function SentRow({
  report,
  config,
  asset,
  filing,
  wallet,
  price,
  onChange,
}: {
  report: SentReport;
  config: PublicConfig;
  asset: string;
  filing: boolean;
  wallet: Wallet | null;
  price: string;
  onChange: () => void;
}) {
  const now = useNow();
  const state = usePolled(
    () =>
      api<ReportState>(`/api/reports/${report.id}`).catch(async (failure): Promise<ReportState> => {
        if (!(failure instanceof ApiError && failure.status === 404)) throw failure;
        // Not in the contract. Is money still sitting at this report's deposit address?
        const address = await goodFaith(config.contract).depositAddress(report.maintainer, report.hash, report.reporter);
        return { id: report.id, status: 'Unfiled', paid: ((await tokenBalance(asset, address)) ?? 0n) > 0n };
      }),
    `${report.id} ${filing}`,
  );
  const { busy, error, run } = useAction();
  const deadline = state.data?.deadline;
  const passed = state.data?.status === 'Held' && deadline !== undefined && deadline <= now;
  // The contract goes by the network's clock, so offer to send it back only once that has passed too.
  const network = usePolled(async () => (passed ? ledgerTime() : 0), `${passed}`, 3000);
  if (!state.data) return <li className="muted">{state.error ? explain(state.error) : 'Reading…'}</li>;
  const { status, releaseTx, paid } = state.data;
  const mine = wallet?.address === report.reporter;
  const overdue = passed && (network.data ?? 0) >= deadline!;

  const sendBack = () =>
    run('Sending your deposit back…', async () => {
      await goodFaith(config.contract, wallet!).release([report.id]);
      await state.refresh();
      onChange();
    });
  const reclaim = () =>
    run('Taking your deposit back…', async () => {
      await goodFaith(config.contract, wallet!).reclaim(report.maintainer, report.hash, report.reporter);
      await state.refresh();
      onChange();
    });

  return (
    <li>
      <div className="row">
        <span className="title">{report.title}</span>
        <span className={`badge ${status}`} data-testid="sent-status">
          {status === 'Held' ? `${money(price)} ` : ''}
          {status !== 'Unfiled' ? WORDS[status] : filing ? 'being filed…' : paid ? 'paid, not filed' : 'not filed'}
        </span>
      </div>
      {status === 'Held' && deadline !== undefined && (
        <p className="muted">
          <TimeLeft deadline={deadline} now={now} />
          {passed && !overdue && ' · waiting a few seconds for the network’s clock'}
          {overdue && ' · the server sends it back within seconds; you can also do it yourself.'}
        </p>
      )}
      {releaseTx && <TxLink hash={releaseTx}>Sent back in this transaction</TxLink>}
      {overdue && mine && (
        <button type="button" className="button" onClick={sendBack} disabled={!!busy}>
          Send my deposit back
        </button>
      )}
      {status === 'Unfiled' && paid && !filing && mine && (
        <button type="button" className="button" onClick={reclaim} disabled={!!busy}>
          Take back a paid deposit
        </button>
      )}
      <Status busy={busy} error={error} />
    </li>
  );
}
