import type {FactoryStore,Intake} from '../store.ts';
import {heldOn} from '../project/delivery-match.ts';
import {GitDelivery} from '../project/git.ts';
import type {Project} from '../project/project.ts';
import {requestedOutcome,waitsToBeShared,type ShareEnd,type TicketBinding,type TicketSettlement,type TicketShare} from '../contracts/ticket-binding.ts';
import {expectsPull,meantForPull,type RequestedPullRequest} from '../contracts/pull-request.ts';
import {mainBranchOf,mainBranchRefs} from './delivered-subjects.ts';
import {broughtByMerge,commitOf,lastCommit,mergedSince,pullRequestsOf,readGit,type DeliveredRange} from './pull-request-search.ts';

// Whether the team has a ticket's work is one fact: `settlement.share` of that ticket. Only this file writes it, from the delivery to the push, the
// merge or the owner's word that ended the wait. What closes the ticket, its board, its comment and the page only read it (WORK-015).

const minute=60_000,hour=60*minute,day=24*hour;
export type Waits=Map<string,{tries:number;next:number}>;
// A yes follows from commits alone, so it stays. A no can also mean that Git failed, so it is asked again.
const found=new Set<string>();

/** The branch of origin where the team finds a goal's work: the project's own or, where a pull request is to bring it further, the one that it goes to, which is main until a pull request is known. */
export const teamBranch=async(repo:string,{target,delivery}:Pick<Project,'target'|'delivery'>,record?:RequestedPullRequest):Promise<string>=>delivery?.integration
  ??(meantForPull(record)?record!.base??await readGit(repo,...mainBranchRefs).then(refs=>mainBranchOf(refs).main,()=>undefined):undefined)??target;

/**
 * Whether that branch holds all of this. It reads the branch as this clone knows it, which a push from here updates; `heldOn` decides. Undefined
 * where the repository has no origin, so nobody else waits for it.
 */
export async function sharedWork(repo:string,project:Pick<Project,'target'|'delivery'>,delivered:DeliveredRange,record?:RequestedPullRequest):Promise<boolean|undefined>{
  const remotes=await readGit(repo,'remote').catch(()=>'');
  if(!remotes.split(/\r?\n/).includes('origin'))return;
  const head=await commitOf(repo,'refs/remotes/origin/'+await teamBranch(repo,project,record)),candidate=lastCommit(delivered);
  if(!head||!candidate)return false;
  const key=[repo,head,candidate,...delivered.deliveredCommits??[]].join(' ');
  if(found.has(key))return true;
  if(await heldOn(repo,[head],candidate,{retained:delivered.deliveredCommits},new GitDelivery())==='missing')return false;
  if(found.size>=4096)found.delete(found.keys().next().value!);
  found.add(key);
  return true;
}

const placeOf=(store:FactoryStore,intake:Intake)=>{const project=intake.temporalProject??store.project(intake.project);return {project,repo:intake.movedTo?.repo??project.repo};};
const write=(store:FactoryStore,{intake,outcome,settlement}:TicketBinding,share:TicketShare)=>store.replaceSettlement(intake,outcome,settlement!,{...settlement!,share});
/** Delivered with a change of its own, and written down. */
const changed=({settlement}:TicketBinding)=>settlement?.outcome==='Delivered'&&!settlement.pending&&!settlement.alreadySatisfied&&!settlement.unchanged&&!!lastCommit(settlement);
/** The goal's tickets that wait for their own work to reach the others. */
const ownWaits=(store:FactoryStore,goal:string)=>store.tickets(goal).filter(ticket=>waitsToBeShared(ticket)&&!ticket.settlement!.pending&&!ticket.settlement!.share!.goals);
/** What a ticket that waits for the work of other tickets waits for: the same ticket in those goals or, for the item a request named, all of theirs. */
const others=(store:FactoryStore,{outcome,ticket}:TicketBinding,goals:string[])=>goals.flatMap(goal=>store.tickets(goal))
  .filter(other=>!!other.settlement?.share&&(outcome===requestedOutcome||other.ticket?.url===ticket?.url));

/**
 * What a delivery starts with: nothing, where nobody waits for the work or the others have it already, or a wait. A settlement that was
 * interrupted, or whose telling is tried again (`earlier`), goes on with what it had. `goals` delivered the item that a request named.
 */
export async function shareAtDelivery(store:FactoryStore,binding:TicketBinding,project:Project,{at:from,...delivered}:Pick<TicketSettlement,'at'|'commit'|'deliveredCommits'|'alreadySatisfied'|'unchanged'>,
  {earlier,goals}:{earlier?:TicketSettlement;goals?:string[]}={}):Promise<{share?:TicketShare}>{
  const {intake,outcome,ticket}=binding,requested=outcome===requestedOutcome;
  if(earlier)return earlier.share?{share:earlier.share}:{};
  // Work that was there already is there because of an earlier delivery, which can still wait itself.
  if(requested||delivered.alreadySatisfied||delivered.unchanged){
    const named=requested?goals??[intake]:[...new Set(store.openTickets().filter(other=>other.intake!==intake&&other.ticket!.url===ticket?.url&&waitsToBeShared(other))
      .flatMap(other=>other.settlement!.share!.goals??[other.intake]))];
    return others(store,binding,named).some(waitsToBeShared)?{share:{from,goals:named}}:{};
  }
  const record=store.pullRequest(intake),expected=expectsPull(record),wished=expected&&!record!.url;
  // Without a ticket of its own nobody reads it, except for a page that names a pull request and the item that a request named.
  if(!lastCommit(delivered)||!ticket&&!wished&&!store.requestedTicket(intake)?.ticket)return {};
  const shared=await sharedWork(project.repo,project,delivered,record);
  if(shared===false||shared===undefined&&expected)return {share:{from}};
  return shared&&wished?{share:{from,ended:{at:from,by:'push'}}}:{};
}

