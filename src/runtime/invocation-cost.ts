import {createHash} from 'node:crypto';
import {existsSync,readFileSync,statSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {dirname,join} from 'node:path';
import {budgetStatus,CostLedger,costLedgerFile,mergeCostPolicy,normalizedCostState,readBudgetFile,readCostLedger,hasCostLimits,utcDay,type CostScope,type CostWake} from '../checks/cost-budget.ts';
import {budgetRaise,costProjectFile,globalFile,goalCostPolicy,invocationScope,policyFor} from '../checks/planning-budget.ts';
export {goalCostPolicy,planningBudgetLine} from '../checks/planning-budget.ts';
import {repositoryKey} from '../platform/repository-folder.ts';
import {ProviderUsage,type UsageProvider} from '../agents/provider-usage.ts';
import type {Invocation} from '../agents/herdr.ts';
import {remoteWriterRunnerLabel,type RemoteWriterRunner} from '../agents/remote-writer-runner.ts';
import type {FactoryStore,Intake} from '../store.ts';
import {retainedNativeModel} from '../agents/native-worker-model.ts';

export interface CostAdmission {ticket?:string;repair?:number}
interface UsageBinding {id:string;state:string;projectFile?:string;scope?:CostScope}
export const costBindingFile=(invocation:Pick<Invocation,'directory'>)=>join(invocation.directory,'agent-spend.json');
export const costInvocationId=(invocation:Pick<Invocation,'id'|'directory'>)=>createHash('sha256')
 .update(JSON.stringify([invocation.id,process.platform==='win32'?invocation.directory.toLowerCase():invocation.directory])).digest('hex');
const globalPolicy=()=>readBudgetFile(globalFile(),'global');

/** Attribution comes from the registered workflow, including child workflows under its outcome. */
export function invocationCost(store:FactoryStore,execution:Omit<CostWake,'invocationId'>,invocation:Invocation,provider:UsageProvider|'unknown',request?:CostAdmission){
 const root=execution.workflowId.split('/')[0]!;
 const match=/^factory-(?:intake|turn)-([a-f0-9-]{36})-\d+$/i.exec(root);
 if(!match)return;
 const intake=store.intake(match[1]!);
 if(![intake.temporalAdmission,intake.temporalTurn,...(intake.temporalTurnHistory??[])].some(turn=>turn?.workflowId===root))return;
 const [,route,outcome]=execution.workflowId.split('/');
 const ticket=request?.ticket??(route==='outcome'||route==='ticket-satisfaction'?outcome:undefined);
 const parent=execution.workflowId.split('/').at(-2);
 const decision=parent==='ruling-review'?'rulingReview':parent==='triage'?'triage':undefined;
 const role=invocation.decisionRole??invocation.agent?.role??decision??'orchestrator';
 const scope=invocationScope(store,intake,role,ticket,request?.repair);
 const {purpose}=invocation;
 if(purpose?.run===invocation.id)Object.assign(scope,{recovery:purpose.recovery,pass:purpose.pass,goalReview:purpose.goalReview});
 const projectFile=costProjectFile(intake.temporalProject??store.project(intake.project),intake);
 const id=costInvocationId(invocation),state=dirname(store.filename);
 const policy=policyFor(projectFile);
 const binding:UsageBinding={id,state,projectFile,scope};
 if(!hasCostLimits(policy)){
  // The owner took the limits away instead of raising them: the stop of this turn is over, not only its wait.
  clearInvocationCost(state,invocation);
  return {admitted:true,binding};
 }
 const ledger=new CostLedger(costLedgerFile(state));
 try{
  const decision=ledger.admit(id,scope,provider,policy,undefined,true,{...execution,invocationId:invocation.id});
  return {...decision,binding};
 }finally{ledger.close();}
}

export function clearInvocationCost(state:string,invocation:Pick<Invocation,'id'|'directory'>){
 const path=costLedgerFile(state);
 if(!existsSync(path))return;
 const ledger=new CostLedger(path);
 try{ledger.clear(costInvocationId(invocation));}finally{ledger.close();}
}

/** Ends the invocation's spend rows when it stopped without its worker's finish: usage it never reported is then unknown. */
export function finishInvocationCost(state:string,invocation:Pick<Invocation,'id'|'directory'>,settled=false){
 const path=costLedgerFile(state);
 if(!existsSync(path))return;
 const ledger=new CostLedger(path);
 try{ledger.finishInvocation(costInvocationId(invocation),settled);}finally{ledger.close();}
}

/** A hosted Developer worked in the cloud and nobody told Crucible its tokens, so its run is recorded as unknown instead of not at all (#1251). */
export function recordHostedDeveloper(invocation:Pick<Invocation,'id'|'directory'>,runner:RemoteWriterRunner){
 const file=costBindingFile(invocation);
 if(!existsSync(file))return;
 const {id,state,projectFile,scope}=JSON.parse(readFileSync(file,'utf8')) as UsageBinding;
 if(!scope)return;
 const ledger=new CostLedger(costLedgerFile(state));
 try{ledger.observe(id,[],policyFor(projectFile),undefined,remoteWriterRunnerLabel[runner],undefined,runner,{scope,provider:runner,at:statSync(file).mtime.toISOString()},true);}
 finally{ledger.close();}
}

export function requestCostRecheck(store:FactoryStore,goal:string,ticket?:string){
 const state=dirname(store.filename);
 const path=costLedgerFile(state);
 if(!existsSync(path))return [];
 const ledger=new CostLedger(path);
 try{
  const identity=normalizedCostState(state);
  if(!ledger.holds(identity,goal).some(hold=>ticket===undefined||hold.scope.ticket===ticket))return [];
  const intake=store.intake(goal);
  policyFor(costProjectFile(intake.temporalProject??store.project(intake.project),intake));
  return ledger.recheckHolds(identity,goal,ticket);
 }finally{ledger.close();}
}

export function hasCostHold(store:FactoryStore,goal:string,workflowId:string){
 const state=dirname(store.filename);
 return readCostLedger(state,ledger=>ledger.holds(normalizedCostState(state),goal).some(hold=>hold.wake?.workflowId===workflowId))??false;
}

/**
 * The workflows of which a turn waits for a budget until the owner re-checks it. `ofNextTicket`: only waits that stop the goal's next
 * ticket too, which starts with its Developer: not another role's share, and not a day's budget of an earlier day.
 */
export const costHeldWorkflows=(state:string,ofNextTicket=false,at=new Date().toISOString()):string[]=>readCostLedger(state,ledger=>
 ledger.holds(normalizedCostState(state)).flatMap(hold=>hold.wake&&!hold.recheck&&(!ofNextTicket||hold.budgets.some(budget=>
  budget==='goal'||(budget==='role'?hold.scope.role==='developer':hold.day===utcDay(at))))?[hold.wake.workflowId]:[]))??[];

/** Why this planning turn waits for a budget, until the owner re-checks it. */
export function planningCostHold(store:FactoryStore,intake:Intake):string|undefined{
 const state=dirname(store.filename),workflowId=intake.pending?intake.temporalTurn?.workflowId:undefined;
 return workflowId===undefined?undefined:readCostLedger(state,ledger=>
  ledger.holds(normalizedCostState(state),intake.id).find(hold=>hold.wake?.workflowId===workflowId&&!hold.recheck)?.reason);
}

/** The new limit to offer the owner for the budget this planning turn waits for. */
export function suggestedRaise(store:FactoryStore,intake:Intake){
 const policy=goalCostPolicy(store,intake);
 return budgetRaise(readCostLedger(dirname(store.filename),ledger=>ledger.suggestRaise(invocationScope(store,intake,'orchestrator'),policy))??{},intake.project);
}

export function invocationSpendReport(state:string,store?:FactoryStore,visible?:Intake[],restricted=false){
 const global=globalPolicy(),projectPolicy=(file?:string)=>mergeCostPolicy(global,readBudgetFile(file,'project'));
 const identity=normalizedCostState(state);
 const projects=(store?.projects()??[]).filter(project=>!restricted||visible?.some(intake=>intake.project===project.id));
 const items:{scope:CostScope;policy:ReturnType<typeof projectPolicy>;tickets?:{ticket:string;tracker?:string}[]}[]=projects.map(project=>({scope:{state:identity,project:project.id,repository:repositoryKey(project.repo),
  goal:'',role:'orchestrator' as CostScope['role']},policy:projectPolicy(costProjectFile(project))}));
 if(store)for(const intake of visible??store.intakes()){
  const scope=invocationScope(store,intake,'orchestrator');
  const file=costProjectFile(intake.temporalProject??store.project(intake.project),intake);
  const tickets=store.tickets(intake.id).map(binding=>({ticket:binding.outcome,tracker:binding.ticket?.url}));
  for(const key of intake.plan?.map(item=>item.key)??(intake.brief?['outcome']:[]))
   if(!tickets.some(item=>item.ticket===key))tickets.push({ticket:key,tracker:undefined});
  items.push({scope,policy:projectPolicy(file),tickets});
 }
 const report=readCostLedger(state,ledger=>budgetStatus(ledger,identity,items,undefined,global))??budgetStatus(undefined,identity,items,undefined,global);
 if(restricted)return {...report,machine:undefined,goals:report.goals.map(goal=>({...goal,budgets:goal.budgets.filter(item=>item.scope!=='machine')}))};
 return report;
}

/** Save observed samples as they arrive so an interrupted turn still contributes its evidence. */
export function workerUsage(invocation:Invocation){
 const provider=invocation.nativeCopilot?'copilot':invocation.backend?.cli;
 const file=costBindingFile(invocation);
 if(!provider||!existsSync(file))return;
 const binding=JSON.parse(readFileSync(file,'utf8')) as UsageBinding;
 if(binding.id!==costInvocationId(invocation))throw Error('Usage binding does not match the invocation');
 const policy=policyFor(binding.projectFile);
 const limited=hasCostLimits(policy);
 const path=costLedgerFile(binding.state);
 let model:string|undefined,effort:string|undefined,copilotSession:string|undefined;
 const start=binding.scope&&{scope:binding.scope,provider,at:statSync(file).mtime.toISOString()};
 let usageId=binding.id,usageDay=start?.at.slice(0,10),deferredStart:string|undefined,earlierCommands:number|undefined;
 const persist=(finished=false)=>{
  if(copilotSession)try{
   const choice=retainedNativeModel(invocation.directory,copilotSession);
   model=choice?.modelId;effort=choice?.reasoningEffort;
  }catch{model=undefined;effort=undefined;}
  const ledger=new CostLedger(path);
  try{
   earlierCommands??=ledger.commandMs(usageId);
   if(deferredStart){
    const next=ledger.readmit(binding.id,{},deferredStart,start).id;
    if(next!==usageId)ledger.finish(usageId,deferredStart);
    usageId=next;
    deferredStart=undefined;
   }
   usageDay=ledger.observe(usageId,usage.samples(),policy,undefined,model,effort,provider,start,finished,earlierCommands+usage.commands.ms());
   if(finished&&!limited)ledger.clear(binding.id);
  }finally{ledger.close();}
 };
 let turnLimited=limited,observedUsage=false;
 const resume=invocation.nativeResume,usage=new ProviderUsage(provider,(_,pending)=>{
  // An unlimited turn keeps its pending sample in memory until the provider reports or exits.
  if(pending&&!turnLimited)return;
  if(!pending)observedUsage=true;
  persist();
 },!!resume&&existsSync(resume.path));
 let waitingForBudget=false,paused=false;
 /** The worker waits for a usage limit or its connection. The next turn is the next work. */
 const pause=()=>{
  usage.commands.stop();
  persist();
  const ledger=new CostLedger(path);
  try{ledger.pause(usageId);paused=true;}finally{ledger.close();}
 };
 const followUp=(signal?:AbortSignal)=>{
  usage.commands.stop();
  const current=policyFor(binding.projectFile);
  const at=new Date().toISOString();
  if(!hasCostLimits(current)){
   turnLimited=false;
   if(usageDay!==at.slice(0,10)){usage.beginDay();earlierCommands=0;deferredStart=at;}
   else if(paused){
    const ledger=new CostLedger(path);
    try{ledger.resume(usageId,at);}finally{ledger.close();}
   }
   paused=false;
   return;
  }
  const admit=(limits:typeof current)=>{
   const ledger=new CostLedger(path);
   try{
    const decision=ledger.readmit(binding.id,limits,undefined,start);
    waitingForBudget=!decision.admitted;
    if(decision.admitted)turnLimited=hasCostLimits(limits);
    if(decision.admitted&&decision.id!==usageId){
     usage.beginDay();earlierCommands=0;
     ledger.finish(usageId);
     usageId=decision.id;
    }
    return decision;
   }finally{ledger.close();}
  };
  if(admit(current).admitted)return;
  // The wait for the owner's re-check is not work; the admission opens the row again.
  const ledger=new CostLedger(path);
  try{ledger.finish(usageId,at);}finally{ledger.close();}
  return (async()=>{
   do{await delay(1000,undefined,{signal});}while(!admit(policyFor(binding.projectFile)).admitted);
  })();
 };
 return {usage,followUp,pause,copilot(session:string){copilotSession=session;},selection(value:unknown){
  const reported=value as {modelId?:string;resolvedModel?:string;reasoningEffort?:string};
  model=reported.resolvedModel??reported.modelId;effort=reported.reasoningEffort;
  if(turnLimited||observedUsage&&usage.samples().length)persist();
 },finish(){
  usage.commands.stop();
  try{persist(true);}
  finally{if(waitingForBudget)clearInvocationCost(binding.state,invocation);}
 }};
}
