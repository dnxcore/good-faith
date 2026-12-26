// The report address: POST a report without a deposit and get HTTP 402 with the price; send it again
// with a signed payment and it is paid, put in escrow and delivered.
import { createHmac } from 'node:crypto';
import { StrKey } from '@stellar/stellar-sdk';
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from '@x402/core/http';
import type { PaymentPayload, PaymentRequirements } from '@x402/core/types';
import type { Request, Response } from 'express';
import type { Inbox } from '../shared/inbox.ts';
import { explain } from '../shared/inbox.ts';
import { duration, isDemoClock, money } from '../shared/format.ts';
import { NETWORK } from '../shared/network.ts';
import { MAX_BODY, MAX_TITLE, reportHash } from '../shared/report.ts';
import type { Facilitator } from './facilitator.ts';
import type { Ledger } from './ledger.ts';
import type { Exclusively } from './queue.ts';
import type { Store, StoredReport } from './store.ts';

export interface FilingDeps {
  ledger: Ledger;
  facilitator: Facilitator;
  store: Store;
  exclusively: Exclusively;
  /** Makes the default nonce of a report sent without one stable across the two requests. */
  nonceSecret: string;
  now: () => number;
  log: (line: string) => void;
}

interface Submission {
  maintainer: string;
  reporter: string;
  title: string;
  body: string;
  nonce: string;
}

class BadRequest extends Error {}

function read(req: Request, nonceSecret: string): Submission {
  const maintainer = String(req.params.maintainer);
  const { title, body, reporter, nonce } = (req.body ?? {}) as Record<string, unknown>;
  const account = (value: unknown) => typeof value === 'string' && StrKey.isValidEd25519PublicKey(value);
  const text = (value: unknown, max: number, name: string) => {
    if (typeof value !== 'string' || !value.trim() || value.length > max) {
      throw new BadRequest(`${name} must be text of 1 to ${max} characters`);
    }
    return value;
  };
  if (!account(maintainer)) throw new BadRequest('the address is not a Stellar account (G…)');
  if (!account(reporter)) {
    throw new BadRequest('reporter must be the Stellar account (G…) that pays and gets the deposit back');
  }
  if (reporter === maintainer) throw new BadRequest('a maintainer cannot file in their own inbox');
  if (nonce !== undefined && (typeof nonce !== 'string' || !/^[0-9a-f]{16,64}$/.test(nonce))) {
    throw new BadRequest('nonce must be 16 to 64 lowercase hex characters');
  }
  const submission = {
    maintainer,
    reporter: reporter as string,
    title: text(title, MAX_TITLE, 'title'),
    body: text(body, MAX_BODY, 'body'),
    nonce: nonce ?? '',
  };
  submission.nonce ||= createHmac('sha256', nonceSecret)
    .update(JSON.stringify(submission))
    .digest('hex')
    .slice(0, 32);
  return submission;
}

