import type {Intake} from '../store.ts';

export const isClearGoalRequest=(text:string)=>/^(?:please\s+)?clear\s+(?:(?:that|the|my)\s+)?(?:current\s+)?goal[.!]?$/i.test(text.trim());
const keepGoalRequest=(text:string)=>/^(?:please\s+)?(?:(?:do not|don't|dont|never)\s+clear|keep)\s+(?:(?:that|the|my)\s+)?(?:current\s+)?goal[.!]?$/i.test(text.trim());

/** Retain an actual earlier clear request across a subsequent human follow-up. */
export function clearGoalRequested(intake:Intake):boolean{
 const input=intake.native?.input;
 if(!input||input.kind==='bootstrap'||!input.human&&!['hook','journal','retained'].includes(input.source??''))return false;
 let requested=false;
 for(const message of intake.messages.slice(intake.cleared?.historyThrough??0)){
  if(message.role!=='user')continue;
  if(isClearGoalRequest(message.content))requested=true;
  if(keepGoalRequest(message.content))requested=false;
 }
 if(input.id!==intake.cleared?.input){
  if(isClearGoalRequest(input.prompt))requested=true;
  if(keepGoalRequest(input.prompt))requested=false;
 }
 return requested;
}

export const clearablePhase=(phase:string)=>['Delivered','Completed','Contributed','Cancelled','Paused'].includes(phase);
