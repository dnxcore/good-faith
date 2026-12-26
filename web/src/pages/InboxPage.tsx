import { useCallback, useEffect, useRef, useState } from 'react';
import { tokenBalance } from '../../../shared/chain.ts';
import { duration, money } from '../../../shared/format.ts';
import { goodFaith } from '../../../shared/inbox.ts';
import { DEFAULT_PRICE, DEFAULT_WINDOW_SECONDS } from '../../../shared/network.ts';
import type { Wallet } from '../../../shared/wallet.ts';
import { api, ApiError, post, type InboxReport, type PublicConfig, type PublicInbox } from '../api.ts';
import { ensureAccount } from '../money.ts';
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
import { browserWallet, createBrowserWallet, forgetWallet, varialWallet, importWallet } from '../wallet.ts';

interface Session {
  wallet: Wallet;
  token: string;
}

async function signIn(wallet: Wallet): Promise<Session> {
  const { message } = await post<{ message: string }>('/api/auth/challenge', { address: wallet.address });
  const signature = await wallet.signMessage(message);
  const { token } = await post<{ token: string }>('/api/auth', { message, signature });
  return { wallet, token };
}

/** A demo link carries a throwaway key after the #, which a browser never sends to a server. */
function takeLinkedKey(): string | null {
  const secret = new URLSearchParams(location.hash.slice(1)).get('signin');
  if (secret) history.replaceState(null, '', location.pathname);
  return secret;
}

export function InboxPage({ config }: { config: PublicConfig }) {
  const [session, setSession] = useState<Session>();
  const [secret, setSecret] = useState('');
  const { busy, error, run } = useAction();

  const enter = useCallback(
    (wallet: () => Wallet | Promise<Wallet>) =>
      run('Signing in…', async () => setSession(await signIn(await wallet()))),
    [run],
  );

  // Once: a demo link first, otherwise the key this browser already has.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const linked = takeLinkedKey();
    if (linked) void enter(() => importWallet('maintainer', linked));
    else if (browserWallet('maintainer')) void enter(() => browserWallet('maintainer')!);
  }, [enter]);

  if (session) {
    return (
      <Inbox
        config={config}
        session={session}
        signOut={() => {
          forgetWallet('maintainer');
          setSession(undefined);
        }}
      />
    );
  }

  return (
    <>
      <h1>Maintainer inbox</h1>
      <p className="lead">Sign in with the account that owns the inbox, or open a new one.</p>
      <section className="card">
        <h2>Open a new inbox</h2>
        <p>Makes a throwaway testnet key in this browser. You then choose your price and clock.</p>
        <button type="button" className="button primary" disabled={!!busy} onClick={() => enter(() => createBrowserWallet('maintainer'))}>
          Make a key
        </button>
      </section>
      <form
        className="card"
        onSubmit={(event) => {
          event.preventDefault();
          void enter(() => importWallet('maintainer', secret));
        }}
      >
        <h2>Sign in</h2>
        <label>
          Testnet secret key (S…)
          <input type="password" value={secret} autoComplete="off" onChange={(e) => setSecret(e.target.value)} />
        </label>
        <p className="actions">
          <button type="submit" className="button" disabled={!!busy || !secret.trim()}>
            Sign in with this key
          </button>
          <button type="button" className="button" disabled={!!busy} onClick={() => enter(varialWallet)}>
            Use Varial (was Freighter)
          </button>
        </p>
      </form>
      <Status busy={busy} error={error} />
    </>
  );
}

const CLOCKS = [
  { seconds: DEFAULT_WINDOW_SECONDS, label: '14 days (the real rule)' },
  { seconds: 10 * 60, label: '10 minutes (demo clock)' },
  { seconds: 2 * 60, label: '2 minutes (demo clock)' },
];

