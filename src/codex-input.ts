import type {CodexNotification} from './codex-connection.ts';
import {codexBudgetHeld,CodexRpcError} from './codex-connection.ts';
import {randomUUID} from 'node:crypto';
import type {openNativeFactory} from './native-tools.ts';
import {captureNativeInput,syncNativeInput} from './native-journal.ts';
import type {FactoryStore} from './store.ts';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {nativeBootstrap,nativeStopContinuation} from './native-journal.ts';
import {nativeGoalPausedMessage} from './codex-goal-input.ts';
import {codexReportText} from './codex-report-context.ts';

function userInput(event:CodexNotification,session:string,ownedInputIds:ReadonlySet<string>){
 if(event.method!=='item/started'&&event.method!=='item/completed')return;
 const params=event.params as any,item=params?.item;
 if(params?.threadId!==session||item?.type!=='userMessage'||typeof item.clientId!=='string'
  ||!item.clientId.trim()||ownedInputIds.has(item.clientId))return;
 if(typeof item.id!=='string'||!item.id.trim()||!Array.isArray(item.content))throw Error('Invalid Codex native user input');
 const text=item.content.filter((part:any)=>part?.type==='text').map((part:any)=>{
  if(typeof part.text!=='string')throw Error('Invalid Codex native user text');return part.text;
 }).join('\n').trim();
 return text?{id:`codex:${session}:${item.id}`,text}:undefined;
}

/** Recover only the owned controller's retained events after retiring its actor. */
export function syncCodexInput(store:FactoryStore,state:string,id:string,owner:string):void{
 const current=()=>{
  const intake=store.intake(id);
  if(intake.native?.backend?.cli!=='codex'||intake.native.owner?.token!==owner||!intake.native.owner.retiring)
   throw Error('Native Codex input recovery requires its retiring owner');
  return intake;
 };
 current();syncNativeInput(store,id);
 const initial=current(),session=initial.native!.session,journal=initial.native!.codexJournal;
 if(!journal||journal.owner!==owner||journal.session!==session||!/^[a-f\d-]{36}$/i.test(journal.intake))
  throw Error('Retained native Codex controller journal ownership is unavailable');
 const directory=join(state,'native',journal.intake),file=join(directory,'codex-events.jsonl');
 if(!existsSync(file)){
  if(initial.native?.codexSession||initial.native?.journalCursor)throw Error('Retained native Codex input evidence is unavailable');
  return;
 }
 const owned=new Set<string>(),inputs=join(directory,'factory-inputs.jsonl');
 if(!existsSync(inputs))throw Error('Retained Codex factory input provenance is unavailable');
 for(const line of readFileSync(inputs,'utf8').split(/\r?\n/).filter(Boolean)){
  const input=JSON.parse(line);
  if(typeof input.session!=='string'||typeof input.clientId!=='string')throw Error('Invalid retained Codex factory input provenance');
  if(input.session===session)owned.add(input.clientId);
 }
 const observed=readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean).map(line=>userInput(JSON.parse(line),session,owned));
 const cursor=initial.native?.journalCursor,start=cursor?observed.findLastIndex(input=>input?.id===cursor):-1;
 if(cursor&&start<0&&cursor!==journal.baseCursor)throw Error('Retained native Codex input cursor is unavailable');
 const seen=new Set(observed.slice(0,start+1).flatMap(input=>input?[input.id]:[]));
 for(const input of observed.slice(start+1)){
  if(!input||seen.has(input.id))continue;
  if(current().native!.session!==session)throw Error('Native Codex input recovery session changed');
  captureNativeInput(store,id,input.text,input.id,nativeBootstrap,{human:true});seen.add(input.id);
 }
}

