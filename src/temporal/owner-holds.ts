// Owner holds of a ticket run: publishing, waiting for and applying the owner's answer (#971).
import type {TicketRun,OwnerHold,TriageDryRunAnswer,HoldAnswer,WaitEscalation,OutcomeEscalation,InvocationOutcome,Verification,RejectedAttempt,TriageSettlement,ContributionEscalation} from './invocation-types.ts';
import {splitAmendment,type Suggestion as TriageSuggestion,type DecisionRecord} from '../checks/orchestrator-triage.ts';
import {revoke,ruleRecordFields,narrowingRecordFields,amend,captureOwnerNarrowing,carryNarrowing,deadlineFor,observeStage,completedRepairKinds,completedRepairHistory,gateStopsHold,gateMinimumRepair,observedFailedCheck,unchangedCheckHold} from './ticket-decisions.ts';
import {decisionActivities,assessment,blockedNotice} from './invocation-activities.ts';
import {decisionId,bindRemainder,briefScope,recordDryRun,publishOwnerHold,yieldSlot,regainSlot,renewCheckAttempt,goOnWithWork} from './ticket-run-steps.ts';
import {ActivityFailure,ApplicationFailure,CancellationScope,workflowInfo,condition} from '@temporalio/workflow';
import {retiredPatch} from './retired-patches.ts';
import {waitForInheritedResume} from './invocation-control.ts';
import {expiredOwnerResponse} from '../contracts/owner-hold.ts';
import {againAnswer,ownerQuestion,reviewCondition} from '../contracts/owner-question.ts';
import {sameFailure} from '../work/repair-progress.ts';

/** Applies the owner's chosen answer: a revocation, a recorded owner decision (a split files its remainder first) or an amendment. */
export async function applyAnswer(run:TicketRun,answer:TriageSuggestion,hold:OwnerHold,overridden:()=>boolean,confirmRecord:boolean):Promise<{reason:string}|'applied'|'overridden'>{
  if(answer.revoke){revoke(run,answer.revoke);return 'applied';}
  if(answer.acceptFinalReview||answer.rerunReview)return 'applied';
  let text=answer.amendment;
  if(answer.decision&&run.ledgerLocation){
    // An accepted owner update can be waiting on this result. A failed write must let the hold reopen.
    const assess=confirmRecord?decisionActivities:assessment;
    const decided=answer.decision.kind==='rule'?answer.decision.ruling:answer.decision.split;
    const id=decisionId(run,decided.kind==='rule'?undefined:decided);
    let remainder:DecisionRecord['remainder'];
    if(decided.kind!=='rule'){
      const bound=await bindRemainder(run,run.ledgerLocation,id,decided,assess);
      if('unconfirmed' in bound||decided.narrowing&&'local' in bound)
        return {reason:'unconfirmed' in bound?bound.unconfirmed:'The tracker did not confirm a follow-up ticket.'};
      remainder={...decided.remainder,...bound};
      text=splitAmendment(decided,'owner','url' in bound?`filed as ${bound.url}`:'kept locally');
    }
    const record:DecisionRecord={id,kind:decided.kind,title:decided.title,text,by:'owner',at:new Date().toISOString(),
      status:'active',...(hold.class?{settles:hold.class}:{}),...(decided.kind==='rule'?ruleRecordFields(decided):{}),
      ...(hold.ask?.review?{review:hold.ask.review}:{}),...(remainder?{remainder}:{}),
      ...narrowingRecordFields(decided,run.scopedNarrowing?briefScope(run):undefined)};
    try{run.decisions=await assess.recordTicketDecision(run.ledgerLocation,record);}
    catch(error){
      if(!confirmRecord||!(error instanceof ActivityFailure)||!(error.cause instanceof ApplicationFailure)||
        CancellationScope.current().consideredCancelled)throw error;
      // The ledger write can succeed before a later part of the recording activity fails.
      run.decisions=await assess.readTicketDecisions(run.ledgerLocation);
      if(!run.decisions.some(item=>item.id===id&&item.status==='active'))return {reason:error.cause.message};
    }
    if(overridden()){
      const revoked=await assessment.revokeTicketDecision(run.ledgerLocation,id);
      run.ledgerView=revoked.view;
      run.decisions=revoked.decisions;
      return 'overridden';
    }
    run.rulingMeta.set(text,{by:'owner',decision:id,...(hold.class?{settles:hold.class}:{})});
  }
  amend(run,text,answer.decision&&answer.decision.kind!=='rule'?(run.loop?'scope':'brief'):'answer');
  return 'applied';
}

