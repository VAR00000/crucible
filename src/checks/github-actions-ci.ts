import {parse} from 'yaml';
import type {GitHubRunStatus} from '../contracts/ci.ts';
import {switchedOffCi,type CiInspection,type CiJobEvidence,type CiRun} from './ci-check.ts';
import type {CiProvider, CiRunQuery} from './remote-ci.ts';
import {logTail,maskCredentials,maskedLog} from './ci-log.ts';

const api = 'https://api.github.com';
const requestTimeout = 12_000;
const logConcurrency = 12;
const positiveInt = (value:unknown):value is number => Number.isSafeInteger(value) && (value as number) > 0;
const failedConclusions = ['failure','timed_out','action_required','startup_failure','stale','cancelled'];
const runnerConclusions = ['startup_failure','stale','cancelled'];
const workflowFile=/^[\w][\w.-]{0,119}\.ya?ml$/;

interface GitHubStep {name?:string;number?:number;conclusion?:string;status?:string}
interface GitHubJob {id?:number;name?:string;status?:string;conclusion?:string;steps?:GitHubStep[];labels?:unknown;runner_id?:number|null;created_at?:string;completed_at?:string}
/** GitHub gives a job up when no runner of your own took it for 24 hours. A person who cancels a waiting run does so sooner. */
const gaveUpAfter=23.5*3_600_000;
/** How long an answer about the runners counts, so that a long wait costs few requests. */
const runnersEvery=60_000;
/** GitHub starts its own machines on demand, so their labels name nothing that can be offline. */
const hostedLabel=/^(?:ubuntu|windows|macos)-/i;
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

