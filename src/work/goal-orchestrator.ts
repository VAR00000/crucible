import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {processIdentity} from '../platform/process-identity.ts';
import {FactoryStore,type Intake,type NativeFrontend} from '../store.ts';

/** One interactive Orchestrator session of a goal: the one `crucible send` can message while it is live. */
export interface OrchestratorSession{session:string;cli:'codex'|'copilot'|'claude';live:boolean;/** The intake that owns the foreground; `send` addresses it. */intake:string;reason?:string}
/**
 * Where a goal's Orchestrator can be asked (public #63). A goal with an interactive foreground takes `crucible send`; a goal on the
 * Temporal route with none has no session to message, and the Orchestrator takes the question as a new request (`crucible intake`),
 * as the dashboard's Ask the Orchestrator does.
 */
export interface GoalOrchestrator{route:'foreground'|'temporal';sessions:OrchestratorSession[];ask:{via:'send'|'intake';available:boolean;note:string}}

/** Why the foreground cannot take a message now, or undefined when its owner terminal is live and not on hold. */
export function foregroundUnavailable(native:NativeFrontend):string|undefined{
  const owner=native.owner,cli=native.backend?.cli??'copilot';
  // Windows can fail to read an identity; a session whose owner cannot be verified is not live.
  const identity=(pid:number)=>{try{return processIdentity(pid);}catch{return undefined;}};
  if(!owner?.terminal||owner.retiring||owner.inputReady===false||identity(owner.pid)!==owner.identity||
    cli==='claude'&&(!owner.childPid||identity(owner.childPid)!==owner.childIdentity))return 'The requested foreground is unavailable.';
  if(native.temporalControl?.kind==='pause'||native.temporalControl?.kind==='cancel')return 'The Factory foreground is on hold.';
}

export function goalOrchestrator(store:FactoryStore,goalId:string):GoalOrchestrator{
  const goal=store.intake(goalId),sessions:OrchestratorSession[]=[];
  const related=(item:Intake)=>item.id===goal.id||goal.temporalForeground===item.id||
    !!item.native?.owner&&store.temporalForegroundGoals(item).some(other=>other.id===goal.id);
  for(const item of store.intakes(goal.project)){
    const native=item.native;
    if(!native?.session||!related(item)||sessions.some(entry=>entry.session===native.session))continue;
    const reason=foregroundUnavailable(native);
    sessions.push({session:native.session,cli:(native.backend?.cli??'copilot') as OrchestratorSession['cli'],live:!reason,intake:item.id,...reason?{reason}:{}});
  }
  if(sessions.some(item=>item.live))return {route:'foreground',sessions,ask:{via:'send',available:true,
    note:'Send the question with crucible send; it picks the live Orchestrator session.'}};
  return {route:sessions.length?'foreground':'temporal',sessions,ask:{via:'intake',available:true,
    note:'No Orchestrator session is live for this goal, so crucible send has nothing to message. The Orchestrator takes the question as a new request: '+
      'crucible intake <project.json> <message.txt> --as <name> (the dashboard\'s Ask the Orchestrator does the same); name the goal, ticket and question in the message.'}};
}

/**
 * The foreground a send addresses (public #63). With a session ID, the goal's own foreground session of that ID (a Temporal goal's
 * foreground is another intake); without one, the goal's only live Orchestrator session. Several live sessions are named for the
 * caller to choose, and none says where the question can go instead.
 */
export type SendTarget={intake:string;session:string}|{status:'unavailable'|'ambiguous';reason:string;sessions:OrchestratorSession[];instead?:string};
export function resolveSendTarget(state:string,goal:string,session?:string):SendTarget|undefined{
  const file=join(state,'factory.sqlite');
  if(!existsSync(file))return;
  const store=new FactoryStore(file,{readOnly:true});
  try{
    if(!store.intakes().some(item=>item.id===goal))return;
    const {sessions,ask}=goalOrchestrator(store,goal);
    if(session!==undefined){
      const named=sessions.find(item=>item.session.toLowerCase()===session.toLowerCase());
      return named?{intake:named.intake,session:named.session}:undefined;
    }
    const live=sessions.filter(item=>item.live);
    if(live.length===1)return {intake:live[0]!.intake,session:live[0]!.session};
    if(live.length)return {status:'ambiguous',sessions:live,reason:`Goal ${goal} has ${live.length} live Orchestrator sessions. Choose one: `+
      live.map(item=>`crucible send ${goal} ${item.session} <request-uuid> <message.txt>`).join('; ')+'.'};
    return {status:'unavailable',sessions,reason:`Goal ${goal} has no live Orchestrator session, so crucible send has nothing to message.`,instead:ask.note};
  }finally{store.close();}
}