/** What the owner can do about a hold besides deciding, for the comment on its ticket (#1244). */
const holdWay=(hold:OwnerHold):'go-on'|'recheck'|'decide'=>{
  const again=hold.kind==='recheck'?againAnswer(hold):undefined;
  return again?.way??'decide';
};

/** The question itself, so that the comment says what the owner is asked (#1464). */
const asked=({cause,class:cls,findings,ask}:OwnerHold)=>({cause,...(cls?{class:cls}:{}),...(findings?{findings}:{}),...(ask?{ask}:{})});

export async function waitForAnswer(run:TicketRun,hold:OwnerHold,deadline?:number):Promise<'recheck'|'expired'|'accepted'>{
  const previous=run.ticketState;
  captureOwnerNarrowing(run);
  let current:OwnerHold={...carryNarrowing(run,hold),id:`H${++run.holdSequence}`};
  const amendmentsAtStart=run.amendments.instructions.length;
  let recorded=false;
  const settle=(answer:TriageDryRunAnswer)=>{recorded=true;return recordDryRun(run,current,answer);};
  publishOwnerHold(run,current,deadline);
  await yieldSlot(run);
  try{
    if(run.goalOutcome&&run.ledgerLocation&&!reviewCondition(hold)&&run.recheckRequests===run.recheckHandled){
      const notice=`${workflowInfo().runId}/${current.id}`;
      if(deadline===undefined)await assessment.announceBlockedTicket(run.ledgerLocation,notice,current.reason,holdWay(current),asked(current));
      else{
        const remaining=deadline-Date.now();
        if(remaining<=0){
          const recording=settle({kind:'expired'});
          if(recording!==undefined)await recording;
          return 'expired';
        }
        try{await CancellationScope.withTimeout(remaining,()=>blockedNotice.announceBlockedTicket(run.ledgerLocation!,notice,current.reason,holdWay(current),asked(current)));}
        catch(error){
          if(CancellationScope.current().consideredCancelled)throw error;
        }
      }
    }
    for(;;){
      const ready=()=>run.recheckRequests>run.recheckHandled||!!run.pendingAnswer||run.goalManaged&&run.inherited.paused;
      if(deadline===undefined)await condition(ready);
      else if(!ready()&&(Date.now()>=deadline||!await condition(ready,deadline-Date.now()))){
        {const recording=settle({kind:'expired'});if(recording!==undefined)await recording;}
        return 'expired';
      }
      if(run.pendingAnswer){
        const submitted:HoldAnswer=run.pendingAnswer;
        if('instruction' in submitted){
          run.pendingAnswer=undefined;
          amend(run,submitted.instruction);
          {const recording=settle({kind:'instruction',by:'owner'});if(recording!==undefined)await recording;}
          return await CancellationScope.current().cancelRequested;
        }
        const chosen=current.ask?.suggestions.find(item=>item.id===submitted.answer);
        const keepPending=(!!chosen&&current.kind==='recheck')||submitted.superagent;
        // Old histories may already have accepted another answer during recording.
        const recording=chosen?.decision&&run.ledgerLocation&&!submitted.superagent
          ?Promise.withResolvers<OwnerHold|undefined>():undefined;
        if(recording)submitted.recording=recording.promise;
        else if(!keepPending)run.pendingAnswer=undefined;
        if(!chosen)continue;
        let retry:OwnerHold|undefined;
        try{
          const result=await applyAnswer(run,chosen,current,()=>!!submitted.superagent&&run.pendingAnswer!==submitted,!!recording)
            .finally(()=>{if(!recording&&keepPending&&run.pendingAnswer===submitted)run.pendingAnswer=undefined;});
          if(result==='overridden')continue;
          if(result!=='applied'){
            current={...current,id:`H${++run.holdSequence}`,ask:{...current.ask!,failedAnswer:{id:chosen.id,reason:result.reason}}};
            publishOwnerHold(run,current,deadline);
            retry=current;
            continue;
          }
        }finally{
          if(recording){
            if(run.pendingAnswer===submitted)run.pendingAnswer=undefined;
            recording.resolve(retry);
          }
        }
        {const recording=settle({kind:chosen.decision?'proposal':'other',by:submitted.superagent?'superagent':'owner',answer:chosen.id,label:chosen.label});if(recording!==undefined)await recording;}
        if(chosen.acceptFinalReview)return 'accepted';
        if(chosen.rerunReview){
          // Only the review runs again: the retained Developer result is kept, as for a Re-check.
          run.loop?.answer();
          await regainSlot(run);
          return 'recheck';
        }
        return await CancellationScope.current().cancelRequested;
      }
      if(run.recheckRequests>run.recheckHandled){
        await regainSlot(run);
        {const recording=settle({kind:'recheck'});if(recording!==undefined)await recording;}
        return 'recheck';
      }
      await waitForInheritedResume(run);
    }
  }finally{
    run.ownerNeed=undefined;run.ticketState=previous;
    // An amendment the owner typed while the hold waited ends it through the step's cancellation.
    if(!recorded&&run.amendments.instructions.length>amendmentsAtStart){
      const recording=recordDryRun(run,current,{kind:'instruction',by:run.superagentAmendment?'superagent':'owner'});
      if(recording!==undefined)await recording;
    }
  }
}

