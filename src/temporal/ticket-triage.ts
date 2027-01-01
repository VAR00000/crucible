// Triage of a stopped ticket: the Orchestrator's proposal and what reaches the owner (#971).
import type {TicketRun,InvocationOutcome,TriageRequest,OwnerHold,TriageSettlement,EscalationContext} from './invocation-types.ts';
import type {Invocation} from '../agents/herdr.ts';
import {runAssignmentChild,startNested} from './invocation-workflow.ts';
import {workflowInfo,isCancellation,CancellationScope,uuid4,upsertMemo} from '@temporalio/workflow';
import {approachNote,triageOwnerReason,askAbout,reviewedRuling,triageAmendment,splitAmendment,type TriageContext,type TriageDecision,type TriageStop,type RulingReview,type DecisionRecord} from '../checks/orchestrator-triage.ts';
import {decisionActivities} from './invocation-activities.ts';
import {observeStage,derivedArtifactDirectory,amend,triageQuestion,ruleRecordFields,narrowingRecordFields} from './ticket-decisions.ts';
import {decisionId,bindRemainder,briefScope} from './ticket-run-steps.ts';

// Owned child executions: cancelling this outcome stops the turn's process before anything else starts here.
export async function runDecision(run:TicketRun,kind:string,spec:Invocation|undefined){
  if(!spec)return;
  try{
    const ran=await runAssignmentChild(`${workflowInfo().workflowId}/${kind}/${spec.id}`,[spec],run.goalManaged?startNested.bind(undefined,run):undefined);
    return ran.state==='completed'&&ran.exitCode===0&&!ran.failure&&!ran.failureCode?ran:undefined;
  }catch(error){if(isCancellation(error)||CancellationScope.current().consideredCancelled)throw error;return;}
}

export async function proposeTriage(run:TicketRun,outcome:InvocationOutcome,reason:string,input:TriageRequest):Promise<{invocation:Invocation;context:TriageContext;decision:TriageDecision}|{finding:string}|undefined>{
  const prepared=await decisionActivities.prepareOrchestratorTriage(input);
  if(!prepared.invocation)return {finding:prepared.finding??'The Orchestrator triage turn could not be prepared'};
  observeStage(run,'Triage',prepared.invocation,outcome.verification?.candidate,outcome.verification?.base,reason);
  const ran=await runDecision(run,'triage',prepared.invocation);
  if(ran)return {invocation:ran.execution??{...prepared.invocation,directory:ran.directory},context:prepared.context,
    decision:await decisionActivities.readOrchestratorTriage(ran.directory,prepared.context)};
}

/**
 * The Orchestrator triages the stop before the owner sees it. A re-check or enabled, cleared proposal can proceed here.
 * An owner question, including a proposal held for approval, becomes the hold's ask.
 */
