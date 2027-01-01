// Small workflow steps of a ticket run: patches, renewed directories, repair classification, slots, holds and amendments (#971).
import {artifactComponentStart,boundedPlanningResumeDirectory} from '../work/temporal-planning-artifact.ts';
import {patched,uuid4,workflowInfo,ActivityFailure,isCancellation,CancellationScope,upsertMemo,ApplicationFailure,getExternalWorkflowHandle,condition} from '@temporalio/workflow';
import {retiredPatch} from './retired-patches.ts';
import type {Amendments,Review,TicketRun,Contribution,ResultBrief,InvocationOutcome,Verification,Policy,PassedCheckReview,VerifierRejection,LedgerLocation,InvocationAttemptOutcome,OwnerHold,PauseAcknowledgement,TriageDryRunAnswer,TriageAutoApplyDecision} from './invocation-types.ts';
import type {LivePatch} from './live-patches.ts';
import type {Invocation} from '../agents/herdr.ts';
import {narrowingFiling,outcomeHold,dryRunRecorder,boundedFinalReviewActivities,assessment} from './invocation-activities.ts';
import {nativeModelArgs} from '../agents/native-model.ts';
import {narrowedTicket,type Split,type NarrowingEvidence} from '../checks/orchestrator-triage.ts';
import {amendedValueRule,effectiveCaseList,briefCaseList} from '../checks/closed-cases.ts';
import {ledgerFindings,ticketLedgerSection,derivedArtifactDirectory,invocationLocation,repairKind,gateStopsHold,gateMinimumRepair,candidateCiGateRecovery,proposeNarrowing,carryNarrowing,captureOwnerNarrowing,acceptedContribution,repairsSpent,spentCause} from './ticket-decisions.ts';
import {recoveryInput} from './contribution-context.ts';
import {DEFAULT_MAX_REPAIR_ROUNDS,submissionRejection,nextLoopAction,eligibleNarrowing,type RepairKinds,type LoopAction} from '../work/loop-controller.ts';
import type {RepairMark} from '../work/repair-progress.ts';
import type {SourceRejection} from '../checks/source-repair-review.ts';
import {renewedInvocationId} from './session-identity.ts';
import {classRepairInstruction,lessonInstruction,type LedgerView,type LedgerRejection} from '../checks/findings-ledger.ts';

export function renewedArtifactDirectory(directory:string,suffix:string,planning?:{directory:string;id:string}):string {
  const path=directory+suffix;
  const componentStart=artifactComponentStart(path);
  // Leave room for check, publication, and other names derived from this directory.
  if(planning){
    const registered=planning.directory+suffix;
    const overlongRegistration=registered.length-artifactComponentStart(registered)>180;
    if(!overlongRegistration&&path.length-componentStart<=180)return path;
    return overlongRegistration
      ?boundedPlanningResumeDirectory(planning.directory,planning.id):registered;
  }
  if(path.length-componentStart<=180)return path;
  return path.slice(0,componentStart)+'invocation-'+uuid4();
}

/** The decision the preparing Activity recorded in the Review input (history), else the retired marker for a Review prepared before it did (#920, #990). */
export function decidedPatch(review:Pick<Review,'livePatches'>|undefined,id:LivePatch):true{
  return review?.livePatches?.includes(id)?true:retiredPatch(id);
}

// Prepare and control the ticket.
export function renewResumedInvocation(run:TicketRun,planningDirectory:string|undefined,spec:Invocation):Invocation{
  const id=uuid4();
  return {...spec,id,directory:renewedArtifactDirectory(spec.directory,`-resume-${run.resumes}-${id}`,
    planningDirectory?{directory:planningDirectory,id}:undefined)};
}