export async function waitOnFinalReviewHold(run:TicketRun,hold:OwnerHold,options:Extract<WaitEscalation,{needs:'final-review'}>){
  run.finalReviewHold=true;
  try{
    const response=await waitForAnswer(run,hold,options.deadline);
    if(response==='recheck')run.recheckHandled=run.recheckRequests;
    if(response==='expired')run.ticketState={phase:'expired'};
    return response;
  }finally{run.finalReviewHold=false;}
}

const startsNothing=({cause}:OwnerHold)=>cause.kind==='check-failed'&&!!cause.setup;

export async function waitOnOutcome(run:TicketRun,options:OutcomeEscalation,outcome:InvocationOutcome,verification:Verification|undefined,hold:OwnerHold):Promise<InvocationOutcome|undefined>{
  if(run.loop&&hold.kind!=='recheck'){
    run.loop.hold();
    if(hold.class)run.heldClass=hold.class;
  }
  const deadline=deadlineFor(run,options.deadline);
  const checkHold=hold.kind==='recheck'&&!hold.goOn&&(run.rejectedAttempt?.ownerRecheck||verification?.checkFailure);
  // Only a program that could not be started says anything about the command. A hosted run says itself what to do.
  const failed=checkHold&&verification?observedFailedCheck(outcome):undefined;
  const notStarted=startsNothing(hold)||!!failed&&startsNothing(unchangedCheckHold(failed,verification!));
  if(verification?.checkFailure?.kind==='ci')
    hold={...hold,findings:[...new Set([...(hold.findings??[]),...verification.findings])]};
  const guidance='Wrong command? Fix crucible.json in the project, commit it, then cancel and start the request again.';
  if(checkHold&&notStarted)hold={...hold,cause:{kind:'check-failed',setup:true},reason:`${hold.reason}\n${guidance}`};
  // The outcome waits for the owner in its workflow, so its dependents stay queued in the same goal.
  for(;;){
    observeStage(run,'NeedsOwner',run.owner,outcome.verification?.candidate,outcome.verification?.base,hold.reason);
    // An answer, amendment, pause or cancellation ends the step through the execution scope.
    if(await waitForAnswer(run,hold,deadline)==='expired'){
      run.loop?.end();
      const verification=outcome.verification,base=verification?.base??run.currentReview?.base;
      run.ticketState={phase:'expired'};
      observeStage(run,'Unavailable',run.owner,verification?.candidate,base,expiredOwnerResponse);
      const stopped={...outcome,repairs:run.repairs,...completedRepairKinds(run),...completedRepairHistory(run)};
      if(!base)return {...stopped,failure:hold.reason};
      return {...stopped,verification:{base,directory:outcome.directory,evidence:[],...verification,
        pass:false,status:'unavailable',findings:[hold.reason,...(verification?.findings??[]).filter(finding=>finding!==hold.reason)],
        ownerHold:undefined,resumeCondition:expiredOwnerResponse}};
    }
    run.recheckHandled=run.recheckRequests;
    if(hold.goOn){
      if(hold.kind!=='recheck')run.loop?.answer();
      const finding=await goOnWithWork(run,outcome);
      if(!finding)return;
      hold={...hold,reason:finding};
      continue;
    }
    // A gate stop has no passed review: Re-check binds the candidate the gate rejected.
    const stopped=run.rejectedAttempt?.outcome.verification;
    const binding=run.rejectedAttempt?.ownerRecheck&&(run.rejectedAttempt.passedReview?.verification??
      (stopped?.gateRejected&&stopped.candidate&&stopped.checkFailure?.kind!=='ci'&&gateStopsHold(run)&&retiredPatch(gateMinimumRepair)
        ?{candidate:stopped.candidate,base:stopped.base}:undefined));
    if(!binding||!run.currentReview)break;
    const retained=await assessment.reviewCandidate(run.currentReview.validationOwner?{...run.owner,...run.currentReview.validationOwner}:run.owner,binding.base);
    if(!('finding' in retained)&&retained.candidate===binding.candidate)break;
    hold={...hold,reason:`The worktree no longer holds the reviewed candidate. Restore it for Re-check or amend the ticket.${notStarted?'\n'+guidance:''}`};
  }
  renewCheckAttempt(run,outcome);
}

