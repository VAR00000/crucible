import type {CiInspection, CiJobEvidence, CiRun} from './ci-check.ts';
import type {CiProvider, CiRunQuery} from './remote-ci.ts';
import {redactCredentials} from './report-output.ts';

const api = 'https://api.github.com';
const requestTimeout = 12_000;
const tailBytes = 32 * 1024;
const maxJobs = 12;
const masked = '[credential redacted]';
const positiveInt = (value:unknown):value is number => Number.isSafeInteger(value) && (value as number) > 0;

function githubRepository(url:string):string|undefined {
  const path = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([a-z\d][a-z\d-]*\/[a-z\d_.-]+)$/i.exec(url)?.[1];
  const repository = path?.replace(/\.git$/i,'');
  if (repository && !/\/\.{0,2}$/.test(repository)) return repository;
}

function maskedLog(text:string,env:NodeJS.ProcessEnv):string {
  text=text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/[^\S\n\t ]|[\p{Cf}]/gu,' ')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'');
  for (const [key,value] of Object.entries(env)) {
    if (/token|secret|password|api[_-]?key|credential/i.test(key) && value && value.length>=4) {
      text=text.replaceAll(value,masked).replaceAll(encodeURIComponent(value),masked);
    }
  }
  return redactCredentials(text)
    .replace(/(?:-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*PRIVATE KEY-----|$)|^[\s\S]*?-----END [^\r\n]*PRIVATE KEY-----)/g,masked)
    .replace(/\b(https?:\/\/)[^\s/@]+@/gi,'$1'+masked+'@')
    .replace(/(https?:\/\/[^\s?<>]+)\?[^\s<>]+/gi,'$1?'+masked)
    .replace(/\b(?:Bearer|Basic)[ \t]+[A-Za-z0-9._~+\/-]+=*/gi,masked)
    .replace(/\b([\w.-]*(?:token|secret|password|api[_-]?key|credential)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,'$1'+masked);
}

async function logTail(response:Response,env:NodeJS.ProcessEnv):Promise<string|undefined> {
  if (!response.ok || !response.body) return;
  const reader=response.body.getReader(), tail=Buffer.alloc(tailBytes);
  let total=0;
  for (;;) {
    const {value,done}=await reader.read();
    if (done) break;
    const bytes=Buffer.from(value.buffer,value.byteOffset,value.byteLength);
    const offset=total%tailBytes;
    if (bytes.length>=tailBytes) {
      const last=bytes.subarray(-tailBytes),start=(total+bytes.length)%tailBytes;
      last.copy(tail,start,0,tailBytes-start);
      last.copy(tail,0,tailBytes-start);
    } else {
      bytes.copy(tail,offset,0,tailBytes-offset);
      if (bytes.length>tailBytes-offset) bytes.copy(tail,0,tailBytes-offset);
    }
    total+=bytes.length;
    if (total>16*1024*1024) { await reader.cancel(); return; }
  }
  const offset=total%tailBytes;
  const text=(total<=tailBytes?tail.subarray(0,total):Buffer.concat([tail.subarray(offset),tail.subarray(0,offset)])).toString('utf8');
  const firstLine=text.indexOf('\n');
  if (total>tailBytes&&firstLine<0) return;
  return maskedLog(total>tailBytes?text.slice(firstLine+1):text,env).trimEnd().split('\n').slice(-20).join('\n').slice(-1400);
}

