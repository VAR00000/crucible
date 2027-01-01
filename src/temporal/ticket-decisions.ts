// Decisions of the ticket workflow that use no Temporal API: plain functions, unit-tested without a server (#971).
import type {Invocation} from '../agents/herdr.ts';
import type {InvocationLocation,InvocationOutcome,TicketRun,ChangedFile,Review,OwnerHold,Verification,RejectedAttempt,Policy,RepairCheck,AttemptPhase,TriageAutoApplyDecision,TriageSettlement,Deadline,UnavailablePass,Delivery,TransportCause,CheckReceiptOrigin,CheckObservation,PassedCheckReview} from './invocation-types.ts';
import {suffixedArtifactDirectory,artifactComponentStart} from '../work/temporal-planning-artifact.ts';
import {specificFinding} from './outcome-reason.ts';
import {fileScopeImpact,type ChangeImpact} from '../checks/change-impact.ts';
import {waitAtPauseBoundary,} from './invocation-control.ts';
import {ledgerFinding,earlierReview,LEDGER_HEADER,type LedgerView} from '../checks/findings-ledger.ts';
import {answers,keptAcceptance,type NarrowingRequest,type NarrowingEvidence,type AskOwner,type RulingReview,type DecisionRecord,type Ruling,type Split} from '../checks/orchestrator-triage.ts';
import {PROVIDER_WAIT_PAUSED,RECOVERED_VERIFIER_PAUSED,temporalErrorSignatures,CRUCIBLE_GUARD_DENIED,TEMPORAL_ISSUE_SOURCE_UNAVAILABLE,CHECK_FIXTURE_PREREQUISITE,PLANNING_ARCHITECTURE_CHANGED} from '../contracts/temporal-evidence-signatures.ts';
import {nativeModelArgs} from '../agents/native-model.ts';
import {startTicketAttempt} from './ticket-state.ts';
import type {TemporalLifecycleEvent} from '../work/temporal-workflow-reports.ts';
import {MERGE_CONFLICT_STAGE,submissionRejection,SENT_BACK_STAGE,eligibleNarrowing,nextLoopAction,type RepairKinds} from '../work/loop-controller.ts';
import {DEFAULT_OWNER_TIMEOUT_HOURS,MILLISECONDS_PER_HOUR} from '../contracts/owner-hold.ts';
import {againAnswer,reviewCondition,type QuestionCause} from '../contracts/owner-question.ts';
import type {SourceVerdictReference} from '../checks/source-verdict.ts';
import {checksForStage} from '../checks/check-stages.ts';
import {busyCheckOutput,busyCheckEndpoint,ENVIRONMENT_UNAVAILABLE_EXIT,environmentUnavailableOutput} from '../checks/check-resource-output.ts';
import type {prepareAggregateGoalReview,AggregateReviewBinding} from './goal-preparation.ts';

export const invocationOptions={startToCloseTimeout:'4 hours',heartbeatTimeout:'5 seconds',cancellationType:'WAIT_CANCELLATION_COMPLETED',
  retry:{initialInterval:'1 second',maximumInterval:'10 seconds'}} as const;

export const replacementOptions={...invocationOptions,retry:{...invocationOptions.retry,maximumAttempts:2}};

/** Only for final reviews that started before #1137: a clock around the whole review, waits and lost machines included. */
export const finalReviewWindow='20 minutes';

export const finalReviewCleanupOptions={...replacementOptions,startToCloseTimeout:'30 seconds',scheduleToCloseTimeout:'30 seconds'} as const;

export function invocationLocation({id,cwd,directory}:Invocation):InvocationLocation { return {id,cwd,directory}; }

export function derivedArtifactDirectory(directory:string,suffix:string):string {
  return suffixedArtifactDirectory(directory,suffix);
}

// These bounded Git/artifact reads own no live native writer to heartbeat.
export const assessmentOptions={startToCloseTimeout:'5 minutes',cancellationType:'WAIT_CANCELLATION_COMPLETED',
  retry:{initialInterval:'1 second',maximumInterval:'10 seconds'}} as const;

export function dependsOnFailed(child:InvocationOutcome,failed:InvocationOutcome[]):boolean{
  return (child.contribution?.dependencies??[]).some(key=>failed.some(other=>other.contribution?.key===key));
}

/** A failed contribution's own reason, as the owner and the human should read it. */
export function contributionFinding(child:InvocationOutcome):string{
  return specificFinding(child.verification?.findings)??child.failure??child.delivery?.finding??`observed ${child.state}, exit code ${child.exitCode??'unavailable'}`;
}

export function acceptedContribution(outcome?:InvocationOutcome):boolean{
  return !!outcome?.verification?.pass;
}

export function contributionExecution(outcome:InvocationOutcome):InvocationOutcome{
  const {state,exitCode,directory,execution,model,verificationTiming,failure,failureCode,contributions,appliedInvariants,choices}=outcome;
  return {state,exitCode,directory,execution,model,verificationTiming,failure,failureCode,contributions,...(appliedInvariants?{appliedInvariants}:{}),...(choices?{choices}:{})};
}

export const repairHistoryLimit=8;

export const candidateCiGateRecovery='candidate-ci-gate-recovery';

export const gateMinimumRepair='gate-minimum-repair';

/** A ticket Verifier's input is prepared by an activity that narrows the invariants to the candidate's scope (#760). */
export const scopedInvariantReview='scoped-invariant-review';

/** A ticket that can hold for its owner, where a failing local gate gets a Developer repair and a check triage. */
export function gateStopsHold(run:TicketRun){
  return !!(run.goalOutcome&&run.currentReview?.repair&&run.currentReview.temporalRoute||run.ledgerLocation&&run.currentReview?.team);
}

export function repairChangedFiles(impact:ChangeImpact){
  const files:ChangedFile[]=[];
  let remainingCharacters=320;
  for(const {status,path,previousPath}of impact.files){
    if(files.length===3)break;
    const file={status,path,...(previousPath!==undefined?{previousPath}:{})};
    const characters=JSON.stringify(file).length;
    if(characters>remainingCharacters)continue;
    files.push(file);
    remainingCharacters-=characters;
  }
  return {files,omitted:impact.files.length-files.length};
}

export class NativeInvocationInterrupted extends Error {}

export function restoreTicketReview(run:TicketRun,publicationBase:string|undefined,renew:(spec:Invocation)=>Invocation,priorOwner:Invocation){
  if(publicationBase&&run.review)run.review={...run.review,base:publicationBase,
    ...(run.review.concurrentDelivery?{validationOwner:undefined}:{})};
  if(run.currentReview)run.currentReview={...run.currentReview,invocation:renew(run.currentReview.invocation),checks:run.currentReview.checks?.map(renew),
    ...(run.currentReview.concurrentDelivery||run.currentReview.contributionLead?{validationOwner:undefined}:{}),
    base:publicationBase??run.currentReview.base,
    priorOwners:[...(run.currentReview.priorOwners??[]),priorOwner]};
  run.ticketState={phase:'preparing',resume:false};
}

/** What a refused Re-check says when the hold withholds it (#906). */
export const recheckWithheldReason='Re-check is not offered for this hold: it failed the same way twice with nothing changed. Change the input first, as the hold says.';

