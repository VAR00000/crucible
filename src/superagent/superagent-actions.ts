import {SuperagentDecisionRefused} from '../contracts/superagent-decision.ts';
import type {WaitingReceipt} from '../work/goal-dependencies.ts';
import {createHash} from 'node:crypto';
import {closeSync,existsSync,fstatSync,openSync,readSync} from 'node:fs';
import {join} from 'node:path';
import {containsSuperagentToken,type Decision,type SuperagentActor,type SuperagentQueue} from './superagent-queue.ts';
import type {WatchCandidate} from './watch-events.ts';
import type {FactoryStore} from '../store.ts';
import {WatchQueue} from './watch-queue.ts';

export {SuperagentDecisionRefused};
/** Errors raised after a decision's intent was recorded: such a failure may have changed state, unlike a refusal before submission. */
export const recordedDecisionFailures=new WeakSet<object>();

function decisionKey(id:string,decision:Decision){
  // The reason belongs in the audit. It does not change the ruling sent to the workflow.
  const digest=createHash('sha256').update(JSON.stringify([decision.action,decision.answer??null,decision.decision])).digest('hex');
  return `superagent-event-${id}-${digest}`;
}

export async function runSuperagentDecision(superagents:SuperagentQueue,id:string,actor:SuperagentActor|undefined,input:Decision,
  apply:(key:string,decision:Decision,target:ReturnType<SuperagentQueue['event']>,fence:()=>void)=>Promise<void|WaitingReceipt>,now=Date.now){
  const attempt=superagents.beginDecision(id,actor,input,now());
  if(!attempt)return {event:id,key:decisionKey(id,input),status:'already-handled'};
  const {target,decision}=attempt;
  const key=decisionKey(id,decision);
  const fence=()=>superagents.assertAttempt(id,attempt.attempt,actor,decision.action,now());
  let waiting:WaitingReceipt|undefined;
  try{
    waiting=await apply(key,decision,target,fence)||undefined;
  }catch(error){
    if(error&&typeof error==='object'&&!(error instanceof SuperagentDecisionRefused))recordedDecisionFailures.add(error);
    if(!superagents.finishDecision(id,actor,attempt.attempt,decision,'failed',now(),error instanceof SuperagentDecisionRefused)&&actor)
      raiseAfterApply(()=>superagents.assertNotResolvedByAnother(superagents.event(id,actor,now()).resolution,actor),!(error instanceof SuperagentDecisionRefused));
    throw error;
  }
  if(!superagents.finishDecision(id,actor,attempt.attempt,decision,'handled',now())){
    if(actor)raiseAfterApply(()=>superagents.assertNotResolvedByAnother(superagents.event(id,actor,now()).resolution,actor),true);
    throw recorded(Error('The event decision was superseded. Read a fresh brief.'));
  }
  // A plan that waits for a goal it depends on is handled: it starts by itself once that goal is delivered.
  return waiting?{event:id,key,status:'waiting',goal:waiting.goal,title:waiting.title,message:waiting.message}:{event:id,key,status:'handled'};
}

/** An error raised after the decision was applied is a recorded failure: the command must not claim "nothing changed" (public #50). */
function recorded<T extends object>(error:T):T{recordedDecisionFailures.add(error);return error;}
function raiseAfterApply(check:()=>void,applied:boolean){
  try{check();}catch(error){if(applied&&error&&typeof error==='object')recordedDecisionFailures.add(error);throw error;}
}

export function superagentText(value:string|undefined,label:string,token?:string,maxBytes=8192){
  if(!value?.trim()||Buffer.byteLength(value)>maxBytes||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(value))
    throw Error(`${label} must be plain text of 1–${maxBytes} bytes.`);
  if(containsSuperagentToken(value)||token&&value.includes(token))throw Error(`${label} contains a superagent credential. Remove it before retrying.`);
  return value;
}

export function readSuperagentDecision(path:string,token?:string){
  const fd=openSync(path,'r');
  let value:unknown;
  try{
    const cap=96*1024,stat=fstatSync(fd),bytes=Buffer.alloc(cap+1);
    if(!stat.isFile()||stat.size>cap)throw Error('Use a regular decision JSON file up to 96 KiB.');
    let length=0;
    for(let read=0;length<bytes.length;length+=read){
      read=readSync(fd,bytes,length,bytes.length-length,null);
      if(!read)break;
    }
    if(length>cap)throw Error('Use a decision JSON file up to 96 KiB.');
    try {value=JSON.parse(bytes.subarray(0,length).toString('utf8'));}
    catch {throw Error('The decision file must contain valid JSON.');}
  }finally{closeSync(fd);}
  const shape='Use a decision object with reason and either answer, decision or ownerDecisions.';
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error(shape);
  const fields=value as Record<string,unknown>;
  if(Object.keys(fields).some(key=>!['answer','decision','ownerDecisions','reason'].includes(key))||typeof fields.reason!=='string'||
    ['answer','decision','ownerDecisions'].filter(key=>key in fields).length!==1||'answer' in fields&&typeof fields.answer!=='string'||
    'decision' in fields&&typeof fields.decision!=='string')throw Error(shape);
  // An owner round's answer: the owner's own decision for each question, by its number (public #77).
  const owner=fields.ownerDecisions;
  if(owner!==undefined&&(!Array.isArray(owner)||!owner.length||owner.some(entry=>!entry||typeof entry!=='object'||Array.isArray(entry)||
    Object.keys(entry).some(key=>key!=='question'&&key!=='decision')||!Number.isSafeInteger(entry.question)||typeof entry.decision!=='string')))
    throw Error('Use ownerDecisions as [{"question":<number>,"decision":"<the owner\'s own words>"}], one entry per question.');
  return {reason:superagentText(fields.reason,'The reason',token),
    answer:typeof fields.answer==='string'?superagentText(fields.answer,'The answer ID',token,256):undefined,
    ownerDecisions:(owner as {question:number;decision:string}[]|undefined)?.map(entry=>
      ({question:entry.question,decision:superagentText(entry.decision,`The owner's decision for question ${entry.question}`,token,16*1024)})),
    decision:typeof fields.decision==='string'?superagentText(fields.decision,'The decision',token,64*1024):undefined};
}