export function githubActionsCi(fetcher:typeof fetch=fetch,env:NodeJS.ProcessEnv=process.env):CiProvider {
  async function inspect({repository,workflow,branch,candidate}:CiRunQuery,known:CiRun|undefined,cancel:AbortSignal):Promise<CiInspection> {
    const signal=AbortSignal.any([cancel,AbortSignal.timeout(requestTimeout)]);
    const token=env.GH_TOKEN?.trim()||env.GITHUB_TOKEN?.trim();
    const headers={Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',...(token?{Authorization:`Bearer ${token}`}:{})};
    const actions=`${api}/repos/${repository}/actions`;
    const get=(path:string)=>fetcher(actions+path,{headers,signal,redirect:'manual'});
    const unavailable=(reason:string,run=known):CiInspection=>({status:'unavailable',reason,...(run?{run}:{})});
    let active=known;
    try {
      const filters=new URLSearchParams({head_sha:candidate,branch,event:'push',per_page:'20'});
      const response=await get(known?`/runs/${known.id}`:`/workflows/${encodeURIComponent(workflow)}/runs?${filters}`);
      if (!response.ok) {
        await response.body?.cancel();
        return unavailable(`GitHub Actions could not read the configured workflow run (HTTP ${response.status}).`);
      }
      const data=await response.json();
      const matches=(row:any)=>row?.head_sha===candidate&&row.head_branch===branch&&row.event==='push'&&positiveInt(row.id)&&positiveInt(row.run_attempt);
      const row=known?(data?.id===known.id&&matches(data)&&data.run_attempt>=known.attempt?data:undefined):(data?.workflow_runs??[]).find(matches);
      if (!row) return known?unavailable('GitHub Actions could not confirm the same branch and commit for the recorded run.'):{status:'pending'};
      const run=active={id:row.id,attempt:row.run_attempt,url:`https://github.com/${repository}/actions/runs/${row.id}`};
      if (row.status!=='completed') return {status:'pending',run,...(row.status==='in_progress'?{}:{queued:true})};
      const conclusion=row.conclusion;
      if (conclusion==='success') return {status:'passed',conclusion,run};
      if (!['failure','timed_out','action_required','neutral','skipped'].includes(conclusion)) {
        return unavailable('GitHub Actions did not complete the run. Waiting for the service or a new attempt of the same run.',run);
      }
      const jobs:CiJobEvidence[]=[];
      let reason:string|undefined;
      try {
        const failedJobs=[];
        for (let page=1; page<=5; page++) {
          const listed=await get(`/runs/${run.id}/attempts/${run.attempt}/jobs?per_page=100&page=${page}`);
          if (!listed.ok) { await listed.body?.cancel(); throw Error('Job list unavailable'); }
          const {jobs:items}=await listed.json();
          if (!Array.isArray(items)) throw Error('Job list unavailable');
          failedJobs.push(...items.filter(job=>positiveInt(job?.id)&&['failure','timed_out','action_required','startup_failure','stale','cancelled'].includes(job.conclusion)));
          if (items.length<100) break;
          if (page===5) reason='Job evidence was limited to the first 500 jobs.';
        }
        if(failedJobs.length&&failedJobs.every(job=>['startup_failure','stale','cancelled'].includes(job.conclusion)))
          return unavailable('GitHub Actions lost or cancelled its runners. Waiting for the service or a new attempt of the same run.',run);
        if (failedJobs.length>maxJobs) reason=`Log tails were limited to the first ${maxJobs} failed jobs.`;
        jobs.push(...await Promise.all(failedJobs.slice(0,100).map(async (job,index):Promise<CiJobEvidence>=>{
          const name=typeof job.name==='string'?maskedLog(job.name,env).replace(/\s+/g,' ').slice(0,150):'Job '+job.id;
          if (index>=maxJobs) return {name};
          try {
            let log=await get(`/jobs/${job.id}/logs`);
            if (log.status===302) {
              const location=log.headers.get('location');
              await log.body?.cancel();
              if (!location) return {name};
              const signed=new URL(location);
              if (signed.protocol!=='https:'||signed.username||signed.password) return {name};
              log=await fetcher(signed,{signal,redirect:'error'});
            }
            const tail=await logTail(log,env);
            return {name,...(tail?{tail}:{})};
          } catch { return {name}; }
        })));
      } catch { reason='GitHub Actions did not return failed job details.'; }
      cancel.throwIfAborted();
      return {status:'failed',conclusion,run,jobs,...(reason?{reason}:{})};
    } catch {
      cancel.throwIfAborted();
      return unavailable('GitHub Actions is unavailable. Waiting to read the same workflow run.',active);
    }
  }
  return {repository:githubRepository,inspect};
}
