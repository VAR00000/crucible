import {switchedOffCi,type CiInspection,type CiJobEvidence,type CiRun,type GitHubRunStatus} from './ci-check.ts';
import {logTail,maskedLog} from './ci-log.ts';
import type {CiProvider, CiRunQuery} from './remote-ci.ts';
import {remoteIdentity} from '../project/publication-readback.ts';

const requestTimeout = 12_000;
const logConcurrency = 12;
const positiveInt = (value:unknown):value is number => Number.isSafeInteger(value) && (value as number) > 0;
const pushReasons = ['individualCI','batchedCI'];
const activeStatuses = ['notStarted','postponed','inProgress','cancelling'];
const failedResults = ['failed','canceled','abandoned'];
const timedOut = /ran longer than the maximum time/i;
// These run code of the project. Any other failed task is a tool or a service that did not come up.
const setupTasks = /^(?:Checkout|NodeTool|Use[A-Z]\w*|JavaToolInstaller|GoTool|DotNetCoreInstaller|\w*ToolInstaller|Cache|Download\w*|Publish(?:Pipeline|Build)\w*|NuGetAuthenticate|npmAuthenticate|PipAuthenticate|MavenAuthenticate)$/;

interface TimelineRecord {id?:string;parentId?:string;type?:string;name?:string;identifier?:string;order?:number;
  state?:string;result?:string;queueId?:number;workerName?:string|null;task?:{name?:string}|null;log?:{id?:number}|null;issues?:{type?:string;message?:string}[]|null}
interface FailedJob {record:TimelineRecord;steps:TimelineRecord[]}
interface Definition {id?:number;name?:string;queueStatus?:string;process?:{yamlFilename?:string};repository?:{name?:string}}
interface Pool {id?:number;name?:string;isHosted?:boolean;options?:string}
interface Build {id:number;status:string;result?:string;startTime?:string;sourceBranch?:string;sourceVersion?:string;reason?:string;
  definition?:Definition;queue?:{pool?:Pool};validationResults?:{result?:string;message?:string}[]}

function azureRepository(url:string):string|undefined {
  try {
    if(new URL(url).password)return;
  }catch{/* An SSH address is no URL. */}
  try {
    const identity=remoteIdentity(url);
    if(identity.provider==='azure')
      return [identity.organization,identity.project,identity.repository].map(encodeURIComponent).join('/');
  }catch{return;}
}

const messages=(record:TimelineRecord)=>(record.issues??[]).filter(issue=>issue?.type==='error'&&issue.message).map(issue=>issue.message!);

function failedJobs(records:TimelineRecord[]):FailedJob[] {
  return records.filter(record=>record.type==='Job'&&failedResults.includes(record.result??''))
    .map(record=>({record,steps:records.filter(step=>step.type==='Task'&&step.parentId===record.id&&
      (failedResults.includes(step.result??'')||!step.result&&step.state==='inProgress'))
      .sort((a,b)=>(a.order??Infinity)-(b.order??Infinity))}));
}

/** The service calls a build "inProgress" as soon as a checkpoint of a stage has passed. It runs once one of its jobs does. */
const started=(records:TimelineRecord[])=>records.some(({type,state,result})=>type==='Job'&&(state==='inProgress'||state==='completed'&&result!=='skipped'));

/** What the service calls its state, in the words the dashboard and the receipts already use for GitHub. */
function observed(build:Build,conclusion?:string) {
  return {status:build.status==='completed'?'completed':build.status==='inProgress'||build.status==='cancelling'?'in_progress':'queued',
    ...(conclusion?{conclusion}:{}),...(typeof build.startTime==='string'?{startedAt:build.startTime}:{})};
}