/** How the others got the work of this ticket, or undefined while they lack it. */
async function arrival(store:FactoryStore,{intake:id,outcome,settlement}:TicketBinding,waits:Waits,env:NodeJS.ProcessEnv,now:number,signal?:AbortSignal):Promise<ShareEnd|undefined>{
  const intake=store.intake(id),{project,repo}=placeOf(store,intake),record=intake.pullRequest,at=new Date(now).toISOString();
  const delivered={...settlement!,from:Date.parse(settlement!.share!.from)};
  if(record?.state==='merged'&&await broughtByMerge(repo,record,delivered))return {at:record.since??at,by:'pull-request',url:record.url!};
  const expected=expectsPull(record),shared=await sharedWork(repo,project,delivered,record);
  // The one the owner asked for is known and not closed: its merge will say so.
  if(shared&&expected&&record!.wanted&&record!.url&&record!.state!=='closed')return;
  const wished=expected&&!record!.url;
  if(shared&&!wished)return {at,by:'push'};
  // One that came after the goal's own was merged, or that the owner asked for and nobody named.
  const key=`${id}/${outcome} later`;
  if(!shared&&record?.state!=='merged'||record?.declined||(waits.get(key)?.next??0)>now)return;
  waits.set(key,{tries:0,next:now+(now-delivered.from<day?2*minute:hour)});
  const {listed}=await pullRequestsOf(repo,project,[lastCommit(delivered)!],record?.branch,env,signal);
  if(listed&&!listed.ok)return;
  for(const pull of mergedSince(listed?.value??[],delivered.from)){
    const brought=await broughtByMerge(repo,pull,delivered);
    if(brought||shared&&brought===undefined)return {at:pull.ended!,by:'pull-request',url:pull.url};
  }
  return shared?{at,by:'push'}:undefined;
}

/**
 * One pass over the tickets whose work the others still lack: it ends the wait of each one that reached them. Git answers most of it here, so a
 * push on the day of the work shows at once. What fails leaves the wait as it is.
 */
export async function shareTickets(store:FactoryStore,{waits=new Map(),signal,now=Date.now(),env=process.env}:{waits?:Waits;signal?:AbortSignal;now?:number;env?:NodeJS.ProcessEnv}={}):Promise<void>{
  // A pull request can be asked for after the delivery, and version 1.8.4 kept nothing of this.
  for(const {id,pullRequest} of store.awaitedPullRequests())if(expectsPull(pullRequest))for(const ticket of store.tickets(id))
    if(changed(ticket)&&!ticket.settlement!.share&&(!pullRequest!.url||ticket.ticket&&!ticket.settlement!.closed))write(store,ticket,{from:ticket.settlement!.at});
  const waiting=store.waitingShares(),kept=new Set<string>();
  for(const ticket of waiting.filter(({settlement})=>!settlement!.share!.goals)){
    if(signal?.aborted)return;
    const key=`${ticket.intake}/${ticket.outcome}`,pull=store.pullRequest(ticket.intake),state=[key,pull?.url,pull?.state,pull?.head].join(' ');
    kept.add(state).add(key+' later');
    if((waits.get(state)?.next??0)>now)continue;
    waits.set(state,{tries:0,next:now+(now-Date.parse(ticket.settlement!.share!.from)>7*day?10*minute:minute/2)});
    const ended=await arrival(store,ticket,waits,env,now,signal).catch(()=>undefined);
    if(signal?.aborted)return;
    if(ended)write(store,ticket,{...ticket.settlement!.share!,ended});
  }
  for(const key of waits.keys())if(!kept.has(key))waits.delete(key);
  for(const ticket of waiting){
    const {share}=ticket.settlement!,parts=share!.goals&&others(store,ticket,share!.goals);
    if(!parts||parts.some(waitsToBeShared))continue;
    const ends=parts.flatMap(part=>part.settlement!.share!.ended??[]);
    write(store,ticket,{...share!,ended:ends.findLast(({by})=>by==='pull-request')??ends.at(-1)??{at:new Date(now).toISOString(),by:'push'}});
  }
}

/** What a ticket that the others lack waits for. */
export const waitingFor=(store:FactoryStore,intake:string,{goals}:Pick<TicketShare,'goals'>):'pull-request'|'push'=>(goals??[intake]).some(goal=>expectsPull(store.pullRequest(goal)))?'pull-request':'push';
/** How the others got what a ticket stands for: its own work, or that of the tickets it waited for. */
export const endsOf=(store:FactoryStore,binding:TicketBinding):ShareEnd[]=>{
  const {goals,ended}=binding.settlement!.share!,theirs=goals?others(store,binding,goals).flatMap(({settlement})=>settlement!.share!.ended??[]):[];
  return theirs.length?theirs:ended?[ended]:[];
};

/** Whether a goal has tickets whose work the others still lack. */
export const waitsForOthers=(store:FactoryStore,goal:string):boolean=>ownWaits(store,goal).length>0;
/** The owner wants no pull request: the goal's tickets stop waiting. False, and nothing changes, while origin lacks their work, unless the owner said it `again`. */
export async function releaseTickets(store:FactoryStore,goal:string,again:boolean,now=Date.now()):Promise<boolean>{
  const waiting=ownWaits(store,goal),{project,repo}=placeOf(store,store.intake(goal)),at=new Date(now).toISOString();
  const shared=await Promise.all(waiting.map(({settlement})=>sharedWork(repo,project,settlement!)));
  if(!again&&shared.includes(false))return false;
  for(const [index,ticket] of waiting.entries())write(store,ticket,{...ticket.settlement!.share!,ended:{at,by:shared[index]?'push':'owner'}});
  return true;
}
