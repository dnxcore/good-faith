import { api, type PublicConfig, type PublicInbox } from '../api.ts';
import { money } from '../../../shared/format.ts';
import { explorer } from '../../../shared/network.ts';
import { DemoClock, Link, Record, usePolled } from '../ui/common.tsx';

export function Home({ config }: { config: PublicConfig }) {
  const demo = config.demoInbox;
  const { data } = usePolled(() => api<PublicInbox>(`/api/inboxes/${demo}`), demo ?? '');
  return (
    <>
      <section className="hero">
        <h1>A small deposit on every bug report. Honest ones get it back.</h1>
        <p className="lead">
          A machine can write a convincing bug report that takes a person real time to disprove. Good Faith puts a refundable
          deposit on the report address: paid over HTTP 402, held by a Stellar contract, not by the
          maintainer and not by us.
        </p>
      </section>

      <ol className="steps">
        <li>
          <strong>File.</strong> Without a deposit the report address answers <code>402</code> with the price
          and the maintainer's record. With one, the report lands in the inbox.
        </li>
        <li>
          <strong>Judge.</strong> The maintainer marks reports honest or spam and settles them together, in one
          transaction.
        </li>
        <li>
          <strong>Or do nothing.</strong> After 14 days a silent maintainer can no longer keep the money, and
          anyone can send it back.
        </li>
      </ol>

      {demo && (
        <section className="card">
          <h2>Try it on the demo maintainer</h2>
          {data ? (
            <>
              {data.demoClock && <DemoClock window={data.window} />}
              <p>
                Deposit: <strong>{money(data.price)}</strong> (test money). The record so far:
              </p>
              <Record tally={data.tally} price={data.price} />
            </>
          ) : (
            <p className="muted">Reading the record from testnet…</p>
          )}
          <p className="actions">
            <Link to={`/r/${demo}`} className="button primary">
              File a report
            </Link>
            <Link to="/inbox" className="button">
              Open the maintainer's inbox
            </Link>
          </p>
        </section>
      )}

      <p className="muted">
        Stellar testnet only. Contract{' '}
        <a href={explorer.contract(config.contract)} target="_blank" rel="noreferrer" className="mono">
          {config.contract.slice(0, 8)}…
        </a>
        . The dollar here is our own test token and is worth nothing.
      </p>
    </>
  );
}