export function codexInputObserver(factory:ReturnType<typeof openNativeFactory>,session:string,ownedInputIds:ReadonlySet<string>,
 continuation?:{ready?:boolean;
 submit:(prompt:string,expectedTurnId?:string,reportId?:string)=>Promise<void|false>;error:(error:unknown)=>void}){
 const seen=new Set<string>(),completed=new Set<string>();
 let turn:string|undefined,successful:number|undefined,ready=continuation?.ready!==false,active=false,closed=false,resumed=false,generation=0,queued=Promise.resolve();
 let starting=false,reportFailed=false,failedReportId:string|undefined,checkedGuidanceGeneration:number|undefined;
 let refusedReportGeneration:number|undefined,budgetHeldPrompt:string|undefined;
 const canReport=()=>!closed&&ready&&!!continuation&&!active&&!starting&&successful===generation&&refusedReportGeneration!==generation;
 const context=(purpose?:'model')=>{
  const current=factory.context(purpose);
  if(current.binding.backend?.cli!=='codex'||current.binding.session!==session)throw Error('The native Codex input conversation session has changed');
  return current;
 };
 const continuePending=(prompt:string)=>{
  if(!ready)return;
  const expected=generation;
  queued=queued.then(async()=>{
   if(closed||!continuation||active||starting||generation!==expected)return;
   const {intake}=context(),input=intake.native?.input;
   if(intake.native?.owner?.retiring||intake.native?.codexGoalPaused||!input||input.completed||input.kind==='bootstrap'||intake.native?.response)return;
   context('model');
   if(prompt===nativeStopContinuation&&!factory.holdTurn(intake.id))return;
   starting=true;
   await continuation.submit(prompt===nativeStopContinuation?factory.continuePlanning(factory.store.intake(intake.id)):prompt);
  }).catch(error=>{
   if(error instanceof Error&&error.message===nativeGoalPausedMessage){starting=false;return;}
   if(error instanceof CodexRpcError&&error.code===codexBudgetHeld){starting=false;budgetHeldPrompt=prompt;}
   continuation?.error(error);
  });
 };
 return {accept(event:CodexNotification):void{
  if(closed)return;
  if(['thread/goal/updated','thread/goal/cleared'].includes(event.method)&&(event.params as any)?.threadId===session){
   context();return; // Notifications trigger a journal read; their payload never supplies authority.
  }
  const input=userInput(event,session,ownedInputIds);
  if(input){
   const {binding,intake}=context();
   const {id,text}=input;
   if(!seen.has(id)&&intake.native?.journalCursor!==id){
    captureNativeInput(factory.store,intake.id,text,id,binding.bootstrap,{human:true});seen.add(id);generation++;
   }
  }
  if(!continuation||!['turn/started','turn/completed'].includes(event.method))return;
  const params=event.params as any;
  if(params?.threadId!==session||typeof params.turn?.id!=='string'||!params.turn.id)return;
  if(event.method==='turn/started'){
   if(completed.has(params.turn.id)||active&&turn===params.turn.id)return;
   turn=params.turn.id;active=true;starting=false;generation++;successful=undefined;
  }else{
   if(turn!==params.turn.id||completed.has(params.turn.id))return;
   completed.add(params.turn.id);active=false;generation++;successful=params.turn.status==='completed'?generation:undefined;
  }
  const {binding,intake}=context();
  factory.store.observeCodexActivity(intake.id,session,binding.token,active);
  if(!active&&params.turn.status==='completed')continuePending(nativeStopContinuation);
 },canReport,report(messages:readonly string[],sourceIntake?:string,reportId?:string):Promise<boolean>{
  const expected=generation,expectedIntake=sourceIntake??(closed?undefined:context().intake.id);
  const work=queued.then(async()=>{
   if(!closed&&failedReportId&&context().intake.native?.codexReports?.lastAccepted===failedReportId){reportFailed=false;failedReportId=undefined;}
   // Native context-only reports wait for a successfully completed turn.
   if(!canReport()||!continuation||reportFailed||!messages.length||generation!==expected)return false;
   const {intake}=context();if(intake.id!==expectedIntake||intake.native?.owner?.retiring||intake.native?.codexGoalPaused)return false;
   try{
    if(context('model').intake.id!==expectedIntake)return false;
   }catch(error){if(error instanceof Error&&error.message===nativeGoalPausedMessage)return false;throw error;}
   const id=reportId??randomUUID();
   starting=true;
   try{
    if(await continuation.submit(codexReportText(id,messages),undefined,id)!==false)return true;
    starting=false;return false;
   }
   catch(error){
    if((error instanceof Error&&error.message===nativeGoalPausedMessage)||(error instanceof CodexRpcError&&error.code===codexBudgetHeld)){
     starting=false;return false;
    }
    // The pinned native servers refuse context-only startup without a write if a human turn wins the idle race.
    if(error instanceof CodexRpcError&&error.code===-32603&&
     error.message==='Codex RPC turn/start failed (-32603): failed to submit turn input: EmptyInput'){
     starting=false;refusedReportGeneration=expected;return false;
    }
    reportFailed=true;failedReportId=id;throw error; // Uncertain writes wait for their retained admission evidence.
   }
  });
  queued=work.then(()=>{},()=>{});return work;
 },atIdle(action:(eligible:()=>boolean)=>Promise<void>,recheck=false):Promise<void>{
  const expected=generation,id=closed?undefined:context().intake.id;
  const eligible=()=>!closed&&ready&&!active&&!starting&&generation===expected&&successful===generation
   &&context().intake.id===id&&!context().intake.native?.owner?.retiring;
  const work=queued.then(async()=>{
   // The existing observation loop can find a newly installed release after
   // this turn first became idle. Rechecking does not reserve a native turn.
   if(!eligible()||!recheck&&checkedGuidanceGeneration===expected)return;
   checkedGuidanceGeneration=expected;await action(eligible);
  });
  queued=work.then(()=>{},()=>{});return work;
 },recheckPending(rechecked:()=>boolean):void{
  if(!closed&&budgetHeldPrompt&&rechecked()){
   const prompt=budgetHeldPrompt;budgetHeldPrompt=undefined;continuePending(prompt);
  }
 },resumePending():void{
  if(resumed)return;resumed=true;const wasReady=ready;ready=true;
  if(!turn)continuePending(nativeBootstrap);
  else if(!wasReady&&!active&&successful===generation)continuePending(nativeStopContinuation);
 },close():void{closed=true;generation++;}};
}
