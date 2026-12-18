import type {ActionRequest,ActionResult} from './dashboard-actions.ts';
import type {DashboardView,Decided,GoalView,Need} from './dashboard-model.ts';
import {removeSuperagent} from './superagent-install.ts';
import {containsStartCredential,grantProjectStart,staleChangeText,startGrantFreshness} from './superagent-start.ts';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {FactoryStore} from './store.ts';
import {allProjects,type SuperagentSnapshot} from './superagent-queue.ts';
import {WatchQueue} from './watch-queue.ts';
import {chatMissedLine,chatSessionMissing,chatUnreachableLine,dashboardBanner,isDashboardBannerSummary,type WatchKind} from './watch-events.ts';

const deferralText=(deferred:NonNullable<SuperagentSnapshot['events'][number]['deferred']>)=>
  `Deferred: ${deferred.reason}`+(deferred.goal?` (waits for goal ${deferred.goal} to land)`:deferred.until?` (until ${deferred.until})`:'');

export function withSuperagentDashboard(view:DashboardView,superagent:SuperagentSnapshot):DashboardView {
  const answers=new Map((superagent.answers??superagent.log).filter(row=>row.goal&&row.superagent!=='owner'&&row.result==='handled')
    .sort((a,b)=>a.id-b.id).map(row=>[JSON.stringify([row.goal,row.outcome??null]),row]));
  const claims=superagent.events.flatMap(({event,claimedHold,claim})=>claimedHold&&claim?
    [{goal:event.goal,hold:claimedHold,since:claim.since}]:[]);
  // A goal started from a Start work request links back to it (#41).
  const requests=new Map(superagent.events.flatMap(({event,registrations})=>event.startRequest?.intake?
    [[event.startRequest.intake,{superagent:registrations[0]??'superagent',event:event.id}] as const]:[]));
  // A superagent parked these holds on purpose (#46). The owner still sees and can answer them.
  const deferrals=superagent.events.flatMap(({event,deferred})=>deferred?.hold?[{goal:event.goal,hold:deferred.hold,deferred}]:[]);
  const attach=(goal:GoalView)=>{
    const goalClaims=claims.filter(row=>row.goal===goal.id),goalDeferrals=deferrals.filter(row=>row.goal===goal.id);
    const matches=(hold:{type:string;id?:string;outcome?:string},need:Need)=>{
      if(hold.type==='planning')return need.kind==='question';
      if(hold.outcome!==need.outcome)return false;
      if(hold.type==='worker')return need.kind==='approval';
      if(hold.id!==undefined)return hold.id===need.id;
      return ['owner-decision','re-check','re-planning'].includes(need.kind);
    };
    // A settled plan parked behind another goal waits there as a draft: it is not something the owner must answer now.
    const planWait=goalDeferrals.find(({hold})=>hold.type==='planning');
    const waiting=!!planWait&&goal.state==='question'&&goal.needsYou&&!goal.outcomes.length;
    const mark=(need:Need):Need=>{
      const claimed=goalClaims.find(({hold})=>matches(hold,need));
      if(claimed)return {...need,superagentHandling:`superagent is handling, claimed at ${claimed.since}`};
      const deferred=goalDeferrals.find(({hold})=>matches(hold,need));
      if(!deferred)return need;
      // Any other deferred hold stays the owner's to answer, so it keeps its place in Needs you.
      return {...need,superagentHandling:deferralText(deferred.deferred),
        ...(waiting&&deferred.hold.type==='planning'?{attention:false,deferred:true as const}:{})};
    };
    const marking=goalClaims.length>0||goalDeferrals.length>0;
    const outcomes=goal.outcomes.map(outcome=>{
      const answer=answers.get(JSON.stringify([goal.id,outcome.key]));
      const marked=outcome.need&&marking?{...outcome,need:mark(outcome.need)}:outcome;
      if(!answer)return marked;
      const attributed=(decision:Decided)=>decision.by==='owner'&&decision.text===answer.decision?
        {...decision,superagent:answer.superagent}:decision;
      return {...marked,superagentAnswer:answer,decisions:outcome.decisions?.map(attributed),
        decided:outcome.decided?attributed(outcome.decided):undefined};
    });
    const own=answers.get(JSON.stringify([goal.id,null]))??(outcomes.length===1?outcomes[0]?.superagentAnswer:undefined);
    const parked=waiting?{needsYou:false,draft:true as const,step:planWait.deferred.goal?`Plan settled; waiting on goal ${planWait.deferred.goal} to land`:
      `Plan settled; ${deferralText(planWait.deferred)}`}:{};
    return {...goal,outcomes,...(marking?{needs:goal.needs?.map(mark),need:goal.need&&mark(goal.need)}:{}),
      ...parked,...(own?{superagentAnswer:own}:{}),...(requests.has(goal.id)?{startRequest:requests.get(goal.id)}:{})};
  };
  const banners=new Map<string,string>(),legacyBanners=new Map<string,string>();
  for(const {event,bannerOpen} of [...superagent.events].sort((a,b)=>b.event.time.localeCompare(a.event.time))){
    if(event.kind!=='banner'||bannerOpen===false)continue;
    if(event.warningKey){if(!banners.has(event.warningKey))banners.set(event.warningKey,event.id);}
    // Older rows can be matched by exact text only when their reason was not a shared summary.
    else if(!isDashboardBannerSummary(event.reason)&&!legacyBanners.has(event.reason))legacyBanners.set(event.reason,event.id);
  }
  // The queue raises this warning for a chat whose session cannot be found, so the page shows it beside the other warnings.
  const chatLines=(superagent.registrations??[]).flatMap(({name,chat})=>[
    ...chat&&chatSessionMissing(chat.failure)?[chatUnreachableLine(name,chat.failure!)]:[],
    // A subscribed event the chat never got shows here, so the owner does not wait on a delivery message that never comes (public #83).
    ...chat?.missed?.length?[chatMissedLine(name,chat.missed.map(item=>item.event))]:[]]);
  const lines=[...chatLines,...superagent.notices??[]];
  view={...view,banners:[...view.banners,...lines.filter(line=>!view.banners.includes(line))]};
  const bannerKeys=view.banners.map(line=>dashboardBanner(line).key);
  const bannerEvents=bannerKeys.map((key,index)=>banners.get(key)??legacyBanners.get(view.banners[index]!)??null);
  // A plan parked behind another goal waits there. It is a draft, not something the owner must answer.
  const attached=view.needsYou.map(attach),needing=attached.filter(goal=>goal.needsYou||!goal.draft),waitingPlans=attached.filter(goal=>!goal.needsYou&&goal.draft);
  return {...view,superagent,bannerEvents,bannerKeys,running:view.running.map(attach),needsYou:needing,drafts:[...waitingPlans,...view.drafts.map(attach)],
    recent:view.recent.map(attach),history:view.history.map(attach)};
}

