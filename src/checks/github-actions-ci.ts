import {parse} from 'yaml';
import type {CiInspection, CiJobEvidence, CiRun} from './ci-check.ts';
import type {CiProvider, CiRunQuery} from './remote-ci.ts';
import {redactCredentials} from '../platform/report-output.ts';

const api = 'https://api.github.com';
const requestTimeout = 12_000;
const tailBytes = 32 * 1024;
const logConcurrency = 12;
const masked = '[credential redacted]';
const positiveInt = (value:unknown):value is number => Number.isSafeInteger(value) && (value as number) > 0;
const failedConclusions = ['failure','timed_out','action_required','startup_failure','stale','cancelled'];
const runnerConclusions = ['startup_failure','stale','cancelled'];
const workflowFile=/^[\w][\w.-]{0,119}\.ya?ml$/;

interface GitHubStep {name?:string;number?:number;conclusion?:string;status?:string}
interface GitHubJob {id?:number;name?:string;conclusion?:string;steps?:GitHubStep[]}
type FailureKind='setup'|'gate'|'project';
type WorkflowJobs=Record<string,unknown>;

function mapping(value:unknown):WorkflowJobs|undefined {
  if(value&&typeof value==='object'&&!Array.isArray(value))return value as WorkflowJobs;
}

function failedSteps(job:GitHubJob):GitHubStep[] {
  return Array.isArray(job.steps)?job.steps.filter(step=>failedConclusions.includes(step?.conclusion??'')||
    (!step?.conclusion&&step?.status==='in_progress'))
    .sort((a,b)=>(a.number??Infinity)-(b.number??Infinity)):[];
}

function displayNameMatches(template:string,label:string):boolean {
  const [prefix,...parts]=template.split(/\$\{\{[\s\S]*?\}\}/g);
  if(!parts.length)return template===label;
  const suffix=parts.pop()!;
  if(!label.startsWith(prefix!)||!label.endsWith(suffix))return false;
  let position=prefix!.length;
  for(const part of parts){
    const next=label.indexOf(part,position);
    if(next<0)return false;
    position=next+part.length;
  }
  return position<=label.length-suffix.length;
}

function failureKind(job:GitHubJob,jobs:WorkflowJobs):FailureKind|undefined {
  const matches=Object.entries(jobs).flatMap(([id,value])=>{
    const definition=mapping(value);
    if(!definition)return [];
    const name=typeof definition.name==='string'?definition.name:id;
    return typeof job.name==='string'&&(displayNameMatches(name,job.name)||
      mapping(definition.strategy)?.matrix&&displayNameMatches(name+' (${{ matrix }})',job.name))?
      [{id,definition}]:[];
  });
  if(matches.length!==1)return;
  const {id,definition}=matches[0]!;
  if(id==='ci'&&job.name==='ci'&&(typeof definition.needs==='string'||Array.isArray(definition.needs)&&definition.needs.length))
    return 'gate';
  const failed=failedSteps(job);
  const first=failed[0];
  if(!first?.name||failed.some(step=>!positiveInt(step.number))||failed[1]?.number===first.number||
    !(['failure','timed_out','cancelled'].includes(first.conclusion??'')||
      !first.conclusion&&first.status==='in_progress'))return;
  if(first.number===1&&first.name==='Set up job')return 'setup';
  if(!Array.isArray(definition.steps))return;
  const kinds:FailureKind[]=[];
  for(const entry of definition.steps){
    const step=mapping(entry);
    if(!step)continue;
    const script=typeof step.run==='string';
    const command=script?step.run:step.uses;
    if(typeof command!=='string')continue;
    const kind=!script&&!command.trimStart().startsWith('./')?'setup':'project';
    // GitHub reports display names. Resolve each to its declaration before using the step kind.
    const name=typeof step.name==='string'?step.name:'Run '+command.trim().split(/\r?\n/,1)[0];
    if(displayNameMatches(name,first.name))kinds.push(kind);
  }
  if(!kinds.length)return first.name.startsWith('Post ')?'setup':undefined;
  if(kinds.every(kind=>kind===kinds[0]))return kinds[0];
  // When both a script and an action share the name, use their order only if GitHub reported every occurrence.
  const occurrences=job.steps!.filter(step=>step?.name===first.name);
  if(occurrences.length===kinds.length&&occurrences.every(step=>positiveInt(step.number))&&
    new Set(occurrences.map(step=>step.number)).size===kinds.length){
    return kinds[occurrences.sort((a,b)=>a.number!-b.number!).indexOf(first)];
  }
}

