import {CancellationScope,ChildWorkflowFailure,condition,defineQuery,defineUpdate,getExternalWorkflowHandle,isCancellation,patched,proxyActivities,setHandler,
  sleep,startChild,uuid4,workflowInfo,type ChildWorkflowHandle} from '@temporalio/workflow';
import {CRUCIBLE_GUARD_DENIED,TEMPORAL_ISSUE_SOURCE_UNAVAILABLE} from '../temporal-evidence-signatures.ts';
import type {GoalRoleInvocationIds} from '../native-model.ts';
import type {GoalOutcomeReceipt} from '../assignment-result.ts';
import {specificFinding} from './outcome-reason.ts';
import {expiredOwnerResponse,type RecheckRequest,type RecheckResult} from '../owner-hold.ts';
import type {FinalReviewHold,FinalReviewResult,GoalAggregate} from '../final-review.ts';
import type {AggregateOutcomeEvidence} from './goal-preparation.ts';
import {admissionActivityOptions} from './admission-activity-options.ts';
import {acknowledgeGoalPause,aggregateReviewActivities,aggregateReviewBinding,goalPrerequisites,holdResumeGranted,inheritGoalPause,outcomeHold,
  invocationProof,prepareAggregateReview,retainedAggregateLaunchFailure,runFinalGoalReview,setAssignmentPaused,
  type AwaitFinalReviewEvidence,type GoalManifest,type GoalOutcome,type InvocationOutcome,type PauseAcknowledgement} from './invocation-workflow.ts';

const goalPreparation=proxyActivities<{
  readGoalPlan(manifest:GoalManifest):Promise<GoalOutcome[]>;
  readGoalConcurrency(manifest:GoalManifest):Promise<number|undefined>;
  acquireGoalSlot(manifest:GoalManifest,owner:string):Promise<boolean>;
  releaseGoalSlot(manifest:GoalManifest,owner:string):Promise<void>;
  goalSlotYielded():Promise<void>;
  prepareGoalOutcome(manifest:GoalManifest,outcome:GoalOutcome,identity:string,roleIds?:GoalRoleInvocationIds):Promise<Parameters<typeof invocationProof>>;
}>({startToCloseTimeout:'5 minutes',cancellationType:'WAIT_CANCELLATION_COMPLETED'});
const ownerExpiry=proxyActivities<{
  settleExpiredOwnerHold(state:string,intake:string,key:string,reason:string):Promise<void>;
}>({startToCloseTimeout:'30 seconds',scheduleToCloseTimeout:'30 seconds'});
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
  const finalReviewMode=requireFinalReview?'required':boundedFinalReview||undefined;
  let pausedByUser=false,controlRevision=0,activeStages=0,unconfirmedVerifierStop=false;
  let aggregateHold:FinalReviewHold|undefined,holdSequence=0,recheckRequested=false;
  let admissionScope:CancellationScope|undefined;
  const children=new Map<string,Promise<ChildWorkflowHandle<typeof invocationProof>>>();
  const held=new Set<string>();
  const outcomeExecutions=new Map<string,string>();
  const receipts=new Map<string,GoalOutcomeReceipt>();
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
    if(pausedByUser)admissionScope?.cancel();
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
    receipts.set(receipt.key,receipt);
    return receipt;
  };
  const plan=await goalPreparation.readGoalPlan(manifest);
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
      const invoke=async():Promise<GoalOutcomeReceipt>=>{
        if(pausedByUser)await condition(()=>!pausedByUser);
        let args:Parameters<typeof invocationProof>;
        activeStages++;
        try{
          const identity=uuid4();
          args=await goalPreparation.prepareGoalOutcome(manifest,item,identity,{developer:uuid4(),verifier:uuid4()});
        }
        finally{activeStages--;}
        if(args[2])args[2]={...args[2],concurrentDelivery:true};
        reviewOwnerTimeoutMs??=args[2]?.ownerResponseTimeoutMs;
        if(item===finalChange&&args[2])args[2]={...args[2],goalPublication:true,...(finalReviewEvidence?{finalReview:true}:{}),
          ...(finalReviewMode?{boundedFinalReview:finalReviewMode}:{})};
        if(pausedByUser)await condition(()=>!pausedByUser);
        const workflowId=`${workflowInfo().workflowId}/outcome/${item.key}`;
        outcomeExecutions.set(item.key,workflowId);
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
        } finally{activeStages--;children.delete(workflowId);held.delete(workflowId);}
        unconfirmedVerifierStop||=result.unconfirmedVerifierStop===true;
        if(item===finalChange)publicationAggregate=result.aggregate;
        const verified=result.state==='completed'&&result.exitCode===0&&result.verification?.pass===true;
        const delivered=verified&&!!result.verification?.candidate&&result.delivery?.status==='delivered'&&
          result.delivery.commit===result.verification.candidate&&result.delivery.base===result.verification.base&&!!result.delivery.policyHash;
        const aggregateFailure=result.aggregate?.failureCode===TEMPORAL_ISSUE_SOURCE_UNAVAILABLE?result.aggregate:undefined;
        const receipt:GoalOutcomeReceipt={key:item.key,workflowId,evidenceDirectory:aggregateFailure?.directory??result.verification?.directory??result.directory,
          status:delivered?'Delivered':'Blocked',...(result.unconfirmedVerifierStop?{unconfirmedVerifierStop:true}:{})};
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
          evidence.set(item.key,{...receipt,candidate:result.verification.candidate,
            briefRevision:1+(result.amendment?.revision??0),amendments:result.amendment?.instructions});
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
        return await invoke();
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
  const failure=settled.find(result=>result.status==='rejected');
  if(failure?.status==='rejected')throw failure.reason;
  const outcomes=plan.map(item=>receipts.get(item.key)!);
  if(pausedByUser)await condition(()=>!pausedByUser);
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