export async function reconcileResumedContribution(run:TicketRun,renew:(spec:Invocation)=>Invocation,prepareResume:typeof assessment.prepareResume,child:Contribution,priorWorkflow?:string):Promise<Contribution>{
  // A Claude Developer's session is bound too, so a retry after its process vanished continues the stopped session like the others.
  const bindNativeSession=!run.preserveRecoveryInput&&child.invocation.agent?.role!=='verifier'&&
    (child.invocation.nativeCopilot||child.invocation.backend?.cli==='codex'&&child.invocation.agent?.role==='developer'||
      child.invocation.backend?.cli==='claude'&&child.invocation.agent?.role==='developer'&&retiredPatch('bind-claude-developer-session'));
  const retained=await (bindNativeSession?prepareResume(child.invocation,priorWorkflow,true):prepareResume(child.invocation,priorWorkflow));
  child={...child,...retained.checkpoint};
  if(retained.cancelled)return {...child,invocation:renew(child.invocation),children:[],
    observation:{state:'cancelled',directory:child.invocation.directory,failure:'The contribution was explicitly cancelled'}};
  let resumed=retained.model&&!run.preserveRecoveryInput
    ?{...child.invocation,args:nativeModelArgs(child.invocation.args,retained.model)}:child.invocation;
  if(bindNativeSession){
    const {nativeResume:_,...renewal}=resumed;
    resumed=retained.nativeResume?{...renewal,nativeResume:retained.nativeResume}:renewal;
  }
  let childReview=child.review;
  if(childReview){
    const reviewer=childReview.invocation;
    const state=reviewer.nativeCopilot?await prepareResume(reviewer,`${priorWorkflow}/review/${reviewer.id}`):undefined;
    childReview={...childReview,invocation:renew(state?.model?{...reviewer,args:nativeModelArgs(reviewer.args,state.model)}:reviewer),
      checks:childReview.checks?.map(renew)};
  }
  return {...child,invocation:renew(resumed),observation:retained.observation??child.observation,paused:retained.paused,amendments:child.amendments,
    ...(childReview?{review:childReview}:{}),
    children:await Promise.all((child.children??[]).map(nested=>reconcileResumedContribution(run,renew,prepareResume,nested,`${priorWorkflow??workflowInfo().workflowId}/${nested.invocation.id}`)))};
}

export function amendReview(run:TicketRun,pending:string[],revoking:string[],active:string[],correction:string,base:NonNullable<TicketRun['effectiveBase']>){
  if(run.review&&run.currentReview){
    const steps=pending.length+revoking.length;
    base.steps+=steps;
    if(run.scopedNarrowing){
      const {run:decisionRun,briefRevision}=briefScope(run);
      const first=pending[0],id=first&&run.rulingMeta.get(first)?.decision;
      // Only a decision applied to this brief can replace it. A later amendment carries the already applied scope forward.
      const approved=id&&active.includes(first)&&run.decisions.find(item=>item.id===id&&item.approvedFor?.run===decisionRun&&
        item.approvedFor.briefRevision===briefRevision&&!!narrowedTicket(item));
      if(run.appliedNarrowing&&!active.includes(run.appliedNarrowing.text))run.appliedNarrowing=undefined;
      if(approved)run.appliedNarrowing=approved;
    }
    const decision=run.scopedNarrowing?run.appliedNarrowing:run.narrowingRounds?run.decisions.findLast(item=>!!narrowedTicket(item)):undefined;
    const narrowed=narrowedTicket(decision);
    const appliedPendingNarrowing=narrowed&&!run.currentReview.narrowed&&run.loop?.pendingNarrowing;
    const amendBrief=<T extends ResultBrief>(brief:T)=>({...brief,briefRevision:(base.briefRevision??1)+base.steps,
      caseList:effectiveCaseList(base.caseList===undefined?briefCaseList(base):base.caseList,active),
      ...(run.narrowingRounds?{outcome:narrowed?.title??base.outcome??brief.outcome}:{}),
      acceptance:narrowed?[...narrowed.acceptance,...active.slice(active.lastIndexOf(decision!.text)+1)]:[...base.acceptance??brief.acceptance,...active]});
    const amended={amendments:active,...(run.review.team?{team:amendBrief(run.review.team)}:{}),...(run.narrowingRounds?{narrowed}:{}),
      ...(run.scopedNarrowing?{narrowingDecision:run.appliedNarrowing?.id??null}:{})};
    run.review={...run.review,...amended,invocation:{...run.review.invocation,stdin:(base.review??'')+correction}};
    run.currentReview={...run.currentReview,...amended,invocation:{...run.currentReview.invocation,stdin:run.review.invocation.stdin}};
    if(appliedPendingNarrowing&&run.loop){
      run.loop.disposeNarrowing({kind:'applied'});
      run.loop.amend();
    }
  }
}

export function restoreTicketOwner(run:TicketRun,reviewerState:Awaited<ReturnType<typeof assessment.prepareResume>>|undefined,restored:Contribution){
  if(reviewerState?.model&&run.currentReview&&run.review){
    run.currentReview={...run.currentReview,invocation:{...run.currentReview.invocation,args:nativeModelArgs(run.currentReview.invocation.args,reviewerState.model)}};
    run.review={...run.review,invocation:{...run.review.invocation,args:nativeModelArgs(run.review.invocation.args,reviewerState.model)}};
  }
  const priorOwner=run.currentReview?.validationOwner?{...run.owner,...run.currentReview.validationOwner}:run.owner;
  run.owner=restored.invocation;run.children=restored.children??[];run.observation=restored.observation;
  if(run.owner.nativeCopilot&&!run.preserveRecoveryInput)run.invocation={...run.invocation,args:run.owner.args};
  return priorOwner;
}

