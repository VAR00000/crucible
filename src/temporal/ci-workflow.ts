import {CancellationScope,condition,isCancellation,proxyActivities,sleep,uuid4} from '@temporalio/workflow';
import {retiredPatch} from './retired-patches.ts';
import {ciBranch,DEFAULT_CI_TIMEOUT_MS,keptCiBranch,slowCiReason,SWITCHED_OFF_CI,type CiDestination,type CiExportResult,type CiInspection,type CiReceipt,type CiRequest,type CiRun} from '../checks/ci-check.ts';
import type {Review} from './invocation-types.ts';
import type {CiWaitState} from '../contracts/ci.ts';
import {suffixedArtifactDirectory} from '../work/temporal-planning-artifact.ts';

export interface CiTicket {state:string; intake:string; key:string}

const activities=proxyActivities<{
  resolveRemoteCi(request:CiRequest):Promise<CiDestination|{reason:string}>;
  pushRemoteCi(request:CiRequest,destination:CiDestination):Promise<string|undefined>;
  inspectRemoteCi(request:CiRequest,destination:CiDestination,run?:CiRun):Promise<CiInspection>;
  removeRemoteCi(request:CiRequest,destination:CiDestination):Promise<string|undefined>;
  recordRemoteCi(receipt:CiReceipt,verifierDirectory:string,ticket?:CiTicket):Promise<void>;
}>({startToCloseTimeout:'35 seconds',scheduleToCloseTimeout:'40 seconds',heartbeatTimeout:'10 seconds',
  retry:{maximumAttempts:1},cancellationType:'WAIT_CANCELLATION_COMPLETED'});
async function runExport(request:CiRequest,deadline:number,boundary?:()=>Promise<void>,ticket?:CiTicket):Promise<CiExportResult>{
  const timeout=Math.max(1,deadline-Date.now())+120_000;
  const {runRemoteCiExport}=proxyActivities<{runRemoteCiExport(request:CiRequest,deadline:number,ticket?:CiTicket):Promise<CiExportResult>}>({
    startToCloseTimeout:timeout,scheduleToCloseTimeout:timeout,heartbeatTimeout:'10 seconds',
    retry:{maximumAttempts:1},cancellationType:'WAIT_CANCELLATION_COMPLETED'});
  const unavailable:CiExportResult={status:'unavailable',conclusion:'unavailable',reason:'The public CI export could not be confirmed.'};
  await boundary?.();
  const execute=()=>ticket?runRemoteCiExport(request,deadline,ticket):runRemoteCiExport(request,deadline);
  if(!boundary)return retryable(execute(),unavailable);
  const scope=new CancellationScope();
  let finished=false;
  const result=scope.run(()=>retryable(execute(),unavailable)).finally(()=>{finished=true;});
  // Observe rejection even while a workflow boundary is pending.
  void result.catch(()=>{});
  try{
    while(!await condition(()=>finished,5000))await boundary();
    return await result;
  }finally{
    scope.cancel();
    await result.catch(()=>{});
  }
}

async function retryable<T>(operation:Promise<T>,fallback:T):Promise<T> {
  try { return await operation; }
  catch(error) { if (isCancellation(error)) throw error; return fallback; }
}

export async function retainRemoteCheck(receipt:CiReceipt,verifierDirectory:string,ticket?:CiTicket):Promise<CiReceipt> {
  const recorded=await retryable(activities.recordRemoteCi(receipt,verifierDirectory,ticket).then(()=>true),false);
  return recorded?receipt:{...receipt,status:'unavailable',reason:'The CI evidence could not be retained.'};
}

