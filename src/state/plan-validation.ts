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
export function validatePlan(plan: PlannedOutcome[] | undefined, acceptance: string[]): void {
  if (plan === undefined) return;
  if (!Array.isArray(plan) || !plan.length) throw new Error('Plan needs independently verifiable outcomes');
  const keys = new Set<string>(), outcomes = new Set<string>(), covered = new Set<number>();
  for (const item of plan) {
    if (!item || typeof item.key !== 'string' || !item.key.trim() || keys.has(item.key)
      || typeof item.outcome !== 'string' || !item.outcome.trim()
      || !Array.isArray(item.acceptance) || !item.acceptance.length
      || item.acceptance.some(value => typeof value !== 'string' || !value.trim())
      || !Array.isArray(item.dependencies) || item.dependencies.some(value => typeof value !== 'string')
      || !Array.isArray(item.covers) || !item.covers.length
      || item.covers.some(index => !Number.isSafeInteger(index) || index < 0 || index >= acceptance.length)) {
      throw new Error('Plan needs unique keys, outcomes, acceptance, dependencies and valid goal criterion indices');
    }
    // An identical outcome is not an independently deliverable second job.
    // Keep different outcomes sharing one aggregate criterion valid.
    const outcome = withoutCaseBlocks(item.outcome).trim().replace(/\s+/g, ' ').toLowerCase();
    if (outcomes.has(outcome)) throw Error('Plan contains duplicate outcomes; keep the work in one cohesive assignment');
    outcomes.add(outcome);
    keys.add(item.key); for (const index of item.covers) covered.add(index);
  }
  if (covered.size !== acceptance.length) throw new Error('Plan must cover every goal acceptance criterion');
  const visited = new Set<string>(), visiting = new Set<string>();
  const visit = (key: string): void => {
    if (!keys.has(key)) throw new Error(`Plan dependency is unknown: ${key}`);
    if (visiting.has(key)) throw new Error('Plan dependencies contain a cycle');
    if (visited.has(key)) return;
    visiting.add(key);
    for (const dependency of plan.find(item => item.key === key)!.dependencies) visit(dependency);
    visiting.delete(key); visited.add(key);
  };
  for (const key of keys) visit(key);
}
