import {executeWithCostRecheck} from './cost-admission.ts';
import type {CostAdmission} from '../runtime/invocation-cost.ts';
import {ActivityFailure,CancellationScope,TimeoutFailure,isCancellation,proxyActivities,uuid4} from '@temporalio/workflow';
import {MAX_ORCHESTRATOR_RULINGS} from '../checks/orchestrator-triage.ts';
import type {Invocation} from '../agents/herdr.ts';
import type {DecisionRecord,Ruling,RulingReview,TriageContext} from '../checks/orchestrator-triage.ts';
import {TICKET_CHECK_TIMEOUT_MS,TICKET_CHECK_TOKEN_BUDGET,TICKET_CHECK_TOKEN_LIMIT,ticketCheckExecutionOptions,type TicketCheckPhase,type TicketNeedCheck} from '../contracts/ticket-need.ts';
import type {AggregateOutcomeEvidence,prepareGoalOutcome,prepareGoalTicketCheck,readGoalTicketCheck,recordGoalTicketChecks,removeGoalTicketProbe,
  settleSatisfiedGoalTicket,settleSupersededGoalTicket} from './goal-preparation.ts';
import type {invocationProof} from './invocation-workflow.ts';
import type {GoalManifest,InvocationOutcome} from './invocation-types.ts';

type Prepared=Awaited<ReturnType<typeof prepareGoalTicketCheck>>;
type Location=Prepared['location'];
interface TicketCheckReview {location:Location;record:DecisionRecord}
export interface TicketCheckResult {check:TicketNeedCheck;decision?:TicketCheckReview;acceptance?:string[];ownerTimeoutMs?:number}

export function inconclusive(check:TicketNeedCheck,detail:string,remaining=check.remaining):TicketNeedCheck{
  const {phase,at,commit}=check;
  return {phase,at,commit,outcome:'unchecked',covered:[],remaining,detail:detail.slice(0,2000)};
}

const options={startToCloseTimeout:'30 seconds',scheduleToCloseTimeout:'30 seconds',retry:{maximumAttempts:1},
  cancellationType:'WAIT_CANCELLATION_COMPLETED'} as const;
export const ticketCheckActivities=proxyActivities<{
  prepareGoalTicketCheck:typeof prepareGoalTicketCheck;
  prepareGoalOutcome(...args:Parameters<typeof prepareGoalOutcome>):Promise<Parameters<typeof invocationProof>>;
  readGoalTicketCheck:typeof readGoalTicketCheck;
  recordGoalTicketChecks:typeof recordGoalTicketChecks;
  removeGoalTicketProbe:typeof removeGoalTicketProbe;
  settleSatisfiedGoalTicket:typeof settleSatisfiedGoalTicket;
  settleSupersededGoalTicket:typeof settleSupersededGoalTicket;
  prepareRulingReview(request:{id:string;directory:string;owner:Prepared['owner'];team:Prepared['team'];ruling:Ruling;context:TriageContext}):
    Promise<{invocation?:Invocation}>;
  readRulingReview(directory:string,context:TriageContext,independent:false,execution:{proposed:Invocation;reviewed:Invocation;ruling:Ruling}):Promise<RulingReview>;
  recordTicketDecision(location:Location,record:DecisionRecord):Promise<DecisionRecord[]>;
  stopInvocation(invocation:Invocation):Promise<void|'stopped'|'unstarted'>;
}>(options);
const boundedTurn=proxyActivities<{
  executeInvocation(invocation:Invocation,cost?:CostAdmission):Promise<Pick<InvocationOutcome,'state'|'exitCode'|'directory'|'failure'|'failureCode'|'execution'>>;
}>(ticketCheckExecutionOptions);

async function runTurn(spec:Invocation,ticket:string):Promise<{invocation?:Invocation;finding?:string}>{
  const invocation={...spec,timeoutMs:TICKET_CHECK_TIMEOUT_MS,readOnlyTicketCheck:true as const,
    // Recorded preparation results without an allowance retain the original invocation arguments on replay.
    ticketCheckTokenLimit:spec.ticketCheckTokenLimit??TICKET_CHECK_TOKEN_LIMIT,codebaseMemory:false};
  try{
    const result=await executeWithCostRecheck(boundedTurn.executeInvocation,invocation,ticket);
    if(result.state==='completed'&&result.exitCode===0&&!result.failure&&!result.failureCode)
      return {invocation:result.execution??{...invocation,directory:result.directory}};
    if(result.failureCode==='INVOCATION_DEADLINE')return {finding:'The ticket probe reached its time limit.'};
    if(result.failureCode===TICKET_CHECK_TOKEN_BUDGET)return {finding:'The ticket probe reached its token budget.'};
  }catch(error){
    await CancellationScope.nonCancellable(()=>ticketCheckActivities.stopInvocation(invocation)).catch(()=>{});
    if(isCancellation(error)||CancellationScope.current().consideredCancelled)throw error;
    if(error instanceof ActivityFailure&&error.cause instanceof TimeoutFailure)return {finding:'The ticket probe reached its time limit.'};
  }
  return {};
}

