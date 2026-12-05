import {CancellationScope,condition,defineSignal,getExternalWorkflowHandle,setHandler,uuid4,workflowInfo} from '@temporalio/workflow';
import type {TicketRun} from './invocation-workflow.ts';
import {integrationCollectionMs,integrationMessageMs,integrationRunMs,integrationSettlementMs,offerTicketIntegration,
  ticketIntegrationAdmission,ticketIntegrationUpdate,withdrawTicketIntegration,type TicketIntegrationMember,type TicketIntegrationStep} from './ticket-integration.ts';

export const acknowledgeGoalPause=defineSignal<[{workflowId:string;revision:number}]>('acknowledgeGoalPause');

// Pause and resume the ticket.
export function pauseStopBoundary(run:TicketRun){
  return run.recoveredVerifierPauseFence
  ?condition(()=>!run.recoveredVerifierPauseFence)
  :run.recoveredVerifierPauseStop;
}

export async function acknowledgeInherited(run:TicketRun){
  const parent=workflowInfo().parent;
  if(!parent||!run.inherited.paused||run.acknowledgedRevision===run.inherited.revision)return;
  const stopping=pauseStopBoundary(run),revision=run.inherited.revision;
  if(stopping){
    await stopping;
    if(!run.inherited.paused||run.inherited.revision!==revision||run.acknowledgedRevision===revision)return;
  }
  run.acknowledgedRevision=run.inherited.revision;
  await getExternalWorkflowHandle(parent.workflowId,parent.runId).signal(acknowledgeGoalPause,
    {workflowId:workflowInfo().workflowId,revision:run.acknowledgedRevision});
}

export async function waitForInheritedResume(run:TicketRun){
  const stopping=pauseStopBoundary(run);
  if(stopping)await stopping;
  run.inheritedAtBoundary=true;
  try{
    while(run.inherited.paused){
      const revision=run.inherited.revision;
      await acknowledgeInherited(run);
      await condition(()=>!run.inherited.paused||run.inherited.revision!==revision);
    }
  }finally{run.inheritedAtBoundary=false;}
}

export async function acknowledgeNested(run:TicketRun){
  if(!run.unconfirmedNestedStop&&run.inherited.paused&&run.nestedChildren.size>0&&run.nestedHeld.size===run.nestedChildren.size)await acknowledgeInherited(run);
}

export function pause(run:TicketRun,atBoundary=false){
  run.resumeRequested=false;
  run.explicitPause=true;
  if(run.review?.integrationOfferV2&&run.integrationPending)run.integrationPaused=true;
  if(run.control.phase==='Running'){
    run.control.phase='Pausing';
    run.pauseAfterOperation=atBoundary||run.transportRecovery?.active===true||run.integrationPaused;
    run.transportRecovery?.replacement?.cancel();
    if(!run.pauseAfterOperation)run.execution.cancel();
  }
}

export function resume(run:TicketRun){
  if(run.control.phase!=='Running'){run.explicitPause=false;run.resumeRequested=true;}
}

export async function waitAtPauseBoundary(run:TicketRun){
  const stopping=pauseStopBoundary(run);
  if(stopping)await stopping;
  if(run.pauseAfterOperation)run.control.phase='Paused';
  if(run.goalManaged)await waitForInheritedResume(run);
  if(!run.pauseAfterOperation)return;
  await condition(()=>run.resumeRequested);
  if(run.goalManaged)await waitForInheritedResume(run);
  run.pauseAfterOperation=false;
  if(run.amendments.instructions.length>run.amendments.applied||run.revokes.length){
    run.control.phase='Pausing';
    run.execution.cancel();
    return await run.execution.cancelRequested;
  }
  run.resumeRequested=false;
  run.control.phase='Running';
}

export async function waitForGoalPublication(run:TicketRun){
  while(run.currentReview?.goalPublication&&!run.currentReview.goalPrerequisites){
    await waitAtPauseBoundary(run);
    run.inheritedAtBoundary=true;
    try{await condition(()=>!!run.currentReview?.goalPrerequisites||run.inherited.paused||run.pauseAfterOperation);}
    finally{run.inheritedAtBoundary=false;}
  }
  await waitAtPauseBoundary(run);
}

// Integrate and finish.
async function offerLegacyIntegration(run:TicketRun,integrationKey:string,member:Omit<TicketIntegrationMember,'key'|'workflowId'>){
  if(run.offeredIntegration||run.amendments.applied)return;
  run.offeredIntegration=true;
  const parent=getExternalWorkflowHandle(run.goalParent!.workflowId,run.goalParent!.runId);
  const key=integrationKey,workflowId=workflowInfo().workflowId;
  run.integrationPending=true;
  try{
    await parent.signal(offerTicketIntegration,{...member,key,workflowId});
    while(!run.integrationUpdate?.finished){
      if(run.inherited.paused)await waitForInheritedResume(run);
      run.inheritedAtBoundary=true;
      try{await condition(()=>!!run.integrationUpdate?.finished||run.inherited.paused);}
      finally{run.inheritedAtBoundary=false;}
    }
    return run.integrationUpdate.delivery;
  }finally{
    run.integrationPending=false;
    if(!run.integrationUpdate?.finished)await CancellationScope.nonCancellable(()=>
      parent.signal(withdrawTicketIntegration,{key,workflowId}).catch(()=>{}));
  }
}

