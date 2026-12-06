import {execFile} from 'node:child_process';
import {projectGitEnvironment} from './project-git-environment.ts';
import {devNull} from 'node:os';
import {dirname} from 'node:path';
import {promisify} from 'node:util';
import {GitDelivery} from './git.ts';
import {ciBranch,parseCiCheck,type CiDestination,type CiInspection,type CiReceipt,type CiRequest,type CiRun} from './ci-check.ts';
import {samePath} from './path-identity.ts';
import {assertNotFactoryRepository} from './self-target.ts';
import {FactoryStore} from './store.ts';
import {installedGit} from './windows-long-paths.ts';

export interface CiRunQuery {repository:string; workflow:string; branch:string; candidate:string}

export interface CiProvider {
  repository(pushUrl:string):string|undefined;
  inspect(query:CiRunQuery,run:CiRun|undefined,signal:AbortSignal):Promise<CiInspection>;
}

const execute=promisify(execFile);
const commitHash=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const identityPattern=/^[a-f0-9-]{36}$/;

function checkedBranch(request:CiRequest) {
  const check=parseCiCheck(request.check);
  const branch=ciBranch(check,request.identity);
  if (!identityPattern.test(request.identity)||!commitHash.test(request.candidate)||!commitHash.test(request.base)||
    branch.toLowerCase()===request.target.toLowerCase()) throw Error('Invalid CI branch or candidate');
  return branch;
}