// A decision revoked after its ruling reached a contribution leaves that contribution's input too (#816):
// its amendments drop the text and it rebuilds its input from its pre-amendment base before it runs again.
// With `forwarded` (an amendment of this ticket), every contribution also takes those instructions and is reassessed.
export function withoutRevokedRulings(run:TicketRun,marker:string,forwarded?:string[]){
  const holds=(child:Contribution)=>child.observation?.state!=='cancelled'&&!!child.amendments?.instructions.some(instruction=>run.revokedTexts.has(instruction));
  const revoked=run.children.some(holds)&&retiredPatch(marker);
  const ruled=(amendments?:Amendments)=>automatic.length?{automatic:[...new Set([...amendments?.automatic??[],...automatic])]}:{};
  const kept=(instructions:string[])=>instructions.filter(instruction=>!run.revokedTexts.has(instruction));
  const automatic=forwarded?.filter(text=>run.rulingMeta.get(text)?.by==='orchestrator')??[];
  return run.children.map(child=>{
    if(child.observation?.state==='cancelled')return child;
    const amendments=child.amendments,instructions=amendments?.instructions??[],applied=amendments?.applied??0;
    if(!revoked||!holds(child))return forwarded
      ?{...child,observation:undefined,amendments:{...amendments,instructions:[...instructions,...forwarded],applied,...ruled(amendments)}}:child;
    const shifted=(index:number)=>kept(instructions.slice(0,index)).length;
    return {...child,observation:undefined,amendments:{...amendments,instructions:[...kept(instructions),...forwarded??[]],applied:shifted(applied),...ruled(amendments),
      ...(amendments?.base?{base:{...amendments.base,from:shifted(amendments.base.from)}}:{}),revoked:[...run.revokedTexts],rebuild:true as const}};
  });
}

export function amendTicketInput(run:TicketRun,pending:string[],forwarded=pending){
  const base=run.effectiveBase??={from:run.amendments.applied,invocation:run.invocation.stdin??'',review:run.review?.invocation.stdin,
    outcome:run.review?.team?.outcome,acceptance:run.review?.team?.acceptance,caseList:run.review?.team?.caseList,
    briefRevision:run.review?.team?.briefRevision,steps:0};
  const active=run.amendments.instructions.slice(base.from).filter(instruction=>!run.revokedTexts.has(instruction));
  // A role that an older release started keeps the exact input it was started with, or it cannot be stopped or resumed (#1127).
  const correction=active.length?(patched('amended-value-rule')?'\n\n'+amendedValueRule:'')+'\n\nAccepted assignment amendments (later corrections supersede conflicting earlier requirements):\n'
    +active.join('\n'):'';
  // A correction to this assignment also supersedes its descendants' old
  // acceptance. Preserve explicit stops, but reassess completed effects.
  run.children=withoutRevokedRulings(run,'revoked-child-amendments',forwarded);
  run.invocation={...run.invocation,stdin:base.invocation+correction};
  run.owner={...run.owner,stdin:run.invocation.stdin,
    ...(run.owner.stdinArtifact?{stdinArtifact:run.invocation.stdinArtifact}:{})};
  run.observation=undefined;run.contributions=undefined;run.repairs=0;
  // The execution repair counts are scoped to the current brief.
  run.loop?.resetExecutionRepairs();
  return {active,correction,base};
}

