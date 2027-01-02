import {isDeepStrictEqual} from 'node:util';
import {ApplicationFailure} from '@temporalio/activity';
import {readInvocationInput,retainInvocationInput} from '../contracts/invocation-input.ts';
import {bindSourceMvpReview} from '../agents/copilot.ts';
import {handInInvariants,scopeVerifierArchitecture} from '../checks/architecture.ts';
import {repairReviewInstructions,sourceRepairReview} from '../checks/source-repair-review.ts';
import {isContributionInput,sourceVerificationInput} from './contribution-context.ts';
import {bindContributionReview} from './assignments.mjs';
import {amendedCriteriaGuidance,amendmentMarker} from '../work/ticket-verdict.ts';
import {fileScopeImpact} from '../checks/change-impact.ts';
import {measureChanges} from '../checks/measure-changes.ts';
import {MEASURE_GUIDANCE} from '../checks/measure-verdict.ts';
import {LEDGER_HEADER} from '../checks/findings-ledger.ts';
import {reviewGuideSection} from '../checks/review-guide.ts';
import {roleResult} from '../checks/role-result.ts';
import {GitDelivery} from '../project/git.ts';
import {cancelledSiblings,cancelledWorkReview} from './cancelled-work.ts';
import {hostedResult} from './remote-writer-activity.ts';

/**
 * What a Developer that hands in its work still has to be told (#1209): see `handInInvariants`. Nothing when it returned no candidate
 * (a wait, a delegation or a ruling request), when a hosted Developer did, whose brief lists them already, or when its change cannot be
 * read, which the capture of the candidate reports. Uncommitted files don't stop it: the turn that follows can commit them.
 */
export async function invariantsAtHandIn(assigned,directory,base,given){
  try{
    if(hostedResult(directory))return {applied:[],missing:[]};
    const returned=roleResult(directory);
    if(typeof returned.candidate!=='string'||['waiting','assignments','rulingRequest'].some(field=>returned[field]!==undefined))return {applied:[],missing:[]};
    const head=await new GitDelivery().command(assigned.cwd,'rev-parse','HEAD');
    return handInInvariants(readInvocationInput(assigned)??'',assigned.cwd,base,head,given);
  }catch{return {applied:[],missing:[]};}
}

export async function prepareSourceVerification(invocation,context,sourceMvp,contribution,readReceipts){
  // Outside the try: an unanswered query repeats the Activity instead of ending the review.
  const cancelled=cancelledWorkReview(await cancelledSiblings(context.siblings,readReceipts));
  try{
    if(sourceMvp&&(sourceMvp.binding.candidate!==context.candidate||sourceMvp.binding.base!==context.base||
       sourceMvp.binding.policyHash!==context.policyHash))throw Error('Source MVP review binding differs from verification context');
    const {stdinArtifact:_,...launch}=invocation;
    const contributions=context.contributions;
    // The guide is Verifier input read here at review time, not part of the recorded candidate context.
    const {rejectedReview,reviewGuide,siblings:_siblings,...current}=context;
    const repairReview=rejectedReview&&await sourceRepairReview(invocation.cwd,current.candidate,rejectedReview);
    // The Verifier answers only for the invariants in the scope of the candidate it judges.
    const read=readInvocationInput(invocation);
    const input=read&&context.base&&context.candidate?scopeVerifierArchitecture(read,invocation.cwd,context.base,context.candidate):read;
    const original=contribution?bindContributionReview(input,context.base):input;
    const bound=sourceMvp?bindSourceMvpReview(original??'',sourceMvp.binding,sourceMvp.acceptance):original;
    const instructions=repairReview?repairReviewInstructions:context.reconciledReview?
      'Use reconciledReview as prior independent evidence. Inspect the target and candidate deltas and their effect on the accepted requirements. Return a current verdict for the bound candidate and base.':undefined;
    const guide=reviewGuide&&reviewGuideSection(invocation.cwd,context.base);
    // Changes to the tests, build or limits this candidate is judged by, which the Verifier answers for one by one (#1183).
    const measures=context.base&&context.candidate?measureChanges(invocation.cwd,context.base,context.candidate):[];
    const guidance=[instructions,cancelled,guide,sourceMvp&&bound?.includes(amendmentMarker)?amendedCriteriaGuidance:undefined,measures.length?MEASURE_GUIDANCE:undefined,
      context.narrowedAcceptance?'Use narrowedAcceptance as the current acceptance. For each item, in order, report met and a note with evidence from this candidate.':undefined,
      contribution?'For each finding, cite where the fix belongs as a repository-relative file:line. Put supporting locations in evidence.':undefined].filter(Boolean);
    const stdin=sourceVerificationInput(guidance.length?(bound??'')+'\n\n'+guidance.join('\n\n'):bound,
      contributions,{...current,impact:fileScopeImpact(current.impact,current.lessonScopeExempt),
        contributions,...(measures.length?{measureChanges:measures}:{}),...(repairReview?{repairReview}:{})});
    // The Verifier reads the logs, coverage and running-app evidence of these checks, which lie outside its worktree.
    const checkOutput=[...new Set((context.checks??[]).map(check=>check.directory).filter(Boolean))];
    const sources=launch.mvpReadSources;
    return retainInvocationInput({...launch,stdin,...(checkOutput.length?{mvpReadSources:{...sources,
      directories:[...new Set([...sources?.directories??[],...checkOutput])]}}:{})});
  }catch(error){return {finding:`Source verifier input is unresolved: ${error.message}`};}
}

export function assertRetainedContributionInvocation(expected,actual){
  // The purpose only labels the run in the usage report: a retry carries one, the checkpoint it is compared with does not.
  const {stdin,stdinArtifact,purpose:_expectedLabel,...identity}=expected;
  const {stdin:actualStdin,stdinArtifact:actualArtifact,purpose:_actualLabel,...actualIdentity}=actual;
  // A mismatch is permanent: retrying the same comparison can never succeed.
  if(!isDeepStrictEqual(actualIdentity,identity))throw ApplicationFailure.nonRetryable('Resume invocation identity does not match retained execution','RetainedInvocationMismatch');
  const sameArtifact=isDeepStrictEqual(stdinArtifact,actualArtifact);
  const valid=sameArtifact?(actualStdin===stdin||isContributionInput(stdin,actualStdin)||withTicketLedger(stdin,actualStdin))
    :actualArtifact&&actualStdin===undefined&&isContributionInput(readInvocationInput(expected),readInvocationInput(actual));
  if(!valid)throw ApplicationFailure.nonRetryable('Resume original instructions differ from the retained invocation','RetainedInvocationMismatch');
}

// A ticket attempt launches with the current findings ledger appended to its retained instructions.
function withTicketLedger(original,actual){
  if(typeof actual!=='string'||!actual.startsWith((original??'')+LEDGER_HEADER))return false;
  try{return Array.isArray(JSON.parse(actual.slice((original??'').length+LEDGER_HEADER.length))?.entries);}catch{return false;}
}
