import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { roleResult } from './role-result.ts';
import { ledgerFinding, ledgerNotes, verdictLedger } from './findings-ledger.ts';

export const exceedsInlineSourceVerdict = (value: unknown) => Buffer.byteLength(JSON.stringify(value)) > 8 * 1024;
export const retainedSourceFindings = 'Independent verification rejected the source. Exact findings are retained in the verifier invocation.';
export const retainedSourceEvidence = 'Full independent verification evidence is retained in the verifier invocation.';
/** How many findings of a large verdict the workflow carries for the ledger, which keeps as many notes. */
const ledgerFindingLimit = 40;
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
  {followUps=[],raw=result,checkSuggestions=[],runnerFindings=0}:
  {followUps?:string[];raw?:Record<string,unknown>;checkSuggestions?:string[];/** How many of the first findings are the Runner's own. */runnerFindings?:number}={}) {
  const evidence = Array.isArray(result.evidence) ? result.evidence : [];
  // The Verifier's class and repeat notes feed the ticket's findings ledger; a pass has none.
  // They number the Verifier's own findings, which come after the Runner's.
  const ledger = pass ? [] : ledgerNotes(verdictLedger(result.ledger, result.findings), findings.length - runnerFindings)
    .map(note => ({ ...note, finding: note.finding + runnerFindings }));
  const verdict = { candidate, base, pass, status: pass ? 'passed' : 'rejected', findings, evidence,
    directory: invocation.directory, ...(ledger.length ? { ledger } : {}),...(followUps.length?{followUps}:{}),...(!pass&&checkSuggestions.length?{checkSuggestions}:{}) };
  if (!compact || !exceedsInlineSourceVerdict([findings, evidence])) return verdict;
  assertSourceVerdictArtifact(invocation.directory);
  const listed = findings.slice(0, ledgerFindingLimit), omitted = findings.length - listed.length;
  return { ...verdict, findings: pass ? [] : [retainedSourceFindings], evidence: [retainedSourceEvidence],
    // The ledger still needs the findings that its notes number.
    ...(pass ? {} : { ledgerFindings: [...listed.map(ledgerFinding), ...(omitted ? [`${omitted} more findings are retained in the verifier invocation.`] : [])],
      ledger: ledger.filter(note => note.finding <= listed.length) }),
    verdictSha256: sourceVerdictDigest(raw), ...(structuredBlockers ? { structuredBlockers: true } : {}) };
}

export function readRetainedSourceVerdict(directory: string, expectedDigest: string): Record<string, unknown> {
  assertSourceVerdictArtifact(directory);
  const result = roleResult(directory);
  if (sourceVerdictDigest(result) !== expectedDigest) throw Error('Retained independent verdict changed');
  return result;
}
