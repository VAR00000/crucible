import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import type {FactoryStore,Intake} from '../store.ts';
import type {GoalRemarks,HostedRemark,Remark,RemarkPlace} from '../contracts/remarks.ts';
import {openUntilShared,type TicketRef} from '../contracts/ticket-binding.ts';
import {runStartedAt} from '../contracts/temporal-run.ts';
import {redactCredentials} from '../platform/report-output.ts';
import {pullRequestAt} from '../project/pull-request.ts';
import {confirmedTicketRef} from '../project/tracker.ts';
import {trackerFor} from './tickets.ts';

const minute=60_000,hour=60*minute,day=24*hour;
/** How far back the first look at a place goes, so that what was written over a weekend still counts. */
const firstLook=3*day;
/** People often write a remark along with the merge or the close, so the last look comes this long after it. */
const lastWords=2*hour;
/** An end that is older than this is not looked at any more. */
const forgotten=7*day;
/** A stopped ticket waits for an answer, and a goal whose end was never heard of for nothing. Without a word for so long, neither is read on. */
const silent=90*day;
/** A look asks a host more than once, so what comes in meanwhile is asked for again the next time. */
const overlap=2*minute;
const kept=30,longest=1500;
type Waits=Map<string,{next:number;tries:number}>;
interface Place {goal:string;kind:RemarkPlace;url:string;ticket?:TicketRef;/** When something last happened there. */active:number;from:number;/** When the work there ended. */ended?:string;/** It is delivered and open until the team has its work. */waits?:true}

/** Where other people can answer: the tickets and the pull request of work that is not finished or has just ended. Of several goals with one address, the newest hears of it. */
function places(store:FactoryStore,now:number):Place[]{
  const found=new Map<string,Place|undefined>(),moment=(at?:string)=>Date.parse(at??'')||0,after=new Date(now-forgotten).toISOString();
  // Tickets that an earlier version opened have no time of their own.
  const taken=(claimedAt:string|undefined,intake:()=>Intake)=>moment(claimedAt??runStartedAt(intake().temporalAdmission?.runId));
  for(const {intake,ticket,claimedAt,settlement} of store.recentTickets(new Date(now-silent).toISOString())){
    const {url}=ticket!,from=taken(claimedAt,()=>store.intake(intake)),open=!settlement||settlement.pending||openUntilShared({settlement})||settlement.outcome==='Blocked';
    const ended=open?undefined:settlement.closedAt??settlement.at;
    // Work that was called off needs no answer. An earlier delivery that still waits for its pull request does.
    if(settlement?.outcome==='Cancelled'||settlement?.outcome==='Superseded'||ended&&!(moment(ended)>moment(after))){
      if(!found.get(url)?.waits)found.set(url,undefined);
    }else found.set(url,{goal:intake,kind:'ticket',url,ticket:ticket!,from,active:Math.max(from,moment(settlement?.closedAt??settlement?.at)),...(ended?{ended}:{}),...(openUntilShared({settlement})?{waits:true as const}:{})});
  }
  for(const intake of store.livePullRequests(after)){
    const {url,since,state}=intake.pullRequest!,claimed=store.tickets(intake.id).map(({claimedAt})=>taken(claimedAt,()=>intake));
    found.set(url!,{goal:intake.id,kind:'pull-request',url:url!,from:claimed.length?Math.min(...claimed):0,active:moment(since),
      ...(state==='merged'||state==='closed'?{ended:since}:{})});
  }
  return [...found.values()].filter(place=>!!place);
}

async function read(store:FactoryStore,intake:Intake,place:Place,since:string,env:NodeJS.ProcessEnv,signal?:AbortSignal){
  const options={timeoutMs:30_000,signal};
  if(place.kind==='ticket'){
    const tracker=trackerFor(store,intake,{env},options),ref=tracker&&await confirmedTicketRef(tracker,place.ticket!);
    return ref?await tracker!.remarks(ref,since):{ok:false as const,reason:'The ticket no longer belongs to the project\'s tracker.'};
  }
  const project=intake.temporalProject??store.project(intake.project),at=pullRequestAt(place.url,intake.movedTo?.repo??project.repo,env,options);
  return at?await at.host.remarks(at.number,since):{ok:false as const,reason:'Its address is on no known host.'};
}

