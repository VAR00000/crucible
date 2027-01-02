// Hotfix lane for public CI exports from development containers (scripts/cloud-ci-export.ts).
//
// A GitHub Free account runs at most 20 Actions jobs at once and one ci.yml run uses most of them,
// so ci.yml lets one candidate run start at a time and the others wait in line (its concurrency group). A hotfix export
// goes past that line: it cancels the other candidate runs, the waiting ones too, before it pushes. A normal export whose run was cancelled for a hotfix waits until no hotfix
// run is active, then reruns only its cancelled jobs (finished shards keep their results) and
// follows the run to its end. The full CI gate is unchanged: every job still has to pass.
//
// The lane touches only container exports (crucible/ci/cloud-*), never a Runner's CI check runs,
// which have no resume path. A run that has a failed or timed-out job is never resumed, so the
// rerun cannot turn a real failure green.

export const candidatePrefix='crucible/ci/';
export const cloudPrefix='crucible/ci/cloud-';
/** A run of this kind does not wait in line: it repeats a corrected test file. A hotfix still cancels it. */
export const nowPrefix='crucible/ci/cloud-now-';
export const hotfixPrefix='crucible/ci/hotfix-';
/** A hotfix pushes its run this long after it cancels the others at most (scan, export and push). */
export const hotfixPushWindowMs=15*60_000;

export interface LaneRun {id:number;head_branch:string;status:string;conclusion:string|null;created_at:string;updated_at?:string;run_attempt?:number}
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

/** Cancels every active container export run that is not itself a hotfix, and returns the cancelled run IDs. */
export function clearLaneForHotfix(api:LaneApi,log:(line:string)=>void=console.error):number[]{
  const cancelled:number[]=[];
  for(const run of activeCandidateRuns(api).filter(run=>run.head_branch.startsWith(cloudPrefix))){
    try{api('POST',`actions/runs/${run.id}/cancel`);cancelled.push(run.id);log(`Hotfix lane: cancelled CI run ${run.id} (${run.head_branch}); its export reruns it after the hotfix.`);}
    catch(error){log(`Hotfix lane: could not cancel CI run ${run.id}: ${(error as Error).message}`);}
  }
  return cancelled;
}

/**
 * True when this container export run was cancelled for a hotfix: it ended cancelled with no failed or timed-out job,
 * and a hotfix run appeared within {@link hotfixPushWindowMs} of the cancellation. Right after a cancellation the hotfix
 * may still be exporting, so this polls until the window closes.
 */
export function cancelledForHotfix(api:LaneApi,runId:number,clock:LaneClock,pollMs=30_000):boolean{
  const run=api('GET',`actions/runs/${runId}`) as LaneRun;
  if(run.status!=='completed'||run.conclusion!=='cancelled'||!run.head_branch.startsWith(cloudPrefix))return false;
  const jobs=api('GET',`actions/runs/${runId}/jobs?per_page=100`) as {jobs?:{conclusion:string|null}[]};
  if((jobs.jobs??[]).some(job=>job.conclusion==='failure'||job.conclusion==='timed_out'))return false;
  const cancelledAt=Date.parse(run.updated_at??run.created_at);
  const from=cancelledAt-hotfixPushWindowMs,until=cancelledAt+hotfixPushWindowMs;
  for(;;){
    const page=api('GET','actions/workflows/ci.yml/runs?per_page=100') as {workflow_runs?:LaneRun[]};
    if((page.workflow_runs??[]).some(other=>isHotfix(other)&&Date.parse(other.created_at)>=Math.max(from,Date.parse(run.created_at))&&
      Date.parse(other.created_at)<=until))return true;
    if(clock.now()>=until)return false;
    clock.sleep(pollMs);
  }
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
  // A run that was cancelled while it waited in line has no job yet to rerun.
  const {jobs=[]}=api('GET',`actions/runs/${runId}/jobs?per_page=100`) as {jobs?:unknown[]};
  api('POST',`actions/runs/${runId}/${jobs.length?'rerun-failed-jobs':'rerun'}`);
  log(`Hotfix lane: reran the cancelled jobs of CI run ${runId}.`);
  for(;;){
    const run=api('GET',`actions/runs/${runId}`) as LaneRun;
    if((run.run_attempt??1)>before&&run.status==='completed')return run.conclusion??'unknown';
    if(clock.now()>=deadline)return 'timed_out';
    clock.sleep(pollMs);
  }
}
