// The final goal review a ticket workflow runs for its goal (#971).
import type {GoalManifest,InvocationOutcome,AwaitFinalReviewEvidence,Review,ReviewWait} from './invocation-types.ts';
import type {AggregateReviewOutcome,prepareAggregateGoalReview,AggregateReviewBinding,} from './goal-preparation.ts';
import type {Invocation} from '../agents/herdr.ts';
import {finalReviewCorrection,finalReviewCouldNotRun,finalReviewOutOfTime,type FinalReviewResult,type FinalReviewUnavailable} from '../work/final-review.ts';
import {CancellationScope,TimeoutFailure,upsertMemo,uuid4,isCancellation,patched} from '@temporalio/workflow';
import {retiredPatch} from './retired-patches.ts';
import {finalReviewStop,boundedFinalReviewActivities,stageConformanceActivities} from './invocation-activities.ts';
import {invocationLocation,underlyingFailureMessage,incompleteModelTurn,incompleteTwice,aggregateReviewBinding,finalReviewWindow,interruptedReview,interruptedReviewRuns,vanishedRole} from './ticket-decisions.ts';
import type {AssignmentWait} from '../work/assignment-result.ts';
import {retryModelInvocation,decidedPatch,correctionInvocation} from './ticket-run-steps.ts';
import {PROVIDER_WAIT_PAUSED,TEMPORAL_ISSUE_SOURCE_UNAVAILABLE} from '../contracts/temporal-evidence-signatures.ts';
import {DEFAULT_OWNER_TIMEOUT_HOURS,MILLISECONDS_PER_HOUR} from '../contracts/owner-hold.ts';

/** The worker or its machine went away under the review: Temporal gave up waiting for them, and no reviewer reported a failure. */
const workerLost=(error:unknown):boolean=>error instanceof TimeoutFailure||error instanceof Error&&workerLost(error.cause);

