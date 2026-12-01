import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { publishInvocationArtifact, readScopedInvocationArtifact } from './invocation-input.ts';
import { TEMPORAL_ISSUE_SOURCE_UNAVAILABLE } from './temporal-evidence-signatures.ts';
import type { Intake } from './store.ts';

export interface IssueRequest { url: string; message: number }
export interface IssueSource extends IssueRequest {
  status: 'read' | 'unavailable';
  observedAt: string;
  invocation: string;
  directory: string;
  file?: string;
  sha256?: string;
  title?: string;
  error?: string;
}

export function validateSourceArtifact(source: IssueSource, directory = source.directory) {
  if (source.status === 'unavailable' && source.file === undefined && source.sha256 === undefined) return;
  if (source.status !== 'read') throw new Error('Temporal source read has an invalid artifact status');
  const bytes = readScopedInvocationArtifact(directory, source.file, 'issue.json', 'Temporal source artifact');
  if (source.sha256 === undefined) {
    const output = readScopedInvocationArtifact(directory, join(directory, 'stdout.log'), 'stdout.log', 'Temporal source command output');
    if (bytes.toString('utf8') === JSON.stringify(JSON.parse(output.toString('utf8')), null, 2)) return;
  } else if (createHash('sha256').update(bytes).digest('hex') === source.sha256) {
    return;
  }
  throw new Error('Retained Temporal source artifact was changed');
}

export function assertTemporalIssueSources(sources: readonly IssueSource[] | undefined, operation: string) {
  for (const source of sources ?? []) {
    try { validateSourceArtifact(source); }
    catch (cause) {
      throw Object.assign(new Error(`Retained Temporal issue source failed validation for ${operation}: ${source.url}`, { cause }),
        { code: TEMPORAL_ISSUE_SOURCE_UNAVAILABLE });
    }
  }
}

export function temporalIssueSourceViews(sources: readonly IssueSource[] | undefined) {
  return sources?.map(source => {
    try {
      validateSourceArtifact(source);
      return source;
    } catch {
      const { url, message, invocation, observedAt } = source;
      return { url, message, invocation, observedAt, status: 'unavailable' as const,
        error: 'Retained issue artifact failed validation' };
    }
  });
}
export type IssueCommand = (url: string) => { executable: string; args: string[] };

export const githubIssueCommand: IssueCommand = url => ({ executable: process.env.GH_EXECUTABLE ?? 'gh.exe',
  args: ['issue', 'view', url, '--json', 'url,number,title,body,comments,state,updatedAt'] });

export function nextIssue(intake: Intake): IssueRequest | undefined {
  const supplied = new Map<string, number>();
  for (const [index, message] of intake.messages.entries()) {
    if (message.role !== 'user' || index < (intake.continuationMessageIndex ?? 0)) continue;
    for (const match of message.content.matchAll(/https:\/\/[^\s<>"']+/g)) {
      try {
        const url = new URL(match[0].replace(/[\]),.;!?]+$/, ''));
        if (url.username || url.password || !/^\/[^/]+\/[^/]+\/issues\/[1-9]\d*\/?$/.test(url.pathname)) continue;
        url.search = ''; url.hash = ''; url.pathname = url.pathname.replace(/\/$/, '');
        supplied.set(url.href, index);
      } catch { /* Non-URL prose remains available to the intake conversation. */ }
    }
  }
  for (const [url, message] of supplied) {
    if (!intake.sources?.some(source => source.url === url && source.message === message)) return { url, message };
  }
}

export function retainIssue(request: IssueRequest, invocation: string, directory: string, outcome: { state: string; exitCode?: number },
  { retainDigest = false } = {}): IssueSource {
  const source: IssueSource = { ...request, invocation, directory, status: 'unavailable', observedAt: new Date().toISOString() };
  try {
    if (outcome.state !== 'completed' || outcome.exitCode !== 0) throw new Error(`Issue read ${outcome.state}, exit ${outcome.exitCode}`);
    const stdout = join(directory, 'stdout.log');
    if (retainDigest && (!lstatSync(directory).isDirectory() || !lstatSync(stdout).isFile())) {
      throw new Error('Issue command output must be a regular file in its invocation directory');
    }
    const value = JSON.parse(readFileSync(stdout, 'utf8'));
    if (typeof value.title !== 'string' || typeof value.body !== 'string' || typeof value.url !== 'string'
      || !Number.isSafeInteger(value.number) || value.number < 1 || !Array.isArray(value.comments)
      || value.comments.some((comment: any) => typeof comment?.body !== 'string')) throw new Error('Incomplete issue response');
    const file = join(directory, 'issue.json');
    const bytes = Buffer.from(JSON.stringify(value, null, 2));
    if (!retainDigest) {
      writeFileSync(file, bytes);
      return { ...source, status: 'read', file, title: value.title };
    }
    publishInvocationArtifact(file, bytes);
    const retained = lstatSync(file);
    if (!retained.isFile() || !readFileSync(file).equals(bytes)) throw new Error('Retained issue artifact changed');
    return { ...source, status: 'read', file, title: value.title, observedAt: retained.mtime.toISOString(),
      sha256: createHash('sha256').update(bytes).digest('hex') };
  } catch (error) {
    const stderr = join(directory, 'stderr.log');
    const reason = existsSync(stderr) && (!retainDigest || (lstatSync(directory).isDirectory() && lstatSync(stderr).isFile()))
      ? readFileSync(stderr, 'utf8').trim().slice(-2000) : '';
    return { ...source, error: `${String(error)}${reason ? `: ${reason}` : ''}. Inspect the retained command output; paste the issue text or resend its URL after restoring access.` };
  }
}