export async function decideTriage(run:TicketRun,outcome:InvocationOutcome,stop:TriageStop,reason:string,recurringClass?:string,hold?:OwnerHold,approach=false):Promise<TriageSettlement|undefined>{
  const team=run.review?.team;
  const loop=run.loop;
  if(!loop||!team||run.currentReview?.sourceContribution||!run.ledgerLocation)return;
  // An owner ruling during triage names the class it settles.
  if(recurringClass)run.heldClass=recurringClass;
  const {candidate,checkFailure}=outcome.verification??{};
  if(stop==='recheck'||checkFailure){
    if(!candidate||!checkFailure)return;
    const check=checkFailure.name??checkFailure.stage;
    if(!loop.checkTriage(candidate,checkFailure.kind==='ci'?`ci:${check}`:check))return;
  }
  run.ticketState={phase:'triage'};
  const turn=loop.nextTriageSequence(),findings=outcome.verification?.ownerHold?.findings??outcome.verification?.findings??[];
  const pending=run.loop?.pendingNarrowing;
  const recurring=run.ledgerView?.recurring;
  const request:TriageRequest={id:uuid4(),directory:derivedArtifactDirectory(run.owner.directory,`-triage-${turn}`),owner:run.owner,team,
    location:run.ledgerLocation,stop,reason,verdicts:findings.slice(0,8),...(outcome.verification?.checkFailure?{checkTail:findings.join(' ').slice(-2000)}:{}),
    ...(hold?.cause.kind==='check-failed'&&hold.cause.setup?{checkSetup:true}:{}),
    ...(approach&&!pending&&loop.canChangeApproach?{approach:true}:{}),
    ...(pending?{narrowing:pending.evidence,narrowingRequest:pending}:hold?.narrowing?{narrowing:hold.narrowing}:{}),
    ...(run.scopedNarrowing?{canNarrow:!!run.narrowingRounds}:{}),
    ...(recurring&&recurring.count>=2&&recurring.class===recurringClass?{requireCaseList:true}:{}),
    ...(recurringClass?{recurringClass}:{}),bounded:true,base:outcome.verification?.base,
      ...(hold?.afterRuling?{afterRuling:true}:{}),...(hold?.ledger?{ledger:hold.ledger}:{}),
      ...(hold?.contradiction?{contradiction:hold.contradiction}:{})};
  let proposal=await proposeTriage(run,outcome,reason,request);
  if(proposal&&'decision' in proposal&&proposal.decision.kind==='invalid'){
    proposal=await proposeTriage(run,outcome,reason,{...request,id:uuid4(),directory:derivedArtifactDirectory(run.owner.directory,`-triage-${turn}-correction`),
      context:proposal.context,previousError:proposal.decision.finding,previousAnswer:proposal.decision.previousAnswer});
  }
  if(!proposal||'finding' in proposal)return proposal;
  if(proposal.decision.kind==='invalid')return;
  const {context}=proposal;
  let decision=proposal.decision as TriageDecision;
  if(decision.kind==='decline-narrowing'){
    const disposition=loop.disposeNarrowing({kind:'declined',reason:decision.why});
    if(!disposition)return;
    upsertMemo({narrowingDisposition:disposition});
    const text=`Orchestrator declined narrowing: ${decision.why} Continue repairs under the current acceptance.`;
    // It is no ruling of the owner and settles no class of findings, so it restarts no count.
    if(run.currentReview?.livePatches?.includes('declined-narrowing-settles-nothing'))run.rulingMeta.set(text,{by:'orchestrator',settles:'declined narrowing'});
    amend(run,text,'triage');
    return 'applied';
  }
  if(decision.kind==='recheck'){
    run.recheckRequests++;
    observeStage(run,'Decided',run.owner,outcome.verification?.candidate,outcome.verification?.base,`Orchestrator decided: re-check (${decision.why})`);
    return 'applied';
  }
  if(decision.kind==='approach'){
    loop.changeApproach();
    observeStage(run,'Decided',run.owner,outcome.verification?.candidate,outcome.verification?.base,`Orchestrator decided: a different approach (${decision.approach} ${decision.why})`);
    return {approach:approachNote(decision)};
  }
  // Since #970 the owner decides every rule, split and narrowing, with no independent review and nothing applied by the
  // Orchestrator; the triage context of a current workflow says so (ownerDecides).
  if(context.ownerDecides){
    if(decision.kind==='ask-owner')return triageQuestion(decision);
    if(decision.kind!=='rule'&&decision.kind!=='split'&&decision.kind!=='narrow')return;
    const ownerReason=context.canNarrow!==undefined?triageOwnerReason(context,decision):context.narrowing?triageOwnerReason(context):undefined;
    return triageQuestion(askAbout(decision,context,ownerReason??'automatic application is off'));
  }
  // Workflows started before 1.4.3 replay the removed review, dry run and automatic application unchanged (#970). Remove
  // this path once no such workflow can be open.
  // An independent reviewer must clear a bounded decision against the brief before it applies.
  let checked:RulingReview|undefined;
  if(decision.kind==='rule'||decision.kind==='split'||decision.kind==='narrow'){
    const reviewer=await decisionActivities.prepareRulingReview({id:uuid4(),directory:derivedArtifactDirectory(run.owner.directory,`-ruling-review-${turn}`),owner:run.owner,team,
      ruling:decision,context});
    if(reviewer.invocation)observeStage(run,'Reviewing ruling',reviewer.invocation,outcome.verification?.candidate,outcome.verification?.base,decision.title);
    const reviewed=await runDecision(run,'ruling-review',reviewer.invocation);
    checked=await decisionActivities.readRulingReview(reviewed?.directory,context,false,{proposed:proposal.invocation,
      ...(reviewed&&reviewer.invocation?{reviewed:reviewed.execution??{...reviewer.invocation,directory:reviewed.directory}}:{}),ruling:decision});
    decision=reviewedRuling(decision,checked,context);
  }
  const dryRun=context.canNarrow!==undefined?context.autoApply!==true:context.autoApply===false;
  if(decision.kind==='ask-owner')return triageQuestion(decision,checked,dryRun?{wouldApply:false,reason:decision.why}:undefined);
  if(decision.kind!=='rule'&&decision.kind!=='split'&&decision.kind!=='narrow')return;
  const ownerReason=context.canNarrow!==undefined?triageOwnerReason(context,decision):context.narrowing?triageOwnerReason(context):undefined;
  if(dryRun||ownerReason)return triageQuestion(askAbout(decision,context,ownerReason??'automatic application is off'),checked,
    dryRun?{wouldApply:!ownerReason,reason:ownerReason??'The runtime and independent reviewer cleared the proposal.'}:undefined);
  const id=decisionId(run,decision.kind==='rule'?undefined:decision),at=new Date().toISOString();
  let text=triageAmendment(decision,context),remainder:DecisionRecord['remainder'];
  if(decision.kind!=='rule'){
    // The remainder is bound to its own ticket before this ticket is narrowed.
    const bound=await bindRemainder(run,run.ledgerLocation,id,decision,decisionActivities);
    if('unconfirmed' in bound||decision.narrowing&&'local' in bound){
      const reason='unconfirmed' in bound?bound.unconfirmed:'The tracker did not confirm a follow-up ticket.';
      const asked=askAbout(decision,context,`the remainder could not be filed: ${reason}`);
      if(run.scopedNarrowing&&decision.narrowing){
        const retry=triageQuestion(asked,checked);
        retry.ask.failedAnswer={id:asked.suggestions[0]!.id,reason};
        return retry;
      }
      return {ask:{question:asked.question,suggestions:asked.suggestions,why:asked.why}};
    }
    remainder={...decision.remainder,...bound};
    if(decision.narrowing)text=splitAmendment(decision,'orchestrator','url' in bound?`filed as ${bound.url}`:'kept locally');
  }
  const settles=decision.kind==='rule'?recurringClass??decision.mechanism:recurringClass;
  run.decisions=await decisionActivities.recordTicketDecision(run.ledgerLocation,{id,kind:decision.kind,title:decision.title,text,by:'orchestrator',at,status:'active',
    ...(settles?{settles}:{}),...(decision.kind==='rule'?ruleRecordFields(decision):{}),...(checked?{review:checked}:{}),...(remainder?{remainder}:{}),
    ...narrowingRecordFields(decision,run.scopedNarrowing?briefScope(run):undefined)});
  run.rulingMeta.set(text,{by:'orchestrator',decision:id,...(settles?{settles}:{})});
  observeStage(run,'Decided',run.owner,outcome.verification?.candidate,outcome.verification?.base,`Orchestrator decided: ${decision.title}`);
  amend(run,text,decision.kind!=='rule'?'scope':'triage');
  return 'applied';
}

export function triageFor(run:TicketRun,outcome:InvocationOutcome):EscalationContext['triage']{
  return async(...request)=>{
    try{return await decideTriage(run,outcome,...request);}
    catch(error){
      if(isCancellation(error)||CancellationScope.current().consideredCancelled)throw error;
      const cause=error instanceof Error&&error.cause instanceof Error?error.cause:error;
      return {finding:`Triage stopped: ${cause instanceof Error?cause.message:String(cause)}`};
    }
  };
}
