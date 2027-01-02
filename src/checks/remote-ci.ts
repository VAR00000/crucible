import {execFile} from 'node:child_process';
import {addAbortListener} from 'node:events';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {devNull} from 'node:os';
import {dirname} from 'node:path';
import {promisify} from 'node:util';
import {setImmediate as nextTurn,setTimeout as delay} from 'node:timers/promises';
import {GitDelivery} from '../project/git.ts';
import {ciBranch,keptCiBranch,parseCiCheck,slowCiReason,SWITCHED_OFF_CI,type CiCheck,type CiExportResult,type CiExportScope,type CiDestination,type CiInspection,type CiJobEvidence,type CiRequest,type CiRun} from './ci-check.ts';
import {CiExportSetupError,buildCiExport,ciGit,inCiExportScratch,scanCiExport} from './ci-export.ts';
import {ciExportLockWait,withCiExportLock,type ExportLock} from './ci-export-lock.ts';
import {samePath} from '../platform/path-identity.ts';
import {assertNotFactoryRepository} from '../platform/self-target.ts';
import {FactoryStore} from '../store.ts';
import {maskedLog} from './ci-log.ts';
import {commandFailure} from './command-failure.ts';
import {serviceUnreachable} from '../platform/unreachable-service.ts';
import {installedGit} from '../platform/windows-long-paths.ts';

export interface CiRunQuery {
  repository:string;
  workflow:string;
  branch:string;
  candidate:string;
  readWorkflow?:(path:string,signal:AbortSignal)=>Promise<string>;
}

export interface CiProvider {
  /** The repository a push URL names, for the configured service when one is given. */
  repository(pushUrl:string,service?:CiCheck['provider']):string|undefined;
  inspect(query:CiRunQuery,run:CiRun|undefined,signal:AbortSignal):Promise<CiInspection>;
}

/** The provider ended the run without a result that counts. Only a cancelled public export is final. */
const awaitsNewAttempt=(observation:CiInspection)=>observation.status==='unavailable'&&!!observation.completed&&observation.conclusion!=='cancelled';
type ObserveExportRun = (run:CiRun,ended?:boolean)=>void;
type ObserveExportWait = (reason?:string)=>void;

const execute=promisify(execFile);
const commitHash=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const identityPattern=/^[a-f0-9-]{36}$/;

function checkedBranch(request:CiRequest) {
  const check=parseCiCheck(request.check);
  const branch=ciBranch(check,request.identity);
  if (!identityPattern.test(request.identity)||!commitHash.test(request.candidate)||!commitHash.test(request.base)||
    [request.target,check.export?.base].some(value=>branch.toLowerCase()===value?.toLowerCase()))
    throw Error('Invalid CI branch or candidate');
  return branch;
}

