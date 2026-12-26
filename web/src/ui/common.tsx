import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { countdown, duration, money, short } from '../../../shared/format.ts';
import { explain, type Tally } from '../../../shared/inbox.ts';
import { explorer } from '../../../shared/network.ts';

export function go(path: string) {
  history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
  scrollTo(0, 0);
}

export function Link({ to, children, className }: { to: string; children: ReactNode; className?: string }) {
  return (
    <a
      href={to}
      className={className}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey) return;
        event.preventDefault();
        go(to);
      }}
    >
      {children}
    </a>
  );
}

export const TxLink = ({ hash, children }: { hash: string; children: ReactNode }) => (
  <a href={explorer.tx(hash)} target="_blank" rel="noreferrer">
    {children} ↗
  </a>
);

export const Account = ({ address }: { address: string }) => (
  <a href={explorer.account(address)} target="_blank" rel="noreferrer" className="mono" title={address}>
    {short(address)}
  </a>
);

export function DemoClock({ window }: { window: number }) {
  return (
    <p className="demo-clock" role="note">
      <strong>Demo clock.</strong> This inbox answers within {duration(window)}. The real rule, and the default,
      is 14 days.
    </p>
  );
}

/** What this maintainer has done with deposits so far: the thing to read before paying. */
export function Record({ tally, price }: { tally: Tally; price: string }) {
  const waiting = tally.filed - tally.returned - tally.kept - tally.timedOut;
  const cell = (label: string, count: number, tone: string, note: string) => (
    <div className={`stat ${tone}`}>
      <span className="stat-count" data-testid={`record-${label.toLowerCase().replaceAll(' ', '-')}`}>
        {count}
      </span>
      <span className="stat-label">{label}</span>
      <span className="stat-note">{note}</span>
    </div>
  );
  return (
    <div className="record" aria-label="This maintainer's record">
      {cell('Returned', tally.returned, 'good', `${money(BigInt(tally.returned) * BigInt(price))} back to reporters`)}
      {cell('Kept', tally.kept, 'bad', `${money(BigInt(tally.kept) * BigInt(price))} to the maintainer`)}
      {cell('Never answered', tally.timedOut, 'quiet', 'deadline passed, money went back')}
      {cell('Waiting', waiting, 'quiet', 'deposit still held')}
    </div>
  );
}

/** Seconds since 1970, updating every second. */
export function useNow() {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export const TimeLeft = ({ deadline, now }: { deadline: number; now: number }) =>
  deadline > now ? <>{countdown(deadline - now)} left</> : <>deadline passed</>;

/** Run `load` now, every `everyMs`, and whenever asked. */
export function usePolled<T>(load: () => Promise<T>, key: string, everyMs = 5000) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const latest = useRef(load);
  latest.current = load;
  const run = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++run.current;
    try {
      const value = await latest.current();
      if (mine !== run.current) return;
      setData(value);
      setError(undefined);
    } catch (failure) {
      if (mine === run.current) setError(explain(failure));
    }
  }, []);
  useEffect(() => {
    setData(undefined);
    void refresh();
    const timer = setInterval(() => void refresh(), everyMs);
    return () => {
      clearInterval(timer);
      run.current += 1;
    };
  }, [key, everyMs, refresh]);
  return { data, error, refresh };
}

/** A button's work: what it is doing now, and what went wrong. */
export function useAction() {
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const run = useCallback(async (label: string, task: (progress: (step: string) => void) => Promise<void>) => {
    setBusy(label);
    setError(undefined);
    try {
      await task(setBusy);
    } catch (failure) {
      setError(explain(failure));
    } finally {
      setBusy(undefined);
    }
  }, []);
  return { busy, error, run };
}

export function Status({ busy, error }: { busy?: string; error?: string }) {
  return (
    <>
      {busy && (
        <p className="busy" role="status">
          <span className="spinner" aria-hidden /> {busy}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
