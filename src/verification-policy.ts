import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Project } from './project.ts';
import { invocationTimeouts } from './timeouts.ts';

const sources = ['./serialized-check.ts', './serialized-check-cli.ts', './recovery-evidence.ts', './recovery-evidence-cli.ts',
  '../scripts/windows-job.cs', './merge-preservation.ts',
  // The Linux stand-in for the Windows helper binds Linux receipts only, so Windows hashes stay as they were.
  ...process.platform === 'linux' ? ['./linux-job.ts', './linux-job-cli.ts', './linux-process-identity.ts'] : []];

/** Binds receipts and verdicts to the required commands, deadlines and the Factory code that runs them. */
export function verificationPolicyHash(project: Pick<Project, 'checks' | 'ciChecks' | 'codebaseMemory' | 'timeouts' | 'cleanChecks'>): string {
  const hash = createHash('sha256').update(JSON.stringify({ checks: project.checks, codebaseMemory: project.codebaseMemory,
    timeouts: invocationTimeouts(project), cleanChecks:project.cleanChecks!==false,
    ...(project.ciChecks?.length?{ciChecks:project.ciChecks}:{}) }));
  for (const source of sources) {
    const built = source.startsWith('../') ? '../' + source : '../../src/' + source.slice(2);
    hash.update(readFileSync(new URL(import.meta.url.endsWith('.ts') ? source : built, import.meta.url)));
  }
  return hash.digest('hex');
}
