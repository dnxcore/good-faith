// What this browser has sent, so a reporter can follow their money (and reclaim it if need be).
export interface SentReport {
  maintainer: string;
  reporter: string;
  id: string;
  hash: string;
  title: string;
  nonce: string;
  paymentTx?: string;
  filingTx?: string;
  message?: string;
}

const KEY = 'good-faith.sent';

const all = (): SentReport[] => JSON.parse(localStorage.getItem(KEY) ?? '[]');

export const loadSent = (maintainer: string) => all().filter((report) => report.maintainer === maintainer);

export function saveSent(report: SentReport) {
  localStorage.setItem(KEY, JSON.stringify([report, ...all().filter((r) => r.id !== report.id)].slice(0, 50)));
}
