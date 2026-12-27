import {setTimeout as delay} from 'node:timers/promises';
import type {WorkflowClient} from '@temporalio/client';
import {samePath,stateLocation} from '../platform/path-identity.ts';
import {isKeptRequest,type FactoryStore,type Intake} from '../store.ts';
import {WatchQueue} from '../superagent/watch-queue.ts';
import {failedPlanningNotice,planningQuestionNotice} from '../superagent/watch-events.ts';
import {workerLogger} from '../runtime/worker-log.ts';
import {askedMessageIndex,ownerRound} from '../work/intake-workflow.ts';
import {acknowledgeIntakeTurn,reconcileIntakeTurn} from './intake-turn-client.ts';
import {hasCostHold} from '../runtime/invocation-cost.ts';
import {failUnissuedTurn,unissuedAfter} from '../work/unissued-planning-turns.ts';
import {deliveryStartAgain,deliveryState} from '../project/delivery-start.ts';
import {reconcileDeliveryStart} from '../work/temporal-assignment-status.ts';
import {PlanReturned,openGoalQueue,unresolvedGoalDependencies} from '../work/goal-dependencies.ts';
import {holdsAdmittingStartGrant,ownsProject} from '../superagent/superagent-start.ts';
import {readFactoryPause} from '../work/factory-pause.ts';

function recoveredNotice(draft:Intake) {
  if(draft.pending||draft.dashboardDismissedAt)return;
  if(!draft.ready&&draft.lastError&&draft.planningReadbackFailureRevision===draft.revision){
    // The acceptance question before the failed answer is open again: the same event as the dashboard's, which takes an answer (#1196).
    const index=draft.caseHold?askedMessageIndex(draft):-1;
    if(index>=0)return planningQuestionNotice(draft.id,draft.project,null,draft.messages[index]!.content.trim().slice(0,6000),index,undefined,ownerRound(draft),draft.messages.length-1-index);
    return failedPlanningNotice(draft.id,draft.project,draft.revision,ownerRound(draft));
  }
  const reply=draft.messages.at(-1);
  // The next revision is the applied readback, including when another observer applied it.
  if(draft.temporalTurn?.runId&&draft.revision===draft.temporalTurn.revision+1&&reply?.role==='assistant'&&
    reply.ownerPending!==false&&!(draft.ready&&draft.start)&&!draft.continuedDependantsOf&&
    !(draft.brief?.outcome?.trim()&&!draft.brief.acceptance?.length)){
    return planningQuestionNotice(draft.id,draft.project,null,reply.content.trim().slice(0,6000),draft.messages.length-1,undefined,ownerRound(draft));
  }
}

type Binding={address:string;taskQueue:string};