export function githubActionsCi(fetcher:typeof fetch=fetch,env:NodeJS.ProcessEnv=process.env) {
  /** Per waiting run: the labels its jobs ask for, and whether a machine with them is online. */
  const waits=new Map<number,{at:number;offline:string|false|undefined}>();
  const runnerLabels=(jobs:GitHubJob[]):string[]|undefined=>{
    const sets=new Map(jobs.flatMap(job=>Array.isArray(job.labels)&&job.labels.length&&job.labels.every(label=>typeof label==='string')
      ?[[JSON.stringify(job.labels),job.labels as string[]] as const]:[]));
    const [labels]=sets.values();
    return sets.size===1&&!labels!.some(label=>hostedLabel.test(label))?labels:undefined;
  };
  const labelNames=(labels:string[])=>maskedLog(labels.join(', '),env).replace(/\s+/g,' ').trim().slice(0,100);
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

  /** Asked only while no run appears. GitHub accepts the push to a switched-off workflow and starts nothing. */
  async function switchedOff({repository,workflow}:CiRunQuery,get:(path:string)=>Promise<Response>):Promise<CiInspection|undefined> {
    try {
      const response=await get('/workflows/'+encodeURIComponent(workflow));
      if(!response.ok){await response.body?.cancel();return;}
      const {state,path}=await response.json();
      if(typeof state!=='string'||!state.startsWith('disabled'))return;
      const file=typeof path==='string'&&workflowFile.test(path.split('/').at(-1)!)?path.split('/').at(-1)!:workflow;
      return switchedOffCi(file,'GitHub',`https://github.com/${repository}/actions/workflows/${file}`);
    }catch{return;}
  }

  async function inspect(query:CiRunQuery,known:CiRun|undefined,cancel:AbortSignal):Promise<CiInspection> {
    const {repository,branch,candidate}=query;
    const signal=AbortSignal.any([cancel,AbortSignal.timeout(requestTimeout)]);
    const get=(path:string)=>read(repository,path,signal);
    const unavailable=(reason:string,run=known):Extract<CiInspection,{status:'unavailable'}>=>
      ({status:'unavailable',reason,...(run?{run}:{})});
    /**
     * The labels that a queued run's jobs wait for, when every runner that has them is offline. Undefined when GitHub does not say, for example
     * because the token may not read the runners, or when the organization can have more of them: that says nothing about the machines.
     */
    const offlineLabels=async (run:CiRun,row:{repository?:{owner?:{type?:string}}}):Promise<string|false|undefined>=>{
      const seen=waits.get(run.id);
      if(seen&&Date.now()-seen.at<runnersEvery)return seen.offline;
      let offline:string|false|undefined;
      try {
        if(row.repository?.owner?.type==='User'){
          const ask=async (path:string,field:string)=>{
            const response=await get(path);
            if(!response.ok){await response.body?.cancel();return;}
            const body=await response.json(),items=body?.[field];
            return Array.isArray(items)&&body.total_count===items.length?items:undefined;
          };
          const jobs=await ask(`/runs/${run.id}/attempts/${run.attempt}/jobs?per_page=100`,'jobs');
          const labels=jobs&&runnerLabels(jobs.filter(job=>job?.status==='queued'));
          const runners=labels&&await ask('/runners?per_page=100','runners');
          const fitting=(runners??[]).filter(runner=>labels!.every(label=>runner?.labels?.some((own:{name?:string})=>own?.name?.toLowerCase()===label.toLowerCase())));
          if(fitting.length)offline=fitting.some(runner=>runner.status==='online')?false:labelNames(labels!);
        }
      }catch{cancel.throwIfAborted();}
      waits.set(run.id,{at:Date.now(),offline});
      return offline;
    };
    const queued=async (run:CiRun&{github?:GitHubRunStatus},row:object):Promise<CiInspection>=>{
      const pool=run.github?.status==='queued'?await offlineLabels(run,row):false,before=known?.github?.noMachine;
      const noMachine=pool===undefined?before:pool===false?undefined:
        {pool,labels:true as const,since:before?.pool===pool?before.since:new Date().toISOString()};
      if(noMachine)run.github!.noMachine=noMachine;
      return {status:'pending',run,queued:true};
    };
    /** Whether no job of the run has started. An answer that does not list every job says nothing. */
    const allJobsWait=async (run:CiRun)=>{
      try {
        const listed=await get(`/runs/${run.id}/attempts/${run.attempt}/jobs?per_page=100`);
        if(!listed.ok){await listed.body?.cancel();return false;}
        const {jobs,total_count:total}=await listed.json();
        return Array.isArray(jobs)&&jobs.length>0&&!(total>jobs.length)&&
          jobs.every(job=>['queued','waiting','pending'].includes(job?.status)||job?.status==='completed'&&job.conclusion==='skipped')&&
          jobs.some(job=>job.status!=='completed');
      }catch{cancel.throwIfAborted();return false;}
    };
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
      if (!row) return known?unavailable('GitHub Actions could not confirm the same branch and commit for the recorded run.'):await switchedOff(query,get)??{status:'pending'};
      const github=typeof row.status==='string'?{status:row.status,
        ...(typeof row.conclusion==='string'?{conclusion:row.conclusion}:{}),
        ...(typeof row.run_started_at==='string'?{startedAt:row.run_started_at}:{})}:undefined;
      const run:CiRun=active={id:row.id,attempt:row.run_attempt,url:`https://github.com/${repository}/actions/runs/${row.id}`,
        ...(github?{github}:{})};
      // GitHub too can call a run "in_progress" while every job still waits, for example after a skipped job. Asked only until one has started.
      if(row.status==='in_progress'&&!(known?.attempt===run.attempt&&known?.github?.status==='in_progress')&&await allJobsWait(run)){
        run.github={status:'queued'};
        return await queued(run,row);
      }
      if (row.status!=='completed'&&row.status!=='in_progress') return await queued(run,row);
      waits.delete(run.id);
      if (row.status!=='completed') return {status:'pending',run};
      const conclusion=row.conclusion;
      if (conclusion==='success') return {status:'passed',conclusion,run};
      const completedUnavailable=(reason:string):Extract<CiInspection,{status:'unavailable'}>=>
        ({...unavailable(reason,run),completed:true});
      const failedJobs:GitHubJob[]=[];
      let complete=true,taken=false;
      const gaps:string[]=[];
      try {
        for (let page=1; page<=5; page++) {
          const listed=await get(`/runs/${run.id}/attempts/${run.attempt}/jobs?per_page=100&page=${page}`);
          if (!listed.ok) { await listed.body?.cancel(); throw Error(`HTTP ${listed.status}`); }
          const {jobs:items}=await listed.json();
          if (!Array.isArray(items)) throw Error('no list in the answer');
          taken||=items.some(job=>job?.runner_id);
          failedJobs.push(...items.filter(job=>failedConclusions.includes(job?.conclusion)));
          if (items.length<100) break;
          if (page===5) {
            complete=false;
            gaps.push('Job evidence was limited to the first 500 jobs.');
          }
        }
      } catch(error) {
        complete=false;
        gaps.push(`GitHub Actions did not return the full job list (${maskCredentials((error as Error).message,process.env)}).`);
      }
      if(!failedJobs.length)gaps.push('Failed job details unavailable.');
      const waited=({created_at:from,completed_at:to}:GitHubJob)=>Date.parse(to??'')-Date.parse(from??'');
      if(complete&&!taken&&run.github&&failedJobs.length&&failedJobs.every(job=>job.conclusion==='cancelled')&&failedJobs.some(job=>waited(job)>=gaveUpAfter)){
        const labels=runnerLabels(failedJobs);
        run.github.noMachineTook=labels?{pool:labelNames(labels),labels:true}:{};
      }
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
