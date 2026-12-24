import { join } from 'node:path';
import { GitDelivery } from '../project/git.ts';
import { namesCandidate, readRetainedSourceVerdict, type SourceVerdictReference } from './source-verdict.ts';

export interface SourceRejection {
  candidate: string;
  directory: string;
  findings: string[];
  verdictSha256?: string;
  structuredBlockers?: boolean;
  verdictReferences?: SourceVerdictReference[];
}

export async function sourceRepairReview(cwd: string, candidate: string, rejected: SourceRejection) {
  const {candidate: rejectedCandidate, directory, findings, verdictSha256, structuredBlockers, verdictReferences} = rejected;
  if (candidate === rejectedCandidate || !await new GitDelivery().hasCommitAncestor(cwd, rejectedCandidate, candidate)) return;
  const references = verdictReferences ?? (verdictSha256 ? [{directory, verdictSha256}] : []);
  for (const reference of references) {
    try {
      if (!namesCandidate(readRetainedSourceVerdict(reference.directory, reference.verdictSha256).candidate, rejectedCandidate)) return;
    } catch {
      return; // A full review can establish current evidence when the prior receipt is unavailable.
    }
  }
  return {
    rejectedCandidate, candidate,
    diff: ['git', '--no-pager', '--no-replace-objects', 'diff', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none',
      rejectedCandidate, candidate, '--'],
    verdict: join(directory, 'stdout.log'),
    ...(verdictReferences ? { verdicts: verdictReferences.map(({directory, ...reference}) => ({...reference, verdict: join(directory, 'stdout.log')})) } : {}),
    ...(verdictSha256 ? {verdictSha256, ...(structuredBlockers ? {structuredBlockers: true} : {})} : {findings}),
  };
}

export const repairReviewInstructions =
  'Review the prior independent rejection, the exact Git diff in repairReview, and behavior directly affected by the repair. ' +
  'Use the retained verdict as evidence and reuse assessments that still apply. Where structuredBlockers is true, read the BLOCKER entries in mvpReview.findings. ' +
  'Check every outstanding blocker, include any material blocker found in the current review, and keep unrelated nonblocking observations as follow-ups. ' +
  'Repeat in `followUps`, word for word, each wrong-result note of that verdict that still holds. ' +
  'Return an independent verdict for the current candidate with the required evidence and bindings.';
