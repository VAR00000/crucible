import {withoutCaseBlocks} from '../contracts/case-blocks.ts';
import type {PlannedOutcome} from '../store.ts';
/** A current status answer has no execution or goal-setting effects. */
export function isInformationalReply(value:unknown):boolean{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const reply=value as Record<string,unknown>;
 return reply.ready===false&&typeof reply.message==='string'&&!!reply.message.trim()
  &&(reply.notes===undefined||typeof reply.notes==='string')&&reply.action==null
  &&(reply.actions===undefined||Array.isArray(reply.actions)&&reply.actions.length===0)
  &&(reply.ownerPending===undefined||typeof reply.ownerPending==='boolean')
  &&Object.keys(reply).every(key=>['message','notes','ready','action','actions','ownerPending'].includes(key));
}
const range=(last:number)=>last<0?'none, because the brief has no acceptance':last?`0 to ${last}`:'only 0';
/** Every fault of one planned ticket, each in words that say where it is: the planner repairs what the refusal names (#1098). */
function ticketFaults(item:PlannedOutcome|undefined|null,position:number,keys:ReadonlySet<string>,acceptance:readonly string[]):string[]{
  if(!item||typeof item!=='object')return [`Ticket ${position+1} is not an object.`];
  const texts=(value:unknown):value is string[]=>Array.isArray(value)&&value.every(entry=>typeof entry==='string'&&!!entry.trim());
  const named=typeof item.key==='string'&&!!item.key.trim(),name=named?`Ticket "${item.key}"`:`Ticket ${position+1}`,last=acceptance.length-1;
  const wrong=Array.isArray(item.covers)?item.covers.filter(index=>!Number.isSafeInteger(index)||index<0||index>last):[];
  return [
    ...named?[]:[`${name} needs a key.`],
    ...named&&keys.has(item.key)?[`${name} appears twice; keys are unique.`]:[],
    ...typeof item.outcome==='string'&&item.outcome.trim()?[]:[`${name} needs an outcome.`],
    ...texts(item.acceptance)&&item.acceptance.length?[]:[`${name} needs acceptance: a list of at least one criterion.`],
    ...Array.isArray(item.dependencies)&&item.dependencies.every(value=>typeof value==='string')?[]:[`${name} needs dependencies: a list of ticket keys, empty without any.`],
    ...Array.isArray(item.covers)&&item.covers.length?[]:[`${name} needs covers: valid goal criterion indices, ${range(last)}.`],
    ...wrong.length?[`${name} covers ${wrong.map(index=>JSON.stringify(index)).join(', ')}; valid goal criterion indices are ${range(last)}.`]:[],
  ];
}

/** Dependencies on tickets the plan does not have, and the tickets that wait for each other in a circle. */
function dependencyFaults(plan:readonly PlannedOutcome[],keys:ReadonlySet<string>):string[]{
  const needs=new Map<string,string[]>(),faults:string[]=[];
  for(const item of plan){
    if(typeof item?.key!=='string'||needs.has(item.key)||!Array.isArray(item.dependencies))continue;
    const named=[...new Set(item.dependencies.filter(value=>typeof value==='string'))];
    for(const missing of named.filter(value=>!keys.has(value)))faults.push(`Ticket "${item.key}" depends on "${missing}", which is no ticket of this plan.`);
    needs.set(item.key,named.filter(value=>keys.has(value)));
  }
  const done=new Set<string>(),path:string[]=[];
  const visit=(key:string)=>{
    if(done.has(key))return;
    const from=path.indexOf(key);
    if(from>=0){faults.push(`Tickets wait for each other in a circle: ${[...path.slice(from),key].map(item=>`"${item}"`).join(' needs ')}.`);return;}
    path.push(key);
    for(const next of needs.get(key)??[])visit(next);
    path.pop();done.add(key);
  };
  for(const key of needs.keys())visit(key);
  return faults;
}

export function validatePlan(plan: PlannedOutcome[] | undefined, acceptance: string[]): void {
  if (plan === undefined) return;
  if (!Array.isArray(plan) || !plan.length) throw new Error('Plan needs independently verifiable outcomes');
  // A draft may still carry anything as its acceptance; the brief's own check refuses that.
  const criteria = Array.isArray(acceptance) ? acceptance : [];
  const keys = new Set<string>(), outcomes = new Map<string,string>(), covered = new Set<number>(), faults:string[] = [];
  for (const [position,item] of plan.entries()) {
    const found = ticketFaults(item,position,keys,criteria);
    faults.push(...found);
    if (typeof item?.key === 'string') keys.add(item.key);
    if (Array.isArray(item?.covers)) for (const index of item.covers) covered.add(index);
    if (found.length) continue;
    // An identical outcome is not an independently deliverable second job.
    // Keep different outcomes sharing one aggregate criterion valid.
    const outcome = withoutCaseBlocks(item.outcome).trim().replace(/\s+/g, ' ').toLowerCase(), twin = outcomes.get(outcome);
    if (twin !== undefined) faults.push(`Tickets "${twin}" and "${item.key}" are duplicate outcomes; keep the work in one cohesive assignment.`);
    else outcomes.set(outcome,item.key);
  }
  for (const [index,criterion] of criteria.entries())
    if (!covered.has(index)) faults.push(`No ticket covers goal criterion ${index}: "${String(criterion).replace(/\s+/g,' ').slice(0,160)}". Add its index to the covers of the ticket that meets it.`);
  faults.push(...dependencyFaults(plan,keys));
  if (faults.length) throw new Error('Plan refused. '+faults.join(' '));
}
