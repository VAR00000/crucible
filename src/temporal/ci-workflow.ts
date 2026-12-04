import {CancellationScope,isCancellation,patched,proxyActivities,sleep} from '@temporalio/workflow';
import {ciBranch,DEFAULT_CI_TIMEOUT_MS,type CiDestination,type CiInspection,type CiReceipt,type CiRequest,type CiRun} from '../ci-check.ts';

export interface CiTicket {state:string; intake:string; key:string}

const activities=proxyActivities<{
  resolveRemoteCi(request:CiRequest):Promise<CiDestination|{reason:string}>;
  pushRemoteCi(request:CiRequest,destination:CiDestination):Promise<string|undefined>;
  inspectRemoteCi(request:CiRequest,destination:CiDestination,run?:CiRun):Promise<CiInspection>;
  removeRemoteCi(request:CiRequest,destination:CiDestination):Promise<string|undefined>;
  recordRemoteCi(receipt:CiReceipt,verifierDirectory:string,ticket?:CiTicket):Promise<void>;
}>({startToCloseTimeout:'35 seconds',scheduleToCloseTimeout:'40 seconds',heartbeatTimeout:'10 seconds',
  retry:{maximumAttempts:1},cancellationType:'WAIT_CANCELLATION_COMPLETED'});

async function retryable<T>(operation:Promise<T>,fallback:T):Promise<T> {
  try { return await operation; }
  catch(error) { if (isCancellation(error)) throw error; return fallback; }
}

export async function retainRemoteCheck(receipt:CiReceipt,verifierDirectory:string,ticket?:CiTicket):Promise<CiReceipt> {
  const recorded=await retryable(activities.recordRemoteCi(receipt,verifierDirectory,ticket).then(()=>true),false);
  return recorded?receipt:{...receipt,status:'unavailable',reason:'The CI evidence could not be retained.'};
}

export async function runRemoteCheck(request:CiRequest,verifierDirectory:string,ticket:CiTicket|undefined,ownerTimeoutMs:number,
  onWait:(reason:string,run?:CiRun)=>void,boundary?:()=>Promise<void>):Promise<CiReceipt> {
  const {check,candidate,base,policyHash,directory,identity}=request;
  const queueWait=patched('remote-ci-queued-wait');
  const startedAt=new Date().toISOString(),deadline=Date.now()+Math.min(check.timeoutMs??DEFAULT_CI_TIMEOUT_MS,ownerTimeoutMs);
  const branch=ciBranch(check,identity);
  let destination:CiDestination|undefined, pushAttempted=false, pushed=false, run:CiRun|undefined;
  let observation:CiInspection={status:'unavailable',reason:'Waiting for the configured CI remote.'};
  let cleanup: string|undefined;
  let displayed:string|undefined;
  const display=(reason:string)=>{
    const key=JSON.stringify([reason,run?.url]);
    if (displayed!==key) { displayed=key; onWait(reason,run); }
  };
  display('Waiting for the configured CI remote.');
  try {
    for (let delay=1000;Date.now()<deadline;delay=Math.min(delay*2,30_000)) {
      await boundary?.();
      if (Date.now()>=deadline) break;
      if (!destination) {
        const resolved=await retryable(activities.resolveRemoteCi(request),{reason:'The CI remote could not be resolved.'});
        if ('reason' in resolved) observation={status:'unavailable',reason:resolved.reason};
        else destination=resolved;
      }
      if (destination&&!pushed&&Date.now()<deadline) {
        const remote=destination;
        pushAttempted=true;
        const failure=await CancellationScope.nonCancellable(()=>
          retryable(activities.pushRemoteCi(request,remote),'CI publication could not be confirmed.'));
        if(CancellationScope.current().consideredCancelled)await CancellationScope.current().cancelRequested;
        if (failure) observation={status:'unavailable',reason:failure};
        else pushed=true;
      }
      if (destination&&pushed&&Date.now()<deadline) {
        observation=await retryable(activities.inspectRemoteCi(request,destination,run),{status:'unavailable',reason:'The CI service did not respond.'});
        run=observation.run??run;
        if (observation.status==='passed'||observation.status==='failed') break;
      }
      display(observation.status==='unavailable'?observation.reason:
        queueWait&&observation.status==='pending'&&observation.queued?'The configured pipeline is waiting for a runner.':
        run?'The configured pipeline is running.':'Waiting for the matching push run.');
      const remaining=deadline-Date.now();
      if (remaining>0) await sleep(Math.min(delay,remaining));
    }
  } finally {
    if (pushAttempted&&destination) {
      const pushedTo=destination;
      const removal=await CancellationScope.nonCancellable(async()=>{
        const remove=()=>retryable(activities.removeRemoteCi(request,pushedTo),'Removal of the temporary CI branch could not be confirmed.');
        const first=await remove();
        if (!first) return;
        display(first);
        await sleep(2000);
        return remove();
      });
      if(removal)cleanup=`${removal} Temporary branch ${branch}.`;
      if (cleanup&&CancellationScope.current().consideredCancelled) {
        await CancellationScope.nonCancellable(()=>retryable(activities.recordRemoteCi({check,candidate,base,policyHash,directory,identity,branch,
          status:'unavailable',conclusion:'cancelled',reason:cleanup,startedAt,completedAt:new Date().toISOString(),...(run?{run}:{})},
          verifierDirectory,ticket),undefined));
      }
    }
  }
  const queued=queueWait&&observation.status==='pending'&&observation.queued;
  const deadlineResult=queued
    ?{status:'unavailable' as const,conclusion:'queued',reason:'The configured pipeline was still waiting for a runner at the CI wait deadline.'}
    :observation.status==='pending'&&run
    ?{status:'failed' as const,conclusion:'timed_out',reason:'The pipeline exceeded its configured wait deadline.'}
    :{status:'unavailable' as const,conclusion:'unavailable',reason:observation.status==='unavailable'?observation.reason:
      'No matching push run appeared before the wait deadline. Check the workflow trigger for the configured branch prefix.'};
  const result=observation.status==='passed'||observation.status==='failed'?observation:deadlineResult;
  const reason=[result.reason,cleanup].filter(Boolean).join(' ');
  const receipt:CiReceipt={check,candidate,base,policyHash,directory,identity,branch,conclusion:result.conclusion,
    status:cleanup&&result.status==='passed'?'unavailable':result.status,...(reason?{reason}:{}),...(run?{run}:{}),
    ...('jobs' in result&&result.jobs?{jobs:result.jobs}:{}),startedAt,completedAt:new Date().toISOString()};
  return retainRemoteCheck(receipt,verifierDirectory,ticket);
}
