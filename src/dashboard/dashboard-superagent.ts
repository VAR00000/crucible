import type {DashboardView,Decided,GoalView,Need,NeedChat} from './dashboard-model.ts';
import type {SuperagentSnapshot} from '../superagent/superagent-queue.ts';
import {chatMissedLine,chatSessionMissing,chatUnreachableLine,dashboardBanner,isDashboardBannerSummary} from '../superagent/watch-events.ts';

const deferralText=(deferred:NonNullable<SuperagentSnapshot['events'][number]['deferred']>)=>
  `Deferred: ${deferred.reason}`+(deferred.goal?` (waits for goal ${deferred.goal} to land)`:deferred.until?` (until ${deferred.until})`:'');

export function withSuperagentDashboard(view:DashboardView,superagent:SuperagentSnapshot):DashboardView {
  const answers=new Map((superagent.answers??superagent.log).filter(row=>row.goal&&row.superagent!=='owner'&&row.result==='handled')
    .sort((a,b)=>a.id-b.id).map(row=>[JSON.stringify([row.goal,row.outcome??null]),row]));
  const claims=superagent.events.flatMap(({event,claimedHold,claim})=>claimedHold&&claim?
    [{goal:event.goal,hold:claimedHold,since:claim.since}]:[]);
  // A superagent parked these holds on purpose (#46). The owner still sees and can answer them.
  const deferrals=superagent.events.flatMap(({event,deferred})=>deferred?.hold?[{goal:event.goal,hold:deferred.hold,deferred}]:[]);
  // The chats that hold a goal's needs (#977): connected and reachable, subscribed to owner holds, and scoped to the goal or its project.
  const chatsFor=(goal:GoalView):NeedChat[]=>(superagent.registrations??[]).flatMap(({name,project,goal:scoped,events,chat,superagent:identity,reach})=>
    chat&&reach.chatConnected&&events.includes('needs-owner')&&(!project||project===goal.project)&&(!scoped||scoped===goal.id)?
      [{superagent:name,...(identity?.tool?{tool:identity.tool}:{}),session:chat.session}]:[]);
  const attach=(goal:GoalView)=>{
    const chats=chatsFor(goal),held=(need:Need):Need=>({...need,chats});
    const goalClaims=claims.filter(row=>row.goal===goal.id),goalDeferrals=deferrals.filter(row=>row.goal===goal.id);
    const matches=(hold:{type:string;id?:string;outcome?:string},need:Need)=>{
      // A delivery start that failed is held by a planning event too.
      if(hold.type==='planning')return need.kind==='question'||!!goal.deliveryStartNeedsOwner&&need.outcome===undefined;
      if(hold.outcome!==need.outcome)return false;
      if(hold.type==='worker')return need.kind==='approval';
      if(hold.id!==undefined)return hold.id===need.id;
      return ['owner-decision','re-check','re-planning'].includes(need.kind);
    };
    // A settled plan parked behind another goal waits there as a draft: it is not something the owner must answer now. Only a settled
    // plan can be started: an open question or a failed planning stays in Needs you (#1197, #1199).
    const planWait=goalDeferrals.find(({hold})=>hold.type==='planning');
    const waiting=!!planWait&&goal.state==='question'&&goal.needsYou&&!goal.outcomes.length&&goal.actions.includes('start');
    const mark=(unheld:Need):Need=>{
      const need=held(unheld);
      const claimed=goalClaims.find(({hold})=>matches(hold,need));
      if(claimed)return {...need,superagentHandling:`superagent is handling, claimed at ${claimed.since}`};
      const deferred=goalDeferrals.find(({hold})=>matches(hold,need));
      if(!deferred)return need;
      // Any other deferred hold stays the owner's to answer, so it keeps its place in Needs you.
      return {...need,superagentHandling:deferralText(deferred.deferred),
        ...(waiting&&deferred.hold.type==='planning'?{attention:false,deferred:true as const}:{})};
    };
    const outcomes=goal.outcomes.map(outcome=>{
      const answer=answers.get(JSON.stringify([goal.id,outcome.key]));
      const marked=outcome.need?{...outcome,need:mark(outcome.need)}:outcome;
      if(!answer)return marked;
      const attributed=(decision:Decided)=>decision.by==='owner'&&decision.text===answer.decision?
        {...decision,superagent:answer.superagent}:decision;
      return {...marked,superagentAnswer:answer,decisions:outcome.decisions?.map(attributed),
        decided:outcome.decided?attributed(outcome.decided):undefined};
    });
    const own=answers.get(JSON.stringify([goal.id,null]))??(outcomes.length===1?outcomes[0]?.superagentAnswer:undefined);
    const parked=waiting?{needsYou:false,draft:true as const,step:planWait.deferred.goal?`Plan settled; waiting on goal ${planWait.deferred.goal} to land`:
      `Plan settled; ${deferralText(planWait.deferred)}`,...(planWait.deferred.goal?{waitsForGoal:planWait.deferred.goal}:{})}:{};
    return {...goal,outcomes,...(goal.needs?{needs:goal.needs.map(mark)}:{}),...(goal.need?{need:mark(goal.need)}:{}),
      ...parked,...(own?{superagentAnswer:own}:{})};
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
