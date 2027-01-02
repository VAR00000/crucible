import {isDeepStrictEqual} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import type {FactoryStore,Intake} from '../store.ts';
import type {Project} from '../project/project.ts';
import {waitsToBeShared} from '../contracts/ticket-binding.ts';
import {pullRequestSentence,pullRequestView,pullRequestWords,type RequestedPullRequest} from '../contracts/pull-request.ts';
import {superagentSees,type SuperagentSight} from '../contracts/superagent-scope.ts';
import {pullRequestAt,type HostedPullRequest,type PullRequestResult} from '../project/pull-request.ts';
import {branchFrom,broughtByMerge,commitOf,lastCommit,mergedSince,pullRequestsOf,type DeliveredRange} from './pull-request-search.ts';
import {releaseTickets,waitsForOthers,type Waits} from './shared-work.ts';
import {closeMergedTickets} from './tickets.ts';
import {delivered} from './delivered-subjects.ts';

const minute=60_000,hour=60*minute,day=24*hour;
type Record=RequestedPullRequest;

/** `before`: a branch, and where it stood in origin before the host was asked. */
const withState=(record:Record,found:HostedPullRequest,now:number,before?:{name:string;commit:string}):Record=>{
  const {problem:_problem,noticed,head:_head,...known}=record;
  return {...known,...(noticed&&known.state===found.state?{noticed}:{}),url:found.url,...(found.head?{head:found.head}:{}),...(found.from?{branch:found.from}:{}),...(found.into?{base:found.into}:{}),...(before?.commit&&before.name===found.from&&found.state!=='merged'?{seen:before.commit}:{}),state:found.state,since:known.state===found.state&&known.since?known.since:found.ended??new Date(now).toISOString()};
};

interface Delivery {/** When the goal's last ticket was delivered. */at:number;/** Since when a pull request can hold work that the team still lacks. */from:number;commits:string[];ranges:DeliveredRange[]}
function deliveryOf(store:FactoryStore,intake:Intake):Delivery|undefined{
  const commits=delivered(store,intake).map(item=>item.commit),tickets=store.tickets(intake.id).filter(({settlement})=>settlement?.outcome==='Delivered'&&!settlement.pending);
  const since=({settlement}:typeof tickets[number])=>Date.parse(settlement!.share?.from??settlement!.at),times=tickets.map(since).filter(Number.isFinite);
  if(!commits.length||!times.length)return;
  const at=Math.max(...times);
  return {at,from:Math.min(at,...tickets.filter(waitsToBeShared).map(since)),commits,
    ranges:tickets.filter(({settlement})=>!settlement!.alreadySatisfied&&!settlement!.unchanged&&lastCommit(settlement!)).map(({settlement})=>settlement!)};
}

/**
 * The pull request that the host has for this delivery, by its branch. While that holds work that main lacks, it is the open one. Otherwise an
 * open one is for later work, and it is the first that was merged after the delivery and is not known to lack all of it. One that ended before
 * the delivery brought something else.
 */
async function lookFor(repo:string,project:Pick<Project,'target'|'delivery'>,{from,commits,ranges}:Delivery,remembered:string|undefined,env:NodeJS.ProcessEnv,signal?:AbortSignal){
  const {listed,...branch}=await pullRequestsOf(repo,project,commits,remembered,env,signal);
  if(!listed?.ok)return {...branch,found:listed};
  const open=branch.seen&&!branch.inMain?listed.value.find(({state})=>state==='open'||state==='draft'):undefined;
  let value=open;
  for(const pull of open?[]:mergedSince(listed.value,from)){
    const brought=await Promise.all(ranges.map(range=>broughtByMerge(repo,pull,range)));
    if(brought.some(held=>held!==false)){value=pull;break;}
  }
  value??=listed.value.filter(({state,ended})=>state==='closed'&&Date.parse(ended??'')>=from).sort((a,b)=>Date.parse(a.ended!)-Date.parse(b.ended!)).at(-1);
  return {...branch,found:{ok:true as const,value}};
}

