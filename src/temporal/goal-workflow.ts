import {ActivityFailure,ApplicationFailure,CancellationScope,ChildWorkflowFailure,condition,defineQuery,defineUpdate,getExternalWorkflowHandle,isCancellation,patched,proxyActivities,setHandler,TimeoutFailure,
  sleep,startChild,uuid4,workflowInfo,type ChildWorkflowHandle} from '@temporalio/workflow';
import {retiredPatch} from './retired-patches.ts';
import {CRUCIBLE_GUARD_DENIED,PROTOTYPE_BOOTSTRAP_REFUSED,TEMPORAL_ISSUE_SOURCE_UNAVAILABLE} from '../contracts/temporal-evidence-signatures.ts';
import type {GoalRoleInvocationIds} from '../agents/native-model.ts';
import type {GoalOutcomeReceipt} from '../work/assignment-result.ts';
import {specificFinding} from './outcome-reason.ts';
import {outcomeDependentsQuery,staleControlRevision,type OutcomeDependents,type OutcomeControlRequest,type OutcomeControlResult,
  type OutcomeControlState,type PendingOutcomeAcknowledgement} from '../work/temporal-outcome-control.ts';
import {expiredOwnerResponse,type FinalReviewAnswerResult,type RecheckRequest,type RecheckResult} from '../contracts/owner-hold.ts';
import {undeliveredOutcomes,type FinalReviewAnswer,type FinalReviewResult} from '../work/final-review.ts';
import type {AggregateOutcomeEvidence,AggregateReviewOutcome,prepareGoalIntegration} from './goal-preparation.ts';
import type {TicketNeedCheck,TicketSupersessionAnswer} from '../contracts/ticket-need.ts';
import {checkGoalTicket,inconclusive,ticketCheckActivities,type TicketCheckResult} from './ticket-need-workflow.ts';
import {admissionActivityOptions,admissionStopped} from './admission-activity-options.ts';
import {integrationCollectionMs,integrationMessageMs,integrationPublicationHold,integrationRunMs,integrationSettlementMs,offerTicketIntegration,
  overlappingTickets,ticketIntegrationUpdate,withdrawTicketIntegration,type IntegratedDelivery,type IntegrationPublicationHold,type IntegrationUpdate,
  type TicketIntegrationGroup,type TicketIntegrationMember,type TicketIntegrationStep} from './ticket-integration.ts';
import {acknowledgeGoalPause,invocationProof} from './invocation-workflow.ts';
import {runFinalGoalReview} from './final-goal-review.ts';
import {amendInstruction,goalPrerequisites,holdResumeGranted,inheritGoalPause,outcomeHold,setAssignmentPaused} from './invocation-activities.ts';
import {acceptedEvidence,acceptReviewerPass} from './ticket-decisions.ts';
import type {OpenQuestion} from '../contracts/owner-question.ts';
import {type AwaitFinalReviewEvidence,type GoalManifest,type GoalOutcome,type InvocationOutcome,type PauseAcknowledgement,type Review} from './invocation-types.ts';

const goalPreparation=proxyActivities<{
  readGoalPlan(manifest:GoalManifest,includeTrackerTickets?:true):Promise<GoalOutcome[]>;
  readGoalConcurrency(manifest:GoalManifest):Promise<number|undefined>;
  releaseGoalSlot(manifest:GoalManifest,owner:string):Promise<void>;
  goalSlotYielded():Promise<void>;
  prepareGoalOutcome(manifest:GoalManifest,outcome:GoalOutcome,identity:string,roleIds?:GoalRoleInvocationIds,check?:TicketNeedCheck,setupCommit?:string,without?:string[]):Promise<Parameters<typeof invocationProof>>;
}>({startToCloseTimeout:'5 minutes',cancellationType:'WAIT_CANCELLATION_COMPLETED'});
const ownerExpiry=proxyActivities<{
  settleExpiredOwnerHold(state:string,intake:string,key:string,reason:string):Promise<void>;
}>({startToCloseTimeout:'30 seconds',scheduleToCloseTimeout:'30 seconds'});
type GoalPublicationOutcome={status:'COMPLETED';result:Awaited<ReturnType<typeof runGoal>>}|
  {status:'CANCELLED'|'FAILED';reason:string};
const publicationOutcome=proxyActivities<{
  recordGoalPublicationOutcome(manifest:GoalManifest,outcome:GoalPublicationOutcome):Promise<void>;
}>({startToCloseTimeout:'15 seconds',scheduleToCloseTimeout:'2 minutes'});
const integrationPreparation=proxyActivities<{prepareGoalIntegration:typeof prepareGoalIntegration}>({
  startToCloseTimeout:'2 minutes',scheduleToCloseTimeout:'2 minutes',retry:{maximumAttempts:1},cancellationType:'TRY_CANCEL'});
interface IntegrationSettlement{
  settleIntegrationPublication(request:{manifest:GoalManifest;identity:string;group:TicketIntegrationGroup;members:TicketIntegrationMember[]}):Promise<IntegratedDelivery|undefined>;
}
const integrationSettlement=proxyActivities<IntegrationSettlement>({startToCloseTimeout:'5 seconds',scheduleToCloseTimeout:integrationSettlementMs,retry:{maximumInterval:'2 seconds'}});
// One Activity that keeps trying adds nothing to the history and raises one failing-step notice (#1201).
const steadyIntegrationSettlement=proxyActivities<IntegrationSettlement>({startToCloseTimeout:'30 seconds',retry:{initialInterval:'2 seconds',maximumInterval:'1 minute'}});
const waitForAdmission=()=>proxyActivities<{
  acquireGoalSlot(manifest:GoalManifest,owner:string,wait:true):Promise<boolean>;
}>(admissionActivityOptions());

function dependsOnWholeGoal(item:GoalOutcome,plan:GoalOutcome[]):boolean{
  const pending=[...item.dependencies],seen=new Set<string>();
  for(const key of pending){
    if(seen.has(key))continue;
    seen.add(key);
    pending.push(...(plan.find(other=>other.key===key)?.dependencies??[]));
  }
  return plan.every(other=>other===item||seen.has(other.key));
}

interface PendingControl {
  revision:number;
  paused?:boolean;
  instructions:string[];
}

function pendingControl({revision,paused,instructions}:PendingControl):PendingOutcomeAcknowledgement{
  return {controlRevision:revision,pausedByUser:paused??false,phase:paused?'Paused':'Running',pendingAmendments:instructions.length};
}

export async function goalWorkflow(manifest:GoalManifest) {
  let retainedPublication=false;
  const record=async (outcome:GoalPublicationOutcome)=>{
    if(!retainedPublication)return;
    retiredPatch('record-goal-publication-outcome');
    try{await CancellationScope.nonCancellable(()=>publicationOutcome.recordGoalPublicationOutcome(manifest,outcome));}
    catch(error){
      // The exact-run sweep can reclaim ownership after the goal closes.
      if(!retainedPublication||!(error instanceof ActivityFailure))throw error;
    }
  };
  let result:Awaited<ReturnType<typeof runGoal>>;
  try{result=await runGoal(manifest,held=>{retainedPublication||=held===true;});}
  catch(error){
    await record({status:isCancellation(error)?'CANCELLED':'FAILED',reason:error instanceof Error?error.message:String(error)});
    throw error;
  }
  await record({status:'COMPLETED',result});
  return result;
}