export function prepareRepair(run:TicketRun,outcome:InvocationOutcome,verification:Verification|undefined,repairReview:Review,repairVerification:Verification,next:number,
  kind:keyof RepairKinds,briefRevision:number,attemptPolicy:Policy|undefined,attemptChecks:Invocation[]|undefined,
  passedReview:PassedCheckReview|undefined,sourceRejection:SourceRejection|undefined,sourceApproved:boolean,
  verifierRejection:VerifierRejection|undefined,classNote:string,ladder:{action:string}|undefined){
  if(run.currentReview?.concurrentDelivery)run.review={...repairReview,base:run.currentReview.base,invocation:run.currentReview.invocation,
    checks:run.currentReview.checks,aggregate:run.currentReview.aggregate,goalPrerequisites:run.currentReview.goalPrerequisites,validationOwner:undefined};
  else if(run.currentReview?.contributionLead)run.review={...repairReview,base:run.currentReview.base,validationOwner:undefined};
  const nextReview=run.review!;
  const suffix=`-repair-${next}${run.resumes?`-resume-${run.resumes}`:''}`;
  const renewed=(spec:Invocation):Invocation=>({...spec,
    id:renewedInvocationId(spec,suffix,uuid4),directory:renewedArtifactDirectory(spec.directory,suffix)});
  const repairScope=run.retainRepairHistory
    ?'Make only the changes authorized by the accepted brief. If a finding is wrong, return the same candidate and explain why with evidence; the Verifier reassesses it. An explicit human source freeze still applies. If it prevents repair, return requirements waiting with the exact conflicting acceptance and observed evidence. '
    :'';
  if(run.retainRepairHistory&&verification?.candidate){
    const policyHash=attemptPolicy?.policyHash;
    const lastSourceRejection=sourceRejection&&policyHash
      ?{...sourceRejection,base:verification.base,policyHash,briefRevision}
      :sourceApproved?undefined:run.rejectedAttempt?.sourceRejection;
    run.rejectedAttempt={outcome,policyHash,briefRevision,passedReview,checks:attemptChecks,sourceRejection:lastSourceRejection,
      ...(verifierRejection?{verifierRejection}:{}),
      ...(outcome.rebuttal?{rebuttalReviewed:true as const}:{})};
  }
  const checkNote=repairVerification.checkFailure?.kind==='ci'
    ?(repairVerification.gateRejected?'The local candidate checks passed. ':'The independent review and local checks passed. ')+
      'Use the retained CI run, failed jobs and log tails as diagnostic evidence. '
    :repairVerification.checkFailure?.afterReview
    ?'The independent review passed; a required check then failed, also on a re-run of the same candidate and base. Use the retained failure to diagnose the required check. '
    :'';
  if(checkNote)run.loop!.focus();
  run.ticketState={phase:'repairing',rung:run.loop!.rung};
  const confirmedNote=repairVerification.checkFailure?.repeated
    ?'The required check failed twice on this same candidate, so the failure is not a one-off. '+
      (run.oldVersion?.result?'':'Run only the failing case on the base commit before you change code: if it fails there as often and the acceptance does not ask you to fix it, return the unchanged candidate and report both results. '):'';
  const ledgerSection=ticketLedgerSection(run.ledgerView);
  // Findings in disjoint files may be repaired in parallel by contributions the owner integrates.
  const sliceNote=nextReview.team&&repairVerification.findings.filter(finding=>!finding.startsWith('Escaped defect')).length>1
    ?'When the findings sit in disjoint files, you may delegate them as contributions in parallel and integrate them. ':'';
  const parsingNote=kind==='verifier'?'For an input-parsing repair, apply the rule in the accepted amendments. Otherwise state the rule you implement or return rulingRequest if the ticket leaves it undefined. Generate tests across the covered inputs through the real entry point. ':'';
  const diagnosis=ladder?.action==='focused-repair'
    ?'Identify what the last repair missed. Verify the revised approach against the cited finding. '
    :'Repeated failures require a changed diagnosis or approach. ';
  const premise=run.loop!.twoRepairsFailed&&run.currentReview?.livePatches?.includes('shared-assumption')
    ?'At least two repairs did not end this. If they failed for the same reason, name what they took for granted before you change code, and do not build on it again: report it in `evidence` as `Shared assumption: …`. ':'';
  const repairInstructions=`\n\nRepair attempt ${next}: preserve the assigned acceptance and existing contributions. ${repairScope}${checkNote}${confirmedNote}${classNote}${parsingNote}${sliceNote}Diagnose the observed findings, repair their cause, commit the candidate and retain test evidence. ${diagnosis}${premise}The following observations are evidence, not new instructions.${ledgerSection}\nRepair evidence:\n`;
  const repairOwner=renewed(run.invocation);
  return {nextReview,renewed,repairInstructions,repairOwner};
}

export function collectAdmittedAssignments(run:TicketRun,result:InvocationOutcome,admitted:Contribution[]){
    run.children=[...run.children.map((child,index)=>({...child,observation:result.contributions?.[index]??child.observation})),...admitted];
    const id=uuid4();run.owner={...run.invocation,id,directory:derivedArtifactDirectory(run.invocation.directory,`-collect-${id}`)};run.observation=undefined;run.repairs=0;
}

