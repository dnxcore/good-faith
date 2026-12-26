import { useEffect, useState } from 'react';
import { api, type PublicConfig } from './api.ts';
import { Home } from './pages/Home.tsx';
import { InboxPage } from './pages/InboxPage.tsx';
import { ReportPage } from './pages/ReportPage.tsx';
import { Link, usePolled } from './ui/common.tsx';

function usePath() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const changed = () => setPath(location.pathname);
    addEventListener('popstate', changed);
    return () => removeEventListener('popstate', changed);
  }, []);
  return path;
}

export function App() {
  const path = usePath();
  const { data: config, error } = usePolled(() => api<PublicConfig>('/api/config'), 'config', 60_000);
  const report = /^\/r\/(G[A-Z2-7]{55})\/?$/.exec(path)?.[1];

  return (
    <>
      <header>
        <Link to="/" className="brand">
          Good Faith
        </Link>
        <span className="testnet">Stellar testnet</span>
        <nav>
          <Link to="/inbox">Maintainer inbox</Link>
        </nav>
      </header>
      <main>
        {!config && <p className="muted">{error ?? 'Loading…'}</p>}
        {config && path === '/' && <Home config={config} />}
        {config && path === '/inbox' && <InboxPage config={config} />}
        {config && report && <ReportPage key={report} config={config} maintainer={report} />}
        {config && path !== '/' && path !== '/inbox' && !report && (
          <section className="card">
            <h1>Nothing here</h1>
            <p>
              A report address looks like <code>/r/G…</code>. <Link to="/">Go to the start</Link>.
            </p>
          </section>
        )}
      </main>
    </>
  );
}