async function runGoal(manifest:GoalManifest,observePublication:(retained?:true)=>void) {
  // The marker is read where a goal reaches affected work (a live run never recorded the older startup marker).
  const interruptiblePendingWork=()=>retiredPatch('interruptible-pending-outcome-work-at-use');
  let pausedByUser=false,controlRevision=0,activeStages=0,unconfirmedVerifierStop=false;
  let aggregateHold:OpenQuestion|undefined,holdSequence=0,recheckRequested=false,acceptRequested=false;
  // The Verifier's recorded evidence of each delivered outcome: what an owner's acceptance of the final reviewer's pass stands on (#61).
  const recordedEvidence=new Map<string,string[]>();
  let admission:{key:string;scope:CancellationScope}|undefined;
  let integrationRun:{members:TicketIntegrationMember[];scope:CancellationScope;reason?:string;
    publicationHold?:(request:IntegrationPublicationHold)=>Promise<void>}|undefined;
  const children=new Map<string,Promise<ChildWorkflowHandle<typeof invocationProof>>>();
  const held=new Set<string>();
  const outcomeExecutions=new Map<string,string>();
  const outcomeRuns=new Map<string,string>();
  const pendingControls=new Map<string,PendingControl>();
  const earlyGoalAmendments:string[]=[];
  const satisfactionChecks=new Map<string,CancellationScope>();
  const ticketProbes=new Map<string,CancellationScope>();
  const probeCleanup=new Set<Promise<void>>();
  let planLoaded=false,planned:GoalOutcome[]=[];
  // Tickets whose dependents the owner wants built without them: cancelling one drops its edges instead of blocking what waits for it (#1246).
  const builtWithout=new Set<string>();
  const receipts=new Map<string,GoalOutcomeReceipt>();
  const settlingTickets=new Set<string>();
  const ticketChecks=new Map<string,TicketNeedCheck[]>();
  const ticketHolds=new Map<string,OpenQuestion>();
  const ticketAnswers=new Map<string,TicketSupersessionAnswer>();
  const prerequisitesByOutcome=new Map<string,{kind:'dependency'|'aggregate';keys:string[]}>();
  // Outcomes ready to run that wait for the machine's ticket limit; a query-only view, no command depends on it.
  const queuedForSlot=new Set<string>();
  setHandler(defineQuery('activeWorkerViews'),()=>({children:[...children.keys()]}));
  const control=():PauseAcknowledgement=>({controlRevision,pausedByUser,
    phase:pausedByUser?(unconfirmedVerifierStop||probeCleanup.size>0||activeStages>held.size?'Pausing':'Paused'):'Running'});
  setHandler(defineQuery('controlState'),()=>{
    const waitingFor=[...prerequisitesByOutcome].flatMap(([outcome,{kind,keys}])=>{
      const prerequisites=keys.filter(key=>!receipts.has(key)).map(key=>({key,workflowId:outcomeExecutions.get(key)}));
      return prerequisites.length&&!receipts.has(outcome)?[{outcome,kind,prerequisites}]:[];
    });
    return {...control(),...(waitingFor.length?{waitingFor}:{}),...(queuedForSlot.size?{queued:[...queuedForSlot]}:{}),
      ...(ticketChecks.size?{ticketChecks:Object.fromEntries(ticketChecks)}:{}),
      ...(ticketHolds.size?{ticketHolds:Object.fromEntries(ticketHolds)}:{}),
      ...(aggregateHold?{aggregateHold}:{})};
  });
  const recheckUnavailable=(hold?:string)=>{
    if(!aggregateHold||hold!==aggregateHold.id)return 'That final review hold is no longer open.';
    if(pausedByUser||recheckRequested)return 'There is no final review ready for Re-check.';
  };
  setHandler(defineUpdate<RecheckResult,[RecheckRequest?]>('recheck'),(request?:RecheckRequest):RecheckResult=>{
    const reason=recheckUnavailable(request?.hold);
    if(reason)return {status:'not-applicable',reason};
    recheckRequested=true;
    return {status:'recheck-requested'};
  },{validator:(request?:RecheckRequest)=>{
    if(!request?.rejectIfUnavailable)return;
    const reason=recheckUnavailable(request.hold);
    if(reason)throw new Error(reason);
  }});
  const acceptUnavailable=(request:FinalReviewAnswer)=>{
    if(!aggregateHold||request.hold!==aggregateHold.id)return 'That final review hold is no longer open.';
    if(!aggregateHold.ask?.suggestions.some(item=>item.id===request.answer&&item.acceptFinalReview))return 'That answer is not offered for this final review.';
    if(pausedByUser||recheckRequested||acceptRequested)return 'There is no final review ready for that answer.';
  };
  setHandler(defineUpdate<FinalReviewAnswerResult,[FinalReviewAnswer]>('answerFinalReview'),(request:FinalReviewAnswer):FinalReviewAnswerResult=>{
    acceptRequested=true;
    retiredPatch('final-review-answer-result');
    return {status:'answer-accepted'};
  },{validator:(request:FinalReviewAnswer)=>{
    const reason=acceptUnavailable(request);
    if(reason)throw new Error(reason);
  }});
  setHandler(acknowledgeGoalPause,ack=>{
    if(pausedByUser&&ack.revision===controlRevision&&children.has(ack.workflowId))held.add(ack.workflowId);
  });
  setHandler(setAssignmentPaused,async request=>{
    pausedByUser=request.paused;
    if(pausedByUser){
      admission?.scope.cancel();
      if(integrationRun){
        integrationRun.reason='The goal paused before joint publication.';
        integrationRun.scope.cancel();
      }
    }
    controlRevision++;
    held.clear();
    const receipt=control();
    const message={paused:pausedByUser,revision:controlRevision};
    await Promise.allSettled([...children.values()].map(async child=>(await child).signal(inheritGoalPause,message)));
    return receipt;
  },{validator:request=>{
    if(typeof request?.paused!=='boolean'||!Number.isSafeInteger(request.expectedRevision)){
      throw new Error('Goal pause control needs a desired state and revision');
    }
    if(request.expectedRevision!==controlRevision)throw staleControlRevision(controlRevision);
  }});
  setHandler(defineQuery('outcomeExecutions'),()=>Array.from(outcomeExecutions,([key,workflowId])=>{
    const failureCode=receipts.get(key)?.failureCode;
    return {key,workflowId,...(failureCode?{failureCode}:{})};
  }));
  setHandler(defineQuery('outcomeReceipts'),()=>[...receipts.values()]);
  const settle=(receipt:GoalOutcomeReceipt):GoalOutcomeReceipt=>{
    const needChecks=ticketChecks.get(receipt.key);
    if(needChecks)receipt={...receipt,needChecks};
    receipts.set(receipt.key,receipt);
    return receipt;
  };
  const cancelled=(key:string)=>{
    const receipt=receipts.get(key);
    return receipt?.status==='Cancelled'?receipt:undefined;
  };
  const leftOut=(key:string)=>{
    const receipt=receipts.get(key);
    return builtWithout.has(key)&&(receipt?.status==='Cancelled'||receipt?.status==='Blocked'&&!!receipt.cancelled);
  };
  const dependenciesOf=(key:string)=>planned.find(item=>item.key===key)?.dependencies??[];
  /** The tickets that cannot start before this one, directly or through another. A delivered or stopped ticket has none. */
  const dependents=(key:string):string[]=>{
    if(closed(key))return [];
    const found=new Set([key]);
    for(const waiting of found)for(const item of planned)
      if(!closed(item.key)&&!outcomeExecutions.has(item.key)&&item.dependencies.includes(waiting))found.add(item.key);
    found.delete(key);
    return planned.flatMap(item=>found.has(item.key)?[item.key]:[]);
  };
  const cancelPending=(key:string,reason:string)=>{
    settle({key,status:'Cancelled',reason});
    queuedForSlot.delete(key);
    ticketHolds.delete(key);
    if(admission?.key===key)admission.scope.cancel();
    ticketProbes.get(key)?.cancel();
    satisfactionChecks.get(key)?.cancel();
  };
  const probePendingTicket=<T>(key:string,run:()=>Promise<T>):Promise<T|undefined>=>{
    if(!interruptiblePendingWork())return run();
    const scope=new CancellationScope();
    ticketProbes.set(key,scope);
    const work=scope.run(run);
    const cleanup=work.then(()=>{},()=>{});
    probeCleanup.add(cleanup);
    void cleanup.then(()=>probeCleanup.delete(cleanup));
    // Let siblings proceed while the cancelled probe stops and cleans up its own effects.
    return Promise.race([work,scope.cancelRequested.catch(()=>cancelled(key)?undefined:work)])
      .finally(()=>ticketProbes.delete(key));
  };
  const closed=(key:string)=>receipts.has(key)||settlingTickets.has(key);
  setHandler(defineUpdate<PauseAcknowledgement,[{instruction:string;expectedRevision:number}]>('amendAssignment'),async ({instruction})=>{
    controlRevision++;
    if(!planLoaded)earlyGoalAmendments.push(instruction);
    const active:Promise<ChildWorkflowHandle<typeof invocationProof>>[]=[];
    for(const [key,pending] of pendingControls){
      if(closed(key))continue;
      const workflowId=outcomeExecutions.get(key);
      const child=workflowId&&children.get(workflowId);
      if(child)active.push(child);
      else{
        pending.revision++;
        pending.instructions.push(instruction);
        satisfactionChecks.get(key)?.cancel();
      }
    }
    const receipt=control();
    await Promise.allSettled(active.map(async child=>(await child).signal(amendInstruction,instruction)));
    return receipt;
  },{validator:request=>{
    if(typeof request?.instruction!=='string'||!request.instruction.trim()||!Number.isSafeInteger(request.expectedRevision))
      throw new Error('Assignment amendment needs a nonempty instruction and revision');
    if(request.expectedRevision!==controlRevision)throw staleControlRevision(controlRevision);
  }});
  setHandler(defineQuery<OutcomeControlState,[string]>('outcomeControl'),key=>{
    if(closed(key))return {state:'closed',cancelled:!!cancelled(key)};
    const workflowId=outcomeExecutions.get(key),runId=outcomeRuns.get(key);
    if(workflowId&&runId)return {state:'dispatched',workflowId,runId};
    const pending=pendingControls.get(key);
    return pending?{state:'pending',control:pendingControl(pending)}:{state:'unknown'};
  });
  setHandler(defineQuery<OutcomeDependents,[string]>(outcomeDependentsQuery),key=>({keys:dependents(key),
    setup:!!planned.find(item=>item.key===key)?.gateSetup}));
  setHandler(defineUpdate<OutcomeControlResult,[OutcomeControlRequest]>('controlOutcome'),request=>{
    const {key,kind}=request;
    if(closed(key))return {state:'closed'};
    if(kind==='cancel'&&request.dependents==='build')builtWithout.add(key);
    // A dependent of an unfinished ticket never started, so nothing has to stop.
    if(kind==='cancel'&&request.dependents==='cancel')
      for(const waiting of dependents(key))cancelPending(waiting,`the human cancelled it with ${key}`);
    const workflowId=outcomeExecutions.get(key);
    const child=workflowId&&children.get(workflowId);
    // Issuing the child start and taking its initial controls share one workflow turn.
    // A control received after that point waits for the exact run to be known.
    if(child)return child.then(handle=>({state:'dispatched' as const,workflowId,runId:handle.firstExecutionRunId}),
      ()=>({state:'closed' as const}));
    const pending=pendingControls.get(key);
    if(!pending)return {state:'unknown'};
    if(kind==='cancel'){
      cancelPending(key,'the human cancelled it');
      return {status:'cancellation-requested',runId:workflowInfo().runId};
    }
    pending.revision++;
    if(kind==='amend')pending.instructions.push(request.instruction);
    else pending.paused=kind==='pause';
    satisfactionChecks.get(key)?.cancel();
    return pendingControl(pending);
  },{validator:request=>{
    if(!request||typeof request.key!=='string')throw new Error('Outcome control needs an outcome key');
    if(!planLoaded)throw new Error('The goal plan is still loading. Retry when the outcome appears.');
    if(settlingTickets.has(request.key))throw new Error('The ticket is settling. Retry after settlement or fallback.');
    if(request.kind==='cancel'){
      if(request.dependents!==undefined&&request.dependents!=='build'&&request.dependents!=='cancel')
        throw new Error('Choose build or cancel for the tickets that wait for this one');
      if(request.dependents==='build'&&planned.find(item=>item.key===request.key)?.gateSetup)
        throw new Error('This ticket sets up the checks every other ticket needs, so they cannot be built without it. Cancel them too.');
      return;
    }
    if((request.kind!=='amend'&&request.kind!=='pause'&&request.kind!=='resume')||
      !Number.isSafeInteger(request.expectedRevision)||
      (request.kind==='amend'&&(typeof request.instruction!=='string'||!request.instruction.trim())))
      throw new Error('Outcome control needs a revision and a valid command');
    const pending=pendingControls.get(request.key);
    if(pending&&!closed(request.key)&&!outcomeExecutions.has(request.key)&&request.expectedRevision!==pending.revision)
      throw staleControlRevision(pending.revision);
  }});
  setHandler(defineUpdate<void,[{key:string;hold:string;answer:TicketSupersessionAnswer}]>('answerTicketSupersession'),request=>{
    ticketAnswers.set(request.key,request.answer);
  },{validator:request=>{
    const hold=ticketHolds.get(request?.key);
    if(!hold||hold.id!==request.hold||ticketAnswers.has(request.key)||pausedByUser)throw Error('This ticket is no longer waiting for that answer');
    if(request.answer!=='close'&&request.answer!=='dispatch')throw Error('Choose whether to close or dispatch the ticket');
  }});
  const plan=await goalPreparation.readGoalPlan(manifest,true);
  for(const {key} of plan)pendingControls.set(key,{revision:earlyGoalAmendments.length,instructions:[...earlyGoalAmendments]});
  earlyGoalAmendments.length=0;
  planned=plan;
  planLoaded=true;
  const concurrency=await goalPreparation.readGoalConcurrency(manifest);
  const readyForSlot=new Set<string>();
  const resumingOutcomes=new Set<string>();
  let activeOutcomes=0;
  // Outcomes waiting for the owner run nothing: they do not count against the goal's concurrency until they take a slot back.
  const heldOutcomes=new Set<string>();
  const hasCapacity=()=>concurrency===undefined||activeOutcomes-heldOutcomes.size<concurrency;
  setHandler(outcomeHold,async request=>{
    const {workflowId}=request;
    if(!children.has(workflowId))return;
    if(request.held){
      const changed=!heldOutcomes.has(workflowId);
      heldOutcomes.add(workflowId);
      if(changed)await goalPreparation.goalSlotYielded();
      return;
    }
    if(heldOutcomes.has(workflowId)){
      resumingOutcomes.add(workflowId);
      const canResume=()=>!pausedByUser&&hasCapacity()&&resumingOutcomes.values().next().value===workflowId;
      try{
        while(heldOutcomes.has(workflowId)&&!canResume())await condition(()=>!heldOutcomes.has(workflowId)||canResume());
        if(!heldOutcomes.delete(workflowId))return;
      }finally{resumingOutcomes.delete(workflowId);}
    }
    await getExternalWorkflowHandle(workflowId).signal(holdResumeGranted);
  });
  const terminalChange=plan.length>1
    ?[...plan].reverse().find(item=>item.effect==='change'&&!plan.some(other=>other.dependencies.includes(item.key)))
    :undefined;
  const finalChange=terminalChange&&!dependsOnWholeGoal(terminalChange,plan)?undefined:terminalChange;
  const admitted=new Set<string>();
  let dispatchFailure:{error:unknown}|undefined;
  let publicationAggregate:InvocationOutcome['aggregate'];
  let reviewOwnerTimeoutMs:number|undefined,livePatches:Review['livePatches'];
  const evidence=new Map<string,AggregateOutcomeEvidence>();
  const leftOutEvidence=(key:string):AggregateReviewOutcome=>({key,status:'Cancelled',reason:receipts.get(key)?.reason??'the human cancelled it',
    ...(builtWithout.has(key)?{builtWithout:true as const}:{})});
  const planningChecks=new Map<string,TicketNeedCheck>();
  const unsavedPlanning=new Set<string>();
  const recordNeed=async(key:string,check:TicketNeedCheck,acceptance?:string[]):Promise<boolean>=>{
    const planning=planningChecks.get(key);
    const checks=planning?[planning,check]:[check];
    try{
      if(await ticketCheckActivities.recordGoalTicketChecks(manifest,key,checks)){
        ticketChecks.set(key,checks);
        return true;
      }
    }catch(error){if(isCancellation(error)||CancellationScope.current().consideredCancelled)throw error;}
    const detail='The ticket check observation could not be saved.';
    const fallback=inconclusive(check,check.outcome==='unchecked'&&check.detail?`${check.detail} ${detail}`:detail,acceptance);
    ticketChecks.set(key,planning?[planning,fallback]:[fallback]);
    return false;
  };
  for(const item of plan){
    if(!item.trackerTicket)continue;
    if(pausedByUser)await condition(()=>!pausedByUser||!!cancelled(item.key));
    if(cancelled(item.key))continue;
    activeStages++;
    try{
      const proposal=await probePendingTicket(item.key,()=>checkGoalTicket(manifest,item.key,'planning',[]));
      if(!proposal||cancelled(item.key))continue;
      const {check,acceptance}=proposal;
      const saved=await probePendingTicket(item.key,()=>recordNeed(item.key,check,acceptance));
      if(cancelled(item.key))continue;
      if(!saved)unsavedPlanning.add(item.key);
      planningChecks.set(item.key,ticketChecks.get(item.key)?.at(-1)??check);
    }finally{activeStages--;}
  }
  const eligible=new Set<string>();
  const offers=new Map<string,TicketIntegrationMember>();
  const published=new Map<string,{delivery:IntegratedDelivery;candidate:string;step?:TicketIntegrationStep;followUps?:string[]}>();
  let collecting=false;
  const reply=async(member:Pick<TicketIntegrationMember,'key'|'workflowId'|'offerId'>,update:IntegrationUpdate)=>{
    const child=children.get(member.workflowId);
    if(!child)return;
    try{
      await CancellationScope.withTimeout(integrationMessageMs,async()=>await (await child).signal(ticketIntegrationUpdate,{...update,offerId:member.offerId}));
    }catch(error){
      if(CancellationScope.current().consideredCancelled)throw error;
      if(!update.finished)withdraw(member.key,member.offerId,'A participating ticket could not confirm its integration.');
    }
  };
  const withdraw=(key:string,offerId?:string,reason?:string)=>{
    const pending=offers.get(key);
    const matches=(member:TicketIntegrationMember)=>member.key===key&&(offerId===undefined||member.offerId===offerId);
    const collectingMember=pending&&matches(pending)?pending:undefined;
    if(collectingMember)offers.delete(key);
    const active=integrationRun;
    if(active?.members.some(matches)&&!published.has(key)){
      active.reason??=reason;
      active.scope.cancel();
    }
    if(!offers.has(key)&&(offerId===undefined||collectingMember||active?.members.some(matches)))eligible.delete(key);
    return collectingMember;
  };
  const integrate=async(members:TicketIntegrationMember[])=>{
    const identity=uuid4(),workflowId=`${workflowInfo().workflowId}/integration/${identity}`;
    retiredPatch('pausable-joint-publication-deadline');
    const group:TicketIntegrationGroup={workflowId,expiresAt:Date.now()+integrationRunMs,pausableDeadline:true};
    const steady=patched('steady-integration-settlement');
    const scope=new CancellationScope({cancellable:true});
    const run:NonNullable<typeof integrationRun>=integrationRun={members,scope};
    activeStages++;
    let step:TicketIntegrationStep|undefined,delivery:IntegratedDelivery|undefined,reason:string|undefined,noted:string[]|undefined;
    let publicationHeld=false;
    // The parent owns the deadline so the child can keep its verified candidate across a hold.
    const timer=new CancellationScope();
    const deadline=timer.run(async()=>{
      for(;;){
        if(publicationHeld){await condition(()=>!publicationHeld);continue;}
        const expiresAt=group.expiresAt;
        if(await condition(()=>publicationHeld||group.expiresAt!==expiresAt,Math.max(1,expiresAt-Date.now())))continue;
        run.reason='Joint integration timed out.';
        scope.cancel();
        return;
      }
    }).catch(error=>{if(!isCancellation(error))throw error;});
    try{
      await scope.run(async()=>{
        const prepared=await integrationPreparation.prepareGoalIntegration(manifest,members,identity,{developer:uuid4(),verifier:uuid4()});
        if('finding' in prepared){reason=prepared.finding;return;}
        const [owner,team,review]=prepared.args;
        if(review?.deliver)observePublication();
        if(review)group.settlementDirectory=owner.directory;
        step={workflowId,keys:members.map(member=>member.key),files:prepared.files,conflicts:prepared.conflicts,state:'integrating',
          directory:owner.directory,startedAt:new Date().toISOString(),deadlineAt:new Date(group.expiresAt).toISOString()};
        await Promise.all(members.map(member=>reply(member,{finished:false,step})));
        if(scope.consideredCancelled)return await scope.cancelRequested;
        run.publicationHold=async request=>{
          if(!step||request.workflowId!==workflowId||scope.consideredCancelled||publicationHeld===request.held)return;
          publicationHeld=request.held;
          if(!request.held)group.expiresAt=request.expiresAt;
          step={...step,deadlineAt:request.held?undefined:new Date(group.expiresAt).toISOString()};
          await Promise.all(members.map(member=>reply(member,{finished:false,step,publicationHeld:request.held})));
        };
        const child=startChild(invocationProof,{workflowId,args:[owner,team,review&&{...review,integrationGroup:group},undefined,false,undefined,false,true],
          cancellationType:'WAIT_CANCELLATION_REQUESTED'});
        children.set(workflowId,child);
        const result=await (await child).result();
        const verdict=result.verification,landed=result.delivery;
        noted=result.followUps;
        if(verdict?.directory)step.verificationDirectory=verdict.directory;
        unconfirmedVerifierStop||=result.unconfirmedVerifierStop===true;
        if(result.state==='completed'&&result.exitCode===0&&verdict?.pass&&landed?.status==='delivered'&&
          landed.commit&&landed.commit===verdict.candidate&&landed.base===members[0]!.base&&landed.base===verdict.base&&landed.policyHash){
          delivery={status:'delivered',commit:landed.commit,base:landed.base,policyHash:landed.policyHash};
        }else reason=specificFinding(verdict?.findings)??landed?.finding??result.failure??'The integration worker did not deliver a verified merge.';
      });
    }catch(error){
      if(CancellationScope.current().consideredCancelled)throw error;
      if(!(error instanceof ActivityFailure||error instanceof ChildWorkflowFailure||isCancellation(error)))throw error;
      reason=scope.consideredCancelled?run.reason??(Date.now()>=group.expiresAt?'Joint integration timed out.':'A participating ticket stopped during integration.'):
        error instanceof Error?(error.cause instanceof Error?error.cause.message:error.message):String(error);
    }finally{
      try{
        timer.cancel();await deadline;
        // A timeout leaves the Git effect uncertain. Only a completed settlement can release the tickets.
        for(let settlement=integrationSettlement;!delivery;){
          try{
            delivery=await settlement.settleIntegrationPublication({manifest,identity,group,members});
            break;
          }catch(error){
            if(!(error instanceof ActivityFailure)||CancellationScope.current().consideredCancelled)throw error;
            // The steady step fails only when it cannot be tried again. Never repeat that without a pause.
            if(!steady)await sleep('2 seconds');
            else if(settlement===steadyIntegrationSettlement)await sleep('10 minutes');
            settlement=steady?steadyIntegrationSettlement:settlement;
          }
        }
      }finally{
        activeStages--;
        children.delete(workflowId);
        held.delete(workflowId);
        integrationRun=undefined;
      }
    }
    const finishedAt=new Date().toISOString();
    const finished:TicketIntegrationStep={...(step??{keys:members.map(member=>member.key),files:[],directory:members[0]!.evidenceDirectory,
      startedAt:finishedAt}),state:delivery?'delivered':'fallback',finishedAt,...(reason&&!delivery?{reason:reason.slice(0,2000)}:{})};
    // What the review of the merge noted belongs to all of them; the first one carries it.
    if(delivery)for(const [index,member] of members.entries())
      published.set(member.key,{delivery,candidate:member.candidate,step:finished,...(noted&&!index?{followUps:noted}:{})});
    return {finished:true,step:finished,...(delivery?{delivery}:{})};
  };
  setHandler(integrationPublicationHold,async request=>{await integrationRun?.publicationHold?.(request);});
  setHandler(withdrawTicketIntegration,async request=>{
    const {key,workflowId,offerId,reason,candidate}=request;
    if(outcomeExecutions.get(key)!==workflowId||!offerId)return;
    withdraw(key,offerId,reason);
    const landed=published.get(key);
    if(landed&&landed.candidate===candidate)await reply(request,{finished:true,step:landed.step,delivery:landed.delivery});
    else if(!integrationRun?.members.some(item=>item.key===key&&item.offerId===offerId))await reply(request,{finished:true});
  });
  setHandler(offerTicketIntegration,async member=>{
    const {key,workflowId,offerId}=member;
    if(outcomeExecutions.get(key)!==workflowId||!children.has(workflowId)||!offerId)return;
    const landed=published.get(key);
    if(landed?.candidate===member.candidate){await reply(member,{finished:true,step:landed.step,delivery:landed.delivery});return;}
    if(integrationRun?.members.some(item=>item.key===key&&item.offerId===offerId))return;
    if(pausedByUser||!collecting&&![...eligible].some(other=>other!==key)){
      eligible.delete(key);
      await reply(member,{finished:true});
      return;
    }
    eligible.add(key);
    offers.set(key,member);
    if(collecting)return;
    collecting=true;
    let updates:[TicketIntegrationMember,IntegrationUpdate][];
    try{
      await condition(()=>pausedByUser||!offers.size||[...eligible].every(key=>
        offers.has(key)||heldOutcomes.has(outcomeExecutions.get(key)??'')),integrationCollectionMs);
      const ready=plan.flatMap(({key})=>{const offer=offers.get(key);return offer?[offer]:[];});
      const members=pausedByUser?[]:overlappingTickets(ready);
      for(const offer of ready){eligible.delete(offer.key);offers.delete(offer.key);}
      const result=members.length?await integrate(members):undefined;
      const late=[...offers.values()];
      for(const offer of late)eligible.delete(offer.key);
      offers.clear();
      updates=[...ready,...late].map(member=>[member,members.includes(member)?result!:{finished:true}]);
    }finally{collecting=false;}
    // Keep individual publishers off the common base until the group settles.
    await Promise.all(updates.map(([member,update])=>reply(member,update)));
  });
  const scheduled=new Map<string,Promise<GoalOutcomeReceipt>>();
  const dispatch=(item:GoalOutcome):Promise<GoalOutcomeReceipt>=>{
    const existing=scheduled.get(item.key);
    if(existing!==undefined)return existing;
    const work=(async():Promise<GoalOutcomeReceipt>=>{
      // Register the plan in order before following dependencies, including forward references.
      await Promise.resolve();
      const stopped=()=>cancelled(item.key);
      if(stopped())return stopped()!;
      const prerequisites=item===finalChange&&concurrency===1?plan.filter(other=>other!==item).map(other=>other.key):item.dependencies;
      const wait=item===finalChange?{kind:'aggregate' as const,keys:plan.filter(other=>other!==item).map(other=>other.key)}
        :{kind:'dependency' as const,keys:prerequisites};
      if(wait.keys.length)prerequisitesByOutcome.set(item.key,wait);
      const dependencyWork=Promise.all(prerequisites.map(key=>{
        const dependency=plan.find(candidate=>candidate.key===key);
        if(!dependency)throw new Error('Goal plan references an unknown outcome');
        return cancelled(key)??dispatch(dependency);
      }));
      let dependencies=prerequisites.length&&interruptiblePendingWork()
        ?await Promise.race([dependencyWork,condition(()=>!!stopped()).then(()=>undefined)]):await dependencyWork;
      if(stopped())return stopped()!;
      // A ticket the owner left out no longer blocks this one, but what that ticket waited for still comes first.
      const without=new Set<string>();
      for(let skipped=dependencies!.filter(receipt=>leftOut(receipt.key));skipped.length;skipped=dependencies!.filter(receipt=>leftOut(receipt.key))){
        for(const {key} of skipped)without.add(key);
        const known=new Set([...without,...dependencies!.map(receipt=>receipt.key)]);
        const further=[...new Set(skipped.flatMap(({key})=>dependenciesOf(key)))].filter(key=>!known.has(key));
        if(wait.kind==='dependency')prerequisitesByOutcome.set(item.key,{kind:'dependency',keys:[...known,...further]});
        const added=await Promise.race([Promise.all(further.map(key=>dispatch(plan.find(candidate=>candidate.key===key)!))),
          condition(()=>!!stopped()).then(()=>undefined)]);
        if(stopped())return stopped()!;
        dependencies=[...dependencies!.filter(receipt=>!without.has(receipt.key)),...added!];
      }
      const setupPrerequisite=plan.find(item=>item.gateSetup&&prerequisites.includes(item.key));
      const setup=setupPrerequisite&&retiredPatch('require-delivered-setup-ticket')?setupPrerequisite:undefined;
      const blockers=dependencies!.filter(receipt=>receipt.status==='Blocked'||receipt.status==='Cancelled'||
        receipt.key===setup?.key&&receipt.status!=='Delivered');
      if(blockers.length)return settle({key:item.key,status:'Blocked',blockedBy:blockers.map(receipt=>receipt.key),reason:blockers
        .map(receipt=>`Waits for ${receipt.key}, which is ${receipt.status.toLowerCase()}: ${receipt.waiting?.reason??receipt.reason??'no reason was recorded'}`).join('; ').slice(0,2000)});
      // Ticket satisfaction and supersession test the original brief. A pending
      // control opts into dispatch, where the outcome will inherit that control.
      const preflightChanged=()=>!!stopped()||pendingControls.get(item.key)!.revision>0;
      let scope:TicketCheckResult|undefined,prepared:Parameters<typeof invocationProof>|undefined,dispatchChecked=false;
      const unchecked=async(proposal:TicketCheckResult,detail:string)=>{
        await recordNeed(item.key,inconclusive(proposal.check,detail,proposal.acceptance));
      };
      const openTicketHold=(hold:OpenQuestion)=>{
        ticketHolds.set(item.key,hold);
        readyForSlot.delete(item.key);
        activeStages--;
        return ()=>{
          activeStages++;
          ticketHolds.delete(item.key);
          ticketAnswers.delete(item.key);
          readyForSlot.add(item.key);
        };
      };
      const verifyTarget=async(proposal:TicketCheckResult):Promise<GoalOutcomeReceipt|undefined>=>{
        if(preflightChanged())return stopped();
        const {check}=proposal;
        const workflowId=`${workflowInfo().workflowId}/ticket-satisfaction/${item.key}`;
        try{
          const args=await ticketCheckActivities.prepareGoalOutcome(manifest,item,uuid4(),{developer:uuid4(),verifier:uuid4()},check,
            undefined,cancelledWork().length?cancelledWork():undefined);
          if(preflightChanged())return stopped();
          const review=args[2];
          if(!review?.targetSatisfaction){
            prepared=args;
            await unchecked(proposal,'The target moved after the ticket check.');
            return;
          }
          const start=()=>startChild(invocationProof,{workflowId,args:[args[0],args[1],{...review,concurrentDelivery:true},
            args[3],args[4],args[5],args[6],true],cancellationType:'WAIT_CANCELLATION_COMPLETED'});
          const verificationScope=interruptiblePendingWork()?new CancellationScope():undefined;
          if(verificationScope)satisfactionChecks.set(item.key,verificationScope);
          const child=verificationScope?verificationScope.run(start):start();
          children.set(workflowId,child);
          const result=await (await child).result(),verification=result.verification;
          unconfirmedVerifierStop||=result.unconfirmedVerifierStop===true;
          if(preflightChanged())return stopped();
          const commit=check.commit!;
          if(result.state!=='completed'||result.exitCode!==0||result.failure||result.failureCode||
            verification?.status!=='passed'||!verification.pass||verification.candidate!==commit||!verification.ticketCriteria||
            result.delivery?.status!=='delivered'||result.delivery.commit!==commit||result.delivery.base!==commit||!result.delivery.policyHash){
            await unchecked(proposal,specificFinding(verification?.findings)??result.delivery?.finding??result.failure??'The independent review or required checks did not confirm satisfaction.');
            return;
          }
          const checkNames=[...result.checks??[],...result.integrationChecks??[]].flatMap(check=>check.name&&check.candidate===commit&&
            check.state==='completed'&&check.exitCode===0&&!check.failure&&!check.failureCode?[check.name]:[]);
          const followUps=result.followUps??verification.followUps;
          const receipt:GoalOutcomeReceipt={key:item.key,workflowId,status:'Delivered',evidenceDirectory:verification.directory,
            ...(result.secondOpinion?{secondOpinion:result.secondOpinion}:{}),
            ...(followUps?.length?{followUps}:{}),
            satisfaction:{commit,checks:[...new Set(checkNames)],criteria:verification.ticketCriteria}};
          const covered=verification.ticketCriteria.map(({path,note},index)=>({index,path,reason:note}));
          const verified={...check,covered};
          if(!await recordNeed(item.key,verified,proposal.acceptance))return;
          if(pausedByUser)await condition(()=>!pausedByUser||preflightChanged());
          if(preflightChanged())return stopped();
          if(!await ticketCheckActivities.settleSatisfiedGoalTicket(manifest,receipt,'observe')){
            await unchecked(proposal,'The target or settlement evidence could not be confirmed.');
            return;
          }
          if(preflightChanged())return stopped();
          const question='This ticket is already satisfied. Close it or run it anyway?';
          const clearHold=openTicketHold({kind:'decision',cause:{kind:'already-satisfied'},id:`satisfaction-${uuid4()}`,reason:question,ask:{question,
            why:`The independent Verifier confirmed the acceptance and required checks at ${commit.slice(0,12)}.`,suggestions:[
              {id:'close',label:'Close ticket',consequence:'Closes the verified ticket on the tracker.',amendment:'Close the satisfied ticket.'},
              {id:'dispatch',label:'Run anyway',consequence:'Dispatches the original acceptance.',amendment:'Run the original ticket.'},
            ]}});
          let answer:TicketSupersessionAnswer|undefined;
          try{
            if(await condition(()=>preflightChanged()||ticketAnswers.has(item.key),proposal.ownerTimeoutMs??0))answer=ticketAnswers.get(item.key);
          }finally{clearHold();}
          if(preflightChanged())return stopped();
          if(answer!=='close'){
            await recordNeed(item.key,{...verified,detail:answer?'The owner chose to run the original ticket.':'The question expired. The original ticket proceeds.'},proposal.acceptance);
            return;
          }
          if(!await recordNeed(item.key,{...verified,applied:true},proposal.acceptance))return;
          if(pausedByUser)await condition(()=>!pausedByUser||preflightChanged());
          if(preflightChanged())return stopped();
          settlingTickets.add(item.key);
          let closed;
          try{closed=await ticketCheckActivities.settleSatisfiedGoalTicket(manifest,receipt,'close');}
          finally{settlingTickets.delete(item.key);}
          if(closed==='close-failed'){
            await recordNeed(item.key,verified,proposal.acceptance);
            return;
          }
          if(!closed){
            await unchecked(proposal,'The target or settlement evidence could not be confirmed at closure.');
            return;
          }
          outcomeExecutions.set(item.key,workflowId);
          evidence.set(item.key,{...receipt,candidate:commit,briefRevision:1});
          return settle(receipt);
        }catch(error){
          if(CancellationScope.current().consideredCancelled)throw error;
          if(preflightChanged())return stopped();
          if(isCancellation(error)&&!(error instanceof ChildWorkflowFailure))throw error;
          const detail=error instanceof ChildWorkflowFailure
            ?`Independent verification ${isCancellation(error)?'was cancelled':error.cause instanceof TimeoutFailure?'timed out':'failed'}.`
            :'Independent verification or settlement could not be completed.';
          await unchecked(proposal,detail);
        }finally{satisfactionChecks.delete(item.key);children.delete(workflowId);held.delete(workflowId);}
      };
      const confirmSupersession=async(proposal:TicketCheckResult):Promise<GoalOutcomeReceipt|undefined>=>{
        if(preflightChanged())return stopped();
        const {check,ownerTimeoutMs}=proposal,replacement=check.replacement!;
        const question=`Close this ticket as superseded by ${replacement.url}?`;
        const clearHold=openTicketHold({kind:'decision',cause:{kind:'superseded'},id:`supersession-${uuid4()}`,reason:question,ask:{question,why:replacement.quote,suggestions:[
          {id:'close',label:'Close as superseded',consequence:'Closes the original ticket and records its replacement.',amendment:question},
          {id:'dispatch',label:'Run original ticket',consequence:'Dispatches the original acceptance.',amendment:'Run the original ticket.'},
        ]}});
        let answer:TicketSupersessionAnswer|undefined;
        try{
            if(await condition(()=>preflightChanged()||ticketAnswers.has(item.key),ownerTimeoutMs??0))answer=ticketAnswers.get(item.key);
        }finally{clearHold();}
        if(preflightChanged())return stopped();
        if(answer!=='close'){
          await recordNeed(item.key,{...check,outcome:'still-needed',detail:answer?'The owner chose to run the original ticket.':'The supersession question expired. The original ticket proceeds.'});
          return;
        }
        try{
          if(pausedByUser)await condition(()=>!pausedByUser||preflightChanged());
          if(preflightChanged())return stopped();
          settlingTickets.add(item.key);
          if(await ticketCheckActivities.settleSupersededGoalTicket(manifest,item.key,replacement)){
            const receipt=settle({key:item.key,status:'Superseded',replacement:replacement.url});
            evidence.set(item.key,{...receipt,candidate:check.commit!,briefRevision:1});
            return receipt;
          }
        }catch(error){if(isCancellation(error)||CancellationScope.current().consideredCancelled)throw error;}
        finally{settlingTickets.delete(item.key);}
        await unchecked(proposal,'The confirmed supersession could not be recorded.');
      };
      // A ticket can also check or use work it does not wait for, so it hears of every cancelled ticket, not only of its prerequisites (#1366).
      const cancelledWork=()=>[...new Set([...without,...planned.flatMap(({key})=>{
        const receipt=receipts.get(key);
        return receipt&&(receipt.status==='Cancelled'||receipt.status==='Blocked'&&receipt.cancelled)?[key]:[];
      })])];
      const prepareOutcome=(identity:string,roles:GoalRoleInvocationIds,check?:TicketNeedCheck)=>{
        const without=cancelledWork();
        const setupCommit=setup&&evidence.get(setup.key)?.candidate;
        if(without.length)return goalPreparation.prepareGoalOutcome(manifest,item,identity,roles,check,setupCommit||undefined,without);
        return setupCommit?goalPreparation.prepareGoalOutcome(manifest,item,identity,roles,check,setupCommit):
          check?goalPreparation.prepareGoalOutcome(manifest,item,identity,roles,check):
            goalPreparation.prepareGoalOutcome(manifest,item,identity,roles);
      };
      const invoke=async():Promise<GoalOutcomeReceipt>=>{
        if(pausedByUser)await condition(()=>!pausedByUser||!!stopped());
        if(stopped())return stopped()!;
        activeStages++;
        try{
          if(!prepared){
            const identity=uuid4(),roles={developer:uuid4(),verifier:uuid4()};
            try{
              prepared=scope?.decision
                ?await prepareOutcome(identity,roles,{...scope.check,applied:true})
                :await prepareOutcome(identity,roles);
            }catch(error){
              // A refusal is final: block this ticket (and its dependents) with the refusal rather than failing the goal.
              const refusal=error instanceof ActivityFailure&&error.cause instanceof ApplicationFailure&&
                error.cause.type===PROTOTYPE_BOOTSTRAP_REFUSED?error.cause.message:undefined;
              if(!refusal||CancellationScope.current().consideredCancelled)throw error;
              return settle({key:item.key,status:'Blocked',reason:refusal.slice(0,2000)});
            }
          }
          if(stopped())return stopped()!;
          if(scope?.decision&&prepared[2]?.base!==scope.check.commit){
            await recordNeed(item.key,{...scope.check,outcome:'unchecked',covered:[],remaining:prepared[2]?.team?.acceptance??[],
              detail:'The target moved after the ticket check. The original implementation scope remains.'});
            scope=undefined;
          }
          if(scope?.decision&&prepared[2]){
            const {location,record}=scope.decision;
            let applied=false;
            if(await recordNeed(item.key,{...scope.check,applied:true},scope.acceptance))try{
              await ticketCheckActivities.recordTicketDecision(location,record);
              applied=true;
            }catch(error){
              if(isCancellation(error)||CancellationScope.current().consideredCancelled)throw error;
              await unchecked(scope,'The ruling could not be recorded.');
            }
            if(applied)prepared[2]={...prepared[2],preflightDecision:record};
            else prepared=await prepareOutcome(uuid4(),{developer:uuid4(),verifier:uuid4()});
          }
        }
        finally{activeStages--;}
        const args=prepared;
        if(args[2])args[2]={...args[2],concurrentDelivery:true};
        reviewOwnerTimeoutMs??=args[2]?.ownerResponseTimeoutMs;
        livePatches=args[2]?.livePatches??livePatches;
        if(item===finalChange&&args[2])args[2]={...args[2],goalPublication:true};
        if(pausedByUser)await condition(()=>!pausedByUser||!!stopped());
        if(stopped())return stopped()!;
        const workflowId=`${workflowInfo().workflowId}/outcome/${item.key}`;
        if(args[2]?.deliver)observePublication();
        outcomeExecutions.set(item.key,workflowId);
        if(item!==finalChange&&args[2]?.ticket&&args[2].team&&args[2].deliver&&
          args[2].project&&!args[2].project.bootstrap&&!setup&&!args[2].checks?.length&&plan.length>1){
          args[2].integrationTicket=item.key;
          eligible.add(item.key);
        }
        let result:InvocationOutcome;
        activeStages++;
        try{
          const inheritedArgs:Parameters<typeof invocationProof>=[args[0],args[1],args[2],args[3],args[4],args[5],args[6],true];
          const pending=pendingControls.get(item.key)!;
          if(pending.revision){
            inheritedArgs[4]=pending.paused??args[4];
            if(pending.instructions.length)inheritedArgs[5]={
              instructions:[...(args[5]?.instructions??[]),...pending.instructions],applied:args[5]?.applied??0,
            };
            inheritedArgs[8]=pending.revision;
          }
          const childScope=item===finalChange?new CancellationScope():undefined;
          const start=()=>startChild(invocationProof,{workflowId,args:inheritedArgs,cancellationType:'WAIT_CANCELLATION_COMPLETED'});
          const child=childScope?childScope.run(start):start();
          children.set(workflowId,child);
          const handle=await child;
          outcomeRuns.set(item.key,handle.firstExecutionRunId);
          const completion=handle.result();
          if(childScope){
            const prerequisites=Promise.all(plan.filter(other=>other!==item).map(dispatch));
            let ready:boolean;
            try{ready=await Promise.race([completion.then(()=>false),prerequisites.then(()=>true)]);}
            catch(error){
              childScope.cancel();
              await completion.catch(()=>{});
              throw error;
            }
            if(ready){
              const dependencies=await prerequisites;
              const kept=dependencies.filter(receipt=>!leftOut(receipt.key));
              const blocked=kept.some(receipt=>receipt.status==='Blocked')||evidence.size!==kept.length;
              try{await (await child).signal(goalPrerequisites,blocked?{blocked:true}:{aggregate:{manifest,key:item.key,
                outcomes:plan.filter(other=>other!==item).map(other=>evidence.get(other.key)??leftOutEvidence(other.key))}});}
              catch{await completion;}
            }
          }
          result=await completion;
        }
        catch(error){
          if(CancellationScope.current().consideredCancelled||!(error instanceof ChildWorkflowFailure))throw error;
          // A recorded child cancellation still blocks its hard dependents and preserves its receipt on replay.
          if(isCancellation(error))return settle({key:item.key,workflowId,status:'Blocked',cancelled:true});
          const cause=error.cause instanceof Error&&error.cause.message?error.cause.message:error.message;
          return settle({key:item.key,workflowId,status:'Blocked',reason:`The outcome's workflow failed: ${cause}`.slice(0,2000)});
        } finally{
          activeStages--;children.delete(workflowId);held.delete(workflowId);
          withdraw(item.key);
        }
        unconfirmedVerifierStop||=result.unconfirmedVerifierStop===true;
        if(item===finalChange)publicationAggregate=result.aggregate;
        const verified=result.state==='completed'&&result.exitCode===0&&result.verification?.pass===true;
        const joint=published.get(item.key);
        const landed=result.delivery;
        if(landed?.retainedPublication)observePublication(true);
        const jointDelivery=joint&&joint.candidate===result.verification?.candidate&&landed?.commit===joint.delivery.commit&&
          landed.base===joint.delivery.base&&landed.policyHash===joint.delivery.policyHash?joint:undefined;
        const delivered=verified&&!!result.verification?.candidate&&landed?.status==='delivered'&&
          (landed.commit===result.verification.candidate&&landed.base===result.verification.base||!!jointDelivery)&&!!landed.policyHash;
        const aggregateFailure=result.aggregate?.failureCode===TEMPORAL_ISSUE_SOURCE_UNAVAILABLE?result.aggregate:undefined;
        const followUps=[...new Set([...result.followUps??result.verification?.followUps??[],...jointDelivery?.followUps??[]])];
        const deliveredCommits=landed?.commits??jointDelivery?.delivery.commits;
        const receipt:GoalOutcomeReceipt={key:item.key,workflowId,evidenceDirectory:aggregateFailure?.directory??result.verification?.directory??result.directory,
          ...(result.secondOpinion?{secondOpinion:result.secondOpinion}:{}),
          ...(delivered&&followUps.length?{followUps}:{}),
          ...(delivered&&jointDelivery?{deliveredCommit:jointDelivery.delivery.commit,verifiedCandidate:jointDelivery.candidate}:{}),
          ...(delivered&&deliveredCommits?.length?{deliveredCommit:landed.commit,deliveredCommits}:{}),
          status:delivered?'Delivered':'Blocked',...(delivered&&landed?.unchanged?{unchanged:true}:{}),...(delivered&&result.narrowed?{narrowed:result.narrowed}:{}),...(result.unconfirmedVerifierStop?{unconfirmedVerifierStop:true}:{})};
        const failureCode=result.failureCode===TEMPORAL_ISSUE_SOURCE_UNAVAILABLE||result.failureCode===CRUCIBLE_GUARD_DENIED?
          result.failureCode:result.verification?.failureCode??aggregateFailure?.failureCode;
        if(receipt.status==='Blocked'&&(failureCode===TEMPORAL_ISSUE_SOURCE_UNAVAILABLE||failureCode===CRUCIBLE_GUARD_DENIED)){
          receipt.failureCode=failureCode;
        }
        const resumeCondition=result.verification?.resumeCondition??(result.unconfirmedVerifierStop?result.failure:undefined);
        if(receipt.status==='Blocked'&&resumeCondition){
          receipt.waiting={reason:specificFinding(result.verification?.findings)??'Required evidence is unavailable',resumeCondition};
        }
        if(receipt.status==='Blocked'){
          // A role that only exited still says which role, how, and where its evidence is.
          const role=(result.execution?.agent?.role??'developer').replace(/^./,letter=>letter.toUpperCase());
          const reason=(failureCode===CRUCIBLE_GUARD_DENIED?result.failure:undefined)??specificFinding(result.verification?.findings)??result.delivery?.finding??result.failure
            ??`The ${role} ${result.state==='completed'?'exited':'ended '+result.state} with exit code ${result.exitCode??'unavailable'}, without a result; evidence: ${result.directory}`;
          receipt.reason=reason.slice(0,2000);
        }
        if(delivered&&result.verification?.pass&&result.verification.evidence?.length)recordedEvidence.set(item.key,result.verification.evidence);
        if(receipt.status!=='Blocked'&&result.verification?.candidate&&receipt.evidenceDirectory){
          evidence.set(item.key,{...receipt,candidate:result.verification.candidate,
              briefRevision:1+(result.amendment?.revision??0),amendments:result.amendment?.instructions,
              ...(result.ciChecks?.length?{ciChecks:result.ciChecks}:{})});
        }
        settle(receipt);
        const binding=args[2]?.ticket,state=args[2]?.temporalRoute?.state;
        if(binding&&state&&receipt.waiting?.resumeCondition===expiredOwnerResponse){
          try{await ownerExpiry.settleExpiredOwnerHold(state,binding.intake,binding.key,receipt.waiting.reason);}
          catch(error){if(CancellationScope.current().consideredCancelled)throw error;}
        }
        return receipt;
      };
      // A final author waits for its siblings' receipts while holding capacity.
      // Keep it out of the queue until every unfinished sibling has a slot.
      if(item===finalChange){
        await condition(()=>!!stopped()||dispatchFailure!==undefined||plan.every(other=>other===item||receipts.has(other.key)||admitted.has(other.key)));
        if(stopped())return stopped()!;
        if(dispatchFailure)throw dispatchFailure.error;
      }
      readyForSlot.add(item.key);
      let active=false,requested=false;
      const canAcquire=()=>!stopped()&&!pausedByUser&&hasCapacity()&&!resumingOutcomes.size&&readyForSlot.values().next().value===item.key;
      const slot=`${workflowInfo().workflowId}/${workflowInfo().runId}/${item.key}`;
      try{
        try{
          for(;;){
            if(stopped())return stopped()!;
            if(pausedByUser){
              if(requested){
                await goalPreparation.releaseGoalSlot(manifest,slot);
                requested=false;
              }
              await condition(()=>!pausedByUser||!!stopped());
            }
            await condition(()=>!!stopped()||pausedByUser||canAcquire());
            if(!canAcquire())continue;
            if(item.trackerTicket&&!dispatchChecked){
              dispatchChecked=true;
              activeStages++;
              try{
                const proposal=await probePendingTicket(item.key,()=>checkGoalTicket(manifest,item.key,'dispatch',[...evidence.values()]));
                if(!proposal||stopped())return stopped()!;
                if(unsavedPlanning.has(item.key)){
                  await probePendingTicket(item.key,()=>unchecked(proposal,'The planning observation could not be saved.'));
                }else if(await probePendingTicket(item.key,()=>recordNeed(item.key,proposal.check,proposal.acceptance))){
                  if(pausedByUser)await condition(()=>!pausedByUser||!!stopped());
                  if(stopped())return stopped()!;
                  const settled=proposal.check.outcome==='already-done'?await verifyTarget(proposal)
                    :proposal.check.replacement?await confirmSupersession(proposal):undefined;
                  if(settled)return settled;
                  if(proposal.decision)scope=proposal;
                }
              }finally{activeStages--;}
              if(!canAcquire())continue;
            }
            queuedForSlot.add(item.key);
            requested=true;
            const admissionScope=new CancellationScope();
            admission={key:item.key,scope:admissionScope};
            let granted=false;
            try{granted=await admissionScope.run(()=>waitForAdmission().acquireGoalSlot(manifest,slot,true));}
            catch(error){
              if(!admissionStopped(error,admissionScope))throw error;
              const goal=CancellationScope.current();
              if(goal.consideredCancelled){
                if(!isCancellation(error))await goal.cancelRequested;
                throw error;
              }
            }finally{admission=undefined;}
            if(admissionScope.consideredCancelled){
              await goalPreparation.releaseGoalSlot(manifest,slot);
              requested=false;
              continue;
            }
            if(!granted){await condition(()=>!!stopped()||pausedByUser,'5 seconds');continue;}
            await condition(()=>!!stopped()||pausedByUser||canAcquire());
            if(stopped())return stopped()!;
            if(pausedByUser)continue;
            activeOutcomes++;
            active=true;
            break;
          }
        }finally{queuedForSlot.delete(item.key);readyForSlot.delete(item.key);}
        if(finalChange)admitted.add(item.key);
        return await invoke();
      }finally{
        try{
          if(requested)await CancellationScope.nonCancellable(()=>goalPreparation.releaseGoalSlot(manifest,slot));
        }finally{
          if(active)activeOutcomes--;
          heldOutcomes.delete(`${workflowInfo().workflowId}/outcome/${item.key}`);
        }
      }
    })();
    const dispatched=finalChange?work.catch(error=>{
      dispatchFailure??={error};
      throw error;
    }):work;
    scheduled.set(item.key,dispatched);
    return dispatched;
  };
  // Keep the retained plan order as scheduling priority. The final aggregate
  // publisher comes last so a single configured slot cannot wait on itself.
  const order=finalChange?[...plan.filter(item=>item!==finalChange),finalChange]:plan;
  const work=order.map(dispatch);
  const settled=await Promise.allSettled(work);
  if(probeCleanup.size)await Promise.all(probeCleanup);
  if(collecting)await condition(()=>!collecting,integrationCollectionMs+integrationRunMs+integrationSettlementMs);
  const failure=settled.find(result=>result.status==='rejected');
  if(failure?.status==='rejected')throw failure.reason;
  const outcomes=plan.map(item=>receipts.get(item.key)!);
  // A ticket cancelled after it started settles as blocked. The goal review leaves it out like one that never started (#1079).
  const reviewsRest=!!livePatches?.includes('review-after-cancellations');
  const dropped=(outcome:GoalOutcomeReceipt)=>outcome.status==='Cancelled'||reviewsRest&&outcome.status==='Blocked'&&!!outcome.cancelled;
  const remaining=outcomes.filter(outcome=>!dropped(outcome));
  if(pausedByUser)await condition(()=>!pausedByUser);
  if(remaining.every(outcome=>outcome.status==='Superseded'))return outcomes;
  const blocked=remaining.filter(outcome=>outcome.status==='Blocked').map(outcome=>
    `${outcome.key}: ${outcome.waiting?.reason??outcome.reason??(outcome.blockedBy?.length?'waits for blocked '+outcome.blockedBy.join(', '):'blocked without a recorded reason')}`);
  const blockedFinding=`${undeliveredOutcomes}; blocked: ${blocked.join('; ')}`;
  if(finalChange&&(blocked.length||publicationAggregate&&'pass' in publicationAggregate))
    return {outcomes,aggregate:publicationAggregate??{pass:false,finding:blockedFinding}};
  if(terminalChange&&blocked.length)return {outcomes,aggregate:{pass:false,finding:blockedFinding}};
  // One ticket of a split goal is not compared with the whole request, so the last one left still needs the goal's review (#1079).
  const lastOneLeft=remaining.length===1&&outcomes.length>1&&reviewsRest;
  if((remaining.length>1||lastOneLeft)&&blocked.length===0){
    const awaitEvidence:AwaitFinalReviewEvidence=async (waiting,deadline)=>{
      activeStages--;
      aggregateHold={id:`H${++holdSequence}`,wholeGoal:true,kind:'recheck',reason:waiting.reason,cause:{kind:'final-review',resumeCondition:waiting.resumeCondition},
        ...(waiting.acceptPass?{ask:acceptReviewerPass}:{})};
      try{
        const remaining=deadline-Date.now();
        if(!(remaining>0&&await condition(()=>recheckRequested||acceptRequested,remaining)))return 'expired';
        return acceptRequested?'accepted':'recheck';
      }finally{aggregateHold=undefined;recheckRequested=false;acceptRequested=false;activeStages++;}
    };
    const boundary=async()=>{
      if(!pausedByUser)return;
      activeStages--;
      try{await condition(()=>!pausedByUser);}
      finally{activeStages++;}
    };
    const executeVerifier=async(invocation:Parameters<typeof invocationProof>[0])=>{
      const workflowId=`${workflowInfo().workflowId}/aggregate-verifier/${invocation.id}`;
      const child=startChild(invocationProof,{workflowId,args:[invocation,[],undefined,undefined,false,undefined,false,true],
        cancellationType:'WAIT_CANCELLATION_COMPLETED'});
      children.set(workflowId,child);
      try{return await (await child).result();}
      finally{children.delete(workflowId);held.delete(workflowId);}
    };
    let aggregate:FinalReviewResult;
    activeStages++;
    const reviewOutcomes=outcomes.flatMap<AggregateReviewOutcome>(outcome=>
      dropped(outcome)?[leftOutEvidence(outcome.key)]:evidence.get(outcome.key)??[]);
    try{aggregate=await runFinalGoalReview(manifest,reviewOutcomes,executeVerifier,awaitEvidence,boundary,
      undefined,reviewOwnerTimeoutMs,undefined,
      // Each delivered outcome's source review passed with observed evidence; the owner's acceptance stands on it.
      [...recordedEvidence].flatMap(([key,lines])=>acceptedEvidence(key,lines)),'goal-final-review-accept',{livePatches});}
    finally{activeStages--;}
    if(pausedByUser)await condition(()=>!pausedByUser);
    return {outcomes,aggregate};
  }
  return outcomes;
}