export function recheckUnavailable(run:TicketRun,hold?:string){
  if((hold!==undefined||run.finalReviewHold)&&hold!==run.ownerNeed?.id)
    return 'That hold is no longer open.';
  if(run.amendments.instructions.length>run.amendments.applied||run.pendingAnswer||run.revokes.length)
    return 'An amendment or owner decision is being applied.';
  if(run.ownerNeed?.recheckWithheld&&run.control.phase==='Running')return recheckWithheldReason;
  if(!againAnswer(run.ownerNeed)||run.control.phase!=='Running')return 'There is no reviewed candidate waiting for checks.';
  if(reviewCondition(run.ownerNeed)&&run.inherited.paused)return 'Resume the goal before requesting Re-check.';
  if(run.recheckRequests>run.recheckHandled)return 'A Re-check request is already in progress.';
}

// Keep the fence after an unconfirmed stop so a later pause can retry it.
export function amend(run:TicketRun,instruction:string,source:'brief'|'answer'|'triage'|'scope'='brief'){
  run.controlRevision++;
  run.amendments.instructions.push(instruction);
  if(run.loop&&source==='scope'){run.loop.amend();run.loop.clearCheckHoldAmendment();}
  else if(run.loop?.waitingOnCheck)run.loop.markCheckHoldAmended();
  else if(run.loop){
    if(source==='answer'&&!run.finalReviewHold)run.loop.answer();
    // An applied triage decision guides the remaining repairs under this allowance.
    else if(source!=='triage')run.loop.amend();
  }
  if(!run.explicitPause)run.resumeRequested=true;
  if(run.control.phase==='Running'){run.control.phase='Pausing';run.execution.cancel();}
}

// A revocation cancels the current step like an amendment; the brief is then recomputed without the decision.
export function revoke(run:TicketRun,decision:string){
  run.controlRevision++;
  run.revokes.push(decision);
  if(!run.explicitPause)run.resumeRequested=true;
  if(run.control.phase==='Running'){run.control.phase='Pausing';run.execution.cancel();}
}

export function ticketLedgerSection(view:LedgerView|undefined):string{
  return view?LEDGER_HEADER+view.text+'\n':'';
}

export function withVerifierLedger(reviewer:Invocation,section:string):Invocation{
  return section?{...reviewer,stdin:(reviewer.stdin??'')+section+'Do not re-raise a settled point (settled-by-owner or settled-by-orchestrator) unless it contradicts a cited acceptance line or invariant; then reject and add "contradicts":{"decision","cites"} to its ledger note. Judge a class a ruling defines by that rule. For each finding, name its ledger class as kind and mechanism ("boundary: <mechanism>") and any repeatOf in your `ledger` notes.'}:reviewer;
}

export function transportControlRevision(run:TicketRun){
  return `${run.controlRevision}:${run.inherited.revision}`;
}

export function checkSuggestionTicket(review:Review|undefined){
  return review?.checkSuggestionTicket??(review?.ticket&&review.temporalRoute
    ?{state:review.temporalRoute.state,...review.ticket}:undefined);
}

export const vanishedDeveloperRuns=3;

/** How many runs of a final review may end with their process, worker or machine before the owner is asked (#1137). */
export const interruptedReviewRuns=3;

/** `timeout`: Temporal's words when a step of the review never reported back. Without it the last reviewer's process ended. */
export const interruptedReview=(timeout?:string)=>`The review was interrupted ${interruptedReviewRuns} times without a result. The last time ${timeout
  ?`a step of it did not report back in time (${timeout}): the Crucible worker or the machine was gone, or the step took too long.`
  :'the process of the Verifier ended (a host restart, a stop, or the system ending it, for example because memory ran out).'}`;

/** How many times a required check whose process vanished runs again before it counts as unavailable. */
export const vanishedCheckRuns=2;

/** The Developer's process ended without a result record or a recorded failure: nothing observed it finish. */
export function vanishedDeveloper(run:TicketRun,result:InvocationOutcome):boolean{
  return vanishedRole(result)&&
    run.owner.agent?.role==='developer'&&!run.invocation.finalReviewAttempt&&!run.owner.decisionRole;
}

/** A role process that ended with no result record and no recorded failure: nothing observed it finish. */
export function vanishedRole(observed:InvocationOutcome):boolean{
  return observed.state==='interrupted'&&!observed.failure&&!observed.failureCode&&!observed.stopRequested;
}

export const vanishedTwice=(role:string)=>`The ${role} ended without a result twice: its process was interrupted, for example by a host restart or a stop.`;

export const vanishedAfterIncomplete=(role:string)=>`The ${role} ended without a result after an incomplete response: its process was interrupted, for example by a host restart or a stop.`;

/** Before the answer to run again: what the owner repairs first, since the same problem would stop the run once more. */
const onceRepaired=(problem:InvocationOutcome['projectProblem'])=>typeof problem==='string'?`Choose this once ${problem}. `:'';

/** The Verifier never read a verdict twice: the owner's answer runs only the review again, on the same candidate. */
export const vanishedVerifierHold=(reason:string,unstarted=false,problem?:InvocationOutcome['projectProblem']):OwnerHold=>({kind:'decision',cause:{kind:'verifier-lost'},reason,
  ask:{question:unstarted?'Start the review now?':'Run the review again?',why:(unstarted?'It has not run yet':'No verdict was read')+', so the candidate is neither approved nor rejected; the Developer\'s work is kept.',
    suggestions:answers([{id:'',label:unstarted?'Start the review':'Run the review again',recommended:true,consequence:onceRepaired(problem)+'The finished work is kept. A new Verifier reviews it; the Developer does not run again.',
      amendment:'',rerunReview:true}])}});

/** Names the cause when the last run could not even start. */
export const neverStarted=(result:InvocationOutcome)=>result.launchFailure?` The last run never started: ${result.launchFailure}.`:'';

export function vanishedDeveloperHold(run:TicketRun,result:InvocationOutcome):OwnerHold{
  // The agent's own name carries a cut title and an ID; the ticket's title stands above the question.
  const name=(run.owner.agent?.name??'Developer').split(' · ')[0]!.replace(/^developer$/i,'Developer');
  return {kind:'decision',cause:{kind:'developer-lost'},reason:result.projectProblem?`${result.launchFailure} The worktree and any work in it are kept.`:`The ${name} was interrupted ${vanishedDeveloperRuns} times without a result${result.launchFailure?'.':', each time by its process ending (a host restart, a stop, or the system ending it, for example because memory ran out).'}${neverStarted(result)} Its worktree and any work in it are kept.`,
    ask:{question:`The ${name}'s process ended ${vanishedDeveloperRuns} times without a result, last at ${new Date(Date.now()).toISOString()}. Run it again on the work it left?`,why:'Each run ended before it reported a result, so no result was lost.',
      suggestions:answers([{id:'',label:'Run the Developer again',recommended:true,consequence:onceRepaired(result.projectProblem)+'A new Developer run inspects and keeps the existing work and finishes the assignment.',
        amendment:'Owner: the previous Developer runs were interrupted. Inspect and keep the existing work in the worktree, then finish the assignment.'}])}};
}