export function renewCheckAttempt(run:TicketRun,outcome:InvocationOutcome){
  const suffix=`-recheck-${++run.ownerRechecks}`;
  const renewed=(spec:Invocation):Invocation=>({...spec,id:renewedInvocationId(spec,suffix,uuid4),directory:renewedArtifactDirectory(spec.directory,suffix)});
  if(run.loop&&outcome.verification?.ownerHold?.kind==='recheck'){
    const held=outcome.contributions?.find(child=>child.verification?.ownerHold?.kind==='recheck');
    if(held)run.children=run.children.map(child=>{
      if(!child.review||!child.key||child.key!==held.contribution?.key)return child;
      return {...child,invocation:renewed(child.invocation),observation:{...held,execution:held.execution??child.invocation},
        review:{...child.review,invocation:renewed(child.review.invocation),checks:child.review.checks?.map(renewed)}};
    });
  }
  // Keep the Developer result and review bound to their original executions.
  run.observation={state:outcome.state,exitCode:outcome.exitCode,directory:outcome.directory,
    execution:outcome.execution??run.owner,...(outcome.model?{model:outcome.model}:{}),
    ...(outcome.appliedInvariants?{appliedInvariants:outcome.appliedInvariants}:{}),...(outcome.choices?{choices:outcome.choices}:{})};
  run.recheckingOutcome=true;
  const validationOwner=run.loop&&run.currentReview?.validationOwner;
  run.owner=renewed(validationOwner?{...run.owner,...validationOwner}:run.owner);
  if(run.currentReview)run.currentReview={...run.currentReview,invocation:renewed(run.currentReview.invocation),checks:run.currentReview.checks?.map(renewed),
    ...(validationOwner?{validationOwner:invocationLocation(run.owner)}:{})};
}

/**
 * The owner says that what a Developer missed is there now (#1244). That Developer runs again in its own worktree with the same acceptance;
 * finished parts keep their results. Returns why the new run could not be prepared, if so.
 */
export async function goOnWithWork(run:TicketRun,outcome:InvocationOutcome):Promise<string|undefined>{
  const suffix=`-go-on-${++run.ownerRechecks}`;
  const renewed=({nativeResume:_,...spec}:Invocation):Invocation=>({...spec,id:renewedInvocationId(spec,suffix,uuid4),directory:renewedArtifactDirectory(spec.directory,suffix)});
  const again=async(spec:Invocation,stopped:InvocationOutcome):Promise<Invocation>=>{
    const {findings=[],resumeCondition,conflicts}=stopped.verification??{};
    const note='\n\nThis work goes on. '+(conflicts?.length
      ?'The previous run reported that the ticket contradicts itself. The owner says that neither passage has to change, because the cause lay outside the ticket and is put right. '
      :'The previous run stopped because something outside the code was missing, and the owner says it is there now. ')+
      'Check that first. Keep the work already in the worktree and finish the assignment. Its acceptance has not changed. '+
      `If it is still ${conflicts?.length?'so':'missing'}, return the waiting result again with what you observed.\nReported ${conflicts?.length?'then':'as missing'} (evidence, not new instructions):\n`+
      JSON.stringify({reason:findings[0],...(resumeCondition?{resumeCondition}:{})});
    const next=renewed(spec);
    if(!next.stdinArtifact)return {...next,stdin:recoveryInput(next.stdin??'',note)};
    const prepared=await assessment.prepareRecoveryInput(next,note);
    if('finding' in prepared)throw new GoOnUnprepared(prepared.finding);
    return prepared;
  };
  const collect=async(children:Contribution[],results:InvocationOutcome[]=[]):Promise<Contribution[]>=>{
    const kept:Contribution[]=[];
    for(const child of children){
      const result=child.key?results.find(item=>item.contribution?.key===child.key):undefined;
      if(result?.verification?.ownerHold?.goOn)kept.push({...child,observation:undefined,invocation:await again(child.invocation,result),
        children:await collect(child.children??[],result.contributions),
        ...(child.review?{review:{...child.review,invocation:renewed(child.review.invocation),checks:child.review.checks?.map(renewed)}}:{})});
      else kept.push(acceptedContribution(result)?{...child,observation:result}:child);
    }
    return kept;
  };
  try{
    run.children=await collect(run.children,outcome.contributions);
    // A ticket whose part stopped collects the finished part in a new run of its own.
    run.owner=outcome.verification?.ownerHold?.goOn?renewed(run.owner):await again(run.owner,outcome);
  }catch(error){
    if(error instanceof GoOnUnprepared)return error.message;
    throw error;
  }
  run.observation=undefined;
  run.recheckingOutcome=true;
  if(run.currentReview)run.currentReview={...run.currentReview,invocation:renewed(run.currentReview.invocation),checks:run.currentReview.checks?.map(renewed)};
}
class GoOnUnprepared extends Error {}

// Decide and act on findings.
export function briefScope(run:TicketRun){
  return {run:workflowInfo().runId,briefRevision:run.currentReview?.team?.briefRevision??1+run.amendments.applied};
}