function existingQueue<T>(state:string,use:(queue:WatchQueue)=>T):T|undefined {
  if(!existsSync(join(state,'watcher','queue.sqlite')))return;
  const queue=new WatchQueue(state,{busyMs:750});
  try{return use(queue);}finally{queue.close();}
}

export function auditSuperagentCommand(state:string,superagent:string,action:string,event:string|undefined,reason:string|undefined,result='failed',
  authority?:'owner'){
  try{
    existingQueue(state,queue=>{
      if(superagent!=='owner'||queue.superagents.hasSuperagents())
        queue.superagents.record({superagent,event,action,reason,result,...authority?{authority}:{}});
    });
  }catch{if(superagent!=='owner')console.error('Could not record a superagent action in the watcher queue.');}
}

/**
 * A goal command an identity runs, before it runs and with its result: what a successful one ends is its own doing, so its chat is not
 * told that it is over. `args` is the command line as cli.ts has it.
 */
const endsHolds=new Set(['cancel','retry','recheck','amend','intake','delegate','discard','dismiss','continue-dependants','send','run']);
export function noteChatCommand(state:string,name:string,command:string,args:string[],intake:string|undefined,phase:'started'|'succeeded'|'failed'){
  const goal=intake??(command==='intake'?args[3]:['delegate','discard','dismiss','continue-dependants','send'].includes(command)?args[1]:undefined);
  if(!goal||!endsHolds.has(command))return;
  const outcome=intake===undefined?undefined:['cancel','retry','recheck'].includes(command)?args[3]:command==='amend'?args[6]:undefined;
  try{existingQueue(state,queue=>queue.superagents.noteChatActed(name,goal,outcome,phase));}
  catch{/* Without the watcher no chat is told anything. */}
}

/**
 * Capture the event before submitting an owner action, so a detector refresh cannot hide the overridden claim.
 * `by` names the identity acting with owner authority the owner delegated to it; the audit attributes the action to it (#828).
 */
export function recordOwnerHold(state:string,goal:string,outcome:string|undefined,hold:string|undefined,type?:WatchCandidate['holdType'],by='owner'){
  let event:string|undefined;
  try{event=existingQueue(state,queue=>{
    const id=queue.superagents.ownerEvent(goal,outcome,hold,type);
    if(id)queue.superagents.takeOver(id,undefined,by);
    return id;
  });}
  catch{/* Existing owner commands still run when the watcher is unavailable. */}
  return (action:string,decision?:string,reason?:string)=>{
    try{
      existingQueue(state,queue=>{
        if(event)queue.superagents.ownerAnswered(event,action,decision,reason,undefined,by);
        else if(by!=='owner'||queue.superagents.hasSuperagents())
          queue.superagents.record({superagent:by,action,decision,reason,goal,outcome,result:'ok',...by==='owner'?{}:{authority:'owner' as const}});
      });
    }catch(error){console.error('Could not record the owner’s action in the watcher queue: '+(error as Error).message);}
  };
}

/**
 * The owner starts a settled plan that waited for the go. Once that answer is given, it settles the plan's planning hold
 * for every superagent event raised for it (#38). A refused start leaves the hold and its claim alone.
 */
export async function ownerStartsPlan<T>(state:string,store:FactoryStore,id:string,dispatchAsIs:boolean,
  start:()=>Promise<T>,by='owner'):Promise<T>{
  const before=store.intake(id);
  const waiting=!before.temporalAdmission&&!before.start&&!before.deliveryStartFailure;
  let started:T|undefined;
  try{return started=await start();}
  finally{
    const asked=before.messages.at(-1),reply=store.intake(id).messages[before.messages.length-1];
    const answered=started!==undefined?!(started&&typeof started==='object'&&'caseHold' in started):
      asked?.role==='assistant'&&asked.ownerPending!==false&&reply?.ownerPending===false;
    if(waiting&&answered)recordOwnerHold(state,id,undefined,undefined,'planning',by)(dispatchAsIs?'dispatch-as-is':'start',
      dispatchAsIs?'Dispatch as is.':'Start delivery of the settled plan.');
  }
}