/** A merge conflict with the target that comes to the owner names the files and the delivered change, and offers the two ways on. */
export function targetConflictHold(verification:Verification|undefined):OwnerHold|undefined{
  const reason=verification?.reconciliation&&/^Reconcile the candidate with the current target/.test(verification.findings[0]??'')?verification.findings[1]:undefined;
  return reason?{kind:'decision',cause:{kind:'target-conflict'},reason,ask:{question:'Which of the two changes counts?',
    why:'Git cannot join them by itself. To end this ticket without either, cancel the request.',
    suggestions:answers([
      {id:'',label:'Join the two',recommended:true,consequence:'The Developer keeps what is already delivered and adds what this ticket still needs. Review and checks run again.',
        amendment:'Owner: join the two changes. Keep the change that the target already has, and add what this ticket still needs.'},
      {id:'',label:'Keep what is already delivered',consequence:'This ticket gives up its own version of that change. If nothing else is left to change, it ends without a new delivery.',
        amendment:'Owner: the change that the target already has counts. Take the target\'s version wherever the two conflict, and drop this ticket\'s own version of the same change.'}])}}:undefined;
}

/** Something outside the code is missing: once it is there, the Developer runs again on its own work, with the same acceptance (#1244). */
export function goOnHold(verification:Verification):OwnerHold{
  const {findings:[reason],resumeCondition}=verification;
  return {kind:'recheck',goOn:true,reason:reason??resumeCondition??'Something outside the code is missing.',
    cause:{kind:'outside-missing',...(resumeCondition&&resumeCondition!==reason?{condition:resumeCondition}:{})}};
}

/** A Re-check of the ticket keeps a contribution's result, so it does not reach a part of that contribution. An amendment does (#1171). */
export function innerContributionHold(hold:OwnerHold):Pick<OwnerHold,'ask'|'ownerOnly'>{
  return {ownerOnly:true,ask:hold.ask??{question:'Run this part again?',why:'It stopped before it had a result to judge.',
    suggestions:answers([{id:'',label:'Run the part again',recommended:true,consequence:'Its Developer checks and keeps the existing work, and what stopped runs again.',
      amendment:'Owner: a part of this contribution stopped without a verdict. Keep the existing work and run what stopped again.'}])}};
}

export function retainInvocationModels(run:TicketRun,result:InvocationOutcome){
  // The scheduled Verifier was fenced or stopped. Reconcile and renew through
  // the normal resume path once the owning outcome can run again.
  if(!run.invocation.finalReviewAttempt&&(result.failureCode===PROVIDER_WAIT_PAUSED||result.verification?.failureCode===RECOVERED_VERIFIER_PAUSED))
    throw new NativeInvocationInterrupted();
  if(!run.preserveRecoveryInput){
    if(result.model)run.invocation={...run.invocation,args:nativeModelArgs(run.invocation.args,result.model)};
    if(result.verificationModel&&run.review)run.review={...run.review,invocation:{...run.review.invocation,args:nativeModelArgs(run.review.invocation.args,result.verificationModel)}};
  }
}

export function collectTicketOutcome(run:TicketRun,result:InvocationOutcome){
  if(run.repairs===0)run.contributions=result.contributions;
  const outcome={...result,...(run.contributions?{contributions:run.contributions}:{}),...(run.ticketIntegration?{ticketIntegration:run.ticketIntegration}:{}),...(run.amendments.applied?{
    amendment:{source:'accepted-human-control',revision:run.amendments.applied,
    // The outcome lists only the amendments that still govern the delivery; a revoked ruling is left out (#817).
    instructions:run.amendments.instructions.slice(0,run.amendments.applied).filter(instruction=>!run.revokedTexts.has(instruction))}}:{})};
  return outcome;
}

export function finishRepairPreparation(run:TicketRun,nextReview:Review,renewed:(spec:Invocation)=>Invocation,next:number){
  run.observation=undefined;
  if(nextReview.team)run.teamRepairSequence=next;
  run.currentReview={...nextReview,invocation:renewed(nextReview.invocation),
    checks:nextReview.checks?.map(renewed),
    ...(run.currentReview?.priorOwners?{priorOwners:run.currentReview.priorOwners}:{})};
  run.repairs=next;
}

export function startAttempt(run:TicketRun){
  run.recheckingOutcome=false;
  run.ticketState=startTicketAttempt(run.ticketState);
  run.awaitingInvocation=true;
  run.attemptPolicy=undefined;
  run.attemptChecks=undefined;
  run.passedReview=undefined;
  run.sourceRejection=undefined;
  run.sourceApproved=false;
  const briefRevision=run.currentReview?.team?.briefRevision??1+run.amendments.applied;
  run.recordedSupersededAttempt=false;
  run.transportRecovery=run.currentReview
    ?{active:false,revision:transportControlRevision.bind(undefined,run),boundary:waitAtPauseBoundary.bind(undefined,run)}:undefined;
  return briefRevision;
}

// Check the candidate.
export function repeatedCheckFailure(run:TicketRun,current:Verification,outcome:InvocationOutcome){
  const prior=run.rejectedAttempt?.outcome.verification;
  const repeated=current.checkFailure&&prior?.checkFailure&&current.candidate===prior.candidate&&current.base===prior.base&&
    current.checkFailure.name===prior.checkFailure.name&&current.checkFailure.stage===prior.checkFailure.stage&&
    run.attemptPolicy?.policyHash===run.rejectedAttempt?.policyHash?observedFailedCheck(outcome):undefined;
  return repeated;
}

export function blockedOutcomeReason(run:TicketRun,outcome:InvocationOutcome,checkStop:RejectedAttempt|undefined,verification:Verification|undefined){
  const failed=run.rejectedAttempt?.ownerRecheck&&checkStop?.checks&&verification?.checkFailure
    ?observedFailedCheck(checkStop.outcome):undefined;
  const reason=failed&&verification?unchangedCheckHold(failed,verification).reason:
    verification?.findings[0]??verification?.resumeCondition??outcome.failure??'The outcome needs an owner ruling before continuing.';
  return reason;
}

export function classifyCheckStop(run:TicketRun,outcome:InvocationOutcome,verification:Verification|undefined,briefRevision:number){
  // A resumed check stop keeps the failed check's receipt. A fresh role report has its own directory.
  const sameReviewedStop=run.rejectedAttempt?.passedReview&&run.rejectedAttempt.briefRevision===briefRevision&&
    verification?.candidate===run.rejectedAttempt.passedReview.verification.candidate&&
    verification?.base===run.rejectedAttempt.passedReview.verification.base&&verification?.resumeCondition&&
    failedAfterReview(run.rejectedAttempt.outcome,run.rejectedAttempt.passedReview)&&
    verification.directory===run.rejectedAttempt.outcome.verification?.directory?run.rejectedAttempt:undefined;
  const failedCheck=run.loop&&verification?.candidate?observedFailedCheck(outcome):undefined;
  const environmental=failedCheck&&verification?.status==='unavailable'&&isEnvironmentalCheckFailure(failedCheck,verification.findings);
  const resumableCiGate=verification?.gateRejected&&verification.status==='unavailable'&&verification.checkFailure?.kind==='ci'&&verification.resumeCondition;
  const checkStop=environmental||resumableCiGate||failedAfterReview(outcome,run.passedReview)
    ?{outcome,policyHash:run.attemptPolicy?.policyHash,briefRevision,passedReview:run.passedReview,checks:run.attemptChecks}:sameReviewedStop??(
      verification?.ownerHold?.kind==='recheck'&&verification.checkFailure&&run.rejectedAttempt?.outcome.verification?.directory===verification.directory
      ?run.rejectedAttempt:undefined);
  return {failedCheck,environmental,checkStop};
}