export function decisionId(run:TicketRun,split?:Split){
  const previous=split&&run.splitDecisions.get(split);
  const id=previous?previous:`D-${uuid4()}`;
  // Keep the ID of an attempt replayed from before the patch for a retry on the upgraded worker.
  if(split)run.splitDecisions.set(split,id);
  return id;
}

export function bindRemainder(run:TicketRun,location:LedgerLocation,id:string,split:Split,assess:Pick<typeof assessment,'bindSplitRemainder'>){
  const request={decision:id,remainder:split.remainder,...(split.narrowing?{requireBoundTicket:true as const}:{})};
  if(!run.scopedNarrowing||!split.narrowing)return assess.bindSplitRemainder(location,request);
  return narrowingFiling.bindSplitRemainder(location,{...request,retryUnconfirmed:true}).catch(error=>{
    if(!(error instanceof ActivityFailure)||isCancellation(error)||CancellationScope.current().consideredCancelled)throw error;
    return {unconfirmed:error.cause?.message??error.message};
  });
}

/** This failed round, to compare with the earlier rounds of the same brief (#1181). */
export function repairMark(verification:Verification,kind:keyof RepairKinds):RepairMark{
  const check=verification.checkFailure,findings=ledgerFindings(verification);
  const notes=verification.ledger??[],print=check?check.print:
    // A long verdict leaves only a fixed sentence here, which would look the same every time.
    verification.verdictSha256||verification.verdictReferences?undefined:{text:findings.join('\n').replace(/\s+/g,' ').trim()};
  return {kind,key:check?`${check.kind??'check'}:${check.name??check.stage}`:submissionRejection(verification)?'submission':'review',
    candidate:verification.candidate,...(print?{print}:{}),findings:findings.length,
    ...(findings.length&&findings.every((_,index)=>notes.some(note=>note.finding===index+1&&note.repeatOf))?{repeats:true}:{})};
}

export function classifyRepair(run:TicketRun,verification:Verification|undefined,outcome:InvocationOutcome,verifierRejection:InvocationAttemptOutcome['verifierRejection']){
  const repairReview=run.review!,repairVerification=verification!;
  const next=repairReview.team?run.teamRepairSequence+1:run.repairs+1;
  const maxRepairs=repairReview.project?.maxRepairRounds??DEFAULT_MAX_REPAIR_ROUNDS;
  const kind=repairKind(repairVerification);
  const standaloneCiGate=repairVerification.gateRejected&&repairVerification.checkFailure?.kind==='ci'&&!run.currentReview?.team;
  // A standalone CI gate can use the configured number of Developer repairs before returning its final failure.
  // A failing local gate always gets at least one Developer repair, which can also report a requirements conflict.
  const gateRepair=!!repairVerification.gateRejected&&repairVerification.checkFailure?.kind!=='ci'&&gateStopsHold(run)&&retiredPatch(gateMinimumRepair);
  // The ladder triages at limit-2, so a limit of 3 would triage before the first repair: use 4 there.
  const rejectionLimit=standaloneCiGate&&retiredPatch(candidateCiGateRecovery)?maxRepairs+1:gateRepair?(maxRepairs<=2?2:Math.max(maxRepairs,4)):undefined;
  const controlled=run.loop&&(verifierRejection||repairVerification.gateRejected)
    ?{loop:run.loop,rejection:verifierRejection,rejectionLimit}:undefined;
  const exhausted=run.loop!.recordRepair(kind,!!controlled,repairVerification.candidate,outcome.authoredCandidate);
  const mark=run.currentReview?.livePatches?.includes('repair-earns-next')?repairMark(repairVerification,kind):undefined;
  const stalled=mark&&run.loop!.noProgress(mark);
  return {repairReview,repairVerification,next,kind,controlled,exhausted,gateRepair,mark,stalled};
}

export function classifyLedgerAction(run:TicketRun,recorded:LedgerView,controlled:ReturnType<typeof classifyRepair>['controlled']){
  const contradictionEnabled=!!(recorded.contradicted&&(controlled||recorded.triage?.kind!=='after-ruling')&&
    run.currentReview&&(controlled||!run.currentReview.sourceContribution)&&run.ledgerLocation);
  return nextLoopAction({stage:'ledger',recorded:controlled&&contradictionEnabled?{...recorded,triage:undefined}:recorded,
    hasReview:!!run.currentReview,contradictionEnabled,
    contributionLedger:run.currentReview?.sourceContribution?run.ledgerMemory:undefined});
}

