import {createHash,randomUUID} from 'node:crypto';
import {existsSync,readFileSync,statSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {dirname,join} from 'node:path';
import {budgetStatus,CostLedger,costLedgerFile,mergeCostPolicy,normalizedCostState,plannedSpend,readBudgetFile,readCostLedger,readCostPolicy,hasCostLimits,type CostScope,type CostWake} from './cost-budget.ts';
import {globalConfigFile} from './state-home.ts';
import {canonicalPath} from './path-identity.ts';
import {projectFileCandidates,type Project} from './project.ts';
import {ProviderUsage,type TokenSample,type UsageProvider} from './provider-usage.ts';
import type {Invocation} from './herdr.ts';
import type {FactoryStore,Intake} from './store.ts';
import {costBudgetHold} from './temporal-evidence-signatures.ts';
import {retainedNativeModel} from './native-worker-model.ts';

export interface CostAdmission {ticket?:string;repair?:number}
interface UsageBinding {id:string;state:string;projectFile?:string;scope?:CostScope}
export const costBindingFile=(invocation:Pick<Invocation,'directory'>)=>join(invocation.directory,'agent-spend.json');
export const costInvocationId=(invocation:Pick<Invocation,'id'|'directory'>)=>createHash('sha256')
 .update(JSON.stringify([invocation.id,process.platform==='win32'?invocation.directory.toLowerCase():invocation.directory])).digest('hex');
const globalFile=()=>globalConfigFile(process.env.LOCALAPPDATA??'.');
const globalPolicy=()=>readBudgetFile(globalFile(),'global');
const policyFor=(projectFile?:string)=>readCostPolicy(projectFile,globalFile());
const costProjectFile=(project:Project,intake?:Intake)=>intake?.projectConfigFile??project.configFile??projectFileCandidates(project.repo).find(existsSync);

function invocationScope(store:Pick<FactoryStore,'project'|'filename'>,intake:Intake,role:CostScope['role'],ticket?:string,repair?:number):CostScope{
 const project=intake.temporalProject??store.project(intake.project);
 const repository=canonicalPath(project.repo);
 return {state:normalizedCostState(dirname(store.filename)),project:project.id,repository,goal:intake.id,role,ticket,repair};
}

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
 const projectFile=costProjectFile(intake.temporalProject??store.project(intake.project),intake);
 const id=costInvocationId(invocation),state=dirname(store.filename);
 const policy=policyFor(projectFile);
 const binding:UsageBinding={id,state,projectFile,scope};
 if(!hasCostLimits(policy))return {admitted:true,binding};
 const ledger=new CostLedger(costLedgerFile(state));
 try{
  const decision=ledger.admit(id,scope,provider,policy,undefined,true,{...execution,invocationId:invocation.id});
  return {...decision,binding};
 }finally{ledger.close();}
}

interface ForegroundTurnCost {
 id:string;state:string;scope:CostScope;projectFile?:string;provider:UsageProvider;at:string;model?:string;effort?:string;
}

export function foregroundHasCostLimits(project:Project,intake?:Intake){
 return hasCostLimits(policyFor(costProjectFile(intake?.temporalProject??project,intake)));
}

/** The live foreground stays bound to its current intake even when that intake has no workflow yet. */
export function startForegroundCost(store:FactoryStore,intake:Intake,provider:UsageProvider,model?:string,effort?:string,busy=false,deferred=false):ForegroundTurnCost{
 const state=dirname(store.filename),scope=invocationScope(store,intake,'orchestrator'),at=new Date().toISOString();
 const projectFile=costProjectFile(intake.temporalProject??store.project(intake.project),intake);
 const turn={id:randomUUID(),state,scope,projectFile,provider,at,model,effort};
 if(deferred)return turn;
 const policy=policyFor(projectFile);
 if(!hasCostLimits(policy))return turn;
 if(busy)throw Error('Wait until the current Codex turn finishes before submitting another turn.');
 const ledger=new CostLedger(costLedgerFile(state));
 try{
  const decision=ledger.admit(turn.id,scope,provider,policy,at,true,undefined,'foreground:'+scope.goal);
  if(!decision.admitted)throw Object.assign(Error(decision.reason),{code:costBudgetHold});
  return turn;
 }finally{ledger.close();}
}

