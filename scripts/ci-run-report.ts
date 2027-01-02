// What a public CI export (scripts/cloud-ci-export.ts) says about its run: a title that people understand in the list of
// runs, and each failed part as soon as that part ends, while the rest of the run still works.
import type {LaneApi} from './ci-hotfix-lane.ts';

const maxTitle=100;

/**
 * The title of a run, which is public: the given text, or else the subject of the first own commit of the change.
 * Without ticket numbers, which would link to unrelated public issues, without mentions, and without a marker such as
 * [skip ci], with which GitHub would start no run.
 */
export function runTitle(git:(...args:string[])=>string,base:string,candidate:string,given?:string):string{
  const own=given??(base===candidate?'':git('log','--no-merges','--reverse','--format=%s',`${base}..${candidate}`).split('\n')[0]);
  const text=(own||git('show','-s','--format=%s',candidate)).replace(/\(?#\d+\)?/g,'').replace(/\[[^\]]*\b(?:skip|no)\b[^\]]*\]/gi,'').replaceAll('@','').replace(/\s+/g,' ').trim();
  return text.length>maxTitle?text.slice(0,maxTitle-1).trimEnd()+'…':text||'Change '+candidate.slice(0,12);
}

interface Job {id:number;name:string;status:string;conclusion:string|null}
type ShardResults=(log:string)=>{files:string[];failed:string[]}|undefined;

/** One line for each part of the run that failed since the last call. `seen` holds the jobs already told. */
export function newFailures(api:LaneApi,log:(job:number)=>string,results:ShardResults,run:number,seen:Set<number>):string[]{
  const {jobs=[]}=api('GET',`actions/runs/${run}/jobs?per_page=100`) as {jobs?:Job[]};
  return jobs.filter(job=>job.name!=='ci'&&!seen.has(job.id)&&(job.conclusion==='failure'||job.conclusion==='timed_out')).map(job=>{
    seen.add(job.id);
    let failed:string[]|undefined;
    try{failed=results(log(job.id))?.failed;}catch{/* The name of the part is still worth telling. */}
    return `Failed: ${job.name}${failed?.length?': '+failed.join(', '):''}. Its log: gh api repos/VAR00000/crucible/actions/jobs/${job.id}/logs`;
  });
}