export async function runRemoteCheck(request:CiRequest,verifierDirectory:string,ticket:CiTicket|undefined,ownerTimeoutMs:number,
  onWait:(reason:string,run?:CiRun,attempt?:Pick<CiRequest,'identity'|'directory'>,state?:CiWaitState)=>void,boundary?:()=>Promise<void>,decided?:Pick<Review,'livePatches'>):Promise<CiReceipt> {
  const {check,candidate,base,policyHash,directory,identity}=request;
  const outcomes=!!decided?.livePatches?.includes('hosted-ci-outcomes');
  const started=Date.now(),startedAt=new Date(started).toISOString();
  const waitMs=check.timeoutMs??DEFAULT_CI_TIMEOUT_MS,ownerDeadline=started+ownerTimeoutMs;
  let deadline=Math.min(started+waitMs,ownerDeadline);
  const branch=ciBranch(check,identity);
  if(check.export){
    onWait('Waiting for the public CI export and matching push run.',undefined,undefined,'starting');
    const first=await runExport(request,deadline,boundary,ticket);
    let result=first;
    let attempt=request;
    let initialFailure:CiReceipt['initialFailure'];
    if(first.status==='failed'&&first.setupFailure){
      initialFailure={...first,branch};
      const retryIdentity=uuid4();
      const suffix=`-ci-${identity}`;
      const ownerDirectory=directory.endsWith(suffix)?directory.slice(0,-suffix.length):directory;
      attempt={...request,identity:retryIdentity,directory:suffixedArtifactDirectory(ownerDirectory,`-ci-${retryIdentity}`)};
      onWait('Retrying public CI once on the same candidate after a setup failure.',undefined,attempt,'starting');
      // Temporal records the first result before scheduling the retry. Replays use that same activity.
      // An unconfirmed activity must not publish again.
      result=await runExport(attempt,deadline,boundary,ticket);
    }
    return retainRemoteCheck({check,candidate,base,policyHash,directory:attempt.directory,identity:attempt.identity,branch:ciBranch(check,attempt.identity),...result,
      ...(initialFailure?{initialFailure}:{}),startedAt,
      completedAt:new Date().toISOString()},verifierDirectory,ticket);
  }
  retiredPatch('named-remote-ci-poll-deadline-after-push');
  let destination:CiDestination|undefined, pushAttempted=false, pushed=false, run:CiRun|undefined;
  let observation:CiInspection={status:'unavailable',reason:'Waiting for the configured CI remote.'};
  let cleanup: string|undefined;
  let displayed:string|undefined;
  const display=(reason:string,state?:CiWaitState)=>{
    const key=JSON.stringify([reason,run?.url]);
    if (displayed!==key) { displayed=key; onWait(reason,run,undefined,state); }
  };
  display('Waiting for the configured CI remote.','starting');
  try {
    for (let delay=1000;Date.now()<deadline;delay=Math.min(delay*2,30_000)) {
      await boundary?.();
      if (Date.now()>=deadline) break;
      if (!destination) {
        const resolved=await retryable(activities.resolveRemoteCi(request),{reason:'The CI remote could not be resolved.'});
        if ('reason' in resolved) observation={status:'unavailable',reason:resolved.reason};
        else destination=resolved;
      }
      if (destination&&!pushed&&Date.now()<ownerDeadline) {
        const remote=destination;
        pushAttempted=true;
        const publication=await CancellationScope.nonCancellable(()=>
          retryable(activities.pushRemoteCi(request,remote),'CI publication could not be confirmed.'));
        if(CancellationScope.current().consideredCancelled)await CancellationScope.current().cancelRequested;
        if (typeof publication==='string') observation={status:'unavailable',reason:publication};
        else {
          pushed=true;
          // Setup retries and polling have separate budgets within the owner deadline.
          deadline=Math.min(Date.now()+waitMs,ownerDeadline);
        }
      }
      if (destination&&pushed&&Date.now()<deadline) {
        observation=await retryable(activities.inspectRemoteCi(request,destination,run),{status:'unavailable',reason:'The CI service did not respond.'});
        run=observation.run??run;
        // Only the activity's recorded answer says so, so an earlier history replays as before.
        if (observation.status==='passed'||observation.status==='failed'||observation.status==='unavailable'&&observation.switchedOff) break;
      }
      if(observation.status==='unavailable')display(observation.reason,observation.completed?'ended':undefined);
      else if(observation.status==='pending'&&observation.queued)display('The configured pipeline is waiting for a runner.','queued');
      else if(run)display('The configured pipeline is running.','running');
      else display('Waiting for the matching push run.','pushed');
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
  const queued=observation.status==='pending'&&observation.queued;
  const deadlineResult=queued
    ?{status:'unavailable' as const,conclusion:'queued',reason:'The configured pipeline was still waiting for a runner at the CI wait deadline.'}
    :observation.status==='pending'&&run
    ?outcomes?{status:'unavailable' as const,conclusion:'timed_out',reason:slowCiReason(check)}
      :{status:'failed' as const,conclusion:'timed_out',reason:'The pipeline exceeded its configured wait deadline.'}
    :{status:'unavailable' as const,conclusion:observation.status==='unavailable'&&observation.switchedOff?SWITCHED_OFF_CI:'unavailable',reason:observation.status==='unavailable'?observation.reason:
      'No matching push run appeared before the wait deadline. Check the workflow trigger for the configured branch prefix.'};
  const result=observation.status==='passed'||observation.status==='failed'?observation:
    {...deadlineResult,...(observation.status==='unavailable'&&observation.jobs?{jobs:observation.jobs}:{})};
  const kept=outcomes&&!!cleanup&&result.status==='passed';
  const reason=[result.reason,kept?keptCiBranch(branch):cleanup].filter(Boolean).join(' ');
  const receipt:CiReceipt={check,candidate,base,policyHash,directory,identity,branch,conclusion:result.conclusion,
    status:cleanup&&!kept&&result.status==='passed'?'unavailable':result.status,...(reason?{reason}:{}),...(run?{run}:{}),
    ...('jobs' in result&&result.jobs?{jobs:result.jobs}:{}),startedAt,completedAt:new Date().toISOString()};
  return retainRemoteCheck(receipt,verifierDirectory,ticket);
}