function OpenInbox({ config, wallet, onOpened }: { config: PublicConfig; wallet: Wallet; onOpened: () => Promise<void> }) {
  const [clock, setClock] = useState(DEFAULT_WINDOW_SECONDS);
  const [price, setPrice] = useState('1');
  const { busy, error, run } = useAction();
  const units = /^\d{1,6}(\.\d{1,2})?$/.test(price) ? BigInt(Math.round(Number(price) * 100)) * (DEFAULT_PRICE / 100n) : 0n;

  return (
    <form
      className="card"
      onSubmit={(event) => {
        event.preventDefault();
        void run('Preparing the account…', async (progress) => {
          await ensureAccount(wallet, config, config.asset, progress);
          progress('Opening the inbox on testnet…');
          await goodFaith(config.contract, wallet).openInbox(wallet.address, config.asset, units, clock);
          await onOpened();
        });
      }}
    >
      <h2>Open your inbox</h2>
      <p className="muted">These terms cannot be changed later, so no reporter can be surprised by them.</p>
      <label>
        Deposit per report (test dollars)
        <input value={price} inputMode="decimal" onChange={(e) => setPrice(e.target.value)} />
      </label>
      <label>
        How long you have to answer
        <select value={clock} onChange={(e) => setClock(Number(e.target.value))}>
          {CLOCKS.map(({ seconds, label }) => (
            <option key={seconds} value={seconds}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className="button primary" disabled={!!busy || units <= 0n}>
        Open inbox
      </button>
      <Status busy={busy} error={error} />
    </form>
  );
}

interface Settlement {
  hash: string;
  honest: number;
  spam: number;
  before: bigint;
  after: bigint;
  price: string;
}

function Inbox({ config, session, signOut }: { config: PublicConfig; session: Session; signOut: () => void }) {
  const { wallet, token } = session;
  const address = wallet.address;
  const now = useNow();
  const view = usePolled(
    () =>
      api<{ inbox: PublicInbox | null; reports: InboxReport[] }>('/api/inbox', { token }).catch((failure) => {
        if (failure instanceof ApiError && failure.status === 401) signOut();
        throw failure;
      }),
    token,
  );
  const inbox = view.data?.inbox;
  const balance = usePolled(
    async () => (inbox ? tokenBalance(inbox.asset, address) : null),
    `${address} ${inbox?.asset}`,
    15_000,
  );
  const [marks, setMarks] = useState<Readonly<globalThis.Record<string, 'honest' | 'spam'>>>({});
  const [settlement, setSettlement] = useState<Settlement>();
  const [copied, setCopied] = useState(false);
  const { busy, error, run } = useAction();

  const header = (
    <p className="signed-in">
      Signed in as <Account address={address} />{' '}
      <button type="button" className="link" onClick={signOut}>
        Sign out
      </button>
    </p>
  );
  if (!view.data) {
    return (
      <>
        {header}
        <p className="muted">{view.error ?? 'Reading your inbox from testnet…'}</p>
      </>
    );
  }
  if (!inbox) {
    return (
      <>
        {header}
        <OpenInbox config={config} wallet={wallet} onOpened={view.refresh} />
      </>
    );
  }

  const reports = [...view.data.reports].reverse();
  const open = reports.filter((report) => report.status === 'Held' && report.deadline > now);
  const marked = open.filter((report) => marks[report.id]);
  const overdue = reports.filter((report) => report.status === 'Held' && report.deadline <= now);
  const reportAddress = `${location.origin}/r/${address}`;

  const settle = () =>
    run('Settling on testnet…', async () => {
      const verdicts = marked.map((report) => ({ id: report.id, spam: marks[report.id] === 'spam' }));
      const before = (await tokenBalance(inbox.asset, address)) ?? 0n;
      const { hash } = await goodFaith(config.contract, wallet).settle(address, verdicts);
      const after = (await tokenBalance(inbox.asset, address)) ?? 0n;
      const spam = verdicts.filter((verdict) => verdict.spam).length;
      setSettlement({ hash, spam, honest: verdicts.length - spam, before, after, price: inbox.price });
      setMarks({});
      await Promise.all([view.refresh(), balance.refresh()]);
    });

  return (
    <>
      {header}
      <h1>Your inbox</h1>
      {inbox.demoClock && <DemoClock window={inbox.window} />}
      <section className="card">
        <p>
          Report address:{' '}
          <a href={`/r/${address}`} className="mono wrap" data-testid="report-address">
            {reportAddress}
          </a>{' '}
          <button
            type="button"
            className="link"
            onClick={() => void navigator.clipboard.writeText(reportAddress).then(() => setCopied(true))}
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </p>
        <p>
          Deposit {money(inbox.price)} · you have {duration(inbox.window)} to answer · your balance{' '}
          <strong data-testid="maintainer-balance">{balance.data == null ? '…' : money(balance.data)}</strong>
        </p>
        <Record tally={inbox.tally} price={inbox.price} />
      </section>

      {settlement && (
        <section className="card success" data-testid="settled">
          <h2>Settled in one transaction</h2>
          <p>
            {settlement.honest} honest: {money(BigInt(settlement.honest) * BigInt(settlement.price))} back to
            reporters. {settlement.spam} spam: {money(BigInt(settlement.spam) * BigInt(settlement.price))} to you.
          </p>
          <p>
            Your balance: {money(settlement.before)} → <strong>{money(settlement.after)}</strong>
          </p>
          <TxLink hash={settlement.hash}>See it on the explorer</TxLink>
        </section>
      )}

      <section className="card">
        <h2>Reports</h2>
        {reports.length === 0 && <p className="muted">Nothing yet. Share your report address.</p>}
        <ul className="list">
          {reports.map((report) => {
            const judging = report.status === 'Held' && report.deadline > now;
            return (
              <li key={report.id} data-testid="report">
                <div className="row">
                  <span className="title">{report.title ?? 'Filed directly on chain: no text on this server'}</span>
                  <span className={`badge ${report.status}`}>
                    {report.status === 'Held' && `${money(inbox.price)} held`}
                    {report.status === 'Returned' && 'Honest: returned'}
                    {report.status === 'Kept' && 'Spam: kept'}
                    {report.status === 'TimedOut' && 'Unanswered: returned'}
                  </span>
                </div>
                {report.body && <p className="report-body">{report.body}</p>}
                <p className="muted">
                  from <Account address={report.reporter} />
                  {report.status === 'Held' && (
                    <>
                      {' · '}
                      <TimeLeft deadline={report.deadline} now={now} />
                    </>
                  )}
                  {report.filingTx && (
                    <>
                      {' · '}
                      <TxLink hash={report.filingTx}>filed</TxLink>
                    </>
                  )}
                  {report.releaseTx && (
                    <>
                      {' · '}
                      <TxLink hash={report.releaseTx}>sent back</TxLink>
                    </>
                  )}
                </p>
                {judging && (
                  <fieldset className="verdict">
                    <legend className="visually-hidden">Verdict for {report.title}</legend>
                    {(['honest', 'spam'] as const).map((verdict) => (
                      <label key={verdict} className={marks[report.id] === verdict ? `chosen ${verdict}` : ''}>
                        <input
                          type="radio"
                          name={report.id}
                          checked={marks[report.id] === verdict}
                          onChange={() => setMarks({ ...marks, [report.id]: verdict })}
                        />
                        {verdict === 'honest' ? 'Honest' : 'Spam'}
                      </label>
                    ))}
                  </fieldset>
                )}
              </li>
            );
          })}
        </ul>
        {open.length > 0 && (
          <button
            type="button"
            className="button primary"
            onClick={settle}
            disabled={!!busy || marked.length === 0 || marked.length > 20}
          >
            Settle {marked.length || ''} {marked.length === 1 ? 'report' : 'reports'}
          </button>
        )}
        {marked.length > 20 && <p className="muted">At most 20 in one transaction.</p>}
        {overdue.length > 0 && (
          <p className="muted">
            {overdue.length} past the deadline: you can no longer keep these. They are being sent back.
          </p>
        )}
        <Status busy={busy} error={error ?? view.error} />
      </section>
    </>
  );
}