// Review the candidate.
export function completedRepairKinds(run:TicketRun){
  const repairKinds=run.loop?.recordedRepairs;
  return repairKinds?{repairKinds}:{};
}

export function recordAttempt(run:TicketRun,outcome:InvocationOutcome,policy?:Policy){
  if(!run.currentReview)return;
  const { verification, aggregate }=outcome;
  const impact=fileScopeImpact(policy?.impact,policy?.lessonScopeExempt);
  const changedFiles=impact&&verification?.candidate===impact.candidate&&verification.base===impact.base
    ?repairChangedFiles(impact):undefined;
  const checks:RepairCheck[]=(outcome.checks?.length||outcome.integrationChecks?.length)?([
    ['candidate',outcome.checks],['integration',outcome.integrationChecks],
  ] as const).flatMap(([stage,observations])=>{
    return (observations??[]).filter(check=>!check.reusedFrom&&!check.carriedFrom)
      .map(({invocation,candidate,base,state,exitCode,directory,failure,verificationTiming,tier,name,mutation,property,coverage,checkWorkspace,contentionSuggestion})=>
        ({stage,invocation,candidate,base,state,exitCode,directory,tier,name,checkWorkspace,...(mutation?{mutation}:{}),...(property?{property}:{}),...(coverage?{coverage}:{}),...(verificationTiming?{verificationTiming}:{}),
          ...(verification?.reviewedDirectory&&directory===verification.directory&&failure?{failure}:{}),
          ...(contentionSuggestion?{contentionSuggestion}:{})}));
  }):[];
  run.repairHistory.push({sequence:++run.attemptSequence,invocation:outcome.execution?.id??run.owner.id,directory:outcome.directory,
    briefRevision:run.currentReview.team?.briefRevision??(1+run.amendments.applied),
    candidate:verification?.candidate,base:verification?.base??run.currentReview.base,
    policyHash:policy?.policyHash??outcome.delivery?.policyHash,
    verification:verification&&{status:verification.status,directory:verification.directory,
      ...(verification.gateRejected?{gateRejected:true}:{}),
      ...(verification.reviewedDirectory?{reviewedDirectory:verification.reviewedDirectory}:{})},
    ...(outcome.gateFirst?{gateFirst:true}:{}),
    ...(outcome.secondOpinion?{secondOpinion:outcome.secondOpinion}:{}),
    ...(verification?.status==='rejected'?{kind:repairKind(verification)}:{}),
    ...(outcome.verifierTransportFailures?.length?{verifierTransportFailures:outcome.verifierTransportFailures}:{}),
    aggregate:aggregate&&'pass' in aggregate?{pass:aggregate.pass,directory:aggregate.directory}:undefined,
    ...(outcome.checks?.length||outcome.integrationChecks?.length?{checks,
      remainingChecks:(outcome.checks?.length??0)+(outcome.integrationChecks?.length??0)-checks.length}:{}),
    ...(outcome.ciChecks?.length?{ciChecks:outcome.ciChecks}:{}),
    ...(outcome.ciReview?{ciReview:outcome.ciReview}:{}),
    ...(changedFiles?{changedFiles}:{}),
    ...(run.retainRepairHistory?{errorSignatures:temporalErrorSignatures(outcome)}:{})});
  if(run.repairHistory.length>repairHistoryLimit)run.repairHistory.shift();
}

export function completedRepairHistory(run:TicketRun){
  return run.repairHistory.length?{repairHistory:{attempts:run.repairHistory,omitted:run.attemptSequence-run.repairHistory.length}}:{};
}

export function observeAttemptPhase(run:TicketRun,phase:AttemptPhase,holder?:string){
  // A speculative check can still report while interruption recovery is pending.
  if(!run.awaitingInvocation||run.ticketState.phase==='owner-hold')return;
  if(phase==='checking'&&run.ticketState.phase==='environmental-recheck')return;
  run.repositoryWait=phase==='waiting-repository'?`waiting for repository (held by ${holder})`:undefined;
  run.ticketState={phase};
}

export function observeStage(run:TicketRun,stage:string,spec:Invocation,candidate?:string,base?:string,detail?:string,check?:TemporalLifecycleEvent['check'],at?:string,ci?:TemporalLifecycleEvent['ci'],deliveryPolicy?:string){
  if(stage==='Checking'||stage==='Waiting for CI')observeAttemptPhase(run,'checking');
  if(stage==='Verifying')observeAttemptPhase(run,'reviewing');
  run.activeRecoveredVerifier=stage==='Verifying'&&spec.agent?.role==='verifier'&&
    spec.directory.length-artifactComponentStart(spec.directory)>255?spec:undefined;
  run.lifecycle.push({sequence:++run.lifecycleSequence,revision:run.amendments.applied,stage,
    invocation:spec.id,directory:spec.directory,...(candidate?{candidate}:{}),...(base?{base}:{}),...(detail?{detail}:{}),
    ...(deliveryPolicy?{policyHash:deliveryPolicy}:{}),
    ...(check?{check}:{}),...(ci?{ci}:{}),...(at?{at}:check||ci?{at:new Date().toISOString()}:{})});
  if(run.lifecycle.length>20)run.lifecycle.shift();
}

export function blockedAssignmentOutcome(run:TicketRun,result:InvocationOutcome):InvocationOutcome{
  const unavailable:InvocationOutcome={...result,verification:{base:run.currentReview!.base,pass:false,status:'unavailable',findings:['An assigned contribution key cannot be recreated'],evidence:[],directory:run.owner.directory}};
  if(run.repairHistory.length)recordAttempt(run,unavailable);
  return {...unavailable,...completedRepairHistory(run)};
}

