import {ActivityFailure,ApplicationFailure,CancellationScope,ChildWorkflowFailure,condition,defineQuery,defineUpdate,getExternalWorkflowHandle,isCancellation,patched,proxyActivities,setHandler,TimeoutFailure,
  sleep,startChild,uuid4,workflowInfo,type ChildWorkflowHandle} from '@temporalio/workflow';
import {CRUCIBLE_GUARD_DENIED,TEMPORAL_ISSUE_SOURCE_UNAVAILABLE} from '../temporal-evidence-signatures.ts';
import type {GoalRoleInvocationIds} from '../native-model.ts';
import type {GoalOutcomeReceipt} from '../assignment-result.ts';
import {specificFinding} from './outcome-reason.ts';
import {expiredOwnerResponse,type RecheckRequest,type RecheckResult} from '../owner-hold.ts';
import type {FinalReviewHold,FinalReviewResult,GoalAggregate} from '../final-review.ts';
import type {AggregateOutcomeEvidence,prepareGoalIntegration} from './goal-preparation.ts';
import type {TicketNeedCheck,TicketSupersessionAnswer,TicketSupersessionHold} from '../ticket-need.ts';
import {checkGoalTicket,inconclusive,ticketCheckActivities,type TicketCheckResult} from './ticket-need-workflow.ts';
import {admissionActivityOptions} from './admission-activity-options.ts';
import {integrationCollectionMs,integrationMessageMs,integrationRunMs,integrationSettlementMs,offerTicketIntegration,
  overlappingTickets,ticketIntegrationUpdate,withdrawTicketIntegration,type IntegratedDelivery,type IntegrationUpdate,
  type TicketIntegrationGroup,type TicketIntegrationMember,type TicketIntegrationStep} from './ticket-integration.ts';
import {acknowledgeGoalPause,aggregateReviewActivities,aggregateReviewBinding,goalPrerequisites,holdResumeGranted,inheritGoalPause,outcomeHold,
  invocationProof,prepareAggregateReview,retainedAggregateLaunchFailure,runFinalGoalReview,setAssignmentPaused,
  type AwaitFinalReviewEvidence,type GoalManifest,type GoalOutcome,type InvocationOutcome,type PauseAcknowledgement} from './invocation-workflow.ts';

const goalPreparation=proxyActivities<{
  readGoalPlan(manifest:GoalManifest,includeTrackerTickets?:true):Promise<GoalOutcome[]>;
  readGoalConcurrency(manifest:GoalManifest):Promise<number|undefined>;
  acquireGoalSlot(manifest:GoalManifest,owner:string):Promise<boolean>;
  releaseGoalSlot(manifest:GoalManifest,owner:string):Promise<void>;
  goalSlotYielded():Promise<void>;
  prepareGoalOutcome(manifest:GoalManifest,outcome:GoalOutcome,identity:string,roleIds?:GoalRoleInvocationIds,check?:TicketNeedCheck):Promise<Parameters<typeof invocationProof>>;
}>({startToCloseTimeout:'5 minutes',cancellationType:'WAIT_CANCELLATION_COMPLETED'});
const ownerExpiry=proxyActivities<{
  settleExpiredOwnerHold(state:string,intake:string,key:string,reason:string):Promise<void>;
}>({startToCloseTimeout:'30 seconds',scheduleToCloseTimeout:'30 seconds'});
const integrationPreparation=proxyActivities<{
  prepareGoalIntegration:typeof prepareGoalIntegration;
}>({startToCloseTimeout:'2 minutes',retry:{maximumAttempts:1},cancellationType:'WAIT_CANCELLATION_COMPLETED'});
const boundedIntegrationPreparation=proxyActivities<Pick<typeof integrationPreparation,'prepareGoalIntegration'>>({
  startToCloseTimeout:'2 minutes',scheduleToCloseTimeout:'2 minutes',retry:{maximumAttempts:1},cancellationType:'TRY_CANCEL'});
type PreparedSettlement=[owner:Parameters<typeof invocationProof>[0],review:NonNullable<Parameters<typeof invocationProof>[2]>];
const integrationSettlement=proxyActivities<{
  settleIntegrationPublication(...args:PreparedSettlement|[{manifest:GoalManifest;identity:string;group:TicketIntegrationGroup;members:TicketIntegrationMember[]}]):Promise<IntegratedDelivery|undefined>;
}>({startToCloseTimeout:'5 seconds',scheduleToCloseTimeout:integrationSettlementMs,retry:{maximumInterval:'2 seconds'}});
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