export function recordForegroundCost(turn:ForegroundTurnCost,samples:TokenSample[],finished=false){
 const ledger=new CostLedger(costLedgerFile(turn.state));
 try{ledger.record(turn.id,turn.scope,turn.provider,policyFor(turn.projectFile),turn.at,samples,turn.model,turn.effort,finished);}
 finally{ledger.close();}
}

export function foregroundCodexUsage(store:FactoryStore,intake:Intake,model?:string,effort?:string,busy=false,deferred=false,
 failed=(error:unknown)=>process.stderr.write('Orchestrator: Could not record Codex usage. '+String(error)+'\n')){
 const turn=startForegroundCost(store,intake,'codex',model,effort,busy,deferred);
 let finished=false,scheduled:NodeJS.Immediate|undefined;
 const save=()=>{
  scheduled=undefined;
  try{recordForegroundCost(turn,usage.samples(),finished);}catch(error){failed(error);}
 };
 const persist=()=>{
  if(!deferred){recordForegroundCost(turn,usage.samples(),finished);return;}
  if(!finished||scheduled)return;
  scheduled=setImmediate(save);
 };
 const usage=new ProviderUsage('codex',persist,true);
 const finish=()=>{if(!finished){finished=true;persist();}};
 return {usage,finish,close(){
  try{finish();}catch(error){failed(error);}
  if(scheduled){clearImmediate(scheduled);save();}
 }};
}

export function foregroundCostRechecked(store:FactoryStore,goal:string):boolean{
 const state=dirname(store.filename);
 return readCostLedger(state,ledger=>ledger.holds(normalizedCostState(state),goal)
  .some(hold=>hold.id==='foreground:'+goal&&!!hold.recheck))??false;
}

export function clearInvocationCost(state:string,invocation:Pick<Invocation,'id'|'directory'>){
 const path=costLedgerFile(state);
 if(!existsSync(path))return;
 const ledger=new CostLedger(path);
 try{ledger.clear(costInvocationId(invocation));}finally{ledger.close();}
}

