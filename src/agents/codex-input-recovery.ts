import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import type {CodexNotification} from './codex-connection.ts';
import {captureNativeInput,syncNativeInput,nativeBootstrap} from './native-journal.ts';
import type {FactoryStore} from '../store.ts';

export function userInput(event:CodexNotification,session:string,ownedInputIds:ReadonlySet<string>){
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