/** Refuses a project the owner ticks that is not registered (any more), before anything is saved. */
function assertRegisteredProjects(state:string,superagents:WatchQueue['superagents'],name:string,wanted:string[]){
  const current=superagents.get(name).ownerProjects??[];
  const named=wanted.filter(project=>project!==allProjects&&!current.includes(project));
  if(!named.length)return;
  const store=existsSync(join(state,'factory.sqlite'))?new FactoryStore(join(state,'factory.sqlite'),{readOnly:true}):undefined;
  try{
    const registered=new Set(store?.projects().map(project=>project.id));
    const missing=named.find(project=>!registered.has(project));
    if(missing!==undefined)throw Error(`No registered project has the id ${missing}.`);
  }finally{store?.close();}
}

/**
 * Start work for a project whose connected superagent holds the start grant: queues a `start-request` for it (#41).
 * A grant that no longer holds, or a chat that went away, is refused with the reason so the composer can send directly.
 */
export async function dashboardStartRequest(state:string,action:ActionRequest):Promise<ActionResult>{
  const {name,project,text,goal,ticket,issue}=action;
  if(typeof name!=='string'||typeof project!=='string'||typeof text!=='string'||issue!==undefined&&typeof issue!=='string')
    return {ok:false,message:'Invalid Start work request.'};
  // The text goes into the superagent's chat: a pasted credential would hand it the owner's or another identity's authority.
  if(containsStartCredential(state,[text,goal,ticket,issue].filter(value=>typeof value==='string').join('\n')))
    return {ok:false,message:'Remove the credential from the request before sending it.'};
  // The existing work item (public #47) is resolved as the direct route resolves it, so the owner sees a refusal here and
  // the superagent passes only the resolved URL to `crucible intake --issue`.
  let named:string|undefined;
  if(issue?.trim()){
    const file=join(state,'factory.sqlite');
    const store=existsSync(file)?new FactoryStore(file,{readOnly:true}):undefined;
    try{
      const registered=store?.projects().find(item=>item.id===project);
      if(!registered)return {ok:false,message:'Choose a project.'};
      const {resolveRequestedIssue}=await import('./tracker.ts');
      named=resolveRequestedIssue(registered,issue).url;
    }catch(error){return {ok:false,message:error instanceof Error?error.message:String(error)};}
    finally{store?.close();}
  }
  const queue=new WatchQueue(state,{busyMs:750});
  try{
    const grant=queue.superagents.get(name).startGrants?.find(item=>item.project===project);
    if(!grant)return {ok:false,message:`${name} holds no start grant for ${project}: send to the Orchestrator directly.`};
    const freshness=await startGrantFreshness(state,name,grant);
    if(freshness&&'changes' in freshness)
      return {ok:false,message:`The start grant for ${name} is stale (${staleChangeText(freshness.changes,freshness.checkChanges)}): send to the Orchestrator directly.`};
    queue.requestStart({superagent:name,project,text,...typeof goal==='string'?{goal}:{},...typeof ticket==='string'?{ticket}:{},...named?{issue:named}:{}});
    return {ok:true,message:`Sent to ${name}. It shapes the request and starts the goal.`};
  }catch(error){
    return {ok:false,message:(error instanceof Error?error.message:'The request could not be queued.')+' Send to the Orchestrator directly.'};
  }finally{queue.close();}
}