async function offerBoundedIntegration(run:TicketRun,integrationKey:string,member:Omit<TicketIntegrationMember,'key'|'workflowId'>){
  if(run.offeredIntegration||run.amendments.applied)return;
  const parent=getExternalWorkflowHandle(run.goalParent!.workflowId,run.goalParent!.runId);
  const key=integrationKey,{workflowId,runId}=workflowInfo();
  const finished=()=>run.integrationUpdate?.finished===true;
  const response=()=>run.integrationUpdate;
  for(;;){
    const offerId=uuid4(),started=Date.now();
    const deadline=started+integrationCollectionMs+integrationRunMs+integrationSettlementMs+2*integrationMessageMs;
    run.integrationUpdate=undefined;
    run.integrationPending=true;
    run.integrationPaused=run.explicitPause||run.inherited.paused||run.pauseAfterOperation;
    run.activeIntegrationOffer=offerId;
    const collecting:TicketIntegrationStep={keys:[key],files:[],state:'collecting',directory:member.evidenceDirectory,
      startedAt:new Date(started).toISOString(),deadlineAt:new Date(deadline).toISOString()};
    run.ticketIntegration=collecting;
    let reason='The joint integration reply timed out.';
    try{
      await CancellationScope.withTimeout(integrationMessageMs,()=>parent.signal(offerTicketIntegration,{...member,key,workflowId,runId,offerId}));
      const remaining=deadline-Date.now();
      if(remaining>0)await condition(()=>finished()||run.integrationPaused,remaining);
    }catch(error){
      if(CancellationScope.current().consideredCancelled)throw error;
      reason='The goal could not acknowledge the joint integration offer.';
    }finally{
      run.activeIntegrationOffer=undefined;
      try{
        if(!finished()){
          const cancelled=CancellationScope.current().consideredCancelled;
          reason=cancelled?'Ticket cancelled before joint publication.':run.integrationPaused?'Ticket paused before joint publication.':reason;
          run.withdrawingOffer=offerId;
          do{
            const until=Date.now()+integrationSettlementMs;
            run.ticketIntegration={...(run.ticketIntegration??collecting),state:'withdrawing',reason,deadlineAt:new Date(until).toISOString()};
            await CancellationScope.nonCancellable(()=>CancellationScope.withTimeout(integrationMessageMs,()=>(
              parent.signal(withdrawTicketIntegration,{key,workflowId,offerId,reason,...(run.review?.reconcileIntegration?{candidate:member.candidate}:{})}))).catch(()=>{}));
            const remaining=until-Date.now();
            if(!cancelled&&remaining>0)await condition(finished,remaining);
          }while(run.review?.reconcileIntegration&&!cancelled&&!finished());
          if(!response()?.step)run.ticketIntegration={...(run.ticketIntegration??collecting),state:'fallback',reason,finishedAt:new Date().toISOString()};
        }else if(!response()?.step)run.ticketIntegration=undefined;
      }finally{
        run.withdrawingOffer=undefined;
        run.integrationPending=false;
      }
    }
    const delivery=response()?.delivery;
    if(delivery||!run.integrationPaused){run.offeredIntegration=true;return delivery;}
    await waitAtPauseBoundary(run);
    if(run.amendments.applied)return;
  }
}

export function prepareIntegration(run:TicketRun,integrationKey:string|undefined){
  run.offeredIntegration=false;
  run.integrationUpdate=undefined;
  run.withdrawingOffer=undefined;
  if(integrationKey)setHandler(ticketIntegrationUpdate,update=>{
    if(!run.integrationPending)return;
    if(run.review?.integrationOfferV2){
      if(!update.offerId||(update.offerId!==run.activeIntegrationOffer&&update.offerId!==run.withdrawingOffer))return;
      if(run.withdrawingOffer&&!update.finished)return;
      if(update.step)run.ticketIntegration=run.withdrawingOffer&&update.step.state==='fallback'?
        {...update.step,keys:[integrationKey],reason:run.ticketIntegration?.reason??update.step.reason}:update.step;
    }else run.ticketIntegration=update.step;
    run.integrationUpdate=update;
  });
  if(integrationKey&&run.review?.integrationOfferV2)setHandler(ticketIntegrationAdmission,()=>
    run.integrationPaused||run.explicitPause||run.inherited.paused||run.control.phase!=='Running'||run.execution.consideredCancelled?null:run.activeIntegrationOffer??null);
  return integrationKey&&run.goalParent?(run.review?.integrationOfferV2?offerBoundedIntegration:offerLegacyIntegration).bind(undefined,run,integrationKey):undefined;
}
