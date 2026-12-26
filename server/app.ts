import { StrKey } from '@stellar/stellar-sdk';
import express, { type NextFunction, type Request, type Response } from 'express';
import { explain } from '../shared/inbox.ts';
import { isDemoClock } from '../shared/format.ts';
import { createAuth } from './auth.ts';
import { filingHandler, type FilingDeps } from './filing.ts';
import { FaucetRefused } from './ledger.ts';

export interface PublicConfig {
  contract: string;
  asset: string;
  issuer: string;
  /** The inbox the demo sets up, so the page has somewhere to start. */
  demoInbox?: string;
}

export function createApp(deps: FilingDeps & { config: PublicConfig }) {
  const { ledger, store, config, now, log } = deps;
  const auth = createAuth(now);
  const app = express();
  app.disable('x-powered-by');
  const json = express.json({ limit: '64kb' });

  /** Amounts are bigint, which JSON cannot hold, so they travel as strings. */
  const publicInbox = async (maintainer: string) => {
    const inbox = await ledger.inbox(maintainer);
    if (!inbox) return null;
    return {
      maintainer,
      asset: inbox.asset,
      price: String(inbox.price),
      window: inbox.window,
      demoClock: isDemoClock(inbox.window),
      tally: await ledger.tally(maintainer),
    };
  };

  app.post('/r/:maintainer', json, filingHandler(deps));

  app.get('/api/config', (_req, res) => res.json(config));

  // The public record. No sign-in: it is meant to be read before paying.
  app.get('/api/inboxes/:maintainer', async (req, res) => {
    const { maintainer } = req.params;
    if (!StrKey.isValidEd25519PublicKey(maintainer)) return res.status(400).json({ error: 'not a G… address' });
    const inbox = await publicInbox(maintainer);
    if (!inbox) return res.status(404).json({ error: 'there is no inbox at this address' });
    return res.json(inbox);
  });

  // A report's state, without its text.
  app.get('/api/reports/:id', async (req, res) => {
    const { id } = req.params;
    if (!/^[0-9a-f]{64}$/.test(id)) return res.status(400).json({ error: 'not a report id' });
    const report = await ledger.report(id);
    const entry = store.get(id);
    if (!report && !entry) return res.status(404).json({ error: 'no such report' });
    return res.json({
      id,
      status: report?.status ?? 'Unfiled',
      deadline: report?.deadline,
      paymentTx: entry?.paymentTx,
      filingTx: entry?.filingTx,
      releaseTx: entry?.releaseTx,
    });
  });

  app.post('/api/auth/challenge', json, (req, res) => {
    const message = auth.challenge(String(req.body?.address));
    if (!message) return res.status(400).json({ error: 'not a G… address' });
    return res.json({ message });
  });

  app.post('/api/auth', json, async (req, res) => {
    const session = await auth.signIn(String(req.body?.message), String(req.body?.signature));
    if (!session) return res.status(401).json({ error: 'the signature does not match, or the challenge expired' });
    return res.json(session);
  });

  // The maintainer's inbox: what is on chain, with the texts this server received.
  app.get('/api/inbox', async (req, res) => {
    const maintainer = auth.account(req.get('authorization')?.replace(/^Bearer /, '') ?? '');
    if (!maintainer) return res.status(401).json({ error: 'sign in first' });
    const inbox = await publicInbox(maintainer);
    if (!inbox) return res.json({ inbox: null, reports: [] });
    const reports = (await ledger.reports(maintainer)).map((report) => {
      const entry = store.get(report.id);
      return {
        ...report,
        title: entry?.title,
        body: entry?.body,
        paymentTx: entry?.paymentTx,
        filingTx: entry?.filingTx,
        releaseTx: entry?.releaseTx,
      };
    });
    return res.json({ inbox, reports });
  });

  app.post('/api/faucet', json, async (req, res) => {
    const address = String(req.body?.address);
    if (!StrKey.isValidEd25519PublicKey(address)) return res.status(400).json({ error: 'not a G… address' });
    try {
      const { hash, amount } = await deps.exclusively(() => ledger.faucet(address));
      return res.json({ hash, amount: String(amount) });
    } catch (error) {
      if (error instanceof FaucetRefused) return res.status(409).json({ error: error.message });
      throw error;
    }
  });

  app.use('/api', (_req, res) => res.status(404).json({ error: 'no such endpoint' }));

  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);
    const status = (error as { status?: number }).status;
    if (status && status < 500) return res.status(status).json({ error: 'the request body is not valid JSON' });
    log(`error: ${explain(error)}`);
    return res.status(502).json({ error: 'the ledger could not be reached; nothing is assumed paid' });
  });

  return app;
}
