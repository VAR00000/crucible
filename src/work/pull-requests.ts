import {execFile} from 'node:child_process';
import {isDeepStrictEqual,promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import type {FactoryStore,Intake} from '../store.ts';
import {pullRequestSentence,pullRequestView,pullRequestWords,type RequestedPullRequest} from '../contracts/pull-request.ts';
import {superagentSees,type SuperagentSight} from '../contracts/superagent-scope.ts';
import {pullRequestAt,pullRequestHost,type HostedPullRequest,type PullRequestHost,type PullRequestResult} from '../project/pull-request.ts';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {installedGit} from '../platform/windows-long-paths.ts';
import {delivered,mainBranchOf,mainBranchRefs} from './delivered-subjects.ts';

const minute=60_000,hour=60*minute,day=24*hour;
type Waits=Map<string,{tries:number;next:number}>;
type Record=RequestedPullRequest;

const execute=promisify(execFile);
const git=async(repo:string,...args:string[])=>(await execute(installedGit(repo),args,{cwd:repo,windowsHide:true,timeout:10_000,maxBuffer:16*1024*1024,
  env:projectGitEnvironment(process.env,{GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'})})).stdout.trim();

const withState=(record:Record,found:HostedPullRequest,now:number):Record=>{
  const {problem:_problem,landed:_landed,...known}=record;
  return {...known,url:found.url,state:found.state,since:known.state===found.state&&known.since?known.since:found.ended??new Date(now).toISOString()};
};

/** When the goal's last ticket was delivered, and the commits that were. */
function deliveryOf(store:FactoryStore,intake:Intake):{at:number;commits:string[]}|undefined{
  const commits=delivered(store,intake).map(item=>item.commit);
  const times=store.tickets(intake.id).flatMap(({settlement})=>settlement?.outcome==='Delivered'&&!settlement.pending?[Date.parse(settlement.at)]:[]).filter(Number.isFinite);
  return commits.length&&times.length?{at:Math.max(...times),commits}:undefined;
}

/**
 * The branch to ask the host about, and whether the main branch of origin has this delivery. The delivery branch itself comes first, also
 * after a merge that removed it. Otherwise it is the only branch that holds the work, now or when it was last seen. Several say nothing
 * about which pull request was meant, because later work starts from there too.
 */
async function branchOf(repo:string,target:string,commits:string[],remembered?:string):Promise<{name?:string;seen?:true;landed:boolean}>{
  const refs=await git(repo,...mainBranchRefs),{main}=mainBranchOf(refs);
  const holding=(await Promise.all(commits.map(commit=>git(repo,'for-each-ref','--format=%(refname)','--contains',commit,'refs/remotes/origin'))))
    .map(found=>found.split(/\r?\n/).filter(Boolean).map(ref=>ref.slice('refs/remotes/origin/'.length)).filter(name=>name!=='HEAD'));
  const branches=holding[0]!.filter(name=>holding.every(names=>names.includes(name))),landed=main!==undefined&&branches.includes(main),own=target!==main;
  if(own&&branches.includes(target))return {name:target,seen:true,landed};
  if(remembered)return {name:remembered,...(branches.includes(remembered)?{seen:true as const}:{}),landed};
  if(!landed&&main!==undefined&&branches.length===1)return {name:branches[0]!,seen:true,landed};
  // Where it stands in origin without this work, nobody pushed the work there.
  const behind=refs.split(/\r?\n/).some(line=>line.trim()==='refs/remotes/origin/'+target);
  return {...(own&&!behind?{name:target}:{}),landed};
}

/**
 * The pull request of this delivery. While its branch holds work that main lacks, that is the open one. Otherwise an open one is for later
 * work, and it is the first that was merged after the delivery. One that ended before the delivery brought something else.
 */
async function find(host:PullRequestHost,branch:string,deliveredAt:number,waiting:boolean):Promise<PullRequestResult<HostedPullRequest|undefined>>{
  const listed=await host.from(branch);
  if(!listed.ok)return listed;
  const open=waiting?listed.value.find(({state})=>state==='open'||state==='draft'):undefined;
  const ended=listed.value.filter(item=>Date.parse(item.ended??'')>=deliveredAt).sort((a,b)=>Date.parse(a.ended!)-Date.parse(b.ended!));
  return {ok:true,value:open??ended.find(({state})=>state==='merged')??ended.at(-1)};
}

/** The record after one look, or undefined while there is nothing to ask the host. */
async function lookUp(store:FactoryStore,intake:Intake,delivery:ReturnType<typeof deliveryOf>,env:NodeJS.ProcessEnv,now:number,signal?:AbortSignal):Promise<PullRequestResult<Record>|undefined>{
  const project=intake.temporalProject??store.project(intake.project),repo=intake.movedTo?.repo??project.repo,record=intake.pullRequest!,options={timeoutMs:30_000,signal};
  if(record.url){
    const at=pullRequestAt(record.url,repo,env,options),read=at&&await at.host.read(at.number);
    return read?.ok?{ok:true,value:withState(record,read.value,now)}:read;
  }
  if(!delivery)return;
  const {name,seen,landed}=await branchOf(repo,project.delivery?.branch??project.target,delivery.commits,record.branch);
  const host=name===undefined?undefined:pullRequestHost(await git(repo,'remote','get-url','origin'),repo,env,options);
  const found=host&&await find(host,name!,delivery.at,!!seen&&!landed);
  if(found&&!found.ok)return found;
  const {problem:_problem,landed:_landed,...known}=record,next={...known,...(seen?{branch:name!}:{})};
  return {ok:true,value:found?.value?withState(next,found.value,now):{...next,...(landed?{landed:true as const}:{})}};
}

/**
 * One pass over the pull requests that are asked for or not merged yet (#1270): it finds one that somebody opened for the delivery, and
 * reads how a known one stands. A host that does not answer changes nothing but the note that says so.
 */
export async function readPullRequests(store:FactoryStore,{waits=new Map(),signal,now=Date.now(),env=process.env}:{waits?:Waits;signal?:AbortSignal;now?:number;env?:NodeJS.ProcessEnv}={}):Promise<void>{
  const awaited=store.awaitedPullRequests();
  for(const intake of awaited){
    if(signal?.aborted)return;
    const {id}=intake,record=intake.pullRequest!,key=id+' '+(record.url??''),delivery=record.url?undefined:deliveryOf(store,intake);
    if(!record.url&&!delivery||(waits.get(key)?.next??0)>now)continue;
    const failed=waits.get(key)?.tries??0,wait=(gap:number,tries=0)=>waits.set(key,{tries,next:now+gap});
    // A closed one can be opened again, and one that nobody opens can still come: both are looked at less and less often. The wish can be
    // much older than the delivery, so a missing one counts from there.
    const from=record.url?Date.parse(record.since??''):Math.max(delivery!.at,Date.parse(record.wanted?.at??'')||0);
    const age=now-(from||now),settled=record.state==='closed'||!record.url;
    wait(age<day?record.state==='closed'?hour:2*minute:!settled||age<30*day?hour:day);
    let result:Awaited<ReturnType<typeof lookUp>>;
    try{result=await lookUp(store,intake,delivery,env,now,signal);}catch{/* The repository is away. The next look comes later. */}
    // A call that the worker's own stop cut short says nothing about the host.
    if(signal?.aborted)return;
    if(!result)continue;
    if(!result.ok)wait(Math.min(hour,2*minute*2**failed),failed+1);
    const next=result.ok?result.value:{...record,problem:result.reason};
    if(!isDeepStrictEqual(next,record))store.recordPullRequest(id,next,{record});
  }
  for(const key of waits.keys())if(!awaited.some(({id,pullRequest})=>key===id+' '+(pullRequest?.url??'')))waits.delete(key);
}

export async function watchPullRequests(store:FactoryStore,signal:AbortSignal,pollMs=30_000):Promise<void>{
  const waits:Waits=new Map();
  while(!signal.aborted){
    try{await readPullRequests(store,{waits,signal});}
    catch(error){if(!signal.aborted)console.warn(`Pull requests: ${String(error)}`);}
    await delay(pollMs,undefined,{signal}).catch(error=>{if(!signal.aborted)throw error;});
  }
}

/** `crucible pull-request`: records that the owner wants one, which one it is, or that none is wanted. */
export async function setPullRequest(store:FactoryStore,id:string,choice:{wanted:true}|{none:true}|{url:string},by:string,sight?:SuperagentSight,env:NodeJS.ProcessEnv=process.env,now=Date.now()):Promise<string>{
  const intake=store.intake(id);
  if(!superagentSees(sight,intake))throw Error('The goal is outside this superagent’s scope.');
  if('none' in choice){
    if(!intake.pullRequest)return 'No pull request was recorded for this goal.';
    store.recordPullRequest(id,undefined);
    return 'This goal no longer shows a pull request. Nothing changed on the host.';
  }
  if('wanted' in choice){
    if(intake.pullRequest?.url)return said(intake.pullRequest);
    store.recordPullRequest(id,{...intake.pullRequest,wanted:intake.pullRequest?.wanted??{at:new Date(now).toISOString(),by}});
    return 'Recorded that the owner wants a pull request for this goal. Crucible does not open it.';
  }
  const repo=intake.movedTo?.repo??(intake.temporalProject??store.project(intake.project)).repo,at=pullRequestAt(choice.url,repo,env);
  if(!at)throw Error('Name the pull request by its address, such as https://github.com/acme/shop/pull/12 or https://dev.azure.com/acme/Shop/_git/shop/pullrequest/12.');
  const read=await at.host.read(at.number);
  if(!read.ok&&'missing' in read&&read.missing)throw Error(`There is no pull request at ${at.url} that the signed-in account can see. ${read.reason}`);
  // The same address again keeps what is known of it, and naming one makes no wish of the owner's.
  const before=store.pullRequest(id),wanted=before?.wanted,kept:Record=before?.url===at.url?before!:{...(wanted?{wanted}:{}),url:at.url};
  const record=read.ok?withState(kept,read.value,now):{...kept,problem:read.reason};
  store.recordPullRequest(id,record);
  return said(record);
}
const said=(record:Record)=>{const view=pullRequestView(record)!;return `${pullRequestSentence(pullRequestWords(view,true))} ${view.url}`;};