const signInRefused=/Authentication failed|could not read (?:Username|Password)|terminal prompts disabled|Invalid (?:username|credentials)|Permission denied \(|returned error: 401/i;
const ruleRefused=/protected branch|rule violations|\bGH0\d\d\b|TF40245\d|push declined|hook declined/i;
const accessRefused=/\bdenied\b|returned error: 403|not permitted|not (?:have|allowed)|\bTF40\d{4}\b|\bneed the Git\b|\bnot found\b|refusing to allow/i;

/** What the repository host answered to the push, in words for the owner. The dashboard reads how each begins (`beforeBuild` in its model). */
export function pushProblem(error:unknown,{repository}:Pick<CiDestination,'repository'>,prefix:string):string {
  const {stderr,killed}=error as {stderr?:string|Buffer;killed?:boolean};
  const service=repository.split('/').length===3?'Azure DevOps':'GitHub', named=decodeURIComponent(repository);
  const lines=maskedLog(String(stderr??''),process.env).split('\n').map(line=>line.trim().replace(/^(?:remote|fatal|error):\s*/i,'')).filter(Boolean);
  // A repository may be called after a time-out, so its name and address say nothing about the cause.
  const said=lines.map(line=>line.replace(/https?:\/\/\S+/g,'').replaceAll(named,''));
  if(killed||said.some(serviceUnreachable))return `Can't push to ${service}, because it can't be reached.`;
  const refused=[
    [signInRefused,'the Git sign-in on the computer that runs Crucible is missing or no longer valid. Sign in to Git again there'],
    [ruleRefused,`a rule of the repository does not allow it. Allow the account that Crucible pushes with to create branches that begin with ${prefix}/`],
    [accessRefused,`the account that Crucible pushes with may not write to ${named}. Give that account the right to write there`],
  ] as const;
  for(const [pattern,cause] of refused){
    const index=said.findIndex(line=>pattern.test(line));
    if(index>=0)return `${service} refuses the push: ${cause}. ${service} said: ${lines[index]!.slice(0,240)}`;
  }
  return 'Could not push the locally verified candidate to the configured CI remote.'+(lines.length?` Git said: ${lines.at(-1)!.slice(0,240)}`:'');
}
class CiRemoteError extends CiExportSetupError {code?:unknown}

function exportDestination(repository:string):CiDestination {
  const parts=repository.split('/');
  return {repository,url:parts.length===3?`https://dev.azure.com/${parts[0]}/${parts[1]}/_git/${parts[2]}`:
    'https://github.com/'+repository+'.git'};
}

export function remoteCi(provider:CiProvider,fixtures:{exportUrl?:(url:string)=>string;denylist?:string}={}) {
  function assertEligible(request:CiRequest) {
    assertNotFactoryRepository(request.repo,undefined,false,request.state&&dirname(request.state),!!request.check.export);
  }

  async function resolve(request:CiRequest,signal?:AbortSignal):Promise<CiDestination|{reason:string}> {
    try {
      const branch=checkedBranch(request);
      assertEligible(request);
      const read=signal?ciGit(request.repo,signal):undefined;
      const git=new GitDelivery();
      const command=async (cwd:string,...args:string[])=>read?(await read(cwd,args)).toString('utf8').trim():git.command(cwd,...args);
      const common=(cwd:string)=>command(cwd,'rev-parse','--path-format=absolute','--git-common-dir');
      if (!samePath(await common(request.repo),await common(request.cwd))) return {reason:'CI candidate belongs to a different repository.'};
      await command(request.repo,'check-ref-format',`refs/heads/${branch}`);
      if (request.check.export) {
        const {repository}=request.check.export;
        return request.state?exportDestination(repository):
          {reason:'Public CI export requires the install state database.'};
      }
      const urls=(await command(request.repo,'remote','get-url','--push','--all','--',request.check.remote)).split(/\r?\n/);
      const url=urls[0]!;
      const repository=urls.length===1&&provider.repository(url,request.check.provider);
      return repository?{url,repository}:{reason:'The configured CI remote must have exactly one push URL supported by its provider.'};
    } catch(error) {
      signal?.throwIfAborted();
      return {reason:commandFailure('Could not resolve the configured CI remote and candidate branch.',{error:(error as Error).message})};
    }
  }

  async function transport({repo,prefix}:{repo:string;prefix:string},destination:CiDestination,signal:AbortSignal,scratch?:string) {
    if (provider.repository(destination.url)!==destination.repository) throw Error('Invalid CI destination');
    const url=(scratch&&fixtures.exportUrl?.(destination.url))??destination.url;
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GCM_TRACE/i.test(key)));
    const command=async (args:string[],mutation=false)=>{
      signal.throwIfAborted();
      // Let a started export mutation settle before cleanup checks the remote ref.
      const {stdout}=await execute(installedGit(repo),['--no-replace-objects','-c','core.longpaths=true',
        '-c',`core.hooksPath=${devNull}`,'-c','http.followRedirects=false',...args],{cwd:scratch??repo,
        signal:mutation&&scratch?undefined:signal,windowsHide:true,
        maxBuffer:256*1024,timeout:15_000,env:projectGitEnvironment(env,{GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never',LC_ALL:'C'})}).catch(error=>{
        signal.throwIfAborted();
        throw Object.assign(new CiRemoteError(pushProblem(error,destination,prefix)),{code:error.code});
      });
      signal.throwIfAborted();
      return stdout.trim();
    };
    // The named remote's push URL is already expanded. Reject a second rewrite of that literal URL.
    const rules=await command(['config','--null','--get-regexp','^url\\..*\\.(insteadof|pushinsteadof)$'])
      .catch(error=>{if(error.code===1)return '';throw error;});
    if(rules.split('\0').some(rule=>{
      const newline=rule.indexOf('\n');
      return newline>=0&&url.startsWith(rule.slice(newline+1));
    }))throw Error('The CI push URL has another Git URL rewrite');
    const list=async (pattern:string)=> {
      const output=await command(['ls-remote','--heads','--refs','--',url,pattern]);
      return output?output.split(/\r?\n/).map(line=>{
        const [sha,ref,extra]=line.split('\t');
        if(!sha||!commitHash.test(sha)||!ref?.startsWith('refs/heads/')||extra!==undefined)
          throw Error('Invalid CI branch lookup');
        return {sha,ref};
      }):[];
    };
    return {list,read:async (ref:string)=>{
      const entries=await list(ref);
      if(!entries.length)return;
      if(entries.length!==1||entries[0]!.ref!==ref)throw Error('CI branch lookup returned another ref');
      return entries[0]!.sha;
    },url,push:(updates:{ref:string;sha:string;candidate?:string}[])=>command([
      'push','--no-follow-tags','--no-recurse-submodules','--no-verify',
      ...updates.map(({ref,sha})=>`--force-with-lease=${ref}:${sha}`),'--',url,
      ...updates.map(({ref,candidate})=>`${candidate??''}:${ref}`),
    ],true)};
  }

  async function sweep(repo:string,{repository,branchPrefix}:CiExportScope,signal:AbortSignal,fix:boolean,scratch:string,
    assertHeld:ExportLock['assertHeld']):Promise<string[]> {
    const remote=await transport({repo,prefix:branchPrefix},exportDestination(repository),signal,scratch);
    const prefix=`refs/heads/${branchPrefix}/`;
    const list=async ()=>(await remote.list(prefix+'*')).filter(({ref})=>ref.startsWith(prefix));
    let branches=await list();
    if(fix&&branches.length){
      // Check the refs even when a deletion succeeds or its acknowledgement is lost.
      const {attempt}=assertHeld();
      const removable=branches.filter(({ref})=>ref.slice(ref.lastIndexOf('/')+1)!==attempt);
      if(removable.length){
        await remote.push(removable).catch(()=>{});
        branches=await list();
      }
    }
    return branches.map(({ref})=>ref.slice('refs/heads/'.length));
  }

  async function inspectExportScope(store:FactoryStore,scope:CiExportScope,fix:boolean,signal:AbortSignal,
    env:NodeJS.ProcessEnv,wait:boolean,observeWait?:ObserveExportWait,preserveEnded=false):Promise<string[]> {
    const {repository}=scope,repo=dirname(store.filename);
    try{
      let held:string|undefined;
      const branches=await withCiExportLock(repository,env,signal,async ({assertHeld})=>{
        observeWait?.();
        const probe=AbortSignal.any([signal,AbortSignal.timeout(30_000)]);
        const remaining=await inCiExportScratch({state:store.filename},ciGit(repo,probe),probe,
          scratch=>sweep(repo,scope,probe,fix,scratch,assertHeld));
        if(fix&&!remaining.length)store.forgetCiExportScope(scope);
        return remaining;
      },wait,holder=>{
        const since=new Date(holder.started).toISOString();
        const age=Math.max(0,Math.floor((Date.now()-holder.started)/1000));
        held=`Public CI export lock on ${repository} held by ${holder.ticket} (attempt ${holder.attempt}, pid ${holder.pid}, since ${since}, age ${age}s).`;
        observeWait?.(ciExportLockWait(holder));
      },undefined,{preserveEnded});
      if(!branches)return [held??`A public CI export is active on ${repository}.`];
      return branches.map(branch=>`Temporary branch ${branch} on ${repository} is awaiting removal.`);
    }catch{
      signal.throwIfAborted();
      return [`Could not ${fix?'sweep':'list'} temporary CI branches on ${repository}.`];
    }
  }

  async function inspectExports(store:FactoryStore,fix:boolean,signal:AbortSignal,env=process.env,wait=false,
    {preserveEnded=false}={}):Promise<string[]> {
    const notes:string[]=[];
    const scopes=store.ciExportScopes();
    for(const project of store.projects())for(const configured of project.ciChecks??[]){
      if(!configured.export)continue;
      try{
        const check=parseCiCheck(configured);
        scopes.push({repository:check.export!.repository,branchPrefix:check.branchPrefix});
      }catch(error){notes.push(`Could not ${fix?'sweep':'list'} temporary CI branches on ${configured.export.repository}: ${(error as Error).message}`);}
    }
    const seen=new Set<string>();
    for(const scope of scopes){
      const {repository,branchPrefix}=scope;
      const key=repository.toLowerCase()+' '+branchPrefix;
      if(seen.has(key))continue;
      seen.add(key);
      notes.push(...await inspectExportScope(store,scope,fix,signal,env,wait,undefined,preserveEnded));
    }
    return notes;
  }

  async function recoverExports(store:FactoryStore,signal:AbortSignal):Promise<string|undefined> {
    return (await inspectExports(store,true,signal,process.env,true)).join(' ')||undefined;
  }

  async function waitForExport(query:CiRunQuery,signal:AbortSignal,slowRun:string,observeRun?:ObserveExportRun):Promise<CiExportResult> {
    let run:CiRun|undefined;
    const jobs=new Map<number|string,CiJobEvidence>();
    let observation:CiInspection={status:'unavailable',reason:'The CI service did not respond.'};
    for(let interval=1000;!signal.aborted;interval=Math.min(interval*2,30_000)){
      try{
        const interrupted=Promise.withResolvers<never>();
        // Give a cancelled provider read one turn to return evidence it already collected.
        using _listener=addAbortListener(signal,()=>{void nextTurn().then(()=>interrupted.reject(signal.reason));});
        const inspection=Promise.resolve().then(()=>{signal.throwIfAborted();return provider.inspect(query,run,signal);});
        observation=await Promise.race([inspection,interrupted.promise]);
      }
      catch{if(signal.aborted)break;observation={status:'unavailable',reason:'The CI service did not respond.'};}
      if(observeRun&&observation.run?.github&&(observation.status!=='unavailable'||observation.completed)){
        try{observeRun(observation.run,!signal.aborted&&awaitsNewAttempt(observation));}
        catch{/* Presentation evidence cannot affect the check. */}
      }
      if(observation.run){
        if(observation.run.id!==run?.id||observation.run.attempt!==run.attempt)jobs.clear();
        run=observation.run;
      }
      if('jobs' in observation)for(const job of observation.jobs??[]){
        const key=job.id??JSON.stringify(job);
        const previous=jobs.get(key);
        const name=previous&&job.name===`Job ${job.id} (name unavailable)`?previous.name:job.name;
        const steps=[...new Set([...(previous?.steps??[]),...(job.steps??[])])];
        const evidence={...previous,...job,name,...(steps.length?{steps}:{})};
        if(job.tail&&!job.logGap)delete evidence.logGap;
        jobs.set(key,evidence);
      }
      if(observation.status==='passed'||observation.status==='failed')
        return {...observation,...(jobs.size?{jobs:[...jobs.values()]}:{})};
      if(observation.status==='unavailable'&&observation.switchedOff)
        return {status:'unavailable',conclusion:SWITCHED_OFF_CI,reason:observation.reason,...(observation.run?{run:observation.run}:{})};
      if(observation.status==='unavailable'&&observation.conclusion==='cancelled')
        return {...observation,conclusion:'cancelled',...(jobs.size?{jobs:[...jobs.values()]}:{})};
      await delay(interval,undefined,{signal}).catch(error=>{if(!signal.aborted)throw error;});
    }
    const reason=observation.status==='unavailable'?observation.reason:
      'No matching push run appeared before the wait deadline. Check the workflow trigger for the configured branch prefix.';
    const evidence={run,...(jobs.size?{jobs:[...jobs.values()]}:{})};
    if(observation.status==='pending'&&observation.queued)
      return {status:'unavailable',conclusion:'queued',reason:'The configured pipeline was still waiting for a runner at the CI wait deadline.',...evidence};
    if(observation.status==='pending'&&run)
      return {status:jobs.size?'failed':'unavailable',conclusion:'timed_out',reason:slowRun,...evidence};
    return {status:'unavailable',conclusion:'unavailable',reason,...evidence};
  }

  async function runExport(request:CiRequest,deadline:number,signal:AbortSignal,observeRun?:ObserveExportRun,
    observeWait?:ObserveExportWait):Promise<CiExportResult> {
    const unavailable=(reason:string):CiExportResult=>({status:'unavailable',conclusion:'unavailable',reason});
    const started=performance.now(), remaining=deadline-Date.now();
    if(remaining<=0)return unavailable('The public CI wait deadline expired.');
    const attemptSignal=AbortSignal.any([signal,AbortSignal.timeout(remaining)]);
    try{
      const {export:publication,branchPrefix}=parseCiCheck(request.check),state=request.state;
      if(!publication||!state)return unavailable('Public CI export requires the install state database.');
      assertEligible(request);
      const destination=exportDestination(publication.repository);
      const scope={repository:publication.repository,branchPrefix};
      const onDestination=(saved:CiExportScope)=>saved.repository.toLowerCase()===scope.repository.toLowerCase();
      const preflight=new FactoryStore(state);
      try{
        // Sweep other repositories before taking the destination lock so exports never wait on nested locks.
        const notes:string[]=[];
        for(const saved of preflight.ciExportScopes().filter(saved=>!onDestination(saved))){
          notes.push(...await inspectExportScope(preflight,saved,true,attemptSignal,process.env,true,observeWait));
        }
        if(notes.length)return unavailable(notes.join(' '));
      }finally{preflight.close();}
      const result=await withCiExportLock(publication.repository,process.env,attemptSignal,async ({assertHeld,finishAttempt})=>{
        observeWait?.();
        const publishSignal=AbortSignal.any([attemptSignal,AbortSignal.timeout(105_000)]);
        const git=ciGit(request.repo,publishSignal);
        return inCiExportScratch(request,git,publishSignal,async scratch=>{
          let result:CiExportResult;
          let pipelineChangesDropped:string|undefined;
          let cleanup:string|undefined;
          try{
            const ref='refs/heads/'+checkedBranch(request);
            const current=await resolve(request,publishSignal);
            if('reason' in current||(await git(request.cwd,['status','--porcelain','--untracked-files=no','--ignore-submodules=untracked'])).length||
              (await git(request.cwd,['rev-parse','HEAD'])).toString('utf8').trim()!==request.candidate) {
              result=unavailable('The locally verified candidate could not be resolved for public CI.');
            }else{
              const exported=await scanCiExport(request,publication,ref,scratch,git,publishSignal,fixtures.denylist);
              if('status' in exported)result=exported;
              else{
                pipelineChangesDropped=exported.pipelineChangesDropped;
                const sweepStore=new FactoryStore(state);
                try{
                  const retired=sweepStore.ciExportScopes().filter(saved=>onDestination(saved)&&saved.branchPrefix!==branchPrefix);
                  const branches=await sweep(request.repo,scope,publishSignal,true,scratch,assertHeld);
                  let previousBranchesRemain=branches.length>0;
                  for(const saved of retired){
                    const remaining=await sweep(request.repo,saved,publishSignal,true,scratch,assertHeld);
                    if(remaining.length)previousBranchesRemain=true;
                    else sweepStore.forgetCiExportScope(saved);
                  }
                  if(previousBranchesRemain)throw Error('Previous CI branches remain');
                }finally{sweepStore.close();}
                const remote=await transport({repo:request.repo,prefix:branchPrefix},destination,publishSignal,scratch);
                const candidate=await buildCiExport(publication,exported,scratch,remote.url,git);
                const store=new FactoryStore(state);
                try{store.rememberCiExportScope(scope);}
                finally{store.close();}
                assertHeld();
                await remote.push([{ref,sha:'',candidate}]);
                result=await waitForExport({repository:destination.repository,workflow:request.check.workflow,
                  branch:checkedBranch(request),candidate,readWorkflow:async (path,signal)=>{
                    const contents=await ciGit(request.repo,signal)(scratch,['cat-file','blob',`${candidate}:${path}`]);
                    return contents.toString('utf8');
                  }},attemptSignal,slowCiReason(request.check),observeRun);
              }
            }
          }catch(error){
            result=unavailable(error instanceof CiExportSetupError?error.message:'Could not scan or publish the candidate for public CI.');
          }finally{
            // This bounded cleanup holds the lease even when the check is cancelled.
            try{
              finishAttempt();
              const branches=await sweep(request.repo,scope,AbortSignal.timeout(30_000),true,scratch,assertHeld);
              if(branches.length)cleanup=result!.status==='passed'?keptCiBranch(branches.join(', ')):'Temporary CI branches awaiting removal: '+branches.join(', ')+'.';
            }catch{cleanup='Could not confirm removal of the temporary CI branches.';}
          }
          signal.throwIfAborted();
          const reason=[result.reason,pipelineChangesDropped,cleanup]
            .filter(Boolean).join(' ');
          return {...result,...(reason?{reason}:{})};
        });
      },true,holder=>observeWait?.(ciExportLockWait(holder)),{
        attempt:request.identity,ticket:request.ticket??'a local ticket',lifetimeMs:Math.ceil(remaining+300_000-(performance.now()-started)),
      });
      return result??unavailable('Could not lock the public CI destination.');
    }catch{
      signal.throwIfAborted();
      return unavailable(attemptSignal.aborted?'The public CI wait deadline expired.':'Could not prepare the public CI export.');
    }
  }

  async function push(request:CiRequest,destination:CiDestination,signal:AbortSignal):Promise<string|undefined> {
    try {
      if(request.check.export)return 'Public CI exports require a complete export attempt.';
      const ref=`refs/heads/${checkedBranch(request)}`;
      const current=await resolve(request);
      if ('reason' in current||current.url!==destination.url) return 'The configured CI remote changed before publication.';
      if (await new GitDelivery().candidate(request.cwd)!==request.candidate) return 'The locally verified candidate changed before CI publication.';
      if(request.state)await retryCleanup(request.state,request,current,signal);
      const git=await transport({repo:request.repo,prefix:request.check.branchPrefix},destination,signal);
      const existing=await git.read(ref);
      if (existing===request.candidate) return; // The activity may have lost the acknowledgement of its own push.
      if (existing) return 'The temporary CI branch is owned by another revision.';
      await git.push([{ref,sha:'',candidate:request.candidate}]);
    } catch(error) {
      signal.throwIfAborted();
      return error instanceof CiRemoteError?error.message:'Could not push the locally verified candidate to the configured CI remote.';
    }
  }

  async function remove(request:CiRequest,destination:CiDestination,signal:AbortSignal):Promise<string|undefined> {
    try {
      const ref=`refs/heads/${checkedBranch(request)}`;
      assertEligible(request);
      const git=await transport({repo:request.repo,prefix:request.check.branchPrefix},destination,signal);
      const existing=await git.read(ref);
      if (!existing) return;
      if (existing!==request.candidate) return 'The temporary CI branch now points to another revision. Its owner must review it.';
      await git.push([{ref,sha:request.candidate}]);
    } catch {
      signal.throwIfAborted();
      return 'Could not confirm removal of the temporary CI branch.';
    }
  }

  async function cleanup(request:CiRequest,destination:CiDestination,signal:AbortSignal):Promise<string|undefined> {
    if(request.check.export)return 'Public CI exports require a complete export attempt.';
    if(!request.state)return remove(request,destination,signal);
    const store=new FactoryStore(request.state);
    try {
      checkedBranch(request);
      store.rememberCiBranch({request,destination});
      const failure=await remove(request,destination,signal);
      if(!failure)store.forgetCiBranch(request.identity);
      return failure;
    }finally{store.close();}
  }

  async function retryCleanup(state:string,{repo,identity,check}:CiRequest,destination:CiDestination,signal:AbortSignal):Promise<void> {
    const store=new FactoryStore(state);
    try {
      const retrySignal=AbortSignal.any([signal,AbortSignal.timeout(8000)]);
      for(const {request,destination:saved} of store.pendingCiBranches(repo)){
        if(retrySignal.aborted)break;
        if(request.check.export||request.identity===identity||request.check.remote!==check.remote||request.check.branchPrefix!==check.branchPrefix||
          saved.url!==destination.url||saved.repository!==destination.repository)continue;
        const failure=await remove(request,saved,retrySignal).catch(()=>{
          signal.throwIfAborted();
          return 'CI branch removal was not confirmed.';
        });
        if(!failure)store.forgetCiBranch(request.identity);
      }
    } finally {store.close();}
  }

  function inspect(request:CiRequest,destination:CiDestination,run:CiRun|undefined,signal:AbortSignal):Promise<CiInspection> {
    const candidate=request.check.export?destination.candidate:request.candidate;
    if (!candidate || !commitHash.test(candidate)) return Promise.resolve({status:'unavailable',reason:'The CI publication revision is missing.'});
    return provider.inspect({repository:destination.repository,workflow:request.check.workflow,
      branch:checkedBranch(request),candidate},run,signal);
  }

  return {resolve,push,inspect,cleanup,runExport,inspectExports,recoverExports};
}

export {ciEvidenceText} from './ci-check.ts';
