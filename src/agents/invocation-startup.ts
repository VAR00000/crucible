import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Invocation } from './herdr.ts';
import { publishInvocationArtifact } from '../contracts/invocation-input.ts';

type Identity = Pick<Invocation, 'id' | 'directory'>;
type Decision = 'launch' | 'cancel';
const startupPath = (directory: string) => join(directory, 'invocation-startup.json');

export function hasNativeLaunchEvidence(directory: string): boolean {
  return ['started.json', 'child.json', 'result.json', 'deadline.json', 'tree-stop-error.json', 'containment.json']
    .some(name => existsSync(join(directory, name)));
}

export function invocationStartupDecision({ id, directory }: Identity): Decision | undefined {
  let bytes: string;
  try { bytes = readFileSync(startupPath(directory), 'utf8'); }
  catch (error) {
    // ENOTDIR: a parent folder is a file, so there is no record either (#1171).
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return;
    throw error;
  }
  const record = JSON.parse(bytes);
  if (record.id !== id || (record.decision !== 'launch' && record.decision !== 'cancel'))
    throw Error('Invocation startup identity mismatch');
  return record.decision;
}

export function claimInvocationStartup(invocation: Identity, decision: Decision): boolean {
  mkdirSync(invocation.directory, { recursive: true });
  if (publishInvocationArtifact(startupPath(invocation.directory), JSON.stringify({ id: invocation.id, decision }))) return true;
  return invocationStartupDecision(invocation) === 'cancel' && decision === 'cancel';
}
