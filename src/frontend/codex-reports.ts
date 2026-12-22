import type {FactoryStore,Intake,NativeFrontend} from '../store.ts';
import {relayWorkerReports} from './native-notifications.ts';
import type {openNativeFactory} from './native-tools.ts';
import {setTimeout as delay} from 'node:timers/promises';
import {dirname,join} from 'node:path';
import {existsSync,readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {recoverGlassboxCompletions} from '../checks/glassbox-review.ts';
import {collectTemporalWorkflowReports,collectRunnerApprovalReports,type TemporalReportReader,type TemporalWorkflowReport} from '../work/temporal-workflow-reports.ts';
import {readCodexGoalInput} from '../agents/codex-goal-input.ts';
import {codexReportText,hasCodexReportContext} from '../agents/codex-report-context.ts';

type PendingReport=NonNullable<NonNullable<NativeFrontend['codexReports']>['pending']>;
type TemporalDisplay={log:(message:string)=>void|Promise<void>;eligible:()=>boolean};
type Report=(messages:readonly string[],sourceIntake:string,reportId?:string)=>Promise<boolean>;

function acknowledgeTemporalDisplay(store:FactoryStore,initial:Intake,session:string,owner:string,
 item:TemporalWorkflowReport){
 const ownsDisplay=(native:NativeFrontend|undefined)=>native?.session===session&&native.owner?.token===owner&&!native.owner.retiring;
 for(;;){
  const origin=store.intake(initial.id);
  const latest=ownsDisplay(origin.native)?origin:store.intakes(initial.project).find(intake=>ownsDisplay(intake.native));
  if(!latest?.native)return;
  try{
   return store.updateIntake(latest.id,latest.revision,{native:{...latest.native,
    codexTemporalReports:{...latest.native.codexTemporalReports,[item.key]:item.signature}}});
  }catch(error){
   // A concurrent goal switch or intake update can win before the revision check.
   if(!(error instanceof Error)||error.message!=='Stale intake revision')throw error;
  }
 }
}

function observedAdmission(report:PendingReport,source:NativeFrontend['codexSession']):boolean{
 if(report.rollout){
  if(!source||source.id!==report.session)return false;
  let admitted=false;const text=codexReportText(report.id,report.messages);
  readCodexGoalInput(source,report.rollout,undefined,row=>{if(hasCodexReportContext(row,text))admitted=true;});
  return admitted;
 }
 if(!report.journal||!existsSync(report.journal))return false;
 for(const line of readFileSync(report.journal,'utf8').split(/\r?\n/)){
  if(!line.trim())continue;
  let event:any;try{event=JSON.parse(line);}catch{continue;} // The final journal line can still be in flight.
  const item=event.params?.item;
  if(['item/started','item/completed'].includes(event.method)&&event.params?.threadId===report.session&&
   item?.type==='userMessage'&&item.clientId===report.id&&Array.isArray(item.content)&&
   item.content.filter((part:any)=>part.type==='text').map((part:any)=>part.text).join('\n').endsWith('\n'+JSON.stringify(report.messages)))return true;
 }
 return false;
}

/** Acknowledge display and native context admission independently. */
export async function relayCodexReports(store:FactoryStore,id:string,seen:Map<string,string>,
 report:Report,glassboxDatabase?:string,
 readTemporal?:TemporalReportReader,reportReady=()=>true,display?:TemporalDisplay):Promise<void>{
 let initial=store.intake(id),native=initial.native;
 if(display&&!display.eligible())return;
 const held=native?.codexReports?.pending;
 if(held){
  if(!native?.owner||native.owner.retiring||held.session!==native.session||!observedAdmission(held,native.codexSession))return;
  initial=store.updateIntake(id,initial.revision,{native:{...native,codexReports:{seen:held.signatures,lastAccepted:held.id}}});
  native=initial.native;
 }
 let temporal:TemporalWorkflowReport[]|undefined;
 if(display){
  const owner=native?.owner;
  if(!native||!owner||owner.retiring)return;
  const session=native.session;
  const displayed=new Map(Object.entries(native.codexTemporalReports??{}));
  const acknowledged=new Map([...Object.entries(native.codexReports?.seen??{}),...displayed]);
  temporal=await collectTemporalWorkflowReports(store,id,acknowledged,readTemporal);
  if(!display.eligible()||store.intake(id).revision!==initial.revision)return;
  for(const item of temporal.filter(item=>item.event==='temporal-workflow'&&!item.requiresContext)){
   await display.log(item.message);
   // A completed write belongs to the same terminal even if the active goal moved.
   const saved=acknowledgeTemporalDisplay(store,initial,session,owner.token,item);
   if(!saved||saved.id!==id||saved.revision!==initial.revision+1||!display.eligible())return;
   initial=saved;
   native=initial.native;
  }
  temporal=temporal.filter(item=>item.event==='native-approval'||item.requiresContext);
 }
 if(!reportReady())return;
 const next=new Map([...seen,...Object.entries(native?.codexReports?.seen??{})]),messages:string[]=[];
 if(glassboxDatabase)await recoverGlassboxCompletions(glassboxDatabase);
 await relayWorkerReports(store,id,next,async message=>{messages.push(message);},glassboxDatabase);
 const workflowReports=temporal??(await collectTemporalWorkflowReports(store,id,next,readTemporal)).filter(item=>!item.payload.check);
 const observations=[...collectRunnerApprovalReports(store,id,next),...workflowReports].filter(item=>next.get(item.key)!==item.signature);
 for(const observation of observations){messages.push(observation.message);next.set(observation.key,observation.signature);}
 if(messages.length){
  if(store.intake(id).revision!==initial.revision)return;
  const owner=native?.owner;
  if(!native||!owner||owner.retiring)return;
  const rollout=native.codexSession?.id===native.session
   ?readCodexGoalInput(native.codexSession,native.codexGoalJournal).cursor:undefined;
  if(native.codexSession&&!rollout)return;
  const pending:PendingReport={id:randomUUID(),intake:id,session:native.session,owner:owner.token,messages,
   signatures:Object.fromEntries(next),status:'prepared',...(rollout?{rollout}:{}),
   ...(glassboxDatabase?{journal:join(dirname(glassboxDatabase),'native',native.codexJournal?.intake??id,'codex-events.jsonl')}:{})};
  store.updateIntake(id,initial.revision,{native:{...native,codexReports:{seen:native.codexReports?.seen??{},pending}}});
  const settle=(accepted:boolean,uncertain=false)=>{
   const latest=store.intake(id),current=latest.native;
   if(current?.owner?.token!==owner.token||current.session!==pending.session||current.codexReports?.pending?.id!==pending.id){
    // new_goal can move the prepared batch while native admission is queued.
    // A confirmed non-write releases only that exact copy under the same owner.
    if(!accepted&&!uncertain)for(const moved of store.intakes(initial.project)){
     const next=moved.native,held=next?.codexReports?.pending;
     if(next?.owner?.token!==owner.token||next.session!==pending.session||held?.id!==pending.id||
       held.owner!==owner.token||held.intake!==pending.intake||held.status!=='prepared')continue;
     store.updateIntake(moved.id,moved.revision,{native:{...next,codexReports:{seen:next.codexReports!.seen,
      ...(next.codexReports!.lastAccepted?{lastAccepted:next.codexReports!.lastAccepted}:{})}}});
    }
    return;
   }
   store.updateIntake(id,latest.revision,{native:{...current,codexReports:uncertain
    ?{...current.codexReports,pending:{...pending,status:'uncertain'}}
    :{seen:accepted?pending.signatures:current.codexReports.seen,...(accepted?{lastAccepted:pending.id}:{})}}});
  };
  try{const accepted=await report(messages,id,pending.id);settle(accepted);if(!accepted)return;}
  catch(error){settle(false,true);throw error;}
 }
 seen.clear();for(const [key,value] of next)seen.set(key,value);
}

export async function observeCodexFactory(factory:ReturnType<typeof openNativeFactory>,options:{refreshInstructions:()=>void;refreshGuidance?:()=>Promise<void>;
 report:Report;logTemporal?:TemporalDisplay['log'];
 reportReady?:()=>boolean;
 reportingFailed:(error:unknown)=>void;signal:AbortSignal}):Promise<void>{
 const seen=new Map<string,string>();let reportingError:string|undefined;
 while(!options.signal.aborted){
  options.refreshInstructions();if(options.signal.aborted)return;
  await options.refreshGuidance?.();if(options.signal.aborted)return;
  const current=factory.context();
  try{
   const log=options.logTemporal;
   await relayCodexReports(factory.store,current.intake.id,seen,options.report,join(current.binding.state,'factory.sqlite'),undefined,options.reportReady,
    log?{log,eligible:()=>{
     if(options.signal.aborted)return false;
     const binding=factory.binding();
     return binding.intake===current.intake.id&&binding.session===current.binding.session&&binding.token===current.binding.token;
    }}:undefined);
   reportingError=undefined;
  }
  catch(error){if(reportingError!==String(error)){reportingError=String(error);options.reportingFailed(error);}}
  try{await delay(1000,undefined,{signal:options.signal});}catch(error){if(!options.signal.aborted)throw error;}
 }
}