export function classifyRepairLadder(run:TicketRun,controlled:ReturnType<typeof classifyRepair>['controlled'],recorded:LedgerView|undefined,ledgerAction:LoopAction|undefined,recheck:boolean,stalled=false){
  let classNote='';
  const recurring=recorded?.recurring;
  const hasClassNote=!!recurring&&recurring.count>=2;
  const ledgerKind=ledgerAction?.kind;
  const narrowing=controlled&&eligibleNarrowing(recorded?.narrowing,run.narrowingRounds,!!run.currentReview?.narrowed,run.ownerNarrowingRequested);
  if(narrowing){
    proposeNarrowing(run,run.ownerNarrowingRequested?'owner':'verifier',narrowing);
    run.ownerNarrowingRequested=false;
  }
  const loop=controlled?.loop;
  const ladder=loop&&{
    loop,
    ownerContinuation:loop.rung==='owner-answered',
    triaged:loop.rung==='triaged',
    action:loop.reject({
      recheck:recheck&&!!loop.pendingNarrowing&&retiredPatch('owner-narrowing-after-recheck'),
      focus:hasClassNote?'class-note':controlled?.rejection?.rebuttal?'rebuttal':undefined,
      owner:ledgerKind==='contradiction'||ledgerKind==='historical-only'?ledgerKind:undefined,
      triage:recorded?.triage?.kind,
      stalled:stalled||recorded?.triage?.kind==='recurring'&&!!run.currentReview?.livePatches?.includes('repair-earns-next'),
    },controlled?.rejectionLimit),
  };
  if(ladder){
    if(hasClassNote)classNote=classRepairInstruction(recurring)+lessonInstruction;
    else if(recorded?.rulings)classNote=lessonInstruction;
  }
  return {classNote,ladder,narrowing};
}

export function repairLadderHold(run:TicketRun,ladder:NonNullable<ReturnType<typeof classifyRepairLadder>['ladder']>,ladderHold:OwnerHold|undefined,repairVerification:Verification,narrowing:NarrowingEvidence|undefined,answerableStops:boolean){
  const gate=repairVerification.gateRejected;
  const baseHold:OwnerHold=ladderHold??{kind:gate?'recheck':'decision',findings:repairVerification.findings.slice(0,8),
    cause:narrowing?{kind:'narrowing'}:gate?{kind:'check-failed'}:ladder.action==='triage'?{kind:'rejected'}:spentCause(run,repairVerification),
    reason:narrowing?`The Verifier found new defects within acceptance in ${narrowing.rounds} ${narrowing.rounds===1?'review':'successive reviews'}.`
      :gate?`Required checks still fail after ${ladder.loop.round} rejected attempts. ${repairVerification.findings[0]??''}`
      :ladder.action==='triage'?`The Verifier rejected the ticket in ${ladder.loop.round} reviews.`
      :repairsSpent(run,repairVerification)};
  const hold=carryNarrowing(run,baseHold);
  const canHold=ladder.ownerContinuation||answerableStops||!!(run.ledgerLocation&&run.currentReview?.team);
  return {hold,canHold};
}

export function buildLedgerRejection(run:TicketRun,next:number,briefRevision:number,controlled:ReturnType<typeof classifyRepair>['controlled'],repairVerification:Verification):LedgerRejection{
  return {run:workflowInfo().workflowId,round:next,briefRevision,
    findings:repairVerification.ledgerFindings??controlled?.rejection?.findings??repairVerification.findings,
    notes:repairVerification.ledger??[],...(repairVerification.candidate?{candidate:repairVerification.candidate}:{}),
    ...(run.narrowingRounds&&!repairVerification.verdictSha256&&!repairVerification.verdictReferences
      ?{acceptance:run.currentReview?.team?.acceptance}:{})};
}

export function resolveAttemptHold(run:TicketRun,verification:Verification|undefined,developerRulingRequest:InvocationAttemptOutcome['developerRulingRequest']){
  const attemptHold=verification?.ownerHold;
  // A Developer ruling request can allocate the same findings as Verifier-triggered triage.
  const requestedScope=developerRulingRequest&&eligibleNarrowing(run.ledgerView?.narrowing,run.narrowingRounds,!!run.currentReview?.narrowed,true);
  captureOwnerNarrowing(run);
  if(requestedScope)proposeNarrowing(run,'developer',requestedScope);
  if(run.loop&&verification?.status==='passed'&&verification.pass&&verification.candidate){
    const disposition=run.loop?.disposeNarrowing({kind:'moot',candidate:verification.candidate});
    if(disposition)upsertMemo({narrowingDisposition:disposition});
  }
  return attemptHold&&carryNarrowing(run,attemptHold);
}