export function remoteCi(provider:CiProvider) {
  async function resolve(request:CiRequest):Promise<CiDestination|{reason:string}> {
    try {
      const branch=checkedBranch(request);
      assertNotFactoryRepository(request.repo,undefined,false,request.state&&dirname(request.state));
      const git=new GitDelivery();
      const common=async (cwd:string)=>git.command(cwd,'rev-parse','--path-format=absolute','--git-common-dir');
      if (!samePath(await common(request.repo),await common(request.cwd))) return {reason:'CI candidate belongs to a different repository.'};
      await git.command(request.repo,'check-ref-format',`refs/heads/${branch}`);
      const urls=(await git.command(request.repo,'remote','get-url','--push','--all','--',request.check.remote)).split(/\r?\n/);
      const url=urls[0]!;
      const repository=urls.length===1&&provider.repository(url);
      return repository?{url,repository}:{reason:'The configured CI remote must have exactly one push URL supported by its provider.'};
    } catch { return {reason:'Could not resolve the configured CI remote and candidate branch.'}; }
  }

  async function transport({repo}:CiRequest,destination:CiDestination,signal:AbortSignal) {
    if (provider.repository(destination.url)!==destination.repository) throw Error('Invalid CI destination');
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GCM_TRACE/i.test(key)));
    const command=async (...args:string[])=>{
      const {stdout}=await execute(installedGit(repo),['--no-replace-objects','-c','core.longpaths=true',
        '-c',`core.hooksPath=${devNull}`,'-c','http.followRedirects=false',...args],{cwd:repo,signal,windowsHide:true,
        maxBuffer:256*1024,timeout:15_000,env:projectGitEnvironment(env,{GIT_TERMINAL_PROMPT:'0',GCM_INTERACTIVE:'never'})});
      return stdout.trim();
    };
    // The named remote's push URL is already expanded. Reject a second rewrite of that literal URL.
    const rules=await command('config','--null','--get-regexp','^url\\..*\\.(insteadof|pushinsteadof)$')
      .catch(error=>{if(error.code===1)return '';throw error;});
    if(rules.split('\0').some(rule=>{
      const newline=rule.indexOf('\n');
      return newline>=0&&destination.url.startsWith(rule.slice(newline+1));
    }))throw Error('The CI push URL has another Git URL rewrite');
    return {read:async (ref:string)=>{
      const line=await command('ls-remote','--refs','--',destination.url,ref);
      if (!line) return;
      const [sha,name]=line.split('\t');
      if (!sha||!commitHash.test(sha)||name!==ref) throw Error('CI branch lookup returned another ref');
      return sha;
    },push:(lease:string,refspec:string)=>command('push','--no-follow-tags','--no-recurse-submodules','--no-verify',
      `--force-with-lease=${lease}`,'--',destination.url,refspec)};
  }

  async function push(request:CiRequest,destination:CiDestination,signal:AbortSignal):Promise<string|undefined> {
    try {
      const ref=`refs/heads/${checkedBranch(request)}`;
      const current=await resolve(request);
      if ('reason' in current||current.url!==destination.url) return 'The configured CI remote changed before publication.';
      if (await new GitDelivery().candidate(request.cwd)!==request.candidate) return 'The locally verified candidate changed before CI publication.';
      if(request.state)await retryCleanup(request.state,request,current,signal);
      const git=await transport(request,destination,signal);
      const existing=await git.read(ref);
      if (existing===request.candidate) return; // The activity may have lost the acknowledgement of its own push.
      if (existing) return 'The temporary CI branch is owned by another revision.';
      await git.push(`${ref}:`,`${request.candidate}:${ref}`);
    } catch {
      signal.throwIfAborted();
      return 'Could not push the locally verified candidate to the configured CI remote.';
    }
  }

  async function remove(request:CiRequest,destination:CiDestination,signal:AbortSignal):Promise<string|undefined> {
    try {
      const ref=`refs/heads/${checkedBranch(request)}`;
      assertNotFactoryRepository(request.repo,undefined,false,request.state&&dirname(request.state));
      const git=await transport(request,destination,signal);
      const existing=await git.read(ref);
      if (!existing) return;
      if (existing!==request.candidate) return 'The temporary CI branch now points to another revision. Its owner must review it.';
      await git.push(`${ref}:${request.candidate}`,`:${ref}`);
    } catch {
      signal.throwIfAborted();
      return 'Could not confirm removal of the temporary CI branch.';
    }
  }

  async function cleanup(request:CiRequest,destination:CiDestination,signal:AbortSignal):Promise<string|undefined> {
    if(!request.state)return remove(request,destination,signal);
    const store=new FactoryStore(request.state);
    try {
      checkedBranch(request);
      store.rememberCiBranch({request,destination});
      const failure=await remove(request,destination,signal);
      if(!failure)store.forgetCiBranch(request.identity);
      return failure;
    } finally {store.close();}
  }

  async function retryCleanup(state:string,{repo,identity,check}:CiRequest,destination:CiDestination,signal:AbortSignal):Promise<void> {
    const store=new FactoryStore(state);
    try {
      const retrySignal=AbortSignal.any([signal,AbortSignal.timeout(8000)]);
      for(const {request,destination:saved} of store.pendingCiBranches(repo)){
        if(retrySignal.aborted)break;
        if(request.identity===identity||request.check.remote!==check.remote||request.check.branchPrefix!==check.branchPrefix||
          saved.url!==destination.url||saved.repository!==destination.repository)continue;
        const failure=await remove(request,destination,retrySignal).catch(()=>{
          signal.throwIfAborted();
          return 'CI branch removal was not confirmed.';
        });
        if(!failure)store.forgetCiBranch(request.identity);
      }
    } finally {store.close();}
  }

  function inspect(request:CiRequest,destination:CiDestination,run:CiRun|undefined,signal:AbortSignal) {
    return provider.inspect({repository:destination.repository,workflow:request.check.workflow,
      branch:checkedBranch(request),candidate:request.candidate},run,signal);
  }

  return {resolve,push,inspect,cleanup};
}

export function ciEvidenceText(receipt:CiReceipt):string {
  const {check,candidate,branch,conclusion,run,jobs,reason}=receipt;
  const status=conclusion==='queued'?'was still queued at the wait deadline':`concluded ${conclusion}`;
  return [`Remote CI check ${check.name} on ${candidate} (${branch}) ${status}.`,run?.url,reason,
    ...jobs?.map(job=>`Failed job: ${job.name}\n`+(job.tail?job.tail.split('\n').map(line=>'    '+line).join('\n'):'    Log tail unavailable.'))??[],
  ].filter(Boolean).join('\n\n');
}
