import { toHex } from './bytes.ts';

// The report itself stays off chain. What goes on chain is SHA-256 over this exact encoding.
export interface ReportText {
  /** The maintainer's account. */
  inbox: string;
  /** The account that pays the deposit and gets it back. */
  reporter: string;
  title: string;
  body: string;
  /** Random, so that nobody can guess a report from its hash. */
  nonce: string;
}

export const MAX_TITLE = 200;
export const MAX_BODY = 20_000;

export async function reportHash(report: ReportText): Promise<string> {
  const encoded = JSON.stringify([
    'good-faith/report/v1',
    report.inbox,
    report.reporter,
    report.title,
    report.body,
    report.nonce,
  ]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(encoded));
  return toHex(new Uint8Array(digest));
}

export const randomNonce = () => toHex(crypto.getRandomValues(new Uint8Array(16)));
