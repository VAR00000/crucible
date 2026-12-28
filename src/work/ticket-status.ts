// One status per ticket (#972): the ticket workflow computes it from its own state and serves it in the `workflowReports`
// query, so the portal, the watcher and the stall checks read the same words instead of rebuilding them from events.
// Plain functions only: the workflow bundle imports this module.
import {MERGE_CONFLICT_STAGE,SENT_BACK_STAGE} from './loop-controller.ts';
import type {TemporalLifecycleEvent} from './temporal-workflow-reports.ts';

export type StepEvent = Pick<TemporalLifecycleEvent,'stage'|'directory'|'at'|'detail'|'check'>;

/** Who the ticket waits on: a model turn (agent), Crucible's own step, the owner, another ticket or the repository. */
export type WaitingOn = 'agent'|'crucible'|'owner'|'goal'|null;
export interface TicketStatus {state:'running'|'waiting';step:string;since?:string;waitingOn:WaitingOn;
  hold?:{id?:string;kind:string;reason:string}}

const agentStages = new Set(['Working','Submitted','Verifying','Triage','Reviewing ruling','Rejected','GateRejected','Unavailable',
  MERGE_CONFLICT_STAGE,SENT_BACK_STAGE]);

/** The step of the ticket that runs the review of the whole goal, which has no lifecycle event of its own (#1137). */
export const FINAL_REVIEW_STEP = 'Final review of the whole goal';

/** The stage of a ticket whose next agent a cost budget stopped. The cost ledger alone says whether it still waits for the owner. */
export const BUDGET_WAIT_STAGE = 'Waiting for the budget';

/** The step of a ticket whose next agent or check waits for a place on the machine. */
export const SLOT_WAIT_STEP = 'Waiting for a free place on this machine';

/** The status of a running ticket: its owner hold first, then a pause, then the final review, then the step its last lifecycle event names. */
export function ticketStatus(input:{events:readonly StepEvent[];needs?:{id?:string;kind:string;reason:string;goOn?:true};paused:boolean;pausing?:boolean;
  finalReview?:boolean;target:string}):TicketStatus {
  const {events,needs}=input;
  if (needs) return {state:'waiting',step:needs.kind==='recheck'&&!needs.goOn?'Waiting for your Re-check':'Waiting for your decision',
    since:events.findLast(event=>event.stage==='NeedsOwner')?.at,waitingOn:'owner',
    hold:{...(needs.id?{id:needs.id}:{}),kind:needs.kind,reason:needs.reason}};
  if (input.pausing) return {state:'waiting',step:'Pausing',waitingOn:'crucible'};
  if (input.paused) return {state:'waiting',step:'Paused',waitingOn:'owner'};
  if (input.finalReview) return {state:'running',step:FINAL_REVIEW_STEP,waitingOn:'agent'};
  const last = events.at(-1);
  const {step,since} = currentStep(last?.stage==='Delivered'?undefined:last,rounds([...events]),input.target);
  return {state:'running',step,...(since?{since}:{}),
    waitingOn:last?.stage==='Waiting'&&!oldVersionRun.test(last.detail??'')?'goal':last&&agentStages.has(last.stage)?'agent':'crucible'};
}

const headerLine=/^(?:project|repository|repo|branch|target|tracker|priority|type|from|requested by|language|date)\s*:/i;
/** The lines of a request that are about the work, without the ones about the request itself. */
export const withoutHeader=(lines:string[]):string[]=>lines.map(line=>line.replace(/^project\s*:\s*\S+[.;,]\s+(?=\S)/i,'')
  .replace(/^(?:goal|request|task|title|outcome|work)\s*:\s*/i,'')).filter(line=>line.trim()&&!headerLine.test(line));
/**
 * The line of a request that says the work. A superagent often opens with lines about the request itself, such as "Project: shop":
 * those, and a label such as "Goal:" in front of the work, are no title. A request of nothing else keeps its first line.
 */