/** Recover planning results and stalled goal starts at startup and during worker observation. */
export async function recoverPlanningTurns(store:FactoryStore,client:WorkflowClient,binding:Binding,signal:AbortSignal,
  notifications?:{state:string;reported:Map<string,number>;unacknowledged?:Map<string,{revision:number;since:number}>;startTried?:Map<string,number>;keptTried?:Map<string,number>;heldTurns?:Map<string,string>},now=Date.now()){
  const report=notifications?workerLogger(notifications.state):undefined;
  if(notifications&&!readFactoryPause(notifications.state))await startKept(store,notifications,client,binding,signal,report,now);
  const drafts=store.intakes().filter(intake=>!intake.dashboardDismissedAt&&
    (!notifications||!intake.native&&!intake.temporalAdmission)&&
    (intake.pending?!!(intake.temporalTurn?.runId||intake.temporalTurn?.startIssued):
      notifications&&notifications.reported.get(intake.id)!==intake.revision&&!!recoveredNotice(intake)));
  const notices=await Promise.all(drafts.map(async draft=>{
    if(signal.aborted)return;
    const turn=draft.temporalTurn;
    if(turn&&(turn.taskQueue!==binding.taskQueue||turn.namespace!==client.options.namespace||
      turn.address&&turn.address!==binding.address))return;
    // The command that asked for this turn ends at a budget hold, so nobody but the worker starts what the turn settles.
    if(draft.pending&&turn&&notifications?.heldTurns&&hasCostHold(store,draft.id,turn.workflowId))notifications.heldTurns.set(draft.id,turn.workflowId);
    if(draft.pending&&turn)try{
      const route=store.temporalRouteForIntake(draft.id);
      if(!route||!samePath(route.state,store.filename))return;
      // The command that issued the start stopped before it recorded the run (#1014). A start Temporal does not know after 5 minutes never arrived.
      if(!turn.runId&&!await client.withDeadline(Date.now()+5000,()=>acknowledgeIntakeTurn(client,store,draft,binding.address))){
        const waiting=notifications?.unacknowledged,entry=waiting?.get(draft.id);
        if(entry?.revision!==draft.revision)waiting?.set(draft.id,{revision:draft.revision,since:now});
        else if(now-entry.since>=unissuedAfter){
          waiting!.delete(draft.id);
          failUnissuedTurn(store,draft);
        }
        return;
      }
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
  // The command that settled this plan ended before it admitted the start: a chat stops a command after a minute or two (#1128).
  const leftBehind=(intake:Intake)=>{
    const state=deliveryState(intake,projects.get(intake.project),now);
    return state.kind==='queued'&&!state.stalled&&!intake.startWait&&!intake.temporalAdmission?.cancelStartRequested&&
      (now-(intake.deliveryStartAt??now)>=unissuedAfter||intake.temporalTurn?.startProblem!==undefined||
        !!intake.temporalTurn&&notifications?.heldTurns?.get(intake.id)===intake.temporalTurn.workflowId);
  };
  await Promise.all(store.intakes().filter(intake=>{
    // A start kept during a pause is `startKept`'s.
    if(intake.waitsForResume&&!intake.temporalAdmission)return false;
    const state=deliveryState(intake,projects.get(intake.project),now);
    return leftBehind(intake)&&now-(notifications?.startTried?.get(intake.id)??0)>=unissuedAfter||state.kind==='never-started'||state.kind==='queued'&&state.stalled||intake.temporalAdmission?.cancelStartRequested;
  }).map(async intake=>{
    if(signal.aborted)return;
    const retained=intake.temporalAdmission??intake.temporalTurn;
    if(retained&&(retained.taskQueue!==binding.taskQueue||retained.namespace!==client.options.namespace||
      retained.address&&retained.address!==binding.address))return;
    try{
      if(leftBehind(intake)){
        await startAgain(store,intake,binding,signal,notifications?.startTried,now);
        return;
      }
      // A start that has no record of an issued workflow is issued again from the settled plan before it ends (public #64).
      const again=!intake.temporalAdmission?.cancelStartRequested&&!intake.deliveryStartReissued&&deliveryState(intake,projects.get(intake.project)).kind==='queued';
      if(again){
        if(returnLostStart(store,intake))return;
        const failure=await reissueStart(store,intake,binding,signal);
        if(failure===true)return;
        const current=store.intake(intake.id);
        if(!current.temporalAdmission?.runId&&!current.deliveryStartFailure)
          store.updateIntake(current.id,current.revision,{deliveryStartReissued:errorText(failure.error)});
      }
      const current=store.intake(intake.id);
      await reconcileDeliveryStart(store,current,binding.address,client,signal,
        current.deliveryStartReissued?deliveryStartAgain(intake.id,current.deliveryStartReissued):undefined);
    }catch(error){
      if(signal.aborted)return;
      if(report)report('observation-error',{detail:String(error)});
      else console.warn('Could not recover a delivery start',error);
    }
  }));
  if(notifications&&!signal.aborted)await startGoalWaiters(store,notifications.state,{...binding,namespace:client.options.namespace},signal,report);
}

/** Starts a settled plan that no command comes back for. */
async function startAgain(store:FactoryStore,intake:Intake,binding:Binding,signal:AbortSignal,startTried:Map<string,number>|undefined,now:number){
  if(returnLostStart(store,intake))return;
  startTried?.set(intake.id,now);
  const failure=await reissueStart(store,intake,binding,signal);
  if(failure===true)return;
  // The start keeps its age and its last chance, so one that keeps failing still stalls and ends (public #64).
  const current=store.intake(intake.id);
  // An admission names the revision it was recorded at, so that one stays as it is.
  if(current.start&&!current.temporalAdmission&&!current.deliveryStartFailure)
    store.updateIntake(current.id,current.revision,{deliveryStartAt:intake.deliveryStartAt,deliveryStartReissued:intake.deliveryStartReissued});
  store.noteStartProblem(intake.id,errorText(failure.error));
  throw failure.error;
}

/**
 * Requests accepted during an installation-wide pause go on by themselves once `crucible resume` removed the record. The first
 * attempt is stamped, in the same write that drops the mark, so the normal waiting limits count from the resume. A start is then
 * an ordinary approved start. A planning turn has no other retry, so it is tried here until it is issued or this worker has tried
 * it for five minutes. The time that no worker ran does not count.
 */
async function startKept(store:FactoryStore,notifications:{state:string;startTried?:Map<string,number>;keptTried?:Map<string,number>;heldTurns?:Map<string,string>},
  client:WorkflowClient,binding:Binding,signal:AbortSignal,report:((event:string,detail:Record<string,string>)=>unknown)|undefined,now:number){
  for(let intake of store.intakes()){
    if(signal.aborted)return;
    if(!intake.waitsForResume&&!(intake.pending&&isKeptRequest(intake))||intake.dashboardDismissedAt||intake.temporalAdmission)continue;
    const route=store.temporalRouteForIntake(intake.id);
    if(!route||!samePath(route.state,store.filename))continue;
    try{
      const first=!!intake.waitsForResume;
      if(first)intake=store.updateIntake(intake.id,intake.revision,
        {waitsForResume:undefined,resumedAt:now,...(intake.pending?{}:{deliveryStartAt:now})});
      if(intake.pending){
        if(intake.temporalTurn?.startIssued||intake.temporalTurn?.runId)continue;
        const {issueKeptTurn}=await import(new URL('./console-turn.mjs',import.meta.url).href) as {issueKeptTurn:(store:FactoryStore,state:string,
          id:string,client:WorkflowClient,taskQueue:string)=>Promise<Intake>};
        const turn=(await issueKeptTurn(store,notifications.state,intake.id,client,binding.taskQueue)).temporalTurn;
        if(turn)notifications.heldTurns?.set(intake.id,turn.workflowId);
        notifications.keptTried?.delete(intake.id);
      }else if(first&&intake.ready&&intake.start&&!intake.startWait&&!intake.deliveryStartFailure){
        await startAgain(store,intake,binding,signal,notifications.startTried,now);
      }
    }catch(error){
      if(signal.aborted)return;
      if(report)report('observation-error',{detail:String(error)});
      else console.warn('Could not start a request kept during a pause',error);
      const current=store.intake(intake.id);
      // An update is not the turn failing.
      if(!current.pending||!isKeptRequest(current)||/Crucible activation is in progress/.test(errorText(error)))continue;
      const since=notifications.keptTried?.get(intake.id)??now;
      notifications.keptTried?.set(intake.id,since);
      if(now-since>=unissuedAfter){failUnissuedTurn(store,current,errorText(error));notifications.keptTried?.delete(intake.id);}
    }
  }
}

const errorText=(error:unknown)=>(error instanceof Error?error.message:String(error)).replace(/\s+/g,' ').trim().slice(0,400);

/** Issue the start of a settled plan again. True when it is admitted or waits for a goal; else the error that stopped it. */
async function reissueStart(store:FactoryStore,intake:Intake,binding:Binding,signal:AbortSignal):Promise<true|{error:unknown}>{
  if(signal.aborted)return true;
  try{
    const {delegateTemporalIntake}=await import(new URL('./delegate-intake.mjs',import.meta.url).href) as {delegateTemporalIntake:(store:FactoryStore,state:string,
      id:string,revision:number,ensureWorker:()=>Promise<unknown>)=>Promise<unknown>};
    await delegateTemporalIntake(store,stateLocation(store.filename),intake.id,intake.revision,async()=>binding);
    return true;
  }catch(error){return error instanceof PlanReturned||signal.aborted?true:{error};}
}

/**
 * A start that waits for a goal it depends on is tried again once that goal is delivered. A goal that ended without
 * delivering, or never starts, returns the request to its owner as a hold (public #58). Nothing needs a person.
 */
export async function startGoalWaiters(store:FactoryStore,state:string,binding:Binding&{namespace:string},signal:AbortSignal,
  report?:(event:string,detail:Record<string,string>)=>unknown){
  // One watcher queue serves the whole pass, however many plans wait (not one per waiting plan).
  const shared={queue:undefined as WatchQueue|undefined},waiting=store.intakes().filter(intake=>
    intake.startWait&&intake.start&&intake.ready&&(!intake.temporalAdmission||intake.temporalAdmission.startIssued===false&&!intake.temporalAdmission.runId)&&
    !intake.dashboardDismissedAt&&!intake.pending);
  if(!waiting.length)return;
  shared.queue=openGoalQueue(state);
  try{
    for(const intake of waiting){
      if(signal.aborted)return;
      const route=store.temporalRouteForIntake(intake.id);
      if(!route||!samePath(route.state,store.filename))continue;
      const unresolved=unresolvedGoalDependencies(store,state,intake,shared);
      if(unresolved.length&&unresolved.every(item=>item.kind==='wait'))continue;
      try{
        if(returnToOwner(store,intake,lostStartGrant(store,shared.queue,intake)))continue;
        const {delegateTemporalIntake}=await import(new URL('./delegate-intake.mjs',import.meta.url).href) as {delegateTemporalIntake:(store:FactoryStore,state:string,
          id:string,revision:number,ensureWorker:()=>Promise<unknown>,client:undefined,yolo:undefined,dispatchAsIs:boolean,ownerStart:boolean)=>Promise<unknown>};
        await delegateTemporalIntake(store,state,intake.id,intake.revision,async()=>binding,undefined,undefined,false,!!intake.startWait!.ownerStart);
      }catch(error){
        if(error instanceof PlanReturned||signal.aborted)continue;
        startRetryTime(store,intake.id,error);
        if(report)report('observation-error',{detail:String(error)});
        else console.warn('Could not start a request that waited for a goal',error);
      }
    }
  }finally{shared.queue?.close();}
}

function returnToOwner(store:FactoryStore,intake:Intake,question:string|undefined):boolean{
  if(question)store.returnStart(intake,question);
  return !!question;
}

/** A start that a superagent admitted goes back to the owner once its grant no longer holds. */
function returnLostStart(store:FactoryStore,intake:Intake):boolean{
  if(!intake.superagent&&!intake.continuationOf)return false;
  const queue=openGoalQueue(stateLocation(store.filename));
  try{return returnToOwner(store,intake,lostStartGrant(store,queue,intake));}finally{queue?.close();}
}

/** An update refusing the start is not the start failing: its window does not age the start, so it ends only on another cause (public #64). */
export function startRetryTime(store:FactoryStore,id:string,error:unknown){
  if(!/Crucible activation is in progress/.test(errorText(error)))return;
  const current=store.intake(id);
  if(current.startWait?.landed&&!current.temporalAdmission?.runId&&!current.deliveryStartFailure)store.updateIntake(id,current.revision,{deliveryStartAt:Date.now()});
}

/**
 * The question that returns a superagent-admitted plan to its owner when the start grant that admitted it no longer holds
 * (changed, revoked or replaced) by the time the goal it waited for is delivered. Undefined when the start may go ahead:
 * an owner start, a plan no superagent admitted, or a grant that still holds.
 */
function lostStartGrant(store:FactoryStore,queue:WatchQueue|undefined,intake:Intake):string|undefined {
  if(intake.startWait?.ownerStart||intake.ownerStart)return undefined;
  let root=intake;
  for(const seen=new Set([root.id]);root.continuationOf&&!seen.has(root.continuationOf);seen.add(root.id))root=store.intake(root.continuationOf);
  const admitted=root.superagent;
  if(!admitted)return undefined;
  const why=(reason:string)=>`Plan settled, but it cannot start by itself: ${reason} Start it as the owner, or approve the start grant again and send the request again.`;
  if(!queue)return why(`the superagent ${admitted.name} that admitted it cannot be checked.`);
  try{
    const superagents=queue.superagents,current=superagents.credential(admitted.name);
    if(ownsProject(superagents,admitted.name,intake.project))return undefined;
    const actor={name:admitted.name,credential:current.credential};
    if(holdsAdmittingStartGrant(store,superagents.get(admitted.name).startGrants,actor,intake))return undefined;
  }catch{/* the identity is gone */}
  return why(`the start grant of superagent ${admitted.name} that admitted it no longer holds (revoked, changed, or the identity was replaced) by the time it could start.`);
}

/** Reconcile acknowledged dashboard turns even when dashboard supervision is disabled. */
export async function watchPlanningTurns(store:FactoryStore,state:string,client:WorkflowClient,
  binding:Binding,signal:AbortSignal):Promise<void> {
  const log=workerLogger(state),notifications={state,reported:new Map<string,number>(),unacknowledged:new Map<string,{revision:number;since:number}>(),keptTried:new Map<string,number>(),startTried:new Map<string,number>(),heldTurns:new Map<string,string>()};
  while(!signal.aborted){
    try{await recoverPlanningTurns(store,client,binding,signal,notifications);}
    catch(error){if(!signal.aborted)log('observation-error',{detail:String(error)});}
    await delay(3000,undefined,{signal}).catch(error=>{if(!signal.aborted)throw error;});
  }
}
