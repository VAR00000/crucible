import {setTimeout as delay} from 'node:timers/promises';
import type {WorkflowClient} from '@temporalio/client';
import {samePath} from '../path-identity.ts';
import type {FactoryStore,Intake} from '../store.ts';
import {WatchQueue} from '../watch-queue.ts';
import {failedPlanningNotice,planningQuestionNotice} from '../watch-events.ts';
import {workerLogger} from '../worker-log.ts';
import {reconcileIntakeTurn} from './intake-turn-client.ts';
import {deliveryState} from '../delivery-start.ts';
import {reconcileDeliveryStart} from '../temporal-assignment-status.ts';

function recoveredNotice(draft:Intake) {
  if(draft.pending||draft.dashboardDismissedAt)return;
  if(!draft.ready&&draft.lastError&&draft.planningReadbackFailureRevision===draft.revision)
    return failedPlanningNotice(draft.id,draft.project,draft.revision);
  const reply=draft.messages.at(-1);
  // The next revision is the applied readback, including when another observer applied it.
  if(draft.temporalTurn?.runId&&draft.revision===draft.temporalTurn.revision+1&&reply?.role==='assistant'&&
    reply.ownerPending!==false&&!(draft.ready&&draft.start)&&!draft.continuedDependantsOf&&
    !(draft.brief?.outcome?.trim()&&!draft.brief.acceptance?.length)){
    return planningQuestionNotice(draft.id,draft.project,null,reply.content.trim().slice(0,6000),draft.messages.length-1);
  }
}

type Binding={address:string;taskQueue:string};

/** Recover planning results and stalled goal starts at startup and during worker observation. */
export async function recoverPlanningTurns(store:FactoryStore,client:WorkflowClient,binding:Binding,signal:AbortSignal,
  notifications?:{state:string;reported:Map<string,number>}){
  const report=notifications?workerLogger(notifications.state):undefined;
  const drafts=store.intakes().filter(intake=>!intake.dashboardDismissedAt&&
    (!notifications||!intake.native&&!intake.temporalAdmission)&&
    (intake.pending?!!intake.temporalTurn?.runId:
      notifications&&notifications.reported.get(intake.id)!==intake.revision&&!!recoveredNotice(intake)));
  const notices=await Promise.all(drafts.map(async draft=>{
    if(signal.aborted)return;
    const turn=draft.temporalTurn;
    if(turn&&(turn.taskQueue!==binding.taskQueue||turn.namespace!==client.options.namespace||
      turn.address&&turn.address!==binding.address))return;
    if(draft.pending&&turn?.runId)try{
      const route=store.temporalRouteForIntake(draft.id);
      if(!route||!samePath(route.state,store.filename))return;
      draft=await client.withDeadline(Date.now()+5000,()=>reconcileIntakeTurn(client,store,draft.id));
    }catch(error){
      if(!signal.aborted){
        if(report)report('observation-error',{detail:String(error)});
        else console.warn('Could not recover a recorded planning result',error);
      }
      return;
    }
    if(notifications){
      const candidate=recoveredNotice(draft);
      if(candidate)return {draft,candidate};
    }
  }));
  if(notifications&&!signal.aborted){
      const recovered=notices.filter(notice=>notice!==undefined);
      if(recovered.length){
        const queue=new WatchQueue(notifications.state);
        try {
          queue.observe({time:new Date().toISOString(),complete:false,active:[],uncertain:[],
            candidates:recovered.map(({candidate})=>candidate)});
          for(const {draft} of recovered)notifications.reported.set(draft.id,draft.revision);
        }finally{queue.close();}
      }
  }
  const projects=new Map(store.projects().map(project=>[project.id,project]));
  await Promise.all(store.intakes().filter(intake=>{
    const state=deliveryState(intake,projects.get(intake.project));
    return state.kind==='never-started'||state.kind==='queued'&&state.stalled||intake.temporalAdmission?.cancelStartRequested;
  }).map(async intake=>{
    if(signal.aborted)return;
    const retained=intake.temporalAdmission??intake.temporalTurn;
    if(retained&&(retained.taskQueue!==binding.taskQueue||retained.namespace!==client.options.namespace||
      retained.address&&retained.address!==binding.address))return;
    try{await reconcileDeliveryStart(store,intake,binding.address,client,signal);}
    catch(error){
      if(signal.aborted)return;
      if(report)report('observation-error',{detail:String(error)});
      else console.warn('Could not recover a delivery start',error);
    }
  }));
}

/** Reconcile acknowledged dashboard turns even when dashboard supervision is disabled. */
export async function watchPlanningTurns(store:FactoryStore,state:string,client:WorkflowClient,
  binding:Binding,signal:AbortSignal):Promise<void> {
  const log=workerLogger(state),notifications={state,reported:new Map<string,number>()};
  while(!signal.aborted){
    try{await recoverPlanningTurns(store,client,binding,signal,notifications);}
    catch(error){if(!signal.aborted)log('observation-error',{detail:String(error)});}
    await delay(3000,undefined,{signal}).catch(error=>{if(!signal.aborted)throw error;});
  }
}