export function recordVerdict(run:TicketRun,outcome:InvocationOutcome,attemptPolicy:Policy|undefined,recordedSupersededAttempt:boolean){
  const needsRepair=run.review?.repair&&outcome.verification?.status==='rejected'&&!outcome.verification.outsideContribution;
  if(outcome.delivery?.status==='delivered')observeStage(run,'Delivered',run.owner,outcome.delivery.commit,outcome.delivery.base??outcome.verification?.base,
    undefined,undefined,undefined,undefined,outcome.delivery.policyHash);
  else if(outcome.assignment?.phase==='Contributed')observeStage(run,'Contributed',run.owner,outcome.assignment.candidate,outcome.assignment.base,
    outcome.assignment.integrated?'Already integrated in the lead head':undefined);
  else if(outcome.assignment?.phase==='Completed')observeStage(run,'Completed',run.owner,outcome.verification?.candidate,outcome.verification?.base);
  else if(outcome.verification?.reconciliation&&run.currentReview?.contributionLead)
    observeStage(run,'Resolving contribution merge',run.owner,outcome.verification.candidate,outcome.verification.base,outcome.verification.findings[0]);
  // A merge conflict with the moved target ended the attempt before any review: it is no Verifier rejection.
  else if(outcome.verification?.status==='rejected'&&repairKind(outcome.verification)==='merge')
    observeStage(run,MERGE_CONFLICT_STAGE,run.owner,outcome.verification.candidate,outcome.verification.base,outcome.verification.findings[0]);
  else if(outcome.verification?.gateRejected)
    observeStage(run,'GateRejected',run.owner,outcome.verification.candidate,outcome.verification.base,outcome.verification.findings[0]);
  // Sent back before any review: the Developer repairs its own submission, so it is no Verifier rejection either.
  else if(submissionRejection(outcome.verification))
    observeStage(run,SENT_BACK_STAGE,run.owner,outcome.verification!.candidate,outcome.verification!.base,outcome.verification!.findings[0]);
  else if(outcome.verification&&!outcome.verification.pass)
    observeStage(run,outcome.verification.status==='rejected'?'Rejected':'Unavailable',run.owner,outcome.verification.candidate,outcome.verification.base);
  const {delivery,verification}=outcome;
  if(verification?.candidate&&verification.candidate!==verification.base)run.changedWork=true;
  const verifiedDelivery=run.goalManaged&&delivery?.status==='delivered'&&verification?.pass===true&&verification.status==='passed'&&
    !!delivery.commit&&(delivery.commit===verification.candidate||run.ticketIntegration?.state==='delivered')&&delivery.base===verification.base&&
    !!delivery.policyHash&&delivery.policyHash===attemptPolicy?.policyHash;
  if(recordedSupersededAttempt||(run.retainRepairHistory&&(needsRepair||run.repairHistory.length))||verifiedDelivery){
    recordAttempt(run,outcome,attemptPolicy);
  }
  return {needsRepair,delivery,verification,verifiedDelivery};
}

export function proposeNarrowing(run:TicketRun,by:NarrowingRequest['by'],evidence:NarrowingEvidence):void{
  const deferred=[...new Set(evidence.findings.map(finding=>finding.acceptance))];
  const acceptance=(run.currentReview?.team?.acceptance??[]).filter(line=>!deferred.includes(line));
  run.loop?.requestNarrowing({by,acceptance,deferred,evidence});
}

export function captureOwnerNarrowing(run:TicketRun):void{
  if(!run.narrowingRounds||!run.ownerNarrowingRequested)return;
  const evidence=eligibleNarrowing(run.ledgerView?.narrowing,run.narrowingRounds,!!run.currentReview?.narrowed,true);
  if(evidence){
    proposeNarrowing(run,'owner',evidence);
    run.ownerNarrowingRequested=false;
  }
}

export function carryNarrowing(run:TicketRun,hold:OwnerHold):OwnerHold{
  const request=run.loop?.pendingNarrowing;
  if(!request||hold.narrowingRequest===request)return hold;
  return {...withNarrowingOption(hold,request.evidence),narrowingRequest:request,
    findings:[...new Set([...request.evidence.findings.map(finding=>finding.summary),...hold.findings??[]])]};
}

export function triageQuestion(decision:AskOwner,checked?:RulingReview,autoApply?:TriageAutoApplyDecision):Extract<TriageSettlement,{ask:unknown}>{
  return {
    ask:{question:decision.question,suggestions:decision.suggestions,why:decision.why,...(decision.outside?{outside:decision.outside}:{}),...(decision.inRepository?{inRepository:true}:{}),
      ...(decision.ruleCard?{ruleCard:decision.ruleCard}:{}),...(checked?{review:checked}:{})},
    ...(autoApply?{autoApply}:{}),
  };
}

export function classifyOutcomeAction(run:TicketRun,answerableStops:boolean,needsRepair:boolean|undefined,verification:Verification|undefined,reviewedCheckFailed:boolean,outcome:InvocationOutcome,verifiedDelivery:boolean){
  const action=nextLoopAction({stage:'outcome',answerableStops,needsRepair,hasRepairContext:!!(run.review&&verification),
    status:verification?.status,checkHoldAmended:run.loop?.checkHoldAmended,
    sourceRejected:verification?.status==='rejected'&&(verification.gateRejected||repairKind(verification)==='verifier'),
    reviewedCheckFailed:reviewedCheckFailed&&!verification?.gateRejected,ownerRecheck:run.rejectedAttempt?.ownerRecheck,
    guardDenied:outcome.failureCode===CRUCIBLE_GUARD_DENIED,verifiedDelivery,unconfirmedVerifierStop:outcome.unconfirmedVerifierStop,
    resumeCondition:verification?.resumeCondition});
  if('clearCheckAmendment' in action&&action.clearCheckAmendment)run.loop?.clearCheckHoldAmendment();
  return action;
}

export function contradictedDecisionHold(run:TicketRun,id:string,cites:string):OwnerHold{
  const title=run.decisions.find(item=>item.id===id)?.title??id;
  const hold:OwnerHold={kind:'decision',cause:{kind:'decision-contradicted',decision:id},reason:`The Verifier says decision ${id} (${title}) contradicts "${cites}".`,ask:{question:`Keep or revoke decision ${id} (${title})?`,
    why:'The Verifier cites an acceptance line or invariant the decision contradicts.',suggestions:answers([
      {id:'',label:'Revoke the decision',recommended:true,consequence:'Its class and findings count again; the ticket follows its acceptance.',amendment:'',revoke:id},
      {id:'',label:'Keep the decision',consequence:'The Verifier judges the class by it.',amendment:`Owner: decision ${id} (${title}) stands; judge its class by it.`}])}};
  return hold;
}

const counted=(count:number,what:string)=>`${count} ${what}${count===1?'':'s'}`;

/** The repairs this ticket really had; the limit in the settings says nothing about them. */
const repairsMade=(run:TicketRun)=>Math.max(run.repairs,run.teamRepairSequence);

/** Why no repair follows. Without one before it, that is the rejection itself. */
export function repairsSpent(run:TicketRun,verification:Verification):string{
  const made=repairsMade(run),check=verification.checkFailure,[finding]=verification.findings;
  if(made)return `Stopped after ${counted(made,'repair round')}; ${check?'the check still fails':'the last findings remain'}.`;
  return check?`The ${check.name??'required'} check fails.`:`The Verifier rejected it${finding?': '+finding:'.'}`;
}

/** The same as a fact: how many repairs were made, or else what stopped the work without one. */
export function spentCause(run:TicketRun,verification:Verification):QuestionCause{
  const rounds=repairsMade(run);
  return rounds?{kind:'repairs-spent',rounds}:{kind:verification.checkFailure?'check-failed':'rejected'};
}

export function spentRepairOutcome(run:TicketRun,outcome:InvocationOutcome,repairVerification:Verification,stalled?:string):InvocationOutcome{
    const made=repairsMade(run);
    const check=repairVerification.checkFailure;
    const merge=run.currentReview?.contributionLead&&repairVerification.reconciliation;
    return {...outcome,repairs:run.repairs,...completedRepairKinds(run),...completedRepairHistory(run),verification:{...repairVerification,status:'unavailable',
      findings:[...stalled?[`Stopped repairing, because ${stalled}. The last findings follow.`]:!made&&repairVerification.findings.length?[]:[check?`Stopped after ${counted(made,'repair round')}; the ${check.name??'required'} check still fails after the last source change. Its output follows.`
        :merge?`Stopped after ${counted(made,'merge repair round')}. The contribution merge remains unresolved.`
        :repairVerification.reconciliation?`Stopped after ${counted(made,'merge repair round')}. The merge with the current target remains unresolved.`
        :`Stopped after ${counted(made,'repair round')}; the Verifier's last findings follow.`],...repairVerification.findings],
      resumeCondition:'Amend the accepted requirement or repair the candidate, then resume.'}};
}

