// Hotfix lane for public CI exports from development containers (scripts/cloud-ci-export.ts).
//
// A GitHub Free account runs at most 20 Actions jobs at once and one ci.yml run uses most of them,
// so parallel candidate runs queue behind each other. A hotfix export cancels the other candidate
// runs before it pushes. A normal export whose run was cancelled for a hotfix waits until no hotfix
// run is active, then reruns only its unfinished jobs (finished shards keep their results) and
// follows the run to its end. The full CI gate is unchanged: every job still has to pass.

export const candidatePrefix='crucible/ci/';
export const hotfixPrefix='crucible/ci/hotfix-';

export interface LaneRun {id:number;head_branch:string;status:string;conclusion:string|null;created_at:string;run_attempt?:number}
/** Calls the GitHub REST API for the public repository, for example `api('GET','actions/runs/1')`. */
export type LaneApi=(method:'GET'|'POST',path:string)=>unknown;
export interface LaneClock {now():number;sleep(ms:number):void}

const isHotfix=(run:LaneRun)=>run.head_branch.startsWith(hotfixPrefix);

export function activeCandidateRuns(api:LaneApi):LaneRun[]{
  const runs:LaneRun[]=[];
  for(const status of ['queued','in_progress','waiting','pending','requested']){
    const page=api('GET',`actions/workflows/ci.yml/runs?status=${status}&per_page=100`) as {workflow_runs?:LaneRun[]};
    runs.push(...(page.workflow_runs??[]).filter(run=>run.head_branch.startsWith(candidatePrefix)));
  }
  return [...new Map(runs.map(run=>[run.id,run])).values()];
}

/** Cancels every active candidate run that is not itself a hotfix, and returns the cancelled run IDs. */
export function clearLaneForHotfix(api:LaneApi,log:(line:string)=>void=console.error):number[]{
  const cancelled:number[]=[];
  for(const run of activeCandidateRuns(api).filter(run=>!isHotfix(run))){
    try{api('POST',`actions/runs/${run.id}/cancel`);cancelled.push(run.id);log(`Hotfix lane: cancelled CI run ${run.id} (${run.head_branch}); its export reruns it after the hotfix.`);}
    catch(error){log(`Hotfix lane: could not cancel CI run ${run.id}: ${(error as Error).message}`);}
  }
  return cancelled;
}

/** True when a hotfix candidate run started after this run did, so a cancellation of this run came from the hotfix lane. */
export function cancelledForHotfix(api:LaneApi,runId:number):boolean{
  const run=api('GET',`actions/runs/${runId}`) as LaneRun;
  if(run.status!=='completed'||run.conclusion!=='cancelled'||isHotfix(run))return false;
  const page=api('GET','actions/workflows/ci.yml/runs?per_page=100') as {workflow_runs?:LaneRun[]};
  return (page.workflow_runs??[]).some(other=>isHotfix(other)&&other.created_at>=run.created_at);
}

/**
 * Waits until no hotfix run is active, reruns the cancelled and failed jobs of `runId`, and waits for the run to finish.
 * Returns the final conclusion, or 'timed_out' at the deadline.
 */
export function resumeAfterHotfix(api:LaneApi,runId:number,deadline:number,clock:LaneClock,log:(line:string)=>void=console.error,
  pollMs=30_000):string{
  let waiting=false;
  while(activeCandidateRuns(api).some(isHotfix)){
    if(!waiting)log(`Hotfix lane: CI run ${runId} was cancelled for a hotfix; waiting for the hotfix runs to finish.`);
    waiting=true;
    if(clock.now()>=deadline)return 'timed_out';
    clock.sleep(pollMs);
  }
  const before=(api('GET',`actions/runs/${runId}`) as LaneRun).run_attempt??1;
  api('POST',`actions/runs/${runId}/rerun-failed-jobs`);
  log(`Hotfix lane: reran the unfinished jobs of CI run ${runId}.`);
  for(;;){
    const run=api('GET',`actions/runs/${runId}`) as LaneRun;
    if((run.run_attempt??1)>before&&run.status==='completed')return run.conclusion??'unknown';
    if(clock.now()>=deadline)return 'timed_out';
    clock.sleep(pollMs);
  }
}
