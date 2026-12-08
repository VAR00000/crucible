import {createHash} from 'node:crypto';
import type {DashboardView,GoalResult,GoalView} from './dashboard-model.ts';

export const wakeKinds=['needs-owner','banner','goal-ended','idle','escalation'] as const;
export type WakeKind=typeof wakeKinds[number];
export const watchKinds=[...wakeKinds,'progress','scheduled'] as const;
export type WatchKind=typeof watchKinds[number];
type EventDetails={kind:WatchKind;project:string|null;goal:string|null;ticket:string|null;reason:string;state?:GoalResult|'unknown';
  schedule?:string;note?:string;scheduledAt?:string;relatedEvent?:string;superagent?:string};
export type WatchEvent={id:string;time:string;collapsed?:number}&EventDetails;

export interface WatchCandidate {
  key:string;
  legacyKeys?:string[];
  event:EventDetails;
  stable?:true;
  hold?:string;
  outcome?:string;
  holdType?:'planning'|'final-review'|'ticket'|'worker';
  recipient?:string;
  history?:true;
  occurredAt?:string;
}
export interface WatchObservation {
  time:string;
  complete:boolean;
  active:string[];
  uncertain:string[];
  candidates:WatchCandidate[];
  goals?:Record<string,{project:string;ticket:string|null}>;
  missing?:string[];
  reconcile?:boolean;
}

const identity=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
export const planningWatchHold=(goal:string,index:number,question:string)=>identity(goal,'planning',index,question.trim().slice(0,6000));
const ticketLabel=(label?:string)=>label&&/^(?:AB)?#\d+$/.test(label)?label:null;
const goalTicket=(goal:GoalView)=>goal.tickets.length===1?goal.tickets[0]?.label:undefined;

function banner(line:string):WatchCandidate {
  let key:string,reason:string;
  if(line.startsWith('Temporal is not reachable')) [key,reason]=['temporal','Temporal is unreachable.'];
  else if(line.startsWith('No Factory worker is running for this state. ')) {
    const advice=line.slice('No Factory worker is running for this state. '.length);
    [key,reason]=advice.startsWith('Factory worker restarts are failing.')||advice.startsWith('Factory worker restart is waiting because worker.log could not record the attempt.')
      ?['worker-recovery','The Factory worker cannot restart.']
      :['worker-down','The Factory worker is down.'];
  } else [key,reason]=[identity(line),'The dashboard raised a warning.'];
  return {key:'banner:'+key,event:{kind:'banner',project:null,goal:null,ticket:null,reason}};
}

const goalReasons:Readonly<Record<GoalResult,string>>={
  delivered:'Goal delivered.',completed:'Goal run completed.',superseded:'Goal superseded.',blocked:'Goal blocked.',cancelled:'Goal cancelled.',terminated:'Goal terminated.',failed:'Goal failed.','timed-out':'Goal timed out.'
};