export function requestTitle(request=''):string {
  const lines=request.split(/\r?\n/).map(line=>line.replace(/^\s*(?:#+\s+|[-*]\s+)?/,'').replace(/\*\*/g,'').trim()).filter(Boolean);
  return withoutHeader(lines)[0]??lines[0]??'';
}

/** A short title: the first sentence, cut at a word boundary. */
export function shortTitle(text:string|undefined, limit=72):string {
  const line = (text??'').trim().split(/\r?\n/)[0]!.replace(/\s+/g,' ').replace(/`/g,'');
  const sentence = /^(.+?[.!?])(\s|$)/.exec(line)?.[1] ?? line;
  if (sentence.length<=limit) return sentence.replace(/\.$/,'');
  return sentence.slice(0,limit-1).replace(/\s+\S*$/,'').replace(/[,;:]$/,'')+'…';
}

export const leaf = (directory:string) => directory.replace(/[\\/]+$/,'').split(/[\\/]/).at(-1)!;

/** Stages that give the ticket back to its Developer, so the run that follows is a repair. */
const failedStages = new Set(['Rejected','GateRejected','CheckFailed','CI failed',MERGE_CONFLICT_STAGE,SENT_BACK_STAGE]);
/**
 * Splits events into rounds in the order they ran: every new Developer invocation opens one, whatever its directory is
 * called (`developer-repair-2`, `developer-repair-2-resume-1-…`, `developer-repair-3-resume-2`). A run that takes over from one
 * that was interrupted, or goes on after the owner's answer, before anything sent it back is `resumed`: it carries on with the same
 * attempt (#1124).
 */
export type Round<T extends StepEvent = StepEvent> = T[] & {continued?:true;resumed?:true};
export function rounds<T extends StepEvent>(events:T[]):Round<T>[] {
  const result:Round<T>[] = [[]];
  const repairOf = (name='') => /^.*-repair-\d+/.exec(name)?.[0];
  let developer:string|undefined, held = false, failed = false;
  for (const event of events) {
    const name = leaf(event.directory);
    if (event.stage==='Working' && name!==developer) {
      const resumed = !failed&&[undefined,repairOf(developer)].includes(repairOf(name));
      if (developer!==undefined && result.at(-1)!.length) result.push(Object.assign([] as T[],resumed?{resumed:true as const}:{}));
      developer = name;
      failed = false;
    } else if (held && event.stage!=='Working') {
      // The workflow resumed after a hold without a new Developer (a Re-check): the same attempt continues in its own part.
      result.push(Object.assign([] as T[],{continued:true as const}));
    }
    held = event.stage==='NeedsOwner';
    failed ||= failedStages.has(event.stage);
    result.at(-1)!.push(event);
  }
  return result;
}
/** Attempts: rounds that started one, not the parts that a Re-check or an interrupted Developer continued. */
export const attempts = (all:Round<StepEvent>[]) => all.filter(round=>!round.continued&&!round.resumed).length;

const workspaceWord = (workspace?:string) => workspace==='clean' ? 'clean checkout' : workspace==='developer' ? 'Developer worktree' : '';

export function checkLabel(check:NonNullable<StepEvent['check']>) {
  const workspace = workspaceWord(check.checkWorkspace);
  if (check.tier) return check.tier.charAt(0).toUpperCase()+check.tier.slice(1)+' check'+(workspace?' ('+workspace+')':'');
  return `${check.phase==='integration'?'integration check':'check'} ${check.position} of ${check.total}`;
}

/** What a wait says; a detail that names the wait itself needs no word before it. */
const waitingFor = (detail?:string) => !detail ? 'Waiting: a prerequisite' : (/^Waiting\b/.test(detail)?'':'Waiting: ')+shortTitle(detail,120);

/** Crucible runs the failed check on the old version itself. The stage is the one that older releases wrote for it too. */
export const oldVersionRun = /^Running .+ on the old version\b/;

export function currentStep(event:StepEvent|undefined, all:Round<StepEvent>[], target:string):{step:string; since?:string} {
  if (!event) return {step:'Starting'};
  const since = event.check?.startedAt ?? event.at, round = attempts(all)-1;
  switch (event.stage) {
    case 'Working': return {step:event.detail??(round?`Developer repairing (repair ${round})`:all.at(-1)?.resumed?'Developer goes on':'Developer working'),since};
    case 'Submitted': return {step:event.detail??'Verifier starting',since};
    case 'GateRejected': return {step:'Required checks failed; output goes to the Developer',since};
    case 'Verifying': return {step:'Verifier reviewing',since};
    case 'Triage': return {step:'Orchestrator triage',since};
    case 'Verified': return {step:'Checks starting',since};
    case 'Rejected': return {step:'Verifier rejected; findings go to the Developer',since};
    case MERGE_CONFLICT_STAGE: return {step:'Merge conflict with the target; the Developer resolves it',since};
    case SENT_BACK_STAGE: return {step:'Sent back before review; the Developer repairs its submission',since};
    case 'Unavailable': return {step:'No valid verdict; Crucible is deciding the next step',since};
    case 'Queued': return {step:SLOT_WAIT_STEP,since};
    case 'Integrating': return {step:`Integrating into ${target}`,since};
    case 'Waiting': return {step:oldVersionRun.test(event.detail??'')?shortTitle(event.detail!,120):waitingFor(event.detail),since};
    case 'Delivered': return {step:'Delivered',since};
    case 'Completed': return {step:'Report ready',since};
  }
  if (event.check) {
    const label = checkLabel(event.check);
    const name = label[0]!.toUpperCase()+label.slice(1);
    if (event.stage==='Checking') return {step:name+(event.check.startedAt?' running':' queued'),since};
    if (event.stage==='CheckPassed'){
      if(event.check.position<event.check.total)return {step:`${name} passed; next check starting`,since};
      return {step:event.check.tier&&event.check.phase==='candidate'?name+' passed':'Checks passed',since};
    }
    if (event.stage==='CheckFailed') return {step:name+' failed; output goes to the Developer',since};
    if (event.stage==='CheckSuperseded') return {step:name+' superseded; rechecking',since};
  }
  return {step:event.stage,since};
}