const clip=(text:string)=>{const said=[...redactCredentials(text)];return said.length>longest?said.slice(0,longest).join('')+'…':said.join('');};

/** What the goal's record says after one look at a place. `known`: how far it was read before, also for an earlier goal. */
function withNews(before:GoalRemarks|undefined,known:GoalRemarks['read'][string]|undefined,{kind,url,ended}:Place,since:string,found:HostedRemark[],now:number):GoalRemarks{
  const fresh=found.filter(({id})=>!known?.ids.includes(id)),last=Math.min(now-overlap,Math.max(0,...found.map(({at})=>Date.parse(at))));
  const until=last>Date.parse(since)?new Date(last).toISOString():since;
  const batch=`${url} ${createHash('sha256').update(JSON.stringify(fresh.map(({id})=>id))).digest('hex').slice(0,16)}`;
  return {read:{...before?.read,[url]:{until,ids:found.filter(({at})=>Date.parse(at)>=Date.parse(until)).map(({id})=>id),
      ...(ended&&now>=Date.parse(ended)+lastWords?{ended}:{})}},
    latest:[...before?.latest??[],...fresh.map(({at,by,text,vote}):Remark=>({place:kind,url,batch,at,by:clip(by).replace(/\s+/g,' ').slice(0,100),text:clip(text),...(vote?{vote}:{})}))].slice(-kept)};
}

/**
 * One pass over the comments and reviews that other people wrote on the open tickets and pull requests. Crucible only records them and
 * tells the chats: they are other people's words, so nothing is done about them before the owner says so.
 */
export async function readRemarks(store:FactoryStore,{waits=new Map(),signal,now=Date.now(),env=process.env}:{waits?:Waits;signal?:AbortSignal;now?:number;env?:NodeJS.ProcessEnv}={}):Promise<void>{
  const cursors=store.remarksRead();
  // What ended is looked at until one look came late enough to have the last words.
  const open=places(store,now).filter(({url,ended,active})=>ended?cursors.get(url)?.ended!==ended:now-Math.max(active,Date.parse(cursors.get(url)?.until??'')||0)<silent);
  for(const place of open){
    if(signal?.aborted)return;
    const {url}=place,wait=waits.get(url);
    if(wait&&wait.next>now)continue;
    const intake=store.intake(place.goal),before=intake.remarks,known=cursors.get(url);
    const since=known?.until??new Date(Math.max(place.from,now-firstLook)).toISOString();
    let result:Awaited<ReturnType<typeof read>>;
    try{result=await read(store,intake,place,since,env,signal);}catch(error){result={ok:false,reason:String(error)};}
    // A call that the worker's own stop cut short says nothing about the host.
    if(signal?.aborted)return;
    if(!result.ok){
      const tries=(wait?.tries??0)+1;
      if(tries===1)console.warn(`Comments on ${url} could not be read: ${result.reason}`);
      waits.set(url,{tries,next:now+Math.min(2*hour,2*minute*2**tries)});
      continue;
    }
    // An answer is most likely soon after something happened. Later a look costs more than it brings.
    const quiet=now-Math.max(place.active,Date.parse(result.value.at(-1)?.at??since)||0);
    waits.set(url,{tries:0,next:now+(quiet<day?place.kind==='ticket'?5*minute:3*minute:quiet<14*day?20*minute:3*hour)});
    const next=withNews(before,known,place,since,result.value,now);
    // Only what is open still needs its place in the record; the first look leaves one too, so a later start reads on from there.
    store.recordRemarks(place.goal,next);
  }
  for(const url of waits.keys())if(!open.some(place=>place.url===url))waits.delete(url);
}

export async function watchRemarks(store:FactoryStore,signal:AbortSignal,pollMs=30_000):Promise<void>{
  const waits:Waits=new Map();
  while(!signal.aborted){
    try{await readRemarks(store,{waits,signal});}
    catch(error){if(!signal.aborted)console.warn(`Comments: ${String(error)}`);}
    await delay(pollMs,undefined,{signal}).catch(error=>{if(!signal.aborted)throw error;});
  }
}