export async function runFinalGoalReview(manifest:GoalManifest,outcomes:AggregateReviewOutcome[],
  executeVerifier:(spec:Invocation)=>Promise<InvocationOutcome>,awaitEvidence:AwaitFinalReviewEvidence,
  boundary?:()=>Promise<void>,unpublished?:Parameters<typeof prepareAggregateGoalReview>[3],
  ownerTimeoutMs?:number,targetMoved?:()=>Promise<boolean>,acceptEvidence?:string[],acceptPatch?:string,
  decided?:Pick<Review,'livePatches'>):Promise<FinalReviewResult>{
  // Not retired yet: stable 1.5.0 lacks this marker. A review that started before it keeps the clock around the whole review (#1137).
  const workingTime=!!decided?.livePatches?.includes('final-review-working-time')||patched('final-review-working-time');
  const noVerdict='The final review returned no usable verdict.';
  let failureReason=noVerdict;
  let deadline:number|undefined,stopPending:Invocation|undefined,unconfirmedStop=false;
  let prepared:Awaited<ReturnType<typeof prepareAggregateGoalReview>>|undefined;
  let failureCode:FinalReviewUnavailable['failureCode'];
  // The candidate and target a prepare that succeeded in this attempt read, and the verdict refusal the reviewer repeated after
  // its correction turn. Only a refusal of a completed review can repeat for the same inputs (#906); a failed prepare, a wait,
  // a Verifier process failure, a stop or the 20-minute limit says nothing about them.
  let attemptInputs:string|undefined,verdictRefusal:string|undefined,refusalFields='';
  // What the hold says about an unusable verdict (the missing fields and the reviewer run), and the read the owner may accept (#61).
  let failureNote='',acceptable:{binding:AggregateReviewBinding;directory:string}|undefined,accepted:FinalReviewResult|undefined,acceptNote='';
  const location=()=>prepared?{candidate:prepared.candidate,fingerprint:prepared.fingerprint,directory:prepared.invocation.directory}:{};
  const stop=async()=>{
    if(!stopPending)return true;
    const invocation=stopPending;
    const result=await CancellationScope.nonCancellable(()=>finalReviewStop.stopInvocation(invocation)).catch(()=>undefined);
    if(result==='unstarted'||result==='stopped'){
      stopPending=undefined;
      if(unconfirmedStop)upsertMemo({unconfirmedVerifierStop:null});
      unconfirmedStop=false;
      return true;
    }
    unconfirmedStop=true;
    upsertMemo({unconfirmedVerifierStop:invocationLocation(invocation)});
    return false;
  };
  const attempt=async ():Promise<FinalReviewResult|{waiting:AssignmentWait}|undefined>=>{
    let retryIncomplete=false,interruptions=0;
    failureNote='';acceptable=undefined;
    for(let n=0;n<2;n++){
      // A run that lost its process, worker or machine is not one of the two tries: the review starts again, up to a limit.
      const startAgain=(timeout?:string)=>{
        if(++interruptions<interruptedReviewRuns)n--;
        else{failureReason=interruptedReview(timeout);n=2;}
      };
      const interrupted=(run:InvocationOutcome)=>{
        if(!workingTime)return false;
        // The owner paused while the reviewer waited for its provider.
        if(run.failureCode===PROVIDER_WAIT_PAUSED)n--;
        else if(vanishedRole(run))startAgain();
        else return false;
        return true;
      };
      if(boundary)await boundary();
      failureCode=undefined;attemptInputs=undefined;verdictRefusal=undefined;
      try{
        prepared=retryIncomplete&&prepared?{...prepared,invocation:retryModelInvocation(prepared.invocation)}:
          await boundedFinalReviewActivities.prepareAggregateGoalReview(manifest,outcomes,uuid4(),unpublished,true,uuid4(),
          {expectedTarget:prepared?.target,...(!unpublished?{delivered:true}:{})});
      }catch(error){
        if(CancellationScope.current().consideredCancelled||isCancellation(error))throw error;
        failureReason=underlyingFailureMessage(error);
        if(workingTime&&workerLost(error))startAgain(failureReason);
        continue;
      }
      attemptInputs=`${prepared.candidate}@${prepared.target}|${prepared.invocation.backend?`${prepared.invocation.backend.cli}:${prepared.invocation.backend.model}`:''}`;
      if(boundary)await boundary();
      const invocation:Invocation=stopPending={...prepared.invocation,finalReviewAttempt:'single',purpose:{run:prepared.invocation.id,goalReview:true}};
      try{
        const observed=await executeVerifier(invocation);
        if(observed.failureCode===TEMPORAL_ISSUE_SOURCE_UNAVAILABLE){
          stopPending=undefined;
          failureCode=observed.failureCode;
          failureReason=observed.failure??'The Verifier could not read the retained issue evidence.';
          continue;
        }
        if(observed.state==='completed')stopPending=undefined;
        if(stopPending||observed.exitCode!==0||observed.failure||observed.failureCode){
          const detail=observed.failure??observed.failureCode??(observed.exitCode!==undefined?`exit code ${observed.exitCode}`:observed.state);
          const incomplete:boolean=incompleteModelTurn(observed)&&decidedPatch(prepared,'retry-incomplete-model-turn');
          failureReason=retryIncomplete&&incomplete?incompleteTwice:`The Verifier did not complete (${detail}).`;
          retryIncomplete=incomplete;
          if(!interrupted(observed)&&workingTime&&observed.failureCode==='INVOCATION_DEADLINE'){
            failureReason=finalReviewOutOfTime(prepared.invocation.timeoutMs);
            n=2;
          }
          if(stopPending&&!await stop())return;
          continue;
        }
        if(boundary)await boundary();
        let binding=aggregateReviewBinding(prepared),reviewed=observed.directory;
        let result=await boundedFinalReviewActivities.readAggregateGoalReview(manifest,binding,reviewed);
        if('status' in result&&result.status==='invalid'&&result.correctable&&retiredPatch('final-review-correction-turn')){
          // The same reviewer is asked once to resubmit its verdict with exactly what was missing, before the hold (#61).
          const first=result;
          const next=await correctionInvocation({...prepared.invocation,finalReviewAttempt:'single'},observed.directory,
            finalReviewCorrection(first.reason??noVerdict,first.fields),'-correction');
          const correction:Invocation=stopPending={...next,finalReviewAttempt:'single',purpose:{run:next.id,recovery:true,goalReview:true}};
          if(boundary)await boundary();
          const redone=await executeVerifier(correction);
          if(redone.state==='completed')stopPending=undefined;
          let reread=false;
          if(stopPending||redone.exitCode!==0||redone.failure||redone.failureCode){
            const again=interrupted(redone);
            if(stopPending&&!await stop())return;
            if(again)continue;
          }else{
            reread=true;
            binding=aggregateReviewBinding({...prepared,invocation:correction});reviewed=redone.directory;
            if(boundary)await boundary();
            result=await boundedFinalReviewActivities.readAggregateGoalReview(manifest,binding,reviewed);
          }
          if('status' in result&&result.status==='invalid'){
            const missing=result.fields?.length?` Missing or malformed: ${result.fields.join(', ')}.`:'';
            failureNote=`${missing} The reviewer was asked to resubmit once. Reviewer run ${correction.id}, verdict in ${reviewed}.`;
            failureReason=result.reason??noVerdict;
            // Only a refusal of the correction turn's own verdict, read again and still correctable, can repeat for the same inputs; a
            // correction turn that failed leaves the first read, and an unreadable verdict or a moved candidate or target is not the reviewer's.
            if(reread&&result.correctable){verdictRefusal=`${failureReason}|${(result.fields??[]).join(',')}`;refusalFields=(result.fields??[]).join(', ');}
            if(result.acceptable)acceptable={binding,directory:reviewed};
            return;
          }
        }
        if('waiting' in result||'pass' in result)return result;
        failureReason=result.reason??noVerdict;
      }catch(error){
        if(CancellationScope.current().consideredCancelled||isCancellation(error))throw error;
        failureReason=underlyingFailureMessage(error);
        if(workingTime&&workerLost(error))startAgain(failureReason);
        if(stopPending&&!await stop())return;
      }
    }
  };
  // A candidate built on an older target is integrated onto the current one by the caller (the Runner's merge, then the
  // checks again), never held for the owner (#57). Only an unpublished candidate has a base to move from.
  const movedTarget=async():Promise<FinalReviewUnavailable|undefined>=>{
    if(!unpublished||!targetMoved)return;
    retiredPatch('integrate-moved-target-before-final-review');
    if(!await targetMoved())return;
    return {status:'unavailable',reason:'The target moved; the candidate is integrated onto the current target first.',...location()};
  };
  let previousFailure:string|undefined,previousInputs:string|undefined,previousRefusal:string|undefined;
  for(;;){
    if(boundary)await boundary();
    attemptInputs=undefined;verdictRefusal=undefined;
    const moved=await movedTarget();
    if(moved)return moved;
    let result:Awaited<ReturnType<typeof attempt>>;
    try{
      if(accepted){result=accepted;accepted=undefined;}
      else if(await stop())result=workingTime?await attempt():await CancellationScope.withTimeout(finalReviewWindow,attempt);
    }catch(error){
      await stop();
      if(CancellationScope.current().consideredCancelled)throw error;
      failureReason=!workingTime&&isCancellation(error)?finalReviewOutOfTime():underlyingFailureMessage(error);
    }
    // A passed stage files its conformance findings as follow-up tickets (#562), outside the review's time window;
    // only verdicts that carry findings reach the activity.
    if(result&&'pass' in result&&result.pass&&result.conformance?.length&&result.directory&&retiredPatch('stage-conformance-tickets')){
      const findings=result.conformance;
      const filed=await stageConformanceActivities.fileStageConformance(manifest,result.directory,findings as never).catch(()=>findings);
      return {...result,conformance:filed};
    }
    if(result&&!('waiting' in result))return result;
    if(!result){const movedNow=await movedTarget();if(movedNow)return movedNow;}
    const wait:AssignmentWait=result?.waiting??{kind:'external',reason:failureReason,
      resumeCondition:stopPending?'Confirm the previous Verifier stopped, then Re-check.':'Restore the reviewer or its evidence, then Re-check.',
      conflicts:[],evidence:[]};
    let waiting:ReviewWait={...wait,reason:finalReviewCouldNotRun(wait.reason.slice(0,2000))};
    const reasonKey=waiting.reason;
    // Patches are read only when the answer applies, so histories without it record no marker.
    const offer=!!acceptable&&!!acceptEvidence?.length&&!result?.waiting&&retiredPatch('final-review-accept-reviewer-pass')&&(!acceptPatch||retiredPatch(acceptPatch));
    // A re-check that fails again for the same reason changed nothing: say what must change instead of offering the same step.
    // When the reviewer refused the same verdict again on the same candidate and target, even after its correction turn, Re-check is
    // withheld: only an answer or an amendment can change the outcome (#906). A wait for evidence, an unavailable reviewer, a
    // stopped-Verifier fence, a failed prepare and the time limit keep Re-check: the environment may have changed.
    const inputs=result?.waiting||stopPending?undefined:attemptInputs;
    const refusal=inputs?verdictRefusal:undefined;
    const repeated=previousFailure===reasonKey;
    // Not retired yet: stable 1.4.2 lacks this marker (#990).
    const withhold=repeated&&!!unpublished&&!!inputs&&inputs===previousInputs&&!!refusal&&refusal===previousRefusal&&patched('withhold-repeated-recheck');
    if(withhold){
      waiting={...waiting,recheckWithheld:true,resumeCondition:offer
        ?'Re-check is not offered because it would fail the same way, the reviewer leaving out the same fields: accept the reviewer pass on the Verifier\'s recorded evidence, amend the ticket (an amendment with no code change runs the review again), or change the reviewer\'s model or backend.'
        :`Re-check is not offered because it would fail the same way: the reviewer is reachable, but its verdict keeps missing ${(refusalFields||'required fields')}. Amend the ticket (an amendment with no code change runs the review again), or change the reviewer's model or backend.`};
    }else if(repeated){
      retiredPatch('final-review-repeated-failure');
      waiting={...waiting,resumeCondition:offer
        ?'Re-checking again fails the same way: the reviewer left out the same fields. Accept the reviewer pass on the Verifier\'s recorded evidence, or restore the reviewer, then Re-check.'
        :'Re-checking again fails the same way. Change the input first: restore the reviewer or its evidence, or let a Developer repair the candidate, then Re-check.'};
    }else if(offer){
      waiting={...waiting,resumeCondition:'Re-check runs the review again. Or accept the reviewer pass: integrate on its pass and the Verifier\'s recorded evidence.'};
    }
    previousInputs=inputs;previousRefusal=refusal;
    previousFailure=reasonKey;
    if(failureNote)waiting={...waiting,reason:waiting.reason+failureNote};
    if(acceptNote){waiting={...waiting,reason:waiting.reason+acceptNote};acceptNote='';}
    if(offer)waiting={...waiting,acceptPass:true};
    deadline??=Date.now()+(prepared?.ownerResponseTimeoutMs??ownerTimeoutMs??DEFAULT_OWNER_TIMEOUT_HOURS*MILLISECONDS_PER_HOUR);
    const answer=await awaitEvidence(waiting,deadline);
    if(answer==='expired'){
      return {status:'blocked',reason:`The owner response window expired. ${waiting.reason}`,...location(),
        ...(failureCode?{failureCode}:{}),
        ...(stopPending?{unconfirmedVerifierStop:true}:{})};
    }
    if(answer==='accepted'&&acceptable&&acceptEvidence?.length){
      // Only a reviewer pass with no findings that lacks just its evidence arrays reads as passed on the Verifier's evidence.
      const verdict=await boundedFinalReviewActivities.readAggregateGoalReview(manifest,acceptable.binding,acceptable.directory,acceptEvidence)
        .catch(()=>undefined);
      if(verdict&&'pass' in verdict&&verdict.pass)accepted=verdict;
      else{
        retiredPatch('final-review-accept-reread-reason');
        acceptNote=` The accepted answer no longer applied: ${verdict&&'reason' in verdict&&verdict.reason?verdict.reason:'the reviewer pass could not be read again.'} A fresh review ran instead.`;
      }
    }
  }
}