export function ownerResponseDeadline(run:TicketRun){
  return run.goalOutcome
    ?Date.now()+(run.currentReview?.ownerResponseTimeoutMs??DEFAULT_OWNER_TIMEOUT_HOURS*MILLISECONDS_PER_HOUR)
    :undefined;
}

/** Waits for the owner: a Re-check request returns; an answer is applied and ends this step like an amendment. */
/** The one answer a final review hold offers beside Re-check when the reviewer passed but left out its evidence arrays (#61). */
export const acceptReviewerPass:NonNullable<OwnerHold['ask']>={question:'The final reviewer passed the goal with no findings but did not return its evidence arrays. Integrate on its pass and the Verifier\'s recorded evidence?',
  why:'Re-checking asks the same reviewer again; this answer uses the reviewer\'s pass and the source review\'s observed evidence instead.',
  suggestions:[{id:'A1',label:'Integrate on the reviewer pass and the recorded evidence',acceptFinalReview:true,
    consequence:'Delivers the reviewed candidate. The reviewer\'s pass counts with the Verifier\'s recorded evidence; no new review runs.',
    amendment:'Owner: integrate on the final reviewer\'s pass and the Verifier\'s recorded evidence.'}]};

export function revokedDecisionHold(run:TicketRun,record:DecisionRecord){
  if(record.settles)run.heldClass=record.settles;
  observeStage(run,'NeedsOwner',run.owner,undefined,undefined,`The owner revoked decision ${record.id}`);
  const reason=`The owner revoked decision ${record.id} (${record.title}); the brief no longer contains it and its class counts again.`;
  const hold:OwnerHold={kind:'decision',cause:{kind:'decision-revoked',decision:record.id},reason,
    ...(record.settles?{class:record.settles}:{}),ask:{question:`How should "${record.settles??record.title}" be judged now?`,why:'A revoked decision returns to the owner.',
      suggestions:answers([{id:'',label:'Keep the acceptance',recommended:true,consequence:'What the ticket asks for stays the same. The same problem may stop it again.',
        amendment:'Owner: keep the acceptance as written. Repair the class once, through one reading point, with a generated test through the real entry point.'},
      {id:'',label:'Restore it as mine',consequence:'The same ruling applies, settled by the owner.',amendment:`Settled by the owner (restoring ${record.id}): ${record.text}`}])}};
  return {hold,reason};
}

export function pendingNarrowingHold(run:TicketRun){
  const hold=carryNarrowing(run,{kind:'decision',cause:{kind:'narrowing'},reason:'Resolve the narrowing request before continuing repairs.'});
  const outcome:InvocationOutcome={state:'unavailable',directory:run.owner.directory,
    ...(run.currentReview?{verification:{base:run.currentReview.base,directory:run.owner.directory,
      pass:false,status:'unavailable',findings:hold.findings??[],evidence:[]}}:{})};
  return {hold,outcome};
}

export function deadlineFor(run:TicketRun,deadline:Deadline){
  return deadline==='owner-response'?ownerResponseDeadline(run):deadline;
}

export function ruleRecordFields(ruling:Ruling){
  const {nowRejected,nowAccepted,acceptanceLinesTouched,invariantsTouched,verifierScope,changesPublicBehavior,scope}=ruling;
  return {impact:{nowRejected,nowAccepted,acceptanceLinesTouched,invariantsTouched,verifierScope,
    ...(changesPublicBehavior===undefined?{}:{changesPublicBehavior})},...(scope?{scope}:{})};
}

export function withNarrowingOption(hold:OwnerHold,narrowing:NarrowingEvidence):OwnerHold{
  const deferred=[...new Set(narrowing.findings.map(finding=>finding.acceptance))];
  return {...hold,narrowing,reason:`Narrowing option: defer ${deferred.map(line=>JSON.stringify(line)).join(', ')} to a follow-up ticket.\n${hold.reason}`,
    findings:narrowing.findings.map(finding=>finding.summary)};
}

export function narrowingRecordFields(decision:Ruling|Split,approvedFor?:DecisionRecord['approvedFor']):Pick<DecisionRecord,'narrowing'|'approvedFor'>{
  return decision.kind==='narrow'&&decision.narrowing?{narrowing:{loss:decision.narrowing.loss,acceptance:keptAcceptance(decision)},
    ...(approvedFor?{approvedFor}:{})}:{};
}

/** The findings that a verdict's ledger notes number. */
export const ledgerFindings=(verdict:Verification)=>verdict.ledgerFindings??verdict.findings;

/** A source rejection with the failure of a check that ran beside the review. */
export function withCheckFailure(rejection:Verification,failure:Verification):Verification{
  const added=failure.findings.map(finding=>`Also, a check ran beside the review and failed: ${finding}`);
  return {...rejection,findings:[...rejection.findings,...added],evidence:[...rejection.evidence,...failure.evidence],
    ...(rejection.ledgerFindings?{ledgerFindings:[...rejection.ledgerFindings,...added.map(ledgerFinding)]}:{})};
}

export function mergeRejections(first:Verification,second:Verification):Verification{
  const references=({directory,verdictSha256,structuredBlockers,verdictReferences}:Verification):SourceVerdictReference[]=>
    verdictReferences??(verdictSha256?[{directory,verdictSha256,...(structuredBlockers?{structuredBlockers}:{})}]:[]);
  const verdictReferences=[...references(first),...references(second)];
  const {outsideContribution,findingSummaries,...original}=first;
  return {...original,verdictSha256:undefined,structuredBlockers:undefined,
    ...(outsideContribution&&second.outsideContribution?{outsideContribution}:{}),
    ...(second.unplannedRule?{unplannedRule:true}:{}),
    ...(findingSummaries||second.findingSummaries?{findingSummaries:[...findingSummaries??first.findings,...second.findingSummaries??second.findings].slice(0,8)}:{}),
    ...(verdictReferences.length?{verdictReferences}:{}),
    ...(second.checkSuggestions?.length?{checkSuggestions:[...new Set([...first.checkSuggestions??[],...second.checkSuggestions])]}:{}),
    ...(first.ledgerFindings||second.ledgerFindings?{ledgerFindings:[...ledgerFindings(first),...ledgerFindings(second)]}:{}),
    findings:[...first.findings,...second.findings],evidence:[...first.evidence,...second.evidence],
    ledger:[...first.ledger??[],...(second.ledger??[]).map(note=>({...note,finding:note.finding+ledgerFindings(first).length}))]};
}