/** Use the dashboard's state and identifiers. Questions, command lines, titles, and diagnostics never become wake text. */
export function watchObservation(view?:DashboardView,problem?:string):WatchObservation {
  const observation:WatchObservation={time:view?.at??new Date().toISOString(),complete:!!view,active:[],uncertain:[],candidates:[]};
  const {candidates,active,uncertain}=observation;
  if(problem) candidates.push({key:'poll-error',event:{kind:'banner',project:null,goal:null,ticket:null,reason:'The dashboard could not refresh Factory state.'}});
  if(!view)return observation;
  observation.reconcile=!view.banners.some(line=>line.startsWith('Temporal is not reachable'));
  observation.missing=[];
  observation.goals=Object.create(null) as NonNullable<WatchObservation['goals']>;
  candidates.push(...view.banners.map(banner));
  const goals=new Map([...view.history,...view.drafts,...view.needsYou,...view.running].map(goal=>[goal.id,goal]));
  const needs=new Set(view.needsYou.map(goal=>goal.id));
  for(const goal of goals.values()) {
    const goalEvent=(kind:WatchKind,reason:string,ticket=goalTicket(goal)):EventDetails=>({kind,project:goal.project,goal:goal.id,ticket:ticketLabel(ticket),reason});
    const notice=(key:string,reason:string,ticket:string|undefined,stable:boolean,holdType:WatchCandidate['holdType'],hold?:string,outcome?:string)=>candidates.push({key,
      event:goalEvent('needs-owner',reason,ticket),...(stable?{stable:true}:{}),...(hold?{hold}:{}),holdType,outcome});
    const run=goal.temporal??goal.id;
    const planning=needs.has(goal.id)&&(goal.openPlanningQuestion||goal.state==='question'&&goal.need?.kind!=='dependent-continuation');
    observation.goals[goal.id]={project:goal.project,ticket:ticketLabel(goalTicket(goal))};
    if(goal.historyMissing&&!goal.result)observation.missing.push(goal.id);
    else if(goal.active)active.push(goal.id);
    if(goal.state==='unknown'||goal.stale&&!goal.result)uncertain.push(goal.id);
    if(planning) {
      const question=goal.openPlanningQuestion??goal.question;
      const index=goal.conversation?.findLastIndex(message=>message.role==='assistant'&&!!question&&message.text.startsWith(question));
      const turn=index!==undefined&&index>=0?index:goal.openPlanningQuestion?undefined:goal.since;
      notice(identity(goal.id,'question',turn,question),'An Orchestrator planning reply is needed.',undefined,true,'planning',
        index!==undefined&&index>=0&&question?planningWatchHold(goal.id,index,question):undefined);
    }
    if(!goal.stale&&needs.has(goal.id)&&goal.active&&goal.aggregateHold)
      notice(identity(run,'final-review',goal.aggregateHold.id),'The final review needs a re-check decision.',undefined,true,'final-review',goal.aggregateHold.id);
    if(!goal.stale&&needs.has(goal.id)&&goal.active)for(const outcome of goal.outcomes) {
      const ticket=outcome.ticket?.label;
      const approval=outcome.approval;
      if(approval&&!approval.answered)notice(identity(run,'approval',approval.invocation,approval.thread,approval.requestId),'A worker needs approval.',ticket,true,'worker',undefined,outcome.key);
      if(outcome.step.endsWith(' waiting at a terminal prompt'))
        notice(identity(run,outcome.key,'prompt',outcome.since),'A worker needs a reply at its terminal.',ticket,!!outcome.since,'worker',undefined,outcome.key);
      if(outcome.needsOwner) {
        const reason=outcome.needsOwner==='recheck'?'A ticket needs a re-check decision.':
          outcome.needsOwner==='replan'?'A ticket needs a re-planning decision.':'A ticket needs an owner decision.';
        notice(identity(outcome.temporal??run,outcome.key,'hold',outcome.hold??outcome.since),reason,ticket,!!(outcome.hold??outcome.since),'ticket',outcome.hold,outcome.key);
      }
    }
    for(const outcome of goal.outcomes)if(outcome.state==='delivered'&&outcome.step==='Delivered'&&outcome.ticket) {
      candidates.push({key:identity(run,'progress',outcome.key),event:goalEvent('progress','Ticket delivered.',outcome.ticket.label),
        stable:true,history:true,occurredAt:outcome.since??goal.endedAt});
    }
    for(const outcome of goal.outcomes)if(outcome.state==='blocked'&&outcome.ciFailed){
      candidates.push({key:identity(run,'ci-failed',outcome.key),event:goalEvent('progress','Ticket stopped after a remote CI failure.',outcome.ticket?.label),
        stable:true,history:true,occurredAt:outcome.since??goal.endedAt});
    }
    if(goal.result)candidates.push({key:identity(run,'end'),legacyKeys:Object.keys(goalReasons).map(result=>identity(run,'end',result)),
      event:{...goalEvent('goal-ended',goalReasons[goal.result]),state:goal.result},
      stable:true,history:true,occurredAt:goal.endedAt});
  }
  return observation;
}
