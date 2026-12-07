import type {ActionRequest,ActionResult} from './dashboard-actions.ts';
import type {DashboardView,Decided,GoalView,Need} from './dashboard-model.ts';
import {removeSuperagent} from './superagent-install.ts';
import type {SuperagentSnapshot} from './superagent-queue.ts';
import {WatchQueue} from './watch-queue.ts';

export function withSuperagentDashboard(view:DashboardView,superagent:SuperagentSnapshot):DashboardView {
  const answers=new Map((superagent.answers??superagent.log).filter(row=>row.goal&&row.superagent!=='owner'&&row.result==='handled')
    .sort((a,b)=>a.id-b.id).map(row=>[JSON.stringify([row.goal,row.outcome??null]),row]));
  const claims=superagent.events.flatMap(({event,claimedHold})=>claimedHold?[{goal:event.goal,hold:claimedHold}]:[]);
  const attach=(goal:GoalView)=>{
    const goalClaims=claims.filter(row=>row.goal===goal.id);
    const mark=(need:Need):Need=>{
      const claimed=goalClaims.some(({hold})=>{
        if(hold.type==='planning')return need.kind==='question';
        if(hold.outcome!==need.outcome)return false;
        if(hold.type==='worker')return need.kind==='approval';
        if(hold.id!==undefined)return hold.id===need.id;
        return ['owner-decision','re-check','re-planning'].includes(need.kind);
      });
      return claimed?{...need,superagentHandling:true}:need;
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
  return {...view,superagent,running:view.running.map(attach),needsYou:view.needsYou.map(attach),drafts:view.drafts.map(attach),
    recent:view.recent.map(attach),history:view.history.map(attach)};
}

export function dashboardSuperagentAction(state:string,action:ActionRequest):ActionResult {
  const queue=new WatchQueue(state,{busyMs:750}),{superagents}=queue;
  try{
    const {name,event,paused,grant,revoke,limits}=action;
    switch(action.kind){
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
      case 'superagent-permissions':
        if(typeof name!=='string'||!Array.isArray(grant)||!Array.isArray(revoke))break;
        superagents.permissions(name,grant,revoke);
        return {ok:true,message:'Superagent permissions saved.'};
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