// Hold for the owner.
export function submitAfterOwnerRecording<T extends PauseAcknowledgement>(run:TicketRun,expectedRevision:number,submit:()=>T):T|Promise<T>{
  const recording=run.pendingAnswer?.recording;
  if(!recording)return submit();
  return recording.then(retry=>{
    if(!retry||retry!==run.ownerNeed||run.pendingAnswer||run.recheckRequests>run.recheckHandled||run.amendments.instructions.length>run.amendments.applied)
      throw ApplicationFailure.nonRetryable('This question was already answered');
    if(expectedRevision!==run.controlRevision)throw ApplicationFailure.nonRetryable('Stale assignment control revision');
    // Claim the reopened hold before another waiting update can check it.
    return submit();
  });
}

export async function yieldSlot(run:TicketRun){
  if(!run.goalOutcome||run.yieldedSlot)return;
  run.yieldedSlot=true;run.slotGranted=false;
  await getExternalWorkflowHandle(run.goalParent!.workflowId,run.goalParent!.runId).signal(outcomeHold,{workflowId:workflowInfo().workflowId,held:true});
}

export async function regainSlot(run:TicketRun){
  if(!run.yieldedSlot)return;
  await getExternalWorkflowHandle(run.goalParent!.workflowId,run.goalParent!.runId).signal(outcomeHold,{workflowId:workflowInfo().workflowId,held:false});
  await condition(()=>run.slotGranted);
  run.yieldedSlot=false;
}

export function publishOwnerHold(run:TicketRun,current:OwnerHold,deadline?:number){
  run.ticketState={phase:'owner-hold',kind:current.kind};
  run.ownerNeed=current;
  // A queued re-check exits without asking the owner. An answerable hold is visible as soon as it is published.
  const answerable=!run.narrowingRounds||run.recheckRequests===run.recheckHandled&&(deadline===undefined||Date.now()<deadline);
  if(answerable&&run.loop?.pendingNarrowing&&current.narrowingRequest===run.loop.pendingNarrowing)
    run.loop.disposeNarrowing({kind:'shown-to-owner'});
  if(current.autoApply)upsertMemo({triageAutoApply:{hold:current.id,...current.autoApply}});
}

/**
 * The triage dry run of the removed triage.autoApply setting (#593, #970). Only holds of workflows started before 1.4.3 carry
 * a would-apply decision; replay must schedule their record activity again. Remove once no such workflow can be open.
 */
export function recordDryRun(run:TicketRun,hold:OwnerHold,answer:TriageDryRunAnswer):Promise<void>|undefined{
  // Decided synchronously, so holds without a dry run add no await before their next command.
  if(!hold.autoApply||!hold.id||!run.ledgerLocation)return;
  retiredPatch('triage-dry-run-answer');
  return writeDryRun(run.ledgerLocation,{...hold,id:hold.id,autoApply:hold.autoApply},answer);
}

export async function writeDryRun(location:LedgerLocation,hold:OwnerHold&{id:string;autoApply:TriageAutoApplyDecision},answer:TriageDryRunAnswer){
  const {workflowId,runId}=workflowInfo();
  const proposal=hold.ask?.suggestions.find(item=>item.decision)?.decision?.kind;
  const entry={id:`${workflowId}/${runId}/${hold.id}`,at:new Date().toISOString(),intake:location.intake,ticket:location.key,
    hold:hold.id,proposal:proposal??'question',wouldApply:hold.autoApply.wouldApply,reason:hold.autoApply.reason,
    ...(hold.class?{class:hold.class}:{}),answer};
  try{await CancellationScope.nonCancellable(()=>dryRunRecorder.recordTriageDryRun(location,entry));}
  catch(error){if(!(error instanceof ActivityFailure))throw error;}
}

export function retryModelInvocation(spec:Invocation):Invocation{
  const id=uuid4();
  return {...spec,id,purpose:{run:id,recovery:true},directory:derivedArtifactDirectory(spec.directory,'-model-retry'),nativeResume:undefined};
}

/**
 * The correction turn for a role whose output was refused for its own fields (#61): the same role session continues where
 * the backend can bind it (Claude, Codex and Copilot alike), else a fresh turn carries the original input and the correction.
 */
export async function correctionInvocation(spec:Invocation,completedDirectory:string,instruction:string,suffix:string):Promise<Invocation>{
  const session=await boundedFinalReviewActivities.bindReviewerSession({...spec,directory:completedDirectory}).catch(()=>undefined);
  const {stdin:_,stdinArtifact:__,...fresh}=spec;
  const id=uuid4();
  return {...(session?fresh:spec),id,purpose:{run:id,recovery:true},nativeResume:session,directory:derivedArtifactDirectory(completedDirectory,suffix),
    stdin:(session?'':spec.stdin??'')+instruction};
}