/** Which passages contradict each other, and the answer since they were last asked about: it left them all in place. */
function contradiction(run:TicketRun,verification:Verification|undefined):Partial<Pick<OwnerHold,'cause'|'goOn'>>{
  if(!verification?.conflicts?.length)return {};
  const {instructions}=run.amendments,asked=run.conflictAskedAt;
  run.conflictAskedAt=instructions.length;
  // One passage alone stands against a rule of Crucible: nothing outside the ticket can settle that, so it does not offer to go on as written.
  return {cause:{kind:'contradiction',passages:verification.conflicts,...(verification.conflictRules?{rules:verification.conflictRules}:{}),
    ...(asked!==undefined&&instructions.length>asked?{lastAnswer:instructions.at(-1)}:{})},
    ...(verification.conflicts.length>1&&run.currentReview?.livePatches?.includes('go-on-after-contradiction')?{goOn:true}:{})};
}

export function waitOnSettledHold(run:TicketRun,options:OutcomeEscalation,hold:OwnerHold,outcome:InvocationOutcome,verification:Verification|undefined,checkStop:RejectedAttempt|undefined,settled:TriageSettlement|undefined,bindCheck:boolean){
  if(bindCheck&&checkStop){
    const previous=run.rejectedAttempt?.passedReview?.verification,current=checkStop.passedReview?.verification;
    if(run.rejectedAttempt?.ownerRecheck&&run.rejectedAttempt.briefRevision===checkStop.briefRevision&&
      previous?.candidate===current?.candidate&&previous?.base===current?.base&&run.rejectedAttempt.policyHash===checkStop.policyHash)
      settled??=run.rejectedAttempt.ownerRecheckTriage;
    run.rejectedAttempt={...checkStop,ownerRecheck:true,...(settled?{ownerRecheckTriage:settled}:{})};
  }
  const before=hold.failsBefore?{failsBefore:hold.failsBefore}:{};
  const resolved:OwnerHold=options.holdKind==='reviewed-check-or-decision'
    ?checkStop?{kind:'recheck',cause:hold.cause.kind==='check-failed'?hold.cause:{kind:'check-failed'},reason:hold.reason,...before}:{kind:'decision',cause:hold.cause,reason:hold.reason,...before,findings:verification?.findings.slice(0,8),...contradiction(run,verification)}
    :{...hold};
  // What had to be put right outside the ticket stays true while the old version fails too and the failure is the one the question was about.
  const {name:check,print}=verification?.checkFailure??{},asked=settled&&typeof settled==='object'&&'ask' in settled?settled.ask:undefined;
  if(check&&asked?.outside)run.outside={check,text:asked.outside,...(asked.inRepository?{inRepository:true}:{}),...(print?{print}:{})};
  else if(check&&run.failsBefore&&run.outside?.check===check&&sameFailure(run.outside.print,print)&&!resolved.outside){
    resolved.outside=run.outside.text;
    if(run.outside.inRepository)resolved.inRepository=true;
  }
  const wait=()=>waitOnOutcome(run,options,outcome,verification,!settled||settled==='applied'?resolved:'finding' in settled
    ?{...resolved,reason:`${settled.finding}\n${resolved.reason}`,findings:[settled.finding,...resolved.findings??[]]}
    :{...resolved,...settled});
  const loop=run.loop;
  if(!bindCheck||!loop||resolved.kind!=='recheck')return wait();
  return (async()=>{
    loop.beginCheckHold();
    try{return await wait();}
    finally{loop.endCheckHold();}
  })();
}