export function dashboardSuperagentAction(state:string,action:ActionRequest):ActionResult {
  const queue=new WatchQueue(state,{busyMs:750}),{superagents}=queue;
  try{
    const {name,event,paused,grant,revoke,limits}=action;
    switch(action.kind){
      case 'superagent-handle-warning':
        if(typeof event!=='string')break;
        return superagents.markWarningHandled(event)?{ok:true,message:'Warning marked handled.'}:
          {ok:false,message:'No matching warning or escalation.'};
      case 'superagent-pause':
        if(typeof name!=='string'||typeof paused!=='boolean')break;
        superagents.pause(name,paused);
        return {ok:true,message:paused?'Listener paused.':'Listener resumed.'};
      case 'superagent-schedule-pause':
        if(typeof name!=='string'||typeof paused!=='boolean')break;
        superagents.pauseSchedule(name,paused);
        return {ok:true,message:paused?'Schedule paused.':'Schedule resumed.'};
      case 'superagent-release':
        if(typeof event!=='string')break;
        superagents.release(event);
        return {ok:true,message:'Claim released.'};
      case 'superagent-permissions': {
        const {ownerProjects}=action;
        if(typeof name!=='string'||!Array.isArray(grant)||!Array.isArray(revoke))break;
        if(ownerProjects!==undefined&&(!Array.isArray(ownerProjects)||ownerProjects.some(item=>typeof item!=='string')))break;
        // Owner authority is granted per project, so one click never hands over every project by accident (#828).
        if([...grant,...revoke].includes('owner'))return {ok:false,message:'Choose the projects for owner authority.'};
        if(ownerProjects){
          assertRegisteredProjects(state,superagents,name,ownerProjects);
          superagents.setPermissionsAndOwnerProjects(name,grant,revoke,ownerProjects);
        }else superagents.permissions(name,grant,revoke);
        return {ok:true,message:'Superagent permissions saved.'};
      }
      case 'superagent-limits':
        if(typeof name!=='string'||!limits||typeof limits!=='object'||Array.isArray(limits))break;
        superagents.setWakeLimits(name,limits);
        return {ok:true,message:'Wake limits saved.'};
      case 'superagent-scope': {
        const {project,goal,events}=action;
        const text=(value:unknown)=>value===undefined||value===null||typeof value==='string';
        if(typeof name!=='string'||!text(project)||!text(goal)||events!==undefined&&(!Array.isArray(events)||events.some(item=>typeof item!=='string')))break;
        queue.changeSuperagentScope(name,{project:project===''?null:project as string|null|undefined,goal:goal===''?null:goal as string|null|undefined,
          events:events as WatchKind[]|undefined});
        return {ok:true,message:'Superagent scope saved.'};
      }
      case 'superagent-reset-session':
        if(typeof name!=='string')break;
        superagents.resetSession(name);
        return {ok:true,message:'Standing session reset.'};
      case 'superagent-remove':
        if(typeof name!=='string')break;
        removeSuperagent(queue,state,name);
        return {ok:true,message:'Superagent removed.'};
    }
    return {ok:false,message:'Invalid Superagent action.'};
  }catch(error){
    return {ok:false,message:error instanceof Error?error.message:'The Superagent action failed.'};
  }finally{queue.close();}
}

/**
 * Grants a superagent start for one project, or re-approves a stale grant: the same owner approval as
 * `crucible superagent permissions <name> --grant start --project <id>`, captured from the project as it is now (#42).
 * It runs behind the dashboard's owner-authenticated action route, like every other Superagent action, and a chat cannot reach it.
 */
export async function dashboardSuperagentStartGrant(state:string,action:ActionRequest):Promise<ActionResult> {
  const {name,project}=action;
  if(action.kind!=='superagent-start-grant'||typeof name!=='string'||typeof project!=='string'||!project)
    return {ok:false,message:'Invalid Superagent action.'};
  const queue=new WatchQueue(state,{busyMs:750});
  try{
    const approval=await grantProjectStart(state,project,name);
    queue.superagents.permissions(name,['start'],[],{project,snapshot:approval.grant});
    // A target move follows the project file only once the grant that approves it is saved.
    const moved=approval.register?.();
    return {ok:true,message:`Start approved for ${project}.`+(moved?' '+moved:'')};
  }catch(error){
    return {ok:false,message:error instanceof Error?error.message:'The Superagent action failed.'};
  }finally{queue.close();}
}