export function azurePipelinesCi(fetcher:typeof fetch=fetch,env:NodeJS.ProcessEnv=process.env) {
  const read=(repository:string,path:string,signal:AbortSignal,accept='application/json',area='build')=>{
    const [organization,project]=repository.split('/');
    const token=env.AZURE_DEVOPS_EXT_PAT?.trim();
    // A missing or expired token answers with a redirect to the sign-in page. The token goes to no other host.
    // Agent pools belong to the organization; under a project the service does not know them.
    const at=path.startsWith('/pools/')?organization:`${organization}/${project}`;
    return fetcher(`https://dev.azure.com/${at}/_apis/${area}${path}${path.includes('?')?'&':'?'}api-version=7.1`,
      {signal,redirect:'manual',headers:{Accept:accept,...(token?{Authorization:'Basic '+Buffer.from(':'+token).toString('base64')}:{})}});
  };
  const buildsPath=(branch:string)=>'/builds?'+new URLSearchParams({branchName:'refs/heads/'+branch,reasonFilter:pushReasons.join(','),
    queryOrder:'queueTimeDescending',$top:'20'});
  const json=async (response:Response)=>{
    if(response.status===200)return response.json();
    await response.body?.cancel();
  };

  const runActivity=async (query:Omit<CiRunQuery,'candidate'|'readWorkflow'>&{candidate?:string},signal:AbortSignal)=>{
    const rows=(await json(await read(query.repository,buildsPath(query.branch),signal)))?.value;
    if(!Array.isArray(rows)||rows.some(row=>row?.sourceBranch!=='refs/heads/'+query.branch||!pushReasons.includes(row.reason)||
      !positiveInt(row.id)||query.candidate&&row.sourceVersion!==query.candidate||
      row.status!=='completed'&&!activeStatuses.includes(row.status)))return;
    return rows.length?'active' as const:'absent' as const;
  };

  const runs=(definition:Definition,workflow:string)=>{
    const file=definition.process?.yamlFilename;
    return typeof file==='string'&&file.replaceAll('\\','/').replace(/^\//,'').toLowerCase()===workflow.toLowerCase();
  };

  const stopped=({id,name,queueStatus}:Definition,repository:string,workflow:string)=>queueStatus==='disabled'||queueStatus==='paused'?
    switchedOffCi(name?maskedLog(name,env).replace(/\s+/g,' ').trim().slice(0,150):workflow,'Azure DevOps',`https://dev.azure.com/${repository.split('/').slice(0,2).join('/')}/_build?definitionId=${id}`,
      queueStatus==='paused'):undefined;
  /** Asked only while no build appears. A disabled pipeline ignores the push. */
  async function switchedOff({repository,workflow}:CiRunQuery,signal:AbortSignal):Promise<CiInspection|undefined> {
    try {
      if(/^\d+$/.test(workflow))return stopped(await json(await read(repository,'/definitions/'+workflow,signal))??{},repository,workflow);
      const listed=(await json(await read(repository,'/definitions?includeAllProperties=true',signal)))?.value;
      const name=decodeURIComponent(repository.split('/')[2]!).toLowerCase();
      const own:Definition[]=Array.isArray(listed)?listed.filter((item:Definition)=>item?.repository?.name?.toLowerCase()===name&&runs(item,workflow)):[];
      // Another pipeline of the same file still starts the build.
      return own.length&&own.every(item=>stopped(item,repository,workflow))?stopped(own[0]!,repository,workflow):undefined;
    }catch{return;}
  }

  const pools=new Map<number,Pool>();
  const timeline=async (repository:string,{id}:Build,signal:AbortSignal):Promise<TimelineRecord[]|undefined>=>{
    const answer=await read(repository,`/builds/${id}/timeline`,signal);
    if(answer.status!==200){await answer.body?.cancel();throw Error(`HTTP ${answer.status}`);}
    const records=(await json(answer))?.records;
    return Array.isArray(records)?records:undefined;
  };
  /** The pool whose machines the build's untaken jobs wait for. Undefined when they name several or the service does not say. */
  async function poolOf(repository:string,build:Build,signal:AbortSignal,records?:TimelineRecord[]):Promise<Pool|undefined> {
    let pool=pools.get(build.id);
    if(pool)return pool;
    // A YAML pipeline chooses the pool per job, so the waiting job knows it better than the build does.
    const queues=new Set((records??await timeline(repository,build,signal).catch(()=>undefined)??[]).filter(record=>record?.type==='Job'&&(record.state==='pending'||record.result==='abandoned'))
      .map(record=>record.queueId).filter(positiveInt));
    if(queues.size>1)return;
    const [queue]=queues;
    pool=queue?(await json(await read(repository,'/queues/'+queue,signal,undefined,'distributedtask')))?.pool as Pool|undefined:build.queue?.pool;
    if(!pool||!positiveInt(pool.id)||typeof pool.name!=='string')return;
    pools.set(build.id,pool);
    return pool;
  }
  const poolName=(pool:Pool)=>maskedLog(pool.name!,env).replace(/\s+/g,' ').trim().slice(0,100);
  /**
   * The pool of a queued build when none of its agents is online. Undefined when the service does not say, for example because the token
   * may not read agent pools: that says nothing about the machines. Hosted and elastic pools start their machines on demand.
   */
  async function offlinePool(repository:string,build:Build,signal:AbortSignal,records?:TimelineRecord[]):Promise<string|false|undefined> {
    try {
      const pool=await poolOf(repository,build,signal,records);
      if(!pool)return;
      if(pool.isHosted||/elastic/i.test(pool.options??''))return false;
      const agents=(await json(await read(repository,`/pools/${pool.id}/agents`,signal,undefined,'distributedtask')))?.value;
      if(!Array.isArray(agents))return;
      return agents.some((agent:{status?:string;enabled?:boolean})=>agent?.status==='online'&&agent.enabled!==false)?false:poolName(pool);
    }catch{return;}
  }

  /** A repository can have several pipelines, so a build counts only when it runs the configured YAML file. */
  async function configured(query:CiRunQuery,build:Build,signal:AbortSignal):Promise<boolean> {
    const id=build.definition?.id;
    if(!positiveInt(id))return false;
    if(/^\d+$/.test(query.workflow))return id===Number(query.workflow);
    const definition=await json(await read(query.repository,'/definitions/'+id,signal));
    if(!definition)throw Error('The pipeline definition is unavailable');
    return runs(definition,query.workflow);
  }

  async function inspect(query:CiRunQuery,known:CiRun|undefined,cancel:AbortSignal):Promise<CiInspection> {
    const {repository,branch,candidate}=query;
    const [organization,project]=repository.split('/');
    const signal=AbortSignal.any([cancel,AbortSignal.timeout(requestTimeout)]);
    const get=(path:string,accept?:string)=>read(repository,path,signal,accept);
    const unavailable=(reason:string,run=known):Extract<CiInspection,{status:'unavailable'}>=>
      ({status:'unavailable',reason,...(run?{run}:{})});
    let active=known;
    try {
      const response=await get(known?'/builds/'+known.id:buildsPath(branch));
      if(response.status!==200){
        await response.body?.cancel();
        const signIn=[203,302,401].includes(response.status);
        return unavailable(signIn?'Azure Pipelines asked for a sign-in. Set AZURE_DEVOPS_EXT_PAT to a token that may read builds.':
          `Azure Pipelines could not read the configured pipeline's run (HTTP ${response.status}).`);
      }
      const data=await response.json();
      const matches=(row:any):row is Build=>row?.sourceVersion===candidate&&row.sourceBranch==='refs/heads/'+branch&&
        pushReasons.includes(row.reason)&&positiveInt(row.id)&&typeof row.status==='string';
      let build:Build|undefined;
      if(known){
        if(data?.id!==known.id||!matches(data))
          return unavailable('Azure Pipelines could not confirm the same branch and commit for the recorded run.');
        build=data;
      }else for(const row of data?.value??[])if(matches(row)&&await configured(query,row,signal)){
        build=row;
        break;
      }
      if(!build)return await switchedOff(query,signal)??{status:'pending'};
      // Running failed jobs again keeps the build's ID, so an Azure run has one attempt.
      const located={id:build.id,attempt:1,url:`https://dev.azure.com/${organization}/${project}/_build/results?buildId=${build.id}`};
      if(build.status!=='completed'){
        const run:CiRun&{github:GitHubRunStatus}=active={...located,github:observed(build)};
        // Asked only until the first job has started. Without an answer the build's own word counts.
        const records=build.status==='inProgress'&&known?.github?.status!=='in_progress'?
          await timeline(repository,build,signal).catch(()=>undefined):undefined;
        cancel.throwIfAborted();
        if(records&&!started(records))run.github={status:'queued'};
        // A paused pipeline takes the build into its queue and never starts it.
        const paused=build.status!=='inProgress'&&run.github.status==='queued'&&build.definition?stopped(build.definition,repository,query.workflow):undefined;
        if(paused)return {...paused,run};
        if(run.github.status==='queued'){
          const pool=await offlinePool(repository,build,signal,records),before=known?.github?.noMachine;
          cancel.throwIfAborted();
          const noMachine=pool===undefined?before:pool===false?undefined:
            {pool,since:before?.pool===pool?before.since:new Date().toISOString()};
          if(noMachine)run.github.noMachine=noMachine;
        }else pools.delete(build.id);
        return {status:'pending',run,...(run.github.status==='queued'?{queued:true}:{})};
      }
      // Azure DevOps reports a failure that the pipeline itself allows as "partially succeeded". GitHub calls that success.
      if(build.result==='succeeded'||build.result==='partiallySucceeded')
        return {status:'passed',conclusion:'success',run:{...located,github:observed(build,'success')}};
      const label=(value:unknown)=>typeof value==='string'?maskedLog(value,env).replace(/\s+/g,' ').trim().slice(0,300):'';
      const gaps=[...new Set((build.validationResults??[]).filter(item=>item?.result==='error').map(item=>label(item.message)).filter(Boolean))].slice(0,5);
      const invalid=gaps.length>0;
      let failed:FailedJob[]=[],complete=true,records:TimelineRecord[]=[];
      if(!invalid){
        let why='no list in the answer';
        const read=await timeline(repository,build,signal).catch((error:unknown)=>{why=(error as Error).message;return undefined;});
        if(read)failed=failedJobs(records=read);
        else {complete=false;gaps.push(`Azure Pipelines did not return the full job list (${maskedLog(why,env)}).`);}
        if(!failed.length)gaps.push('Failed job details unavailable.');
      }
      const timeout=failed.some(({record})=>messages(record).some(message=>timedOut.test(message)));
      const cancelled=!timeout&&!invalid&&build.result==='canceled';
      const conclusion=timeout?'timed_out':cancelled?'cancelled':'failure';
      const run:CiRun&{github:GitHubRunStatus}=active={...located,github:observed(build,conclusion)};
      const completedUnavailable=(reason:string):Extract<CiInspection,{status:'unavailable'}>=>
        ({...unavailable(reason,run),completed:true});
      const exportCheck=!!query.readWorkflow;
      // A job that ended without a failed step never got an agent, or lost it.
      const lost=!timeout&&complete&&failed.length>0&&failed.every(({steps})=>!steps.length);
      const setupFailure=exportCheck&&complete&&failed.length>0&&!cancelled&&!cancel.aborted&&
        failed.some(job=>job.steps[0])&&failed.every(job=>{
          if(/(?:^|\.)ci\.__default$/.test(job.record.identifier??'')&&failed.length>1)return true; // The gate repeats the others.
          const step=job.steps[0];
          return !!step&&(!step.task?.name||setupTasks.test(step.task.name));
        });
      const readJob=async ({record,steps}:FailedJob):Promise<CiJobEvidence>=>{
        const names=steps.map(step=>label(step.name)||'Step name unavailable');
        const issues=[...new Set([record,...steps].flatMap(messages).map(label).filter(Boolean))].slice(0,5).join('\n').slice(0,1400);
        const evidence={...(record.id?{id:record.id}:{}),name:label(record.name)||'Job name unavailable',
          ...(names.length?{steps:names}:{}),...(issues?{tail:issues}:{})};
        const log=steps.find(step=>positiveInt(step.log?.id))?.log?.id;
        if(!log)return evidence;
        const stopped={...evidence,logGap:'Log reading stopped before a response was available.'};
        if(signal.aborted)return stopped;
        try {return {...evidence,...await logTail(await get(`/builds/${build.id}/logs/${log}`,'text/plain'),env)};}
        catch {return signal.aborted?stopped:evidence;}
      };
      const jobs:CiJobEvidence[]=[];
      const beforeLogs=cancel.aborted;
      for(let index=0;index<failed.length;index+=logConcurrency)
        jobs.push(...await Promise.all(failed.slice(index,index+logConcurrency).map(readJob)));
      const interrupted=exportCheck&&!beforeLogs&&cancel.aborted;
      if(interrupted)gaps.push('The public CI wait deadline expired while reading job logs.');
      else if(exportCheck&&cancel.aborted)
        return {...completedUnavailable(['The public CI wait deadline expired while reading job evidence.',...gaps].join(' ')),jobs,
          ...(cancelled?{conclusion:'cancelled' as const}:{})};
      else cancel.throwIfAborted();
      if(cancelled)return {...completedUnavailable([exportCheck?'Azure Pipelines cancelled the run.':
        'Azure Pipelines did not complete the run. Waiting for the service or a new attempt of the same run.',...gaps].join(' ')),
        ...(exportCheck?{conclusion:'cancelled' as const}:{}),jobs};
      const untaken=lost&&failed.some(({record})=>record.result==='abandoned')&&!records.some(({type,workerName})=>type==='Job'&&workerName);
      if(untaken){
        const pool=await poolOf(repository,build,signal,records).catch(()=>undefined);
        run.github.noMachineTook=pool?{pool:poolName(pool)}:{};
      }
      if(lost)return {...completedUnavailable([`Azure Pipelines had no agent for the run${untaken?' and gave it up':', or lost it'}. Waiting for the service or a new attempt of the same run.`,
        ...new Set(failed.flatMap(({record})=>messages(record)).map(label)),...gaps].join(' ')),jobs};
      return {status:'failed',conclusion,run,jobs,...(setupFailure&&!interrupted?{setupFailure:true}:{}),...(gaps.length?{reason:gaps.join(' ')}:{})};
    }catch{
      cancel.throwIfAborted();
      return unavailable('Azure Pipelines is unavailable. Waiting to read the same run.',active);
    }
  }
  return {repository:azureRepository,inspect,runActivity} satisfies CiProvider&{runActivity:typeof runActivity};
}