/** Where the branch of a goal's pull request stands in origin, as far as the branch is known. */
async function branchNow(store:FactoryStore,intake:Intake):Promise<{name:string;commit:string}>{
  const project=intake.temporalProject??store.project(intake.project),name=branchFrom(project,intake.pullRequest);
  return {name,commit:await commitOf(intake.movedTo?.repo??project.repo,'refs/remotes/origin/'+name)};
}

/** The record after one look, or undefined while there is nothing to ask the host. */
async function lookUp(store:FactoryStore,intake:Intake,delivery:Delivery|undefined,env:NodeJS.ProcessEnv,now:number,signal?:AbortSignal):Promise<PullRequestResult<Record>|undefined>{
  const project=intake.temporalProject??store.project(intake.project),repo=intake.movedTo?.repo??project.repo,record=intake.pullRequest??{},options={timeoutMs:30_000,signal};
  const before=await branchNow(store,intake);
  if(record.url){
    const at=pullRequestAt(record.url,repo,env,options),read=at&&await at.host.read(at.number);
    if(!read?.ok)return read;
    const next=withState(record,read.value,now,before);
    // Somebody may have opened another one in its place.
    const other=next.state==='closed'&&delivery?await lookFor(repo,project,delivery,record.branch,env,signal):undefined;
    if(!other?.found?.ok||!other.found.value||other.found.value.state==='closed'||other.found.value.url===next.url)return {ok:true,value:next};
    return {ok:true,value:withState({...(record.wanted?{wanted:record.wanted}:{}),...(record.branch?{branch:record.branch}:{})},other.found.value,now,before)};
  }
  if(!delivery||record.declined)return;
  const {name,seen,found}=await lookFor(repo,project,delivery,record.branch,env,signal);
  if(found&&!found.ok)return found;
  const {problem:_problem,...known}=record,next={...known,...(seen?{branch:name!}:{})};
  return {ok:true,value:found?.value?withState(next,found.value,now,before):next};
}

/**
 * One pass over the pull requests that are asked for or not merged yet, and over the goals whose work the team still lacks (#1270): it finds one that somebody opened for the delivery, and
 * reads how a known one stands. A host that does not answer changes nothing but the note that says so.
 */
export async function readPullRequests(store:FactoryStore,{waits=new Map(),signal,now=Date.now(),env=process.env}:{waits?:Waits;signal?:AbortSignal;now?:number;env?:NodeJS.ProcessEnv}={}):Promise<void>{
  const awaited=store.awaitedPullRequests();
  // Somebody can open one without a word to Crucible.
  for(const id of new Set(store.waitingShares().flatMap(({intake,settlement})=>settlement!.share!.goals?[]:[intake]))){
    const intake=store.intake(id);
    if(!intake.pullRequest?.declined&&intake.pullRequest?.state!=='merged'&&!awaited.some(goal=>goal.id===id))awaited.push(intake);
  }
  const asked=new Set<string>();
  for(const intake of awaited){
    if(signal?.aborted)return;
    const {id}=intake,record=intake.pullRequest??{};
    // A push to its branch is a reason to ask at once: what the merge will hold is known only from before it.
    const stands=record.branch&&record.url?(await branchNow(store,intake)).commit||record.seen||'':'';
    const key=[id,record.url??'',stands].join(' ');asked.add(key);
    const delivery=record.url&&record.state!=='closed'?undefined:deliveryOf(store,intake);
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
    const read=result.ok?result.value:{...record,problem:result.reason};
    const next:Record=(read.state==='merged'||read.state==='closed')&&read.state!==record.state?{...read,noticed:true}:read;
    if(!isDeepStrictEqual(next,record))store.recordPullRequest(id,next,{record:intake.pullRequest});
  }
  for(const key of waits.keys())if(!asked.has(key))waits.delete(key);
}

const reviewTries=3;
/**
 * Asks the reviewers that the project names, once per pull request, when it is open and no draft. Who was asked is recorded, so somebody
 * who is taken off it later is not asked again. What fails is tried twice more; then it stands on the page and the chat hears of it.
 */
