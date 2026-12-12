import type {ActionRequest,ActionResult} from './dashboard-actions.ts';
import type {DashboardView,Decided,GoalView,Need} from './dashboard-model.ts';
import {removeSuperagent} from './superagent-install.ts';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {FactoryStore} from './store.ts';
import {allProjects,type SuperagentSnapshot} from './superagent-queue.ts';
import {WatchQueue} from './watch-queue.ts';
import {dashboardBanner,isDashboardBannerSummary} from './watch-events.ts';

export function withSuperagentDashboard(view:DashboardView,superagent:SuperagentSnapshot):DashboardView {
  const answers=new Map((superagent.answers??superagent.log).filter(row=>row.goal&&row.superagent!=='owner'&&row.result==='handled')
    .sort((a,b)=>a.id-b.id).map(row=>[JSON.stringify([row.goal,row.outcome??null]),row]));
  const claims=superagent.events.flatMap(({event,claimedHold,claim})=>claimedHold&&claim?
    [{goal:event.goal,hold:claimedHold,since:claim.since}]:[]);
  const attach=(goal:GoalView)=>{
    const goalClaims=claims.filter(row=>row.goal===goal.id);
    const mark=(need:Need):Need=>{
      const claimed=goalClaims.find(({hold})=>{
        if(hold.type==='planning')return need.kind==='question';
        if(hold.outcome!==need.outcome)return false;
        if(hold.type==='worker')return need.kind==='approval';
        if(hold.id!==undefined)return hold.id===need.id;
        return ['owner-decision','re-check','re-planning'].includes(need.kind);
      });
      return claimed?{...need,superagentHandling:`superagent is handling, claimed at ${claimed.since}`}:need;
    };
    const outcomes=goal.outcomes.map(outcome=>{
      const answer=answers.get(JSON.stringify([goal.id,outcome.key]));
      const marked=outcome.need&&goalClaims.length?{...outcome,need:mark(outcome.need)}:outcome;
      if(!answer)return marked;
      const attributed=(decision:Decided)=>decision.by==='owner'&&decision.text===answer.decision?
        {...decision,superagent:answer.superagent}:decision;
      return {...marked,superagentAnswer:answer,decisions:outcome.decisions?.map(attributed),
        decided:outcome.decided?attributed(outcome.decided):undefined};
    });
    const own=answers.get(JSON.stringify([goal.id,null]))??(outcomes.length===1?outcomes[0]?.superagentAnswer:undefined);
    return {...goal,outcomes,...(goalClaims.length?{needs:goal.needs?.map(mark),need:goal.need&&mark(goal.need)}:{}),
      ...(own?{superagentAnswer:own}:{})};
  };
  const banners=new Map<string,string>(),legacyBanners=new Map<string,string>();
  for(const {event,bannerOpen} of [...superagent.events].sort((a,b)=>b.event.time.localeCompare(a.event.time))){
    if(event.kind!=='banner'||bannerOpen===false)continue;
    if(event.warningKey){if(!banners.has(event.warningKey))banners.set(event.warningKey,event.id);}
    // Older rows can be matched by exact text only when their reason was not a shared summary.
    else if(!isDashboardBannerSummary(event.reason)&&!legacyBanners.has(event.reason))legacyBanners.set(event.reason,event.id);
  }
  const bannerKeys=view.banners.map(line=>dashboardBanner(line).key);
  const bannerEvents=bannerKeys.map((key,index)=>banners.get(key)??legacyBanners.get(view.banners[index]!)??null);
  return {...view,superagent,bannerEvents,bannerKeys,running:view.running.map(attach),needsYou:view.needsYou.map(attach),drafts:view.drafts.map(attach),
    recent:view.recent.map(attach),history:view.history.map(attach)};
}

/** Grants and revokes owner authority so the identity holds it for exactly these projects (`*` for every project). */
function setOwnerProjects(state:string,superagents:WatchQueue['superagents'],name:string,wanted:string[]){
  const desired=[...new Set(wanted)],current=superagents.get(name).ownerProjects??[];
  const named=desired.filter(project=>project!==allProjects&&!current.includes(project));
  if(named.length){
    const store=existsSync(join(state,'factory.sqlite'))?new FactoryStore(join(state,'factory.sqlite'),{readOnly:true}):undefined;
    try{
      const registered=new Set(store?.projects().map(project=>project.id));
      const missing=named.find(project=>!registered.has(project));
      if(missing!==undefined)throw Error(`No registered project has the id ${missing}.`);
    }finally{store?.close();}
  }
  for(const project of current.filter(item=>!desired.includes(item)))superagents.permissions(name,[],['owner'],{project});
  for(const project of desired.filter(item=>!current.includes(item)))superagents.permissions(name,['owner'],[],{project});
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
        superagents.permissions(name,grant,revoke);
        if(ownerProjects)setOwnerProjects(state,superagents,name,ownerProjects);
        return {ok:true,message:'Superagent permissions saved.'};
      }
      case 'superagent-limits':
        if(typeof name!=='string'||!limits||typeof limits!=='object'||Array.isArray(limits))break;
        superagents.setWakeLimits(name,limits);
        return {ok:true,message:'Wake limits saved.'};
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
