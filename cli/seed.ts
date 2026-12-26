// The demo's two waiting reports, filed by two agents through the report address like anyone else.
import { goodFaith } from '../shared/inbox.ts';
import { keypairWallet } from '../shared/wallet.ts';
import { fileReport } from './reporter.ts';
import { localKey, type LocalDeployment } from './state.ts';

export const SEED_REPORTS = [
  {
    key: 'agent-careful',
    title: 'parse_range() reads past the buffer on "bytes=5-"',
    body: 'Steps: call parse_range("bytes=5-", 4). Expected: an error. Actual: it reads index 4 of a 4-byte buffer. Tested on the current main branch with AddressSanitizer; the trace points at the end-offset branch.',
  },
  {
    key: 'agent-noisy',
    title: 'CRITICAL: possible remote code execution (urgent)',
    body: 'Our analysis indicates that the library may be vulnerable to remote code execution due to insufficient validation in several functions. We strongly recommend an immediate fix and a CVE assignment.',
  },
] as const;

/** File the two demo reports unless some are already waiting. */
export async function seed(origin: string, deployment: LocalDeployment, log: (line: string) => void) {
  const contract = goodFaith(deployment.contract);
  const waiting = (await contract.reports(deployment.demoInbox)).filter(
    (report) => report.status === 'Held' && report.deadline > Date.now() / 1000 + 60,
  );
  if (waiting.length >= 2) {
    log(`The demo inbox already has ${waiting.length} reports waiting.`);
    return;
  }
  log('Filing two demo reports over x402 (about half a minute)…');
  for (const { key, title, body } of SEED_REPORTS) {
    const filed = await fileReport({
      reportUrl: `${origin}/r/${deployment.demoInbox}`,
      title,
      body,
      wallet: keypairWallet(localKey(key).secret()),
      contractId: deployment.contract,
    });
    log(`  filed "${title}" (${filed.status})`);
  }
}
