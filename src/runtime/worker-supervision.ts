import {uptime} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {nativeChildEnvironment} from '../platform/native-launch-environment.ts';
import {FactoryStore,type RunnerOwner} from '../store.ts';
import {assertIntakeTarget} from '../work/temporal-delegation.ts';
import {activationInProgress,assertWorkerState,lockWorkerStartup,ownsWorker,workerInstallation} from '../worker-ownership.ts';
import {isCleanWorkerStop,lastWorkerExit,recordMissingWorkerExit,workerEvents,workerLine,workerLogger} from './worker-log.ts';
import {quotedArgument} from '../platform/shell-quote.ts';

const restartWindow = 5 * 60_000;
const restartLimit = 3;
const restartBackoff = 5_000;
export const noWorker = 'No worker is running for this state';
export const workerStartCommand = (state:string,id='<id>') => `crucible run --intake ${id} --state ${quotedArgument(state)}`;
const restarting = 'Automatically restarting the Crucible worker.';
const logUnavailable = 'Crucible worker restart is waiting because worker.log could not record the attempt.';
const unknownOwner = 'Crucible worker ownership could not be verified.';

function requestedStop(state:string,intake:string,owner:RunnerOwner|undefined,events=workerEvents(state)):string|undefined {
  // A launch that fails before claiming the worker can log an exit during activation.
  // Only process-bound records can establish a deliberate stop.
  const last=events.findLast(event=>(event.event==='start'||event.event==='stop-request'||event.event==='exit') &&
    event.pid && event.identity &&
    (!owner || (event.pid===owner.pid && event.identity===owner.identity)));
  // A normal shutdown of the computer ends the worker the same way. Nobody asked for that stop to outlast the start.
  if(last?.reason==='requested stop'&&Date.parse(last.at)<Date.now()-uptime()*1000)return;
  if(isCleanWorkerStop(last?.reason))
    return `The Crucible worker was stopped on request. To start it, run ${workerStartCommand(state,intake)}.`;
}

export function restartStatus(events:ReturnType<typeof workerEvents>,now=Date.now(),starting=false) {
  const attempts = events.filter(item=>item.event==='restart' && Date.parse(item.at)>now-restartWindow);
  const last = attempts.at(-1);
  if(!last) return;
  const result=events.slice(events.lastIndexOf(last)+1).findLast(item=>item.event==='restart-ready'||item.event==='restart-failed');
  if(starting && !result) return restarting;
  const failure=result?.event==='restart-failed' ? result.detail : undefined;
  if(attempts.length>=restartLimit)
    return `Crucible worker restarts are failing. The limit of ${restartLimit} attempts in five minutes was reached. `+
      (failure ? `Last failure: ${failure}` : lastWorkerExit(events,{includeClean:false})??'The worker disappeared after restart.');
  if(now<Date.parse(last.at)+restartBackoff*2**(attempts.length-1))
    return `Waiting to retry the Crucible worker restart.${failure?' Last failure: '+failure:''}`;
}

async function restartStateWorker(store:FactoryStore,state:string,intake:string,capture?:Record<string,string|null>) {
  if(activationInProgress())throw Error('Crucible activation is in progress');
  const current=store.intake(intake);
  const turn=current.temporalTurn;
  if((!current.temporalAdmission&&!(current.pending&&(turn?.runId||turn?.startIssued)))||!store.temporalRouteForIntake(intake))
    throw Error('The retained intake no longer has a recovery route');
  assertIntakeTarget(store,intake);
  const runtime=await import(pathToFileURL(join(workerInstallation,'src','temporal','worker-startup.mjs')).href);
  await runtime.ensureStateWorker(store,state,{intake,environment:nativeChildEnvironment(process.env,capture),startupLocked:true});
}

/** The dashboard restores the state worker within its persistent restart budget. */
export async function recoverMissingWorker(store:FactoryStore,state:string,intake:string|undefined):Promise<string|undefined> {
  assertWorkerState(store,state);
  if(activationInProgress()) return 'Worker recovery is waiting for Crucible activation to finish.';
  if(!intake && !store.runnerOwner()) return;
  const gate=await lockWorkerStartup(state,false);
  if(!gate) return restarting;
  try {
    if(activationInProgress()) return 'Worker recovery is waiting for Crucible activation to finish.';
    const owner=store.runnerOwner();
    if(owner && !ownsWorker(state,owner)) return unknownOwner;
    if(store.runnerIsAlive()) return 'Crucible worker is running.';
    await recordMissingWorkerExit(state,owner);
    if(!intake) return;
    const events=workerEvents(state);
    const stopped=requestedStop(state,intake,owner,events);
    if(stopped) return stopped;
    const blocked=restartStatus(events);
    if(blocked) return blocked;
    if(activationInProgress()) return 'Worker recovery is waiting for Crucible activation to finish.';
    const log=workerLogger(state);
    if(!log('restart',{detail:intake,pid:owner?.pid,identity:owner?.identity})) return logUnavailable;
    try {
      await restartStateWorker(store,state,intake,owner?.launchEnvironment);
      const worker=store.runnerOwner();
      log('restart-ready',{pid:worker?.pid,identity:worker?.identity,detail:intake});
      return 'Crucible worker restarted.';
    } catch (error) {
      const detail=workerLine(error instanceof Error ? error.message : String(error));
      log('restart-failed',{detail});
      return restartStatus(workerEvents(state));
    }
  } finally {gate.close();}
}

export class WorkerSupervisor {
  private restoring?:Promise<void>;
  private logBlocked=false;

  update(state:string,store:FactoryStore,intake:string|undefined):string|undefined {
    const owner=store.runnerOwner();
    if(!intake && !owner) return;
    const manual=(message:string)=>intake?`${message} To start it, run ${workerStartCommand(state,intake)}.`:message;
    if(owner && !ownsWorker(state,owner)) return manual(unknownOwner);
    if(activationInProgress()) return 'Worker recovery is waiting for Crucible activation to finish.';
    const events=workerEvents(state);
    const stopped=intake&&requestedStop(state,intake,owner,events);
    if(stopped) return stopped;
    if(!this.restoring) {
      this.restoring=(async()=>{
        const reader=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
        try {this.logBlocked=(await recoverMissingWorker(reader,state,intake))===logUnavailable;}
        finally {reader.close();}
      })().catch(error=>{workerLogger(state)('observation-error',{detail:String(error)});})
        .finally(()=>{this.restoring=undefined;});
    }
    if(!intake) return;
    if(this.logBlocked) return manual(logUnavailable);
    const status=restartStatus(events,Date.now(),!!this.restoring)??restarting;
    return status===restarting?status:manual(status);
  }
}
