import {Context} from '@temporalio/activity';
import {FactoryStore} from '../store.ts';
import {withoutCaseBlocks} from '../checks/closed-cases.ts';
import type {SiblingTickets} from './invocation-types.ts';

/** The reading side of the goal workflow's `outcomeReceipts` query, which tests stand in for. */
export type ReadReceipts=(goal:string)=>Promise<{key:string;status:string;cancelled?:boolean}[]>;
const readReceipts:ReadReceipts=goal=>Context.current().client.workflow.getHandle(goal).query('outcomeReceipts');

/**
 * The other tickets of this request that the owner has cancelled by now, for a ticket that may have started before (#1366).
 * Read when a role starts, so a running agent is not interrupted for work that mostly does not concern it.
 */
export async function cancelledSiblings(siblings:SiblingTickets|undefined,read=readReceipts):Promise<string[]>{
  if(!siblings)return [];
  const gone=new Set((await read(siblings.goal)).flatMap(receipt=>
    receipt.key!==siblings.key&&(receipt.status==='Cancelled'||receipt.status==='Blocked'&&receipt.cancelled)?[receipt.key]:[]));
  if(!gone.size)return [];
  const store=new FactoryStore(siblings.state,{readOnly:true});
  try{return store.intake(siblings.intake)?.plan?.flatMap(item=>gone.has(item.key)?[withoutCaseBlocks(item.outcome)]:[])??[];}
  finally{store.close();}
}

const listed=(outcomes:string[])=>['The owner cancelled this other work of the same request:',...outcomes.map(outcome=>'- '+outcome)];
export const cancelledWorkReview=(outcomes:string[]):string|undefined=>outcomes.length?[...listed(outcomes),
  'Judge the ticket without it. A criterion that names or needs the cancelled work is met when the rest of it holds; say so in its note. '+
  'What is missing only because of the cancellation is not a finding. A candidate that adds the cancelled work is a finding.'].join('\n'):undefined;
export const cancelledWorkRepair=(outcomes:string[]):string|undefined=>outcomes.length?[...listed(outcomes),
  'Do not build it, also where a finding or a criterion asks for it. Remove what this ticket already added of it, and say so in your report.'].join('\n'):undefined;
