import {join} from 'node:path';
import {FactoryStore,type RunnerOwner} from './store.ts';
import {restoreTemporalWorker} from './temporal-delegation.ts';
import {nativeChildEnvironment} from './native-launch-environment.ts';
import {activationInProgress,assertWorkerState,lockWorkerStartup,ownsWorker} from './worker-ownership.ts';
import {isCleanWorkerStop,lastWorkerExit,recordMissingWorkerExit,workerEvents,workerLine,workerLogger} from './worker-log.ts';

const restartWindow = 5 * 60_000;
const restartLimit = 3;
const restartBackoff = 5_000;
export const noWorker = 'No worker is running for this state';
export const workerStartCommand = (state:string,id='<id>') => `crucible run --intake ${id} --state "${state}"`;
const restarting = 'Automatically restarting the Factory worker.';
const logUnavailable = 'Factory worker restart is waiting because worker.log could not record the attempt.';
const unknownOwner = 'Factory worker ownership could not be verified.';

function requestedStop(state:string,intake:string,owner:RunnerOwner|undefined,events=workerEvents(state)):string|undefined {
  // A launch that fails before claiming the worker can log an exit during activation.
  // Only process-bound records can establish a deliberate stop.
  const last=events.findLast(event=>(event.event==='start'||event.event==='stop-request'||event.event==='exit') &&
    event.pid && event.identity &&
    (!owner || (event.pid===owner.pid && event.identity===owner.identity)));
  if(isCleanWorkerStop(last?.reason))
    return `The Factory worker was stopped on request. To start it, run ${workerStartCommand(state,intake)}.`;
}

export function restartStatus(events:ReturnType<typeof workerEvents>,now=Date.now(),starting=false) {
  const attempts = events.filter(item=>item.event==='restart' && Date.parse(item.at)>now-restartWindow);
  const last = attempts.at(-1);
  if(!last) return;
  const result=events.slice(events.lastIndexOf(last)+1).findLast(item=>item.event==='restart-ready'||item.event==='restart-failed');
  if(starting && !result) return restarting;
  const failure=result?.event==='restart-failed' ? result.detail : undefined;
  if(attempts.length>=restartLimit)
    return `Factory worker restarts are failing. The limit of ${restartLimit} attempts in five minutes was reached. `+
      (failure ? `Last failure: ${failure}` : lastWorkerExit(events,{includeClean:false})??'The worker disappeared after restart.');
  if(now<Date.parse(last.at)+restartBackoff*2**(attempts.length-1))
    return `Waiting to retry the Factory worker restart.${failure?' Last failure: '+failure:''}`;
}

/** Status and the dashboard share the same persistent budget and the normal run --intake recovery path. */
export async function recoverMissingWorker(store:FactoryStore,state:string,intake:string|undefined):Promise<string|undefined> {
  assertWorkerState(store,state);
  if(activationInProgress()) return 'Worker recovery is waiting for Factory activation to finish.';
  if(!intake && !store.runnerOwner()) return;
  const gate=await lockWorkerStartup(state,false);
  if(!gate) return restarting;
  try {
    if(activationInProgress()) return 'Worker recovery is waiting for Factory activation to finish.';
    const owner=store.runnerOwner();
    if(owner && !ownsWorker(state,owner)) return unknownOwner;
    if(store.runnerIsAlive()) return 'Factory worker is running.';
    await recordMissingWorkerExit(state,owner);
    if(!intake) return;
    const events=workerEvents(state);
    const stopped=requestedStop(state,intake,owner,events);
    if(stopped) return stopped;
    const blocked=restartStatus(events);
    if(blocked) return blocked;
    if(activationInProgress()) return 'Worker recovery is waiting for Factory activation to finish.';
    const log=workerLogger(state);
    if(!log('restart',{detail:intake,pid:owner?.pid,identity:owner?.identity})) return logUnavailable;
    try {
      const environment=nativeChildEnvironment(process.env,owner?.launchEnvironment);
      if(!await restoreTemporalWorker(store,state,intake,{onlyIfMissing:true,startupLocked:true,environment}))
        throw Error('The retained intake no longer has a recovery route');
      const worker=store.runnerOwner();
      log('restart-ready',{pid:worker?.pid,identity:worker?.identity,detail:intake});
      return 'Factory worker restarted.';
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
    if(owner && !ownsWorker(state,owner)) return unknownOwner;
    if(activationInProgress()) return 'Worker recovery is waiting for Factory activation to finish.';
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
    if(this.logBlocked) return logUnavailable;
    return restartStatus(events,Date.now(),!!this.restoring)??restarting;
  }
}