export async function goalWorkflow(manifest:GoalManifest) {
  // Select before the first activity so a goal replayed from release C keeps its original commands, even after it catches up.
  const finalReviewEvidence=patched('final-review-evidence');
  const boundedFinalReview=finalReviewEvidence&&patched('bounded-final-review');
  const requireFinalReview=boundedFinalReview&&patched('require-final-review-verdict');
  const integrateTickets=patched('same-goal-ticket-integration');
  const boundedIntegration=integrateTickets&&patched('bounded-ticket-integration');
  const reconcileIntegration=boundedIntegration&&patched('reconcile-ticket-integration-by-commit');
  const finalReviewMode=requireFinalReview?'required':boundedFinalReview||undefined;
  let pausedByUser=false,controlRevision=0,activeStages=0,unconfirmedVerifierStop=false;
  let aggregateHold:FinalReviewHold|undefined,holdSequence=0,recheckRequested=false;
  let admissionScope:CancellationScope|undefined;
  let integrationRun:{members:TicketIntegrationMember[];scope:CancellationScope;reason?:string}|undefined;
  const children=new Map<string,Promise<ChildWorkflowHandle<typeof invocationProof>>>();
  const held=new Set<string>();
  const outcomeExecutions=new Map<string,string>();
  const receipts=new Map<string,GoalOutcomeReceipt>();
  const ticketChecks=new Map<string,TicketNeedCheck[]>();
  const ticketHolds=new Map<string,TicketSupersessionHold>();
  const ticketAnswers=new Map<string,TicketSupersessionAnswer>();
  const prerequisitesByOutcome=new Map<string,{kind:'dependency'|'aggregate';keys:string[]}>();
  // Outcomes ready to run that wait for the machine's ticket limit; a query-only view, no command depends on it.
  const queuedForSlot=new Set<string>();
  setHandler(defineQuery('activeWorkerViews'),()=>({children:[...children.keys()]}));
  const control=():PauseAcknowledgement=>({controlRevision,pausedByUser,
    phase:pausedByUser?(unconfirmedVerifierStop||activeStages>held.size?'Pausing':'Paused'):'Running'});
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
    if(boundedFinalReview&&(!aggregateHold||hold!==aggregateHold.id))return 'That final review hold is no longer open.';
    if(!aggregateHold||pausedByUser||recheckRequested)return 'There is no final review ready for Re-check.';
  };
  if(finalReviewEvidence)setHandler(defineUpdate<RecheckResult,[RecheckRequest?]>('recheck'),(request?:RecheckRequest):RecheckResult=>{
    const reason=recheckUnavailable(request?.hold);
    if(reason)return {status:'not-applicable',reason};
    recheckRequested=true;
    return {status:'recheck-requested'};
  },{validator:(request?:RecheckRequest)=>{
    if(!request?.rejectIfUnavailable)return;
    const reason=recheckUnavailable(request.hold);
    if(reason)throw new Error(reason);
  }});
  setHandler(acknowledgeGoalPause,ack=>{
    if(pausedByUser&&ack.revision===controlRevision&&children.has(ack.workflowId))held.add(ack.workflowId);
  });
  setHandler(setAssignmentPaused,async request=>{
    pausedByUser=request.paused;
    if(pausedByUser){
      admissionScope?.cancel();
      if(boundedIntegration&&integrationRun){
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
    if(request.expectedRevision!==controlRevision)throw new Error('Stale assignment control revision');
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
  const checkTickets=patched('tracker-ticket-need-check');
  // The earlier ticket check used the standard outcome child for its verification-only attempt.
  const reliableTicketChecks=checkTickets&&patched('tracker-ticket-need-check-fallback');
  const ticketCloseDecisions=reliableTicketChecks&&patched('tracker-ticket-close-decisions');
  if(reliableTicketChecks)setHandler(defineUpdate<void,[{key:string;hold:string;answer:TicketSupersessionAnswer}]>('answerTicketSupersession'),request=>{
    ticketAnswers.set(request.key,request.answer);
  },{validator:request=>{
    const hold=ticketHolds.get(request?.key);
    if(!hold||hold.id!==request.hold||ticketAnswers.has(request.key)||pausedByUser)throw Error('This ticket is no longer waiting for that answer');
    if(request.answer!=='close'&&request.answer!=='dispatch')throw Error('Choose whether to close or dispatch the ticket');
  }});
  const plan=checkTickets?await goalPreparation.readGoalPlan(manifest,true):await goalPreparation.readGoalPlan(manifest);
  const concurrency=await goalPreparation.readGoalConcurrency(manifest);
  const fifoAdmission=patched('fifo-goal-slot-admission');
  const readyForSlot=new Set<string>();
  const resumingOutcomes=new Set<string>();
  let activeOutcomes=0;
  // Outcomes waiting for the owner run nothing: they do not count against the goal's concurrency until they take a slot back.
  const heldOutcomes=new Set<string>();
  const hasCapacity=()=>concurrency===undefined||activeOutcomes-heldOutcomes.size<concurrency;
  setHandler(outcomeHold,async request=>{
    const {workflowId}=request;
    if(fifoAdmission&&!children.has(workflowId))return;
    if(request.held){
      const changed=!heldOutcomes.has(workflowId);
      heldOutcomes.add(workflowId);
      if(changed&&patched('goal-hold-wakes-admission'))await goalPreparation.goalSlotYielded();
      return;
    }
    if(heldOutcomes.has(workflowId)){
      if(fifoAdmission){
        resumingOutcomes.add(workflowId);
        const canResume=()=>!pausedByUser&&hasCapacity()&&resumingOutcomes.values().next().value===workflowId;
        try{
          while(heldOutcomes.has(workflowId)&&!canResume())await condition(()=>!heldOutcomes.has(workflowId)||canResume());
          if(!heldOutcomes.delete(workflowId))return;
        }finally{resumingOutcomes.delete(workflowId);}
      }else{
        await condition(hasCapacity);
        heldOutcomes.delete(workflowId);
      }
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
  let reviewOwnerTimeoutMs:number|undefined;
  const evidence=new Map<string,AggregateOutcomeEvidence>();
  const planningChecks=new Map<string,TicketNeedCheck>();
  const unsavedPlanning=new Set<string>();
  const recordNeed=async(key:string,check:TicketNeedCheck,acceptance?:string[]):Promise<boolean>=>{
    const planning=planningChecks.get(key);
    const checks=planning?[planning,check]:[check];
    if(!reliableTicketChecks){await ticketCheckActivities.recordGoalTicketChecks(manifest,key,checks);return true;}
    try{
      if(await ticketCheckActivities.recordGoalTicketChecks(manifest,key,checks,true)){
        ticketChecks.set(key,checks);
        return true;
      }
    }catch(error){if(isCancellation(error)||CancellationScope.current().consideredCancelled)throw error;}
    const detail='The ticket check observation could not be saved.';
    const fallback=inconclusive(check,check.outcome==='unchecked'&&check.detail?`${check.detail} ${detail}`:detail,acceptance);
    ticketChecks.set(key,planning?[planning,fallback]:[fallback]);
    return false;
  };
  if(checkTickets)for(const item of plan){
    if(!item.trackerTicket)continue;
    if(pausedByUser)await condition(()=>!pausedByUser);
    activeStages++;
    try{
      const {check,acceptance}=await checkGoalTicket(manifest,item.key,'planning',[],reliableTicketChecks||undefined);
      if(!await recordNeed(item.key,check,acceptance))unsavedPlanning.add(item.key);
      planningChecks.set(item.key,ticketChecks.get(item.key)?.at(-1)??check);
    }finally{activeStages--;}
  }
  const eligible=new Set<string>();
  const offers=new Map<string,TicketIntegrationMember>();
  const published=new Map<string,{delivery:IntegratedDelivery;candidate:string;step?:TicketIntegrationStep}>();
  let collecting=false,attemptedIntegration=false;
  const reply=async(member:Pick<TicketIntegrationMember,'key'|'workflowId'|'offerId'>,update:IntegrationUpdate)=>{
    const child=children.get(member.workflowId);
    if(!child)return;
    const send=async()=>await (await child).signal(ticketIntegrationUpdate,boundedIntegration?{...update,offerId:member.offerId}:update);
    try{
      if(boundedIntegration)await CancellationScope.withTimeout(integrationMessageMs,send);
      else await send();
    }
    catch(error){
      if(boundedIntegration){
        if(CancellationScope.current().consideredCancelled)throw error;
        if(!update.finished)withdraw(member.key,member.offerId,'A participating ticket could not confirm its integration.');
      }else if(error instanceof ApplicationFailure&&error.message==='Unable to signal external workflow because it was not found'){
        withdraw(member.key);
      }else if(children.has(member.workflowId))throw error;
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
    const group:TicketIntegrationGroup|undefined=boundedIntegration?{workflowId,expiresAt:Date.now()+integrationRunMs}:undefined;
    const scope=new CancellationScope(group?{cancellable:true,timeout:integrationRunMs}:undefined);
    const run=integrationRun={members,scope,reason:undefined};
    activeStages++;
    let step:TicketIntegrationStep|undefined,delivery:IntegratedDelivery|undefined,reason:string|undefined;
    let settlement:PreparedSettlement|undefined;
    try{
      await scope.run(async()=>{
        const preparation=group?boundedIntegrationPreparation:integrationPreparation;
        const prepared=await preparation.prepareGoalIntegration(manifest,members,identity,{developer:uuid4(),verifier:uuid4()});
        if('finding' in prepared){reason=prepared.finding;return;}
        const [owner,team,review]=prepared.args;
        if(group&&review){
          if(reconcileIntegration)group.settlementDirectory=owner.directory;
          settlement=[owner,{...review,integrationGroup:group}];
        }
        step={workflowId,keys:members.map(member=>member.key),files:prepared.files,conflicts:prepared.conflicts,state:'integrating',
          directory:owner.directory,startedAt:new Date().toISOString(),...(group?{deadlineAt:new Date(group.expiresAt).toISOString()}:{})};
        await Promise.all(members.map(member=>reply(member,{finished:false,step})));
        if(group&&scope.consideredCancelled)return await scope.cancelRequested;
        if(pausedByUser&&!group){
          activeStages--;
          try{await condition(()=>!pausedByUser);}
          finally{activeStages++;}
        }
        const child=startChild(invocationProof,{workflowId,args:[owner,team,settlement?.[1]??review,undefined,false,undefined,false,true],
          ...(group?{workflowExecutionTimeout:Math.max(1,group.expiresAt-Date.now()),cancellationType:'WAIT_CANCELLATION_REQUESTED' as const}:
            {cancellationType:'WAIT_CANCELLATION_COMPLETED' as const})});
        children.set(workflowId,child);
        const result=await (await child).result();
        const verdict=result.verification,landed=result.delivery;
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
      reason=scope.consideredCancelled?run.reason??(group&&Date.now()>=group.expiresAt?'Joint integration timed out.':'A participating ticket stopped during integration.'):
        error instanceof Error?(error.cause instanceof Error?error.cause.message:error.message):String(error);
    }finally{
      try{
        if(reconcileIntegration&&group){
          // A timeout leaves the Git effect uncertain. Only a completed settlement can release the tickets.
          while(!delivery){
            try{
              delivery=await integrationSettlement.settleIntegrationPublication({manifest,identity,group,members});
              break;
            }catch(error){
              if(!(error instanceof ActivityFailure)||CancellationScope.current().consideredCancelled)throw error;
              await sleep('2 seconds');
            }
          }
        }else if(settlement){
          const landed=await CancellationScope.nonCancellable(()=>integrationSettlement.settleIntegrationPublication(...settlement!)).catch(error=>{
            if(!(error instanceof ActivityFailure))throw error;
            reason??='The joint publication could not be reconciled before its settlement deadline.';
          });
          if(landed)delivery=landed;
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
    if(delivery)for(const member of members)published.set(member.key,{delivery,candidate:member.candidate,step:finished});
    return {finished:true,step:finished,...(delivery?{delivery}:{})};
  };
  if(boundedIntegration){
    setHandler(withdrawTicketIntegration,async request=>{
      const {key,workflowId,offerId,reason,candidate}=request;
      if(outcomeExecutions.get(key)!==workflowId||!offerId)return;
      const member=withdraw(key,offerId,reason);
      if(reconcileIntegration){
        const landed=published.get(key);
        if(landed&&landed.candidate===candidate)await reply(request,{finished:true,step:landed.step,delivery:landed.delivery});
        else if(!integrationRun?.members.some(item=>item.key===key&&item.offerId===offerId))await reply(request,{finished:true});
      }else if(member)await reply(member,{finished:true});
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
  }else if(integrateTickets){
    setHandler(withdrawTicketIntegration,({key,workflowId})=>{
      if(outcomeExecutions.get(key)===workflowId)withdraw(key);
    });
    setHandler(offerTicketIntegration,async member=>{
      if(!eligible.has(member.key)||outcomeExecutions.get(member.key)!==member.workflowId)return;
      if(!collecting&&(attemptedIntegration||eligible.size<2)){eligible.delete(member.key);await reply(member,{finished:true});return;}
      offers.set(member.key,member);
      if(collecting)return;
      collecting=true;
      let updates:[TicketIntegrationMember,IntegrationUpdate][];
      try{
        // A ready candidate can wait briefly for active siblings. Queued and owner-held work cannot hold up delivery.
        await condition(()=>[...eligible].every(key=>offers.has(key)||heldOutcomes.has(outcomeExecutions.get(key)??'')),'15 seconds');
        if(pausedByUser)await condition(()=>!pausedByUser);
        const ready=plan.flatMap(({key})=>{const offer=offers.get(key);return offer?[offer]:[];});
        const members=overlappingTickets(ready);
        for(const offer of ready){eligible.delete(offer.key);offers.delete(offer.key);}
        attemptedIntegration=members.length>0;
        const result=attemptedIntegration?await integrate(members):undefined;
        // Let this round publish before an unrelated ready sibling advances the same target.
        for(const key of offers.keys())eligible.delete(key);
        const late=[...offers.values()];
        offers.clear();
        updates=[...ready,...late].map(offer=>[offer,members.includes(offer)?result!:{finished:true}]);
      }finally{collecting=false;}
      await Promise.all(updates.map(([offer,update])=>reply(offer,update)));
    });
  }
  const scheduled=new Map<string,Promise<GoalOutcomeReceipt>>();
  const dispatch=(item:GoalOutcome):Promise<GoalOutcomeReceipt>=>{
    const existing=scheduled.get(item.key);
    if(existing)return existing;
    const work=(async():Promise<GoalOutcomeReceipt>=>{
      // Register the plan in order before following dependencies, including forward references.
      if(fifoAdmission)await Promise.resolve();
      const prerequisites=item===finalChange&&concurrency===1?plan.filter(other=>other!==item).map(other=>other.key):item.dependencies;
      const wait=item===finalChange?{kind:'aggregate' as const,keys:plan.filter(other=>other!==item).map(other=>other.key)}
        :{kind:'dependency' as const,keys:prerequisites};
      if(wait.keys.length)prerequisitesByOutcome.set(item.key,wait);
      const dependencies=await Promise.all(prerequisites.map(key=>{
        const dependency=plan.find(candidate=>candidate.key===key);
        if(!dependency)throw new Error('Goal plan references an unknown outcome');
        return dispatch(dependency);
      }));
      const blockedBy=dependencies.filter(receipt=>receipt.status==='Blocked').map(receipt=>receipt.key);
      if(blockedBy.length)return settle({key:item.key,status:'Blocked',blockedBy,reason:dependencies.filter(receipt=>receipt.status==='Blocked')
        .map(receipt=>`Waits for ${receipt.key}, which is blocked: ${receipt.waiting?.reason??receipt.reason??'no reason was recorded'}`).join('; ').slice(0,2000)});
      let scope:TicketCheckResult|undefined,prepared:Parameters<typeof invocationProof>|undefined,dispatchChecked=false;
      const unchecked=async(proposal:TicketCheckResult,detail:string)=>{
        await recordNeed(item.key,inconclusive(proposal.check,detail,proposal.acceptance));
      };
      const openTicketHold=(hold:TicketSupersessionHold)=>{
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
        const {check}=proposal;
        const workflowId=`${workflowInfo().workflowId}/ticket-satisfaction/${item.key}`;
        try{
          const args=await ticketCheckActivities.prepareGoalOutcome(manifest,item,uuid4(),{developer:uuid4(),verifier:uuid4()},check,true);
          const review=args[2];
          if(!review?.targetSatisfaction){
            prepared=args;
            await unchecked(proposal,'The target moved after the ticket check.');
            return;
          }
          const child=startChild(invocationProof,{workflowId,args:[args[0],args[1],{...review,concurrentDelivery:true},
            args[3],args[4],args[5],args[6],true],cancellationType:'WAIT_CANCELLATION_COMPLETED'});
          children.set(workflowId,child);
          const result=await (await child).result(),verification=result.verification;
          unconfirmedVerifierStop||=result.unconfirmedVerifierStop===true;
          const commit=check.commit!;
          if(result.state!=='completed'||result.exitCode!==0||result.failure||result.failureCode||
            verification?.status!=='passed'||!verification.pass||verification.candidate!==commit||!verification.ticketCriteria||
            result.delivery?.status!=='delivered'||result.delivery.commit!==commit||result.delivery.base!==commit||!result.delivery.policyHash){
            await unchecked(proposal,specificFinding(verification?.findings)??result.delivery?.finding??result.failure??'The independent review or required checks did not confirm satisfaction.');
            return;
          }
          const checkNames=[...result.checks??[],...result.integrationChecks??[]].flatMap(check=>check.name&&check.candidate===commit&&
            check.state==='completed'&&check.exitCode===0&&!check.failure&&!check.failureCode?[check.name]:[]);
          const receipt:GoalOutcomeReceipt={key:item.key,workflowId,status:'Delivered',evidenceDirectory:verification.directory,
            satisfaction:{commit,checks:[...new Set(checkNames)],criteria:verification.ticketCriteria}};
          const covered=verification.ticketCriteria.map(({path,note},index)=>({index,path,reason:note}));
          const verified={...check,covered};
          if(ticketCloseDecisions){
            if(!await recordNeed(item.key,verified,proposal.acceptance))return;
            if(pausedByUser)await condition(()=>!pausedByUser);
            if(!await ticketCheckActivities.settleSatisfiedGoalTicket(manifest,receipt,'observe')){
              await unchecked(proposal,'The target or settlement evidence could not be confirmed.');
              return;
            }
            const question='This ticket is already satisfied. Close it or run it anyway?';
            const clearHold=openTicketHold({kind:'decision',id:`satisfaction-${uuid4()}`,reason:question,ask:{question,
              why:`The independent Verifier confirmed the acceptance and required checks at ${commit.slice(0,12)}.`,suggestions:[
                {id:'close',label:'Close ticket',consequence:'Closes the verified ticket on the tracker.',amendment:'Close the satisfied ticket.'},
                {id:'dispatch',label:'Run anyway',consequence:'Dispatches the original acceptance.',amendment:'Run the original ticket.'},
              ]}});
            let answer:TicketSupersessionAnswer|undefined;
            try{
              if(await condition(()=>ticketAnswers.has(item.key),proposal.ownerTimeoutMs??0))answer=ticketAnswers.get(item.key);
            }finally{clearHold();}
            if(answer!=='close'){
              await recordNeed(item.key,{...verified,detail:answer?'The owner chose to run the original ticket.':'The question expired. The original ticket proceeds.'},proposal.acceptance);
              return;
            }
          }
          if(!await recordNeed(item.key,{...verified,applied:true},proposal.acceptance))return;
          if(pausedByUser)await condition(()=>!pausedByUser);
          const closed=ticketCloseDecisions?await ticketCheckActivities.settleSatisfiedGoalTicket(manifest,receipt,'close')
            :await ticketCheckActivities.settleSatisfiedGoalTicket(manifest,receipt);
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
          if(CancellationScope.current().consideredCancelled||isCancellation(error)&&(!ticketCloseDecisions||!(error instanceof ChildWorkflowFailure)))throw error;
          const detail=ticketCloseDecisions&&error instanceof ChildWorkflowFailure
            ?`Independent verification ${isCancellation(error)?'was cancelled':error.cause instanceof TimeoutFailure?'timed out':'failed'}.`
            :'Independent verification or settlement could not be completed.';
          await unchecked(proposal,detail);
        }finally{children.delete(workflowId);held.delete(workflowId);}
      };
      const confirmSupersession=async(proposal:TicketCheckResult):Promise<GoalOutcomeReceipt|undefined>=>{
        const {check,ownerTimeoutMs}=proposal,replacement=check.replacement!;
        const question=`Close this ticket as superseded by ${replacement.url}?`;
        const clearHold=openTicketHold({kind:'decision',id:`supersession-${uuid4()}`,reason:question,ask:{question,why:replacement.quote,suggestions:[
          {id:'close',label:'Close as superseded',consequence:'Closes the original ticket and records its replacement.',amendment:question},
          {id:'dispatch',label:'Run original ticket',consequence:'Dispatches the original acceptance.',amendment:'Run the original ticket.'},
        ]}});
        let answer:TicketSupersessionAnswer|undefined;
        try{
          if(await condition(()=>ticketAnswers.has(item.key),ownerTimeoutMs??0))answer=ticketAnswers.get(item.key);
        }finally{clearHold();}
        if(answer!=='close'){
          await recordNeed(item.key,{...check,outcome:'still-needed',detail:answer?'The owner chose to run the original ticket.':'The supersession question expired. The original ticket proceeds.'});
          return;
        }
        try{
          if(pausedByUser)await condition(()=>!pausedByUser);
          if(await ticketCheckActivities.settleSupersededGoalTicket(manifest,item.key,replacement)){
            const receipt=settle({key:item.key,status:'Superseded',replacement:replacement.url});
            evidence.set(item.key,{...receipt,candidate:check.commit!,briefRevision:1});
            return receipt;
          }
        }catch(error){if(isCancellation(error)||CancellationScope.current().consideredCancelled)throw error;}
        await unchecked(proposal,'The confirmed supersession could not be recorded.');
      };
      const invoke=async(onlySatisfied=false):Promise<GoalOutcomeReceipt|undefined>=>{
        if(pausedByUser)await condition(()=>!pausedByUser);
        activeStages++;
        try{
          if(!prepared){
            const identity=uuid4(),roles={developer:uuid4(),verifier:uuid4()};
            prepared=scope&&(scope.decision||scope.check.outcome==='already-done')
              ?await goalPreparation.prepareGoalOutcome(manifest,item,identity,roles,scope.decision?{...scope.check,applied:true}:scope.check)
              :await goalPreparation.prepareGoalOutcome(manifest,item,identity,roles);
          }
          if(scope&&(scope.decision||onlySatisfied)&&prepared[2]?.base!==scope.check.commit){
            await recordNeed(item.key,{...scope.check,outcome:'unchecked',covered:[],remaining:prepared[2]?.team?.acceptance??[],
              detail:'The target moved after the ticket check. The original implementation scope remains.'});
            scope=undefined;
          }
          if(onlySatisfied&&!prepared[2]?.targetSatisfaction)return;
          if(onlySatisfied&&scope)await recordNeed(item.key,{...scope.check,applied:true});
          if(scope?.decision&&prepared[2]){
            const {location,record}=scope.decision;
            if(reliableTicketChecks){
              let applied=false;
              if(await recordNeed(item.key,{...scope.check,applied:true},scope.acceptance))try{
                await ticketCheckActivities.recordTicketDecision(location,record);
                applied=true;
              }catch(error){
                if(isCancellation(error)||CancellationScope.current().consideredCancelled)throw error;
                await unchecked(scope,'The ruling could not be recorded.');
              }
              if(applied)prepared[2]={...prepared[2],preflightDecision:record};
              else prepared=await goalPreparation.prepareGoalOutcome(manifest,item,uuid4(),{developer:uuid4(),verifier:uuid4()});
            }else{
              await ticketCheckActivities.recordTicketDecision(location,record);
              await recordNeed(item.key,{...scope.check,applied:true});
              prepared[2]={...prepared[2],preflightDecision:record};
            }
          }
        }
        finally{activeStages--;}
        const args=prepared;
        if(args[2])args[2]={...args[2],concurrentDelivery:true};
        reviewOwnerTimeoutMs??=args[2]?.ownerResponseTimeoutMs;
        if(item===finalChange&&args[2])args[2]={...args[2],goalPublication:true,...(finalReviewEvidence?{finalReview:true}:{}),
          ...(finalReviewMode?{boundedFinalReview:finalReviewMode}:{})};
        if(pausedByUser)await condition(()=>!pausedByUser);
        const workflowId=`${workflowInfo().workflowId}/outcome/${item.key}`;
        outcomeExecutions.set(item.key,workflowId);
        if(integrateTickets&&(boundedIntegration||!attemptedIntegration)&&item!==finalChange&&args[2]?.ticket&&args[2].team&&args[2].deliver&&
          args[2].project&&!args[2].project.bootstrap&&!args[2].checks?.length&&plan.length>1){
          args[2].integrationTicket=item.key;
          if(boundedIntegration)args[2].integrationOfferV2=true;
          if(reconcileIntegration)args[2].reconcileIntegration=true;
          eligible.add(item.key);
        }
        let result:InvocationOutcome;
        activeStages++;
        try{
          const inheritedArgs:Parameters<typeof invocationProof>=[args[0],args[1],args[2],args[3],args[4],args[5],args[6],true];
          const childScope=item===finalChange?new CancellationScope():undefined;
          const start=()=>startChild(invocationProof,{workflowId,args:inheritedArgs,cancellationType:'WAIT_CANCELLATION_COMPLETED'});
          const child=childScope?childScope.run(start):start();
          children.set(workflowId,child);
          const completion=(await child).result();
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
              const blocked=dependencies.some(receipt=>receipt.status==='Blocked')||evidence.size!==plan.length-1;
              try{await (await child).signal(goalPrerequisites,blocked?{blocked:true}:{aggregate:{manifest,key:item.key,
                outcomes:plan.filter(other=>other!==item).map(other=>evidence.get(other.key)!)}});}
              catch(error){await completion;}
            }
          }
          result=await completion;
        }
        catch(error){
          if(CancellationScope.current().consideredCancelled||!(error instanceof ChildWorkflowFailure))throw error;
          const cause=error.cause instanceof Error&&error.cause.message?error.cause.message:error.message;
          return settle({key:item.key,workflowId,status:'Blocked',reason:`The outcome's workflow failed: ${cause}`.slice(0,2000)});
        } finally{
          activeStages--;children.delete(workflowId);held.delete(workflowId);
          if(integrateTickets)withdraw(item.key);
        }
        unconfirmedVerifierStop||=result.unconfirmedVerifierStop===true;
        if(item===finalChange)publicationAggregate=result.aggregate;
        const verified=result.state==='completed'&&result.exitCode===0&&result.verification?.pass===true;
        const joint=published.get(item.key);
        const landed=result.delivery;
        const jointDelivery=joint&&joint.candidate===result.verification?.candidate&&landed?.commit===joint.delivery.commit&&
          landed.base===joint.delivery.base&&landed.policyHash===joint.delivery.policyHash?joint:undefined;
        const delivered=verified&&!!result.verification?.candidate&&landed?.status==='delivered'&&
          (landed.commit===result.verification.candidate&&landed.base===result.verification.base||!!jointDelivery)&&!!landed.policyHash;
        const aggregateFailure=result.aggregate?.failureCode===TEMPORAL_ISSUE_SOURCE_UNAVAILABLE?result.aggregate:undefined;
        const receipt:GoalOutcomeReceipt={key:item.key,workflowId,evidenceDirectory:aggregateFailure?.directory??result.verification?.directory??result.directory,
          ...(delivered&&jointDelivery?{deliveredCommit:jointDelivery.delivery.commit,verifiedCandidate:jointDelivery.candidate}:{}),
          status:delivered?'Delivered':'Blocked',...(delivered&&result.narrowed?{narrowed:result.narrowed}:{}),...(result.unconfirmedVerifierStop?{unconfirmedVerifierStop:true}:{})};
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
        if(receipt.status!=='Blocked'&&result.verification?.candidate&&receipt.evidenceDirectory){
          if(result.targetSatisfaction)receipt.satisfaction={commit:result.verification.candidate,
            checks:[...new Set([...result.checks??[],...result.integrationChecks??[]].flatMap(check=>check.name?[check.name]:[]))]};
          evidence.set(item.key,{...receipt,candidate:result.verification.candidate,
              briefRevision:1+(result.amendment?.revision??0),amendments:result.amendment?.instructions,
              ...(result.ciChecks?.length?{ciChecks:result.ciChecks}:{})});
          if(receipt.satisfaction)try{await ticketCheckActivities.settleSatisfiedGoalTicket(manifest,receipt);}
          catch(error){if(CancellationScope.current().consideredCancelled)throw error;}
        }
        settle(receipt);
        const binding=args[2]?.ticket,state=args[2]?.temporalRoute?.state;
        if(binding&&state&&receipt.waiting?.resumeCondition===expiredOwnerResponse&&patched('settle-expired-owner-hold')){
          try{await ownerExpiry.settleExpiredOwnerHold(state,binding.intake,binding.key,receipt.waiting.reason);}
          catch(error){if(CancellationScope.current().consideredCancelled)throw error;}
        }
        return receipt;
      };
      // A final author waits for its siblings' receipts while holding capacity.
      // Keep it out of the queue until every unfinished sibling has a slot.
      if(item===finalChange){
        await condition(()=>dispatchFailure!==undefined||plan.every(other=>other===item||receipts.has(other.key)||admitted.has(other.key)));
        if(dispatchFailure)throw dispatchFailure.error;
      }
      if(fifoAdmission)readyForSlot.add(item.key);
      else{
        await condition(()=>!pausedByUser&&hasCapacity());
        activeOutcomes++;
      }
      let active=!fifoAdmission,requested=false,workerAdmission=false;
      const canAcquire=()=>!pausedByUser&&hasCapacity()&&!resumingOutcomes.size&&readyForSlot.values().next().value===item.key;
      const slot=`${workflowInfo().workflowId}/${workflowInfo().runId}/${item.key}`;
      try{
        if(!fifoAdmission)queuedForSlot.add(item.key);
        try{
          for(;;){
            if(pausedByUser){
              if(!fifoAdmission||requested){
                await goalPreparation.releaseGoalSlot(manifest,slot);
                if(workerAdmission)requested=false;
              }
              await condition(()=>!pausedByUser);
            }
            if(fifoAdmission){
              await condition(()=>pausedByUser||canAcquire());
              if(!canAcquire())continue;
              if(reliableTicketChecks&&item.trackerTicket&&!dispatchChecked){
                dispatchChecked=true;
                activeStages++;
                try{
                  const proposal=await checkGoalTicket(manifest,item.key,'dispatch',[...evidence.values()],true);
                  if(unsavedPlanning.has(item.key))await unchecked(proposal,'The planning observation could not be saved.');
                  else if(await recordNeed(item.key,proposal.check,proposal.acceptance)){
                    if(pausedByUser)await condition(()=>!pausedByUser);
                    const settled=proposal.check.outcome==='already-done'?await verifyTarget(proposal)
                      :proposal.check.replacement?await confirmSupersession(proposal):undefined;
                    if(settled)return settled;
                    if(proposal.decision)scope=proposal;
                  }
                }finally{activeStages--;}
                if(!canAcquire())continue;
              }else if(!reliableTicketChecks&&checkTickets&&item.trackerTicket&&!scope){
                activeStages++;
                try{
                  scope=await checkGoalTicket(manifest,item.key,'dispatch',[...evidence.values()]);
                  await recordNeed(item.key,scope.check);
                }finally{activeStages--;}
                if(scope.check.outcome==='already-done'){
                  const settled=await invoke(true);
                  if(settled)return settled;
                }
                if(!canAcquire())continue;
              }
              queuedForSlot.add(item.key);
            }
            requested=true;
            if(fifoAdmission&&patched('goal-admission-activity')){
              workerAdmission=true;
              const scope=admissionScope=new CancellationScope();
              let granted=false;
              try{granted=await scope.run(()=>waitForAdmission().acquireGoalSlot(manifest,slot,true));}
              catch(error){
                if(!isCancellation(error)||CancellationScope.current().consideredCancelled)throw error;
              }finally{admissionScope=undefined;}
              if(scope.consideredCancelled){
                await goalPreparation.releaseGoalSlot(manifest,slot);
                requested=false;
                continue;
              }
              // A worker from before the upgrade can still acknowledge a single refused probe.
              if(!granted){await condition(()=>pausedByUser,'5 seconds');continue;}
              await condition(()=>pausedByUser||canAcquire());
              if(pausedByUser)continue;
              activeOutcomes++;
              active=true;
              break;
            }
            if(fifoAdmission){activeOutcomes++;active=true;}
            if(await goalPreparation.acquireGoalSlot(manifest,slot))break;
            // Keep the queue position while retrying, and make the slot available to a resuming outcome.
            if(fifoAdmission){activeOutcomes--;active=false;}
            await sleep('1 second');
          }
        }finally{queuedForSlot.delete(item.key);readyForSlot.delete(item.key);}
        if(finalChange)admitted.add(item.key);
        return (await invoke())!;
      }finally{
        try{
          if(!fifoAdmission||requested)await CancellationScope.nonCancellable(()=>goalPreparation.releaseGoalSlot(manifest,slot));
        }finally{
          if(fifoAdmission){
            if(active)activeOutcomes--;
            heldOutcomes.delete(`${workflowInfo().workflowId}/outcome/${item.key}`);
          }
        }
        if(!fifoAdmission)activeOutcomes--;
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
  if(integrateTickets&&collecting){
    if(boundedIntegration)await condition(()=>!collecting,integrationCollectionMs+integrationRunMs+integrationSettlementMs);
    else await condition(()=>!collecting);
  }
  const failure=settled.find(result=>result.status==='rejected');
  if(failure?.status==='rejected')throw failure.reason;
  const outcomes=plan.map(item=>receipts.get(item.key)!);
  if(pausedByUser)await condition(()=>!pausedByUser);
  if(reliableTicketChecks&&outcomes.every(outcome=>outcome.status==='Superseded'))return outcomes;
  const blocked=outcomes.filter(outcome=>outcome.status==='Blocked').map(outcome=>
    `${outcome.key}: ${outcome.waiting?.reason??outcome.reason??(outcome.blockedBy?.length?'waits for blocked '+outcome.blockedBy.join(', '):'blocked without a recorded reason')}`);
  const blockedFinding=`Aggregate review needs every outcome delivered; blocked: ${blocked.join('; ')}`;
  const unavailable=(reason:string):GoalAggregate=>finalReviewEvidence?{status:'unavailable',reason}:{pass:false,finding:reason};
  if(finalChange&&(!boundedFinalReview||blocked.length||publicationAggregate&&(!requireFinalReview||'pass' in publicationAggregate)))
    return {outcomes,aggregate:publicationAggregate??(blocked.length?{pass:false,finding:blockedFinding}:
    unavailable('Final publication did not produce an aggregate verdict'))};
  if(terminalChange&&blocked.length)return {outcomes,aggregate:{pass:false,finding:blockedFinding}};
  if(outcomes.length>1&&outcomes.every(outcome=>outcome.status!=='Blocked')){
    if(!requireFinalReview&&evidence.size!==outcomes.length)return {outcomes,aggregate:boundedFinalReview
      ?{status:'blocked',reason:'Aggregate evidence is incomplete'}:unavailable('Aggregate evidence is incomplete')};
    if(finalReviewEvidence){
      const awaitEvidence:AwaitFinalReviewEvidence=async (waiting,deadline)=>{
        activeStages--;
        aggregateHold={id:`H${++holdSequence}`,kind:'recheck',reason:waiting.reason,resumeCondition:waiting.resumeCondition};
        try{
          const remaining=deadline-Date.now();
          return remaining>0&&await condition(()=>recheckRequested,remaining)?'recheck':'expired';
        }finally{aggregateHold=undefined;recheckRequested=false;activeStages++;}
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
      try{aggregate=await runFinalGoalReview(manifest,outcomes.flatMap(outcome=>evidence.get(outcome.key)??[]),executeVerifier,awaitEvidence,boundary,
        undefined,finalReviewMode,reviewOwnerTimeoutMs);}
      finally{activeStages--;}
      if(pausedByUser)await condition(()=>!pausedByUser);
      return {outcomes,aggregate};
    }
    try{
      activeStages++;
      let prepared;
      try{prepared=await prepareAggregateReview(manifest,outcomes.map(outcome=>evidence.get(outcome.key)!),uuid4());}
      finally{activeStages--;}
      if(pausedByUser)await condition(()=>!pausedByUser);
      const workflowId=workflowInfo().workflowId+'/aggregate-verifier';
      activeStages++;
      let result;
      try{
        const child=startChild(invocationProof,{workflowId,args:[prepared.invocation,[],undefined,undefined,false,undefined,false,true],
          cancellationType:'WAIT_CANCELLATION_COMPLETED'});
        children.set(workflowId,child);
        result=await (await child).result();
      }finally{activeStages--;children.delete(workflowId);held.delete(workflowId);}
      if(pausedByUser)await condition(()=>!pausedByUser);
      if(result.state!=='completed'||result.exitCode!==0||result.failure||result.failureCode){
        return {outcomes,aggregate:retainedAggregateLaunchFailure(result,prepared)??{pass:false,finding:'Aggregate verifier did not complete'}};
      }
      activeStages++;
      let aggregate;
      try{aggregate=await aggregateReviewActivities.readAggregateGoalReview(manifest,aggregateReviewBinding(prepared),result.directory);}
      finally{activeStages--;}
      if(pausedByUser)await condition(()=>!pausedByUser);
      return {outcomes,aggregate};
    }catch(error){
      if(CancellationScope.current().consideredCancelled)throw error;
      return {outcomes,aggregate:{pass:false,finding:'Aggregate review could not be reconciled'}};
    }
  }
  return outcomes;
}