export async function askForReviews(store:FactoryStore,{signal,now=Date.now(),env=process.env}:{signal?:AbortSignal;now?:number;env?:NodeJS.ProcessEnv}={}):Promise<void>{
  const projects=new Map(store.projects().map(project=>[project.id,project])),seen=new Set<string>();
  // Newest first: of several goals with one pull request, the one that began to ask goes on with it, otherwise the newest asks.
  const open=store.livePullRequests(new Date(now).toISOString()).reverse();
  for(const {id,project:name,pullRequest,temporalProject,movedTo} of [...open.filter(goal=>goal.pullRequest!.review),...open.filter(goal=>!goal.pullRequest!.review)]){
    if(signal?.aborted)return;
    const record=pullRequest!,url=record.url!,project=projects.get(name),names=project?.reviewers;
    if(seen.has(url)||record.state!=='open'||!names?.length)continue;
    seen.add(url);
    const {review}=record,left=review?.refused?.map(item=>item.name)??(review&&!review.next?[]:names);
    if(!left.length||review&&(!review.next||Date.parse(review.next)>now))continue;
    if(!review&&store.intakes(name).some(other=>other.id!==id&&other.pullRequest?.url===url&&other.pullRequest.review))continue;
    const at=pullRequestAt(url,movedTo?.repo??(temporalProject??project!).repo,env,{timeoutMs:30_000,signal});
    if(!at)continue;
    const result=await at.host.askForReview(at.number,left);
    if(signal?.aborted)return;
    const tries=(review?.tries??0)+1,again=tries<reviewTries,refused=result.ok?result.value.refused:left.map(name=>({name,reason:result.reason}));
    const next:Record={...record,review:{asked:[...review?.asked??[],...(result.ok?result.value.asked:[])],...(refused.length?{refused,tries,
      ...(again?{next:new Date(now+5*minute*4**(tries-1)).toISOString()}:{at:new Date(now).toISOString()})}:{})}};
    store.recordPullRequest(id,next,{record});
  }
}

export async function watchPullRequests(store:FactoryStore,address:string,signal:AbortSignal,pollMs=30_000):Promise<void>{
  const {goalStillRuns}=await import('./temporal-assignment-status.ts');
  const running=(goal:Intake)=>goalStillRuns(store,goal.id,address);
  const waits:Waits=new Map(),shares:Waits=new Map();
  while(!signal.aborted){
    try{await readPullRequests(store,{waits,signal});await askForReviews(store,{signal});await closeMergedTickets(store,{signal,running,waits:shares});}
    catch(error){if(!signal.aborted)console.warn(`Pull requests: ${String(error)}`);}
    await delay(pollMs,undefined,{signal}).catch(error=>{if(!signal.aborted)throw error;});
  }
}

/** `crucible pull-request`: records that the owner wants one, which one it is, or that none is wanted. */
export async function setPullRequest(store:FactoryStore,id:string,choice:{wanted:true}|{none:true}|{url:string},by:string,sight?:SuperagentSight,env:NodeJS.ProcessEnv=process.env,now=Date.now()):Promise<string>{
  const intake=store.intake(id);
  if(!superagentSees(sight,intake))throw Error('The goal is outside this superagent’s scope.');
  if('none' in choice){
    const record=intake.pullRequest,merged=record?.state==='merged';
    if(!record&&!waitsForOthers(store,id))return 'No pull request was recorded for this goal.';
    // The tickets then wait for a push instead. Said again, they close without one.
    if(!await releaseTickets(store,id,!!record?.declined,now)){
      store.recordPullRequest(id,{...(merged?record:{}),declined:true});
      return merged?'The pull request of this goal is merged, and a ticket that it did not hold is not in origin yet. That ticket stays open until its work is pushed. Run this again to close it now.'
        :'This goal no longer shows a pull request. Nothing changed on the host. Its work is not in origin yet, so its tickets stay open until it is pushed. Run this again to close them now.';
    }
    store.recordPullRequest(id,undefined);
    return 'This goal no longer shows a pull request. Nothing changed on the host.';
  }
  if('wanted' in choice){
    if(intake.pullRequest?.url)return said(intake.pullRequest);
    const {declined:_declined,...known}=intake.pullRequest??{};
    store.recordPullRequest(id,{...known,wanted:intake.pullRequest?.wanted??{at:new Date(now).toISOString(),by}});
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
