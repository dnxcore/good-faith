import type { PublicConfig } from '../../server/app.ts';
import type { ReportStatus, Tally } from '../../shared/inbox.ts';

export type { PublicConfig };

export interface PublicInbox {
  maintainer: string;
  asset: string;
  price: string;
  window: number;
  demoClock: boolean;
  tally: Tally;
}

export interface InboxReport {
  id: string;
  reporter: string;
  status: ReportStatus;
  filedAt: number;
  deadline: number;
  title?: string;
  body?: string;
  paymentTx?: string;
  filingTx?: string;
  releaseTx?: string;
}

export interface ReportState {
  id: string;
  status: ReportStatus | 'Unfiled';
  /** For an unfiled report: whether its deposit address still holds the money. Worked out in the page. */
  paid?: boolean;
  deadline?: number;
  paymentTx?: string;
  filingTx?: string;
  releaseTx?: string;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, init?: RequestInit & { token?: string }): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body) headers['content-type'] = 'application/json';
  if (init?.token) headers.authorization = `Bearer ${init.token}`;
  const response = await fetch(path, { ...init, headers });
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new ApiError(response.status, body.error ?? `the server answered ${response.status}`);
  return body;
}

export const post = <T>(path: string, value: unknown) =>
  api<T>(path, { method: 'POST', body: JSON.stringify(value) });