/** Combine rejecting passes and report unavailable passes beside the signed verdict. */
export function combineFirstPasses(reviewed:Verification,passes:(Verification|UnavailablePass|undefined)[],
  completion?:{allowPartial:boolean;primaryFailure?:string}):{verification:Verification;secondOpinion?:string;followUps?:string[]}{
  const completed=passes.filter((pass):pass is Verification=>!!pass&&'status' in pass);
  let verification=reviewed;
  for(const second of completed)if(second.status==='rejected'&&(!completion||reviewed.status!=='unavailable'))
    verification=verification.status!=='rejected'?second:mergeRejections(verification,second);
  const missing=passes.length-completed.length;
  let secondOpinion:string|undefined;
  if(completion){
    const reasons=passes.flatMap((pass,index)=>pass&&'status' in pass?[]:
      [`Verifier ${index+2} ${pass?.unconfirmedStop?'could not be confirmed stopped':'failed twice'}: ${pass?.reason??'No usable verdict'}`]);
    if(reviewed.status==='unavailable')reasons.unshift(`Verifier 1: ${completion.primaryFailure??reviewed.findings[0]??'No usable verdict'}`);
    if(reasons.length){
      secondOpinion=`${passes.length+1-reasons.length} of ${passes.length+1} Verifiers completed. ${reasons.join('. ')}`;
      if(verification.pass&&!completion.allowPartial)
        verification={candidate:reviewed.candidate,base:reviewed.base,directory:reviewed.directory,
          pass:false,status:'unavailable',findings:[secondOpinion],evidence:[]};
    }
  }else if(missing){
    secondOpinion=`Second opinion unavailable: ${missing} of ${passes.length} extra first-review pass${passes.length===1?'':'es'} failed twice.`;
  }
  const extraNotes=completed.flatMap(pass=>pass.followUps??[]);
  return {verification,...(secondOpinion?{secondOpinion}:{}),
    ...(extraNotes.length?{followUps:[...new Set([...reviewed.followUps??[],...extraNotes])]}:{})};
}

/**
 * Keeps what a review noted without blocking on it, and returns every note so far. A later review often passes without a word
 * about an earlier note, which settles nothing (#1146), so the note then says where it comes from.
 */
export function collectReviewNotes(notes:Set<string>,latest:readonly string[]=[]):string[]{
  const earlier=[...notes].filter(note=>!latest.includes(note));
  for(const note of latest)notes.add(note);
  return [...latest,...earlier.map(note=>note+earlierReview)];
}

export function verifierFailureReason(outcome:InvocationOutcome):string{
  return outcome.failure||outcome.failureCode||outcome.launchFailure&&`It never started: ${outcome.launchFailure}`||(typeof outcome.exitCode==='number'? `Exit code ${outcome.exitCode}`:`Invocation ${outcome.state}`);
}

/**
 * Whether a failed contribution keeps blocking its owner instead of becoming a note: without a recorded identity, work or
 * readable worktree (never launched), with a sibling depending on it while not contained, or while it waits for an owner
 * decision, which must reach the ticket owner even when the owner already contains its commit.
 */
export function contributionKeepsBlock(child:Pick<InvocationOutcome,'verification'>,
  held:{contained?:'ancestor'|'patch-equivalent'|'empty'|false;error?:string;ownerUnavailable?:true}|undefined,
  known:{key?:string;needed?:boolean}|undefined):boolean{
  const contained=held?.contained==='empty'?false:held?.contained;
  return !!child.verification?.ownerHold||!!held?.ownerUnavailable||!!held?.error||!known?.key||held?.contained==='empty'||!!known.needed&&!contained;
}

export function repairKind(verification:Pick<Verification,'checkFailure'|'reconciliation'>):keyof RepairKinds{
  return verification.checkFailure?'check':verification.reconciliation?'merge':'verifier';
}

/** Work that took its own change back is no delivery, also when the review of what is left passed: the owner says how it goes on. */
export function nothingToDeliver<T extends InvocationOutcome>(outcome:T,target='the target branch'):T{
  const reason=`This work took its own change back. Compared with ${target} nothing is different, so there is nothing to deliver. `+
    'Cancel the ticket if you no longer want it, or say what should be built.';
  return {...outcome,delivery:undefined,verification:{...outcome.verification!,pass:false,status:'unavailable',findings:[reason],
    ownerHold:{kind:'decision',cause:{kind:'nothing-to-deliver'},ownerOnly:true,reason}}};
}

export function unchangedDelivery(candidate:string,policyHash?:string):Delivery{
  return {status:'delivered',unchanged:true,commit:candidate,base:candidate,...(policyHash?{policyHash}:{})};
}

export function retainedVerifierLaunchFailure(observed:InvocationOutcome,directory:string):Pick<Verification,'directory'|'failureCode'>|undefined{
  if(observed.failureCode===RECOVERED_VERIFIER_PAUSED)return {failureCode:observed.failureCode,directory};
  if(observed.failureCode===TEMPORAL_ISSUE_SOURCE_UNAVAILABLE){
    return {failureCode:observed.failureCode,directory};
  }
}

export function verifierTransportCause(verifier:Invocation,observed:InvocationOutcome):TransportCause|undefined{
  if(verifier.backend?.cli!=='codex'||verifier.agent?.role!=='verifier'||
    observed.directory!==verifier.directory||observed.state!=='completed'||observed.exitCode!==-1||observed.failureCode)return;
  if(observed.failure==='Error: Codex connection failed')return 'Codex connection failed';
  if(observed.failure==='Error: Codex connection closed')return 'Codex connection closed';
}

export const incompleteTwice='The model returned an incomplete response twice.';

export const incompleteWithChanges='The model returned an incomplete response after changing files.';

export const incompleteWithoutCleanWorktree='The model returned an incomplete response and the worktree could not be confirmed unchanged and clean.';

export const guardModelRetryWorktree='guard-incomplete-model-retry-worktree';

export function incompleteModelTurn(observed:InvocationOutcome):boolean{
  if(observed.state!=='completed'||!observed.failure||observed.failureCode||observed.stopRequested)return false;
  return /^(?:Error: )?(?:incomplete response(?: returned)?|response[._ ]incomplete|max_output_tokens|max_tokens|error_max_turns)(?:[,:.]|$)/i.test(observed.failure)||
    /^(?:Error: )?(?:Codex role turn incomplete$|Claude worker turn failed \((?:max_output_tokens|max_tokens|error_max_turns)\):)/.test(observed.failure);
}

// The activity confirms the exact scoped suite and its selector before any reuse.
export const deliverySuiteSpec=(spec:Invocation)=>!!spec.checkAdmission?.target&&!spec.crossBaseInputs&&!spec.affectedCheck&&
  (spec.args[1]==='test'&&spec.args[2]==='--'||spec.args.length===3&&spec.args[1]==='run'&&spec.args[2]==='test:quality');

export function retainCompletedChecks(origins:Array<CheckReceiptOrigin|undefined>,required:Invocation[],checks:CheckObservation[],integration=false,reusable?:boolean[]){
  for(const receipt of checks){
    const index=required.findIndex(spec=>receipt.invocation===spec.id+(integration?'-integration':''));
    const spec=required[index];
    if(!spec||receipt.state!=='completed'||receipt.exitCode!==0||receipt.failure||receipt.failureCode||receipt.reusedFrom)continue;
    if(!spec.crossBaseInputs&&!(reusable?.[index]&&deliverySuiteSpec(spec)))continue;
    if(spec.checkTier==='full'||!reusable?.[index])continue;
    origins[index]=receipt.carriedFrom??{spec:integration?
      {...spec,id:spec.id+'-integration',directory:derivedArtifactDirectory(spec.directory,'-integration')}:spec,receipt};
  }
}