/** Ends the invocation's spend rows when it stopped without its worker's finish: usage it never reported is then unknown. */
export function finishInvocationCost(state:string,invocation:Pick<Invocation,'id'|'directory'>){
 const path=costLedgerFile(state);
 if(!existsSync(path))return;
 const ledger=new CostLedger(path);
 try{ledger.finishInvocation(costInvocationId(invocation));}finally{ledger.close();}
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

export function invocationSpendReport(state:string,store?:FactoryStore,visible?:Intake[],restricted=false){
 const global=globalPolicy(),projectPolicy=(file?:string)=>mergeCostPolicy(global,readBudgetFile(file,'project'));
 const identity=normalizedCostState(state);
 const projects=(store?.projects()??[]).filter(project=>!restricted||visible?.some(intake=>intake.project===project.id));
 const items:{scope:CostScope;policy:ReturnType<typeof projectPolicy>;tickets?:{ticket:string;tracker?:string}[]}[]=projects.map(project=>({scope:{state:identity,project:project.id,repository:canonicalPath(project.repo),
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

const plainAmount=(unit:'tokens'|'usd',value:number)=>unit==='usd'?'USD '+Number(value.toFixed(2)):Math.round(value).toLocaleString('en-US')+' tokens';
const amounts=(limit:{tokens?:number;usd?:number})=>
 (['tokens','usd'] as const).filter(unit=>limit[unit]!==undefined).map(unit=>plainAmount(unit,limit[unit]!)).join(' and ');

/**
 * One line for the Orchestrator's planning turn when a cost budget applies: the limits, the spend so far and what to do when a
 * plan probably needs more (#619). Without a limit there is no line.
 */
/** The cost policy that applies to a goal: its project file over the global config. */
export function goalCostPolicy(store:Pick<FactoryStore,'project'>,intake:Intake){
 return policyFor(costProjectFile(intake.temporalProject??store.project(intake.project),intake));
}

export function planningBudgetLine(store:Pick<FactoryStore,'project'|'filename'>,intake:Intake,at=new Date().toISOString()):string|undefined{
 // The line informs planning; an unreadable budget file or a busy ledger never fails the planning turn.
 let policy:ReturnType<typeof policyFor>;
 try{policy=goalCostPolicy(store,intake);}catch{return;}
 if(!hasCostLimits(policy))return;
 const scope=invocationScope(store,intake,'orchestrator'),state=dirname(store.filename);
 let spent:ReturnType<typeof plannedSpend>|undefined;
 try{
  spent=readCostLedger(state,ledger=>plannedSpend(ledger,scope.state,intake.id,scope.repository,policy.prices,at))??
   plannedSpend(undefined,scope.state,intake.id,scope.repository,policy.prices,at);
 }catch{spent=undefined;}
 const used=(limit:{tokens?:number;usd?:number},total:NonNullable<typeof spent>['goal']|undefined)=>{
  if(!total)return 'an unavailable amount';
  const units=(['tokens','usd'] as const).filter(unit=>limit[unit]!==undefined);
  const known=units.filter(unit=>(unit==='usd'?total.costStatus:total.usageStatus)!=='unknown'||!total[unit]);
  const shown=amounts(Object.fromEntries(known.map(unit=>[unit,total[unit]])));
  const unknown=units.filter(unit=>!known.includes(unit)).map(unit=>unit==='usd'?'unknown dollars':'unknown tokens');
  return [shown,...unknown].filter(Boolean).join(' and ');
 };
 const lines=[
  ...(policy.goal?[`this goal may spend ${amounts(policy.goal)}; it has used ${used(policy.goal,spent?.goal)} so far.`]:[]),
  ...(policy.projectDay?[`This project may spend ${amounts(policy.projectDay)} per UTC day; ${used(policy.projectDay,spent?.projectDay)} used today.`]:[]),
  ...(policy.machineDay?[`This machine may spend ${amounts(policy.machineDay)} per UTC day; ${used(policy.machineDay,spent?.machineDay)} used today.`]:[]),
  ...(policy.goal?.usd!==undefined||policy.projectDay?.usd!==undefined||policy.machineDay?.usd!==undefined?['Dollar amounts are estimated from tokens.']:[]),
 ];
 return 'Cost budget: '+lines.join(' ')+' Plan within what is left. When the plan probably needs more, say so in your reply with a rough '+
  'estimate and offer a smaller first ticket or a higher limit; at the limit Crucible holds the goal for the owner.';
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
 let usageId=binding.id,usageDay=start?.at.slice(0,10),deferredStart:string|undefined;
 const persist=(finished=false)=>{
  if(copilotSession)try{
   const choice=retainedNativeModel(invocation.directory,copilotSession);
   model=choice?.modelId;effort=choice?.reasoningEffort;
  }catch{model=undefined;effort=undefined;}
  const ledger=new CostLedger(path);
  try{
   if(deferredStart){
    const next=ledger.readmit(binding.id,{},deferredStart,start).id;
    if(next!==usageId)ledger.finish(usageId);
    usageId=next;
    deferredStart=undefined;
   }
   usageDay=ledger.observe(usageId,usage.samples(),policy,undefined,model,effort,provider,start,finished);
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
 let waitingForBudget=false;
 const followUp=(signal?:AbortSignal)=>{
  const current=policyFor(binding.projectFile);
  const at=new Date().toISOString();
  if(!hasCostLimits(current)){
   turnLimited=false;
   if(usageDay!==at.slice(0,10)){usage.beginDay();deferredStart=at;}
   return;
  }
  const admit=(limits:typeof current)=>{
   const ledger=new CostLedger(path);
   try{
    const decision=ledger.readmit(binding.id,limits,undefined,start);
    waitingForBudget=!decision.admitted;
    if(decision.admitted)turnLimited=hasCostLimits(limits);
    if(decision.admitted&&decision.id!==usageId){
     usage.beginDay();
     ledger.finish(usageId);
     usageId=decision.id;
    }
    return decision;
   }finally{ledger.close();}
  };
  if(admit(current).admitted)return;
  return (async()=>{
   do{await delay(1000,undefined,{signal});}while(!admit(policyFor(binding.projectFile)).admitted);
  })();
 };
 return {usage,followUp,copilot(session:string){copilotSession=session;},selection(value:unknown){
  const reported=value as {modelId?:string;resolvedModel?:string;reasoningEffort?:string};
  model=reported.resolvedModel??reported.modelId;effort=reported.reasoningEffort;
  if(turnLimited||observedUsage&&usage.samples().length)persist();
 },finish(){
  try{persist(true);}
  finally{if(waitingForBudget)clearInvocationCost(binding.state,invocation);}
 }};
}