async function exportedJobs(query:CiRunQuery,runPath:unknown,signal:AbortSignal):Promise<WorkflowJobs|undefined> {
  const path=workflowFile.test(query.workflow)?'.github/workflows/'+query.workflow:runPath;
  if(typeof path!=='string'||!path.startsWith('.github/workflows/')||
    !workflowFile.test(path.slice('.github/workflows/'.length)))return;
  try{
    const source=await query.readWorkflow?.(path,signal);
    if(source)return mapping(mapping(parse(source))?.jobs);
  }catch{return;}
}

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
    .replace(/\b([\w.-]*(?:token|secret|password|api[_-]?key|credential)["']?\s*[:=]\s*)(?:\[credential redacted\]|"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi,'$1'+masked);
}

async function logTail(response:Response,env:NodeJS.ProcessEnv):Promise<Pick<CiJobEvidence,'tail'|'logGap'>> {
  if (!response.ok || !response.body) return {};
  const reader=response.body.getReader(), tail=Buffer.alloc(tailBytes);
  let total=0;
  let logGap:string|undefined;
  for (;;) {
    const chunk=await reader.read().catch(()=>undefined);
    if(!chunk){
      logGap='Log reading stopped before the end of the response.';
      break;
    }
    const {value,done}=chunk;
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
    if (total>16*1024*1024) { await reader.cancel(); return {}; }
  }
  const offset=total%tailBytes;
  const text=(total<=tailBytes?tail.subarray(0,total):Buffer.concat([tail.subarray(offset),tail.subarray(0,offset)])).toString('utf8');
  const start=total>tailBytes?text.indexOf('\n')+1:0;
  const end=logGap?text.lastIndexOf('\n')+1:text.length;
  const lines=total>tailBytes&&!start?'':text.slice(start,end);
  const redacted=maskedLog(lines,env).trimEnd().split('\n').slice(-20).join('\n');
  if(!logGap)return redacted?{tail:redacted.slice(-1400)}:{};
  // An interrupted stream can end mid-line. Keep whole lines at both bounds.
  const cutoff=redacted.length>1400?redacted.indexOf('\n',redacted.length-1401):undefined;
  const complete=cutoff===-1?'':redacted.slice(cutoff===undefined?0:cutoff+1);
  return {...(complete?{tail:complete}:{}),logGap};
}

export function githubActionsCi(fetcher:typeof fetch=fetch,env:NodeJS.ProcessEnv=process.env) {
  const token=()=>env.GH_TOKEN?.trim()||env.GITHUB_TOKEN?.trim();
  const read=async(repository:string,path:string,signal:AbortSignal)=>{
    const bearer=token();
    const options:RequestInit={signal,redirect:'manual',
      headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',...(bearer?{Authorization:`Bearer ${bearer}`}:{})}};
    const response=await fetcher(`${api}/repos/${repository}/actions${path}`,options);
    // A renamed or transferred repository answers with its address by ID (#1047). The token goes to no other host.
    const moved=response.status===301?response.headers.get('location'):undefined;
    if(!moved?.startsWith(api+'/'))return response;
    await response.body?.cancel();
    return fetcher(moved,options);
  };
  const runsPath=({workflow,branch,candidate}:Omit<CiRunQuery,'candidate'|'readWorkflow'|'repository'>&{candidate?:string})=>{
    const filters=new URLSearchParams({branch,event:'push',per_page:'20'});
    if(candidate)filters.set('head_sha',candidate);
    return `/workflows/${encodeURIComponent(workflow)}/runs?${filters}`;
  };
  const activeStatuses=new Set(['queued','in_progress','requested','waiting','pending']);
  const runActivity=async (query:Omit<CiRunQuery,'candidate'|'readWorkflow'>&{candidate?:string},signal:AbortSignal)=>{
    const response=await read(query.repository,runsPath(query),signal);
    if(!response.ok){await response.body?.cancel();return;}
    const listing=await response.json();
    const rows=listing?.workflow_runs;
    if(!Array.isArray(rows)||listing.total_count!==rows.length||rows.some(row=>
      row?.head_branch!==query.branch||row.event!=='push'||!positiveInt(row.id)||!positiveInt(row.run_attempt)||
      typeof row.head_sha!=='string'||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(row.head_sha)||
      query.candidate&&row.head_sha!==query.candidate||row.status!=='completed'&&!activeStatuses.has(row.status)))return;
    return rows.length?'active' as const:'absent' as const;
  };

  async function inspect(query:CiRunQuery,known:CiRun|undefined,cancel:AbortSignal):Promise<CiInspection> {
    const {repository,branch,candidate}=query;
    const signal=AbortSignal.any([cancel,AbortSignal.timeout(requestTimeout)]);
    const get=(path:string)=>read(repository,path,signal);
    const unavailable=(reason:string,run=known):Extract<CiInspection,{status:'unavailable'}>=>
      ({status:'unavailable',reason,...(run?{run}:{})});
    let active=known;
    try {
      const response=await get(known?`/runs/${known.id}`:runsPath(query));
      if (!response.ok) {
        await response.body?.cancel();
        return unavailable(`GitHub Actions could not read the configured workflow run (HTTP ${response.status}).`);
      }
      const data=await response.json();
      const matches=(row:any)=>row?.head_sha===candidate&&row.head_branch===branch&&row.event==='push'&&positiveInt(row.id)&&positiveInt(row.run_attempt);
      const row=known?(data?.id===known.id&&matches(data)&&data.run_attempt>=known.attempt?data:undefined):(data?.workflow_runs??[]).find(matches);
      if (!row) return known?unavailable('GitHub Actions could not confirm the same branch and commit for the recorded run.'):{status:'pending'};
      const github=typeof row.status==='string'?{status:row.status,
        ...(typeof row.conclusion==='string'?{conclusion:row.conclusion}:{}),
        ...(typeof row.run_started_at==='string'?{startedAt:row.run_started_at}:{})}:undefined;
      const run=active={id:row.id,attempt:row.run_attempt,url:`https://github.com/${repository}/actions/runs/${row.id}`,
        ...(github?{github}:{})};
      if (row.status!=='completed') return {status:'pending',run,...(row.status==='in_progress'?{}:{queued:true})};
      const conclusion=row.conclusion;
      if (conclusion==='success') return {status:'passed',conclusion,run};
      const completedUnavailable=(reason:string):Extract<CiInspection,{status:'unavailable'}>=>
        ({...unavailable(reason,run),completed:true});
      const failedJobs:GitHubJob[]=[];
      let complete=true;
      const gaps:string[]=[];
      try {
        for (let page=1; page<=5; page++) {
          const listed=await get(`/runs/${run.id}/attempts/${run.attempt}/jobs?per_page=100&page=${page}`);
          if (!listed.ok) { await listed.body?.cancel(); throw Error('Job list unavailable'); }
          const {jobs:items}=await listed.json();
          if (!Array.isArray(items)) throw Error('Job list unavailable');
          failedJobs.push(...items.filter(job=>failedConclusions.includes(job?.conclusion)));
          if (items.length<100) break;
          if (page===5) {
            complete=false;
            gaps.push('Job evidence was limited to the first 500 jobs.');
          }
        }
      } catch {
        complete=false;
        gaps.push('GitHub Actions did not return the full job list.');
      }
      if(!failedJobs.length)gaps.push('Failed job details unavailable.');
      const exportCheck=!!query.readWorkflow;
      const timeoutCancellation=exportCheck&&conclusion==='cancelled'&&failedJobs.some(job=>
        job.conclusion==='timed_out'||failedSteps(job).some(step=>step.conclusion==='timed_out'));
      if(timeoutCancellation)gaps.push('GitHub Actions reported an execution timeout.');
      let setupFailure=false;
      let projectFailure=false;
      if(exportCheck&&complete&&failedJobs.length&&!cancel.aborted&&
        (conclusion==='failure'||conclusion==='timed_out'||timeoutCancellation)){
        const definitions=await exportedJobs(query,row.path,cancel);
        if(!definitions)gaps.push('The exported workflow definition was unavailable for classifying the failed steps.');
        else if(!cancel.aborted){
          const kinds=failedJobs.map(job=>failureKind(job,definitions));
          if(kinds.includes(undefined))gaps.push('Could not match every failed job to its first failing step in the exported workflow.');
          setupFailure=kinds.includes('setup')&&kinds.every(kind=>kind==='setup'||kind==='gate');
          projectFailure=kinds.includes('project');
        }
      }
      const label=(value:unknown)=>typeof value==='string'?maskedLog(value,env).replace(/\s+/g,' ').trim().slice(0,150):'';
      const readJob=async (job:GitHubJob):Promise<CiJobEvidence>=>{
        const name=label(job.name)||(positiveInt(job.id)?`Job ${job.id} (name unavailable)`:'Job name and ID unavailable');
        const steps=failedSteps(job)
          .map(step=>label(step.name)||(positiveInt(step.number)?`Step ${step.number} (name unavailable)`:'Step name unavailable'));
        const evidence={name,...(positiveInt(job.id)?{id:job.id}:{}),...(steps.length?{steps}:{})};
        if(!positiveInt(job.id))return evidence;
        const stopped={...evidence,logGap:'Log reading stopped before a response was available.'};
        if(signal.aborted)return stopped;
        try {
          let log=await get(`/jobs/${job.id}/logs`);
          if(log.status===302){
            const location=log.headers.get('location');
            await log.body?.cancel();
            if(!location)return evidence;
            const signed=new URL(location);
            if(signed.protocol!=='https:'||signed.username||signed.password)return evidence;
            log=await fetcher(signed,{signal,redirect:'error'});
          }
          return {...evidence,...await logTail(log,env)};
        }catch{return signal.aborted?stopped:evidence;}
      };
      const jobs:CiJobEvidence[]=[];
      const beforeLogs=cancel.aborted;
      for(let index=0;index<failedJobs.length;index+=logConcurrency)
        jobs.push(...await Promise.all(failedJobs.slice(index,index+logConcurrency).map(readJob)));
      const deadlineEvidence=():CiInspection=>({...completedUnavailable(['The public CI wait deadline expired while reading job evidence.',
        ...gaps].join(' ')),jobs,...(conclusion==='cancelled'?{conclusion}:{})});
      const logsInterrupted=exportCheck&&!beforeLogs&&cancel.aborted;
      if(logsInterrupted)gaps.push('The public CI wait deadline expired while reading job logs.');
      else if(exportCheck&&cancel.aborted)return deadlineEvidence();
      else cancel.throwIfAborted();
      if(exportCheck&&conclusion==='cancelled'&&!timeoutCancellation)
        return {...completedUnavailable(['GitHub Actions cancelled the run. Job metadata did not establish a timeout.',...gaps].join(' ')),
          conclusion:'cancelled',jobs};
      if (!timeoutCancellation&&!['failure','timed_out','action_required','neutral','skipped'].includes(conclusion))
        return {...completedUnavailable(['GitHub Actions did not complete the run. Waiting for the service or a new attempt of the same run.',
          ...gaps].join(' ')),jobs};
      if(!setupFailure&&!projectFailure&&!timeoutCancellation&&!(exportCheck&&conclusion==='timed_out')&&
        complete&&failedJobs.length&&failedJobs.every(job=>runnerConclusions.includes(job.conclusion??'')))
        return {...completedUnavailable(['GitHub Actions lost or cancelled its runners. Waiting for the service or a new attempt of the same run.',
          ...gaps].join(' ')),jobs};
      // An exhausted deadline cannot start a setup retry that would replace this failure with unavailable.
      return {status:'failed',conclusion,run,jobs,...(setupFailure&&!logsInterrupted?{setupFailure:true}:{}),...(gaps.length?{reason:gaps.join(' ')}:{})};
    } catch {
      cancel.throwIfAborted();
      return unavailable('GitHub Actions is unavailable. Waiting to read the same workflow run.',active);
    }
  }
  return {repository:githubRepository,inspect,runActivity} satisfies CiProvider&{runActivity:typeof runActivity};
}