async function reviewScope(input:Prepared,proposal:Invocation,check:TicketNeedCheck):Promise<TicketCheckReview|undefined>{
  const commit=check.commit!;
  const covered=check.covered.map(({index,path,reason})=>`${input.acceptance[index]} (${path}) — ${reason}`);
  const title='Keep the acceptance still needed on the target';
  const ruling:Ruling={kind:'rule',title,mechanism:'Already satisfied acceptance',conservative:true,
    rule:`Implement the remaining criteria. Verify the entire original acceptance.`,readingPoint:commit,test:'Observe the covered criteria at the pinned commit',
    verifier:'Verify the entire original acceptance against the final candidate',narrows:'implementation scope',
    nowRejected:[],nowAccepted:[],acceptanceLinesTouched:[],invariantsTouched:[],verifierScope:'All original criteria',
    scope:{forms:check.covered.map(item=>`Acceptance item ${item.index+1}`),outOfScope:'Evidence at a different commit',risk:'ordinary'}};
  const context={...input.context,ticketCheck:{commit,covered:check.covered}};
  const id=uuid4(),directory=input.owner.directory+'-review';
  const prepared=await ticketCheckActivities.prepareRulingReview({id,directory,owner:input.owner,team:input.team,ruling,context});
  const reviewed=prepared.invocation&&(await runTurn(prepared.invocation,input.location.key)).invocation;
  if(!reviewed)return;
  const review=await ticketCheckActivities.readRulingReview(reviewed.directory,context,false,{proposed:proposal,reviewed,ruling});
  if(!review.cleared)return;
  const text=[`Already satisfied at ${commit}`, ...covered.map(item=>'- '+item), 'Remaining acceptance',
    ...check.remaining.map(item=>'- '+item), 'The independent delivery review covers the original acceptance.'].join('\n');
  const {nowAccepted,nowRejected,acceptanceLinesTouched,invariantsTouched,verifierScope}=ruling;
  return {location:input.location,record:{id:`D-${id}`,kind:'rule',by:'orchestrator',title,text,at:check.at,status:'active',review,
    impact:{nowAccepted,nowRejected,acceptanceLinesTouched,invariantsTouched,verifierScope}}};
}

export async function checkGoalTicket(manifest:GoalManifest,key:string,phase:TicketCheckPhase,
  delivered:AggregateOutcomeEvidence[]):Promise<TicketCheckResult>{
  const at=new Date().toISOString();
  let check:TicketNeedCheck={phase,at,outcome:'unchecked',covered:[],remaining:[]};
  let checkout:Parameters<typeof removeGoalTicketProbe>[0]|undefined;
  let acceptance:string[]|undefined;
  try{
    const id=uuid4();
    const input=await ticketCheckActivities.prepareGoalTicketCheck(manifest,key,phase,id,delivered);
    checkout='checkout' in input?input.checkout:undefined;
    acceptance=input.acceptance;
    check={...check,commit:input.target,remaining:input.acceptance};
    const turn='invocation' in input&&input.invocation?await runTurn(input.invocation,key):undefined;
    if(!turn?.invocation)return {check:{...check,detail:input.finding??turn?.finding??'The Orchestrator ticket check did not complete.'},acceptance};
    const {invocation}=turn;
    const args=[invocation.directory,input.owner.cwd,input.target,input.acceptance,phase,at] as const;
    check=await ticketCheckActivities.readGoalTicketCheck(...args,'trackerEvidence' in input?input.trackerEvidence:undefined);
    if(phase==='planning'||check.outcome!=='partly-done')return {check,acceptance,
      ownerTimeoutMs:'ownerTimeoutMs' in input?input.ownerTimeoutMs:undefined};
    // Since #970 the owner decides scope changes and no ruling review runs; workflows started before 1.4.3 still replay it.
    if(input.context.ownerDecides)
      return {check:{...check,detail:'Crucible does not narrow a ticket without owner approval. The original implementation scope remains.'}};
    const decision=await reviewScope(input,invocation,check);
    if(!decision){
      const detail='The independent ruling review did not clear the proposed narrowing.';
      return {check:inconclusive(check,detail,acceptance),acceptance};
    }
    if(!input.context.autoApply||input.context.autonomy==='ask')
      return {check:{...check,detail:'The project requires owner approval for automatic scope decisions. The original implementation scope remains.'}};
    if(input.context.rulings>=MAX_ORCHESTRATOR_RULINGS)
      return {check:{...check,detail:'The ticket reached its automatic ruling limit. The original implementation scope remains.'}};
    return {check,decision,acceptance};
  }catch(error){
    if(isCancellation(error)||CancellationScope.current().consideredCancelled)throw error;
    const detail='The ticket check could not establish an applicable decision.';
    return {check:inconclusive(check,detail,acceptance),acceptance};
  }finally{
    if(checkout)await CancellationScope.nonCancellable(()=>ticketCheckActivities.removeGoalTicketProbe(checkout!)).catch(()=>{});
  }
}
