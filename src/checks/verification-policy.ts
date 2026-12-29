import {leanCli} from './lean.ts';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Project } from '../project/project.ts';
import { invocationTimeouts } from '../platform/timeouts.ts';

const sources = ['./serialized-check.ts', '../serialized-check-cli.ts', './recovery-evidence.ts', '../recovery-evidence-cli.ts',
  '../../scripts/windows-job.cs', '../project/merge-preservation.ts',
  // The Linux helper, in place of the Windows one, binds Linux receipts only, so Windows hashes stay as they were.
  ...process.platform === 'linux' ? ['../platform/linux-job.ts', '../linux-job-cli.ts', '../platform/linux-process-identity.ts'] : []];

/** Binds receipts and verdicts to the required commands, deadlines and the Factory code that runs them. */
export function verificationPolicyHash(project: Pick<Project, 'checks' | 'ciChecks' | 'codebaseMemory' | 'timeouts' | 'cleanChecks'>): string {
  const hash = createHash('sha256').update(JSON.stringify({ checks: project.checks, codebaseMemory: project.codebaseMemory,
    timeouts: invocationTimeouts(project), cleanChecks:project.cleanChecks!==false,
    ...(project.ciChecks?.length?{ciChecks:project.ciChecks}:{}) }));
  // The built module lives in dist/src/checks/; the hash binds the source files either way.
  const folder = new URL('checks/', new URL(import.meta.url.endsWith('.ts') ? '../' : '../../../src/', import.meta.url));
  for (const source of sources) {
    hash.update(readFileSync(new URL(source, folder)));
  }
  if(project.checks.some(check=>check.args[0]===leanCli)){
    for(const source of ['./lean.ts','../lean-check-cli.ts'])hash.update(readFileSync(new URL(source,folder)));
  }
  return hash.digest('hex');
}