// Preserve the synchronous contribution return and the promise boundaries of the waiting paths.
export function escalate(run:TicketRun,hold:OwnerHold,options:ContributionEscalation):InvocationOutcome;
export function escalate(run:TicketRun,hold:OwnerHold,options:WaitEscalation):Promise<'recheck'|'expired'|'accepted'>;
export function escalate(run:TicketRun,hold:OwnerHold,options:OutcomeEscalation&{triage:false}):Promise<InvocationOutcome|undefined>;
export function escalate(run:TicketRun,hold:OwnerHold,options:OutcomeEscalation):Promise<InvocationOutcome|'applied'|undefined>;
export function escalate(run:TicketRun,hold:OwnerHold,options:OutcomeEscalation|WaitEscalation|ContributionEscalation):InvocationOutcome|Promise<InvocationOutcome|'applied'|'recheck'|'expired'|'accepted'|undefined>{
  // A part of the ticket that an earlier release ran returns the question in its form.
  hold=ownerQuestion(hold);
  if(options.needs==='contribution'){
    hold=carryNarrowing(run,hold);
    // A contribution returns the request to its parent, which holds with the contribution's identity.
    const {outcome}=options;
    const verification=outcome.verification!;
    const ownerHold={
      ...hold,class:hold.class??verification.ledger?.find(note=>note.historicalUnavailable)?.class,
      findings:hold.findings??(verification.findingSummaries??verification.findings).slice(0,8),
    };
    return {...outcome,repairs:run.repairs,...completedRepairKinds(run),...completedRepairHistory(run),
      verification:{...verification,status:'unavailable',ownerHold,findings:[hold.reason,...verification.findings],
        resumeCondition:run.loop&&hold.kind==='recheck'?'The ticket owner can Re-check the retained contribution.':
          'The ticket owner amends the ticket, then the contribution continues.'}};
  }
  if(options.needs==='revoked-decision')return waitForAnswer(run,hold,deadlineFor(run,options.deadline));
  if(options.needs==='final-review')return waitOnFinalReviewHold(run,hold,options);

  const {outcome,checkStop,triage}=options.context;
  const verification=outcome.verification;
  const stop=options.triage;
  if(stop===false)return waitOnSettledHold(run,options,hold,outcome,verification,checkStop,options.settlement,!!options.bindCheck);
  return (async()=>{
    const settled=await triage(stop,hold.reason,hold.class,hold);
    // An automatic re-check passes through the hold, which ends at once and runs the checks again.
    if(settled==='applied'&&stop!=='recheck')return 'applied' as const;
    return waitOnSettledHold(run,options,hold,outcome,verification,checkStop,settled,stop==='recheck'&&!!checkStop);
  })();
}