export function repairableCheckFailure(check:Pick<CheckObservation,'state'|'exitCode'|'failure'|'failureCode'>,admitted?:Invocation['checkAdmission']):boolean{
  if(check.state==='interrupted'&&check.failureCode==='INVOCATION_DEADLINE')return Boolean(admitted);
  return check.state==='completed'&&((check.exitCode??-1)>0&&!check.failure&&!check.failureCode||
    Boolean(admitted)&&check.failureCode==='ENOENT');
}

export function failedCheckForRetry(outcome:InvocationOutcome,rejected:Verification,required:Invocation[]){
  for(const [checks,integration] of [[outcome.checks,false],[outcome.integrationChecks,true]] as const){
    for(const receipt of checks??[]){
      const index=required.findIndex(spec=>receipt.invocation===spec.id+(integration?'-integration':''));
      const check=required[index];
      const spec=check&&integration?{...check,id:check.id+'-integration',directory:derivedArtifactDirectory(check.directory,'-integration')}:check;
      if(check&&spec&&receipt.invocation===spec.id&&receipt.directory===rejected.directory&&receipt.candidate===rejected.candidate&&receipt.base===rejected.base&&
        (repairableCheckFailure(receipt,spec.checkAdmission)||
          rejected.gateRejected&&!!spec.checkAdmission&&receipt.failureCode===CHECK_FIXTURE_PREREQUISITE)){
        const phase=integration?'integration' as const:'candidate' as const;
        const stage=outcome.gateFirst&&!integration?required:checksForStage(required,phase);
        return {receipt,spec,index,progress:{phase,position:stage.indexOf(check)+1,total:stage.length,tier:check.checkTier??'fast',name:check.checkName,checkWorkspace:check.checkWorkspace}};
      }
    }
  }
}

export function observedFailedCheck(outcome:InvocationOutcome){
  const check=outcome.verification;
  if(check?.checkFailure)return [...outcome.checks??[],...outcome.integrationChecks??[]].find(receipt=>
    receipt.directory===check.directory&&receipt.candidate===check.candidate&&receipt.base===check.base);
}

export function isEnvironmentalCheckFailure(failed:Pick<CheckObservation,'state'|'exitCode'|'failureCode'|'failure'|'contentionExhausted'|'missingCheckLauncher'>,findings:string[]):boolean{
  if(failed.missingCheckLauncher||failed.failureCode==='INVOCATION_DEADLINE'||
    failed.failureCode==='OBSOLETE_CHECK_INPUT'||failed.failureCode===CRUCIBLE_GUARD_DENIED||failed.failureCode===PROVIDER_WAIT_PAUSED)return false;
  if(failed.contentionExhausted||failed.failureCode||failed.failure||failed.state!=='completed'||failed.exitCode===undefined)return true;
  const marker='Its output ends:\n';
  return findings.some(finding=>{
    const output=finding.indexOf(marker);
    if(output<0)return false;
    const diagnostic=finding.slice(output+marker.length);
    return busyCheckOutput(diagnostic)||busyCheckEndpoint(diagnostic)||
      failed.exitCode===ENVIRONMENT_UNAVAILABLE_EXIT&&environmentUnavailableOutput(diagnostic.replace(/\nThis check ran in a clean checkout of commit [^\n]+\.\s*$/,''));
  });
}

export function unchangedCheckHold(failed:CheckObservation,rejected:Verification):OwnerHold{
  const marker='Its output ends:\n';
  const finding=rejected.findings.find(line=>line.includes(marker));
  const output=finding?.slice(finding.indexOf(marker)+marker.length).replace(/\nThis check ran in a clean checkout of commit [^\n]+\.\s*$/,'');
  const lines=(output?.trim()||failed.failure||'').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').split(/\r?\n/);
  const setup=lines.find(line=>/['"][^\n]+['"] is not recognized|\b(?:command|module|package) not found\b|\b(?:cannot find|no) module\b|\bModuleNotFoundError\b|:\s+not found\s*$/i.test(line));
  const checkSetup=failed.failureCode==='ENOENT'||!!failed.missingCheckLauncher||!!setup;
  const last=lines.at(-1)?.trim();
  const diagnosis=setup&&setup.trim()!==last?` Setup error: ${setup.trim().slice(0,160)}`:'';
  const name=failed.name??rejected.checkFailure?.name;
  const clean=failed.checkWorkspace==='clean'?' in a clean checkout':'';
  const action=checkSetup?'Restore the missing tool or dependencies, then choose Re-check.'
    :'Choose Re-check to rerun the recorded command.';
  const reason=`Required check${name?' '+name:''} failed${clean} (exit code ${failed.exitCode??'unavailable'}).${diagnosis}${last?` Last output: ${last.slice(-240)}`:''}\n${action}`;
  return {kind:'recheck',cause:{kind:'check-failed',...(checkSetup?{setup:true}:{})},reason,findings:rejected.findings.slice(0,8)};
}

export function failedAfterReview(outcome:InvocationOutcome,review:PassedCheckReview|undefined):boolean{
  const failed=outcome.verification;
  return !!review&&!!failed?.candidate&&failed.candidate===review.verification.candidate&&failed.base===review.verification.base&&
    (outcome.ciChecks?.some(check=>check.directory===failed.directory&&check.status!=='passed')||
      [...outcome.checks??[],...outcome.integrationChecks??[]].some(check=>check.directory===failed.directory&&
        (check.state!=='completed'||check.exitCode!==0||check.failure||check.failureCode)));
}

export function aggregateReviewBinding(prepared: Awaited<ReturnType<typeof prepareAggregateGoalReview>>): AggregateReviewBinding {
  const { invocation, candidate, target, fingerprint, repairOutcome, delivered, contractReport, obligations } = prepared;
  return { invocation: invocationLocation(invocation), candidate, target, fingerprint, repairOutcome,
    ...(delivered?{delivered}:{}), ...(contractReport?{contractReport}:{}), ...(obligations?{obligations}:{}) };
}

export function underlyingFailureMessage(error:unknown):string{
  let cause=error;
  while(cause instanceof Error&&cause.cause instanceof Error)cause=cause.cause;
  return cause instanceof Error?cause.message:String(cause);
}

/** The recorded evidence an owner's acceptance stands on, named as the owner's acceptance of the Verifier's evidence of `key` (#61). */
export const acceptedEvidence=(key:string,lines:string[])=>lines.map(line=>`Accepted by owner on Verifier evidence of ${key}: ${line}`);

/** A planning turn does not wait for a lost connection, because a person can ask again. So the finding says what the CLI said. */
export function planningFailure(observed: InvocationOutcome, finding: string) {
  const said = observed.failure?.replace(/^Error: /, '').replace(/\s+/g, ' ').trim().slice(0, 500);
  return {
    finding: observed.failureCode === PLANNING_ARCHITECTURE_CHANGED && observed.failure ? observed.failure
      : finding + (observed.launchFailure ? `. It never started: ${observed.launchFailure}` : said ? `: ${said}` : ''),
    directory: observed.directory,
  };
}
