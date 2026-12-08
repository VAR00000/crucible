import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { roleResult } from './role-result.ts';
import { ledgerNotes, verdictLedger } from './findings-ledger.ts';

export const exceedsInlineSourceVerdict = (value: unknown) => Buffer.byteLength(JSON.stringify(value)) > 8 * 1024;
export const retainedSourceFindings = 'Independent verification rejected the source. Exact findings are retained in the verifier invocation.';
export const retainedSourceEvidence = 'Full independent verification evidence is retained in the verifier invocation.';
export interface SourceVerdictReference { directory: string; verdictSha256: string; structuredBlockers?: boolean }
const sourceVerdictDigest = (result: unknown) => createHash('sha256').update(JSON.stringify(result)).digest('hex');

function assertSourceVerdictArtifact(directory: string): void {
  if (!lstatSync(directory).isDirectory() || !lstatSync(join(directory, 'stdout.log')).isFile()) {
    throw Error('Source verdict must be a regular file in its invocation directory');
  }
}

/** A verdict names the candidate by its full hash or a hash prefix of at least 7 characters (as `git log --oneline` prints it). */
export function namesCandidate(reported: unknown, candidate: string): boolean {
  return typeof reported === 'string' && /^[a-f0-9]{7,64}$/i.test(reported) && candidate.toLowerCase().startsWith(reported.toLowerCase());
}

export function sourceVerdict(invocation: { directory: string }, candidate: string, base: string, pass: boolean,
  findings: string[], result: Record<string, unknown>, compact: boolean, structuredBlockers = false,
  {followUps=[],raw=result,checkSuggestions=[]}:{followUps?:string[];raw?:Record<string,unknown>;checkSuggestions?:string[]}={}) {
  const evidence = Array.isArray(result.evidence) ? result.evidence : [];
  // The Verifier's class and repeat notes feed the ticket's findings ledger; a pass has none.
  const ledger = pass ? [] : ledgerNotes(verdictLedger(result.ledger, result.findings), findings.length);
  const verdict = { candidate, base, pass, status: pass ? 'passed' : 'rejected', findings, evidence,
    directory: invocation.directory, ...(ledger.length ? { ledger } : {}),...(followUps.length?{followUps}:{}),...(!pass&&checkSuggestions.length?{checkSuggestions}:{}) };
  if (!compact || !exceedsInlineSourceVerdict([findings, evidence])) return verdict;
  assertSourceVerdictArtifact(invocation.directory);
  return { ...verdict, findings: pass ? [] : [retainedSourceFindings], evidence: [retainedSourceEvidence],
    verdictSha256: sourceVerdictDigest(raw), ...(structuredBlockers ? { structuredBlockers: true } : {}) };
}

export function readRetainedSourceVerdict(directory: string, expectedDigest: string): Record<string, unknown> {
  assertSourceVerdictArtifact(directory);
  const result = roleResult(directory);
  if (sourceVerdictDigest(result) !== expectedDigest) throw Error('Retained independent verdict changed');
  return result;
}