export function filingHandler(deps: FilingDeps) {
  const { ledger, facilitator, store, exclusively, now, log } = deps;

  /** Move a paid deposit into escrow. "Anyone may file", so already filed is also success. */
  async function register(res: Response, entry: StoredReport) {
    try {
      let filingTx: string | undefined;
      let failure: unknown;
      try {
        filingTx = (await ledger.file(entry.maintainer, entry.hash, entry.reporter)).hash;
      } catch (error) {
        failure = error;
      }
      const onChain = await ledger.report(entry.id);
      if (!onChain) throw failure ?? new Error('the filing is not visible yet');
      const filed = { ...entry, stage: 'filed' as const, deadline: onChain.deadline, filingTx };
      store.put(filed);
      log(`filed ${entry.id.slice(0, 8)} for ${entry.maintainer.slice(0, 6)}…`);
      return res.status(201).json({
        status: 'filed',
        id: entry.id,
        deadline: onChain.deadline,
        paymentTx: entry.paymentTx,
        filingTx,
      });
    } catch (error) {
      log(`filing ${entry.id.slice(0, 8)} is pending: ${explain(error)}`);
      return res.status(202).json({
        status: 'paid',
        id: entry.id,
        paymentTx: entry.paymentTx,
        message:
          'Your deposit is paid and waits at this report’s own address. The server keeps trying to file it. ' +
          'You can also send the same report again (no second charge), or take the money back with reclaim.',
      });
    }
  }

  async function quote(submission: Submission, inbox: Inbox, id: string, hash: string) {
    const requirements: PaymentRequirements = {
      scheme: 'exact',
      network: NETWORK,
      asset: inbox.asset,
      amount: String(inbox.price),
      payTo: await ledger.depositAddress(submission.maintainer, hash, submission.reporter),
      maxTimeoutSeconds: 120,
      extra: { areFeesSponsored: true, reportId: id },
    };
    return requirements;
  }

  async function demand(
    req: Request,
    res: Response,
    submission: Submission,
    inbox: Inbox,
    requirements: PaymentRequirements,
    report: { id: string; hash: string },
    error: string,
  ) {
    const paymentRequired = {
      x402Version: 2,
      error,
      resource: {
        url: `${req.protocol}://${req.get('host')}${req.originalUrl}`,
        description: `Refundable deposit of ${money(inbox.price)} to file a bug report`,
        mimeType: 'application/json',
      },
      accepts: [requirements],
    };
    res.set('PAYMENT-REQUIRED', encodePaymentRequiredHeader(paymentRequired));
    // The header is what x402 clients read. The body says the same in words, with the record.
    return res.status(402).json({
      ...paymentRequired,
      price: money(inbox.price),
      answerWithin: duration(inbox.window),
      demoClock: isDemoClock(inbox.window),
      rule: `Returned if the report is honest, kept by the maintainer if it is spam. If the maintainer does not answer within ${duration(inbox.window)}, it can only go back to you.`,
      maintainerRecord: await ledger.tally(submission.maintainer),
      report: { ...report, nonce: submission.nonce },
    });
  }

  return async function file(req: Request, res: Response) {
    let submission: Submission;
    try {
      submission = read(req, deps.nonceSecret);
    } catch (error) {
      if (error instanceof BadRequest) return res.status(400).json({ error: error.message });
      throw error;
    }

    const inbox = await ledger.inbox(submission.maintainer);
    if (!inbox) return res.status(404).json({ error: 'there is no inbox at this address' });
    const { maintainer, reporter } = submission;
    const hash = await reportHash({ inbox: maintainer, ...submission });
    const id = await ledger.reportId(maintainer, hash, reporter);
    const requirements = await quote(submission, inbox, id, hash);
    const header = req.get('payment-signature');
    const report = { id, hash };

    let payload: PaymentPayload | undefined;
    if (header) {
      try {
        payload = decodePaymentSignatureHeader(header);
      } catch {
        return res.status(400).json({ error: 'PAYMENT-SIGNATURE is not a valid x402 payload' });
      }
    }

    // One paid request at a time, so the same report can never be charged twice in parallel.
    return exclusively(async () => {
      const entry: StoredReport = {
        ...store.get(id),
        id,
        maintainer,
        reporter,
        hash,
        title: submission.title,
        body: submission.body,
        nonce: submission.nonce,
        receivedAt: store.get(id)?.receivedAt ?? now(),
        stage: store.get(id)?.stage ?? 'paying',
      };

      const onChain = await ledger.report(id);
      if (onChain) {
        // Already in escrow. Keep the text if this server did not have it; charge nothing.
        store.put({
          ...entry,
          stage: onChain.status === 'Held' ? 'filed' : 'closed',
          deadline: onChain.deadline,
        });
        return res.status(200).json({ status: 'filed', id, deadline: onChain.deadline });
      }

      // Paid earlier and never filed: finish the job without asking for money again.
      if ((await ledger.balance(inbox.asset, requirements.payTo)) >= inbox.price) {
        store.put({ ...entry, stage: 'paid' });
        return register(res, { ...entry, stage: 'paid' });
      }

      const refuse = (reason: string) => demand(req, res, submission, inbox, requirements, report, reason);
      if (!payload) return refuse('a refundable deposit is required to file');
      const accepted = payload.accepted;
      if (
        accepted?.payTo !== requirements.payTo ||
        accepted.amount !== requirements.amount ||
        accepted.asset !== requirements.asset
      ) {
        return refuse('the payment does not match the deposit for this report');
      }
      const verified = await facilitator.verify(payload, requirements);
      if (!verified.isValid) return refuse(verified.invalidReason ?? 'invalid payment');
      if (verified.payer !== reporter) return refuse('the deposit must be paid by the reporter account');

      store.put({ ...entry, stage: 'paying' });
      const settlement = await facilitator.settle(payload, requirements);
      // A submission can be reported as failed and still land, so the ledger has the last word.
      if (!settlement.success && (await ledger.balance(inbox.asset, requirements.payTo)) < inbox.price) {
        return refuse(settlement.errorReason ?? 'settlement failed');
      }
      const paid = { ...entry, stage: 'paid' as const, paymentTx: settlement.transaction || undefined };
      store.put(paid);
      res.set('PAYMENT-RESPONSE', encodePaymentResponseHeader(settlement));
      return register(res, paid);
    });
  };
}
