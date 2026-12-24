import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {assertTestModelEvents,testModel} from './model-policy.ts';

export const routedReviewAxes=['standards','spec'] as const;
export interface RoutedCopilotReview { prefix:string; prompts:Record<(typeof routedReviewAxes)[number],string> }
export interface RoutedCopilotPromptBinding {session:string;grant:string;ready:string;witnessCwd?:string;witnessJournal?:string;review?:RoutedCopilotReview;
 sourcePause?:{control:string;receipt:string;baseline:string;draft:string}}
type NativeEvents={id?:string;type:string;agentId?:string;data:any}[];
type WitnessInput={sessionId?:string;agentId?:string;agentType?:string;parentAgentId?:string;cwd?:string;prompt?:string};

function usageSummary(events:NativeEvents){
 const records=events.filter(event=>event.type==='session.usage_record'),identified=records.filter(event=>typeof event.data?.usage?.apiCallId==='string'&&event.data.usage.apiCallId);
 const usage=new Map(identified.map(event=>[event.data.usage.apiCallId,event.data.usage]));
 const sum=(key:string)=>usage.size&&identified.length===records.length&&[...usage.values()].every(item=>typeof item[key]==='number'&&Number.isFinite(item[key]))
  ?[...usage.values()].reduce((total,item)=>total+item[key],0):null;
 const input=sum('inputTokens'),cached=sum('cacheReadTokens'),output=sum('outputTokens');
 return {available:usage.size>0,complete:input!==null&&cached!==null&&output!==null,calls:usage.size,input,cached,output};
}

/** The SDK can stream a child start before the configuration receipt. Its prompt gate still requires that receipt. */
export function assertRoutedCopilotModelProgress(events:NativeEvents){
 const configured=new Set<string>();
 for(const event of events){
  if(event.type==='subagent.configured'&&event.agentId)configured.add(event.agentId);
  if(event.type==='subagent.started'){
   assert.ok(event.agentId);
   assert.equal(event.data?.model,testModel.modelId);
  }
  if(event.type==='assistant.turn_start'&&event.agentId)
   assert.ok(configured.has(event.agentId),'Native witness began inference before configuration was observed');
 }
 assertTestModelEvents(events.filter(event=>event.type!=='subagent.started'||configured.has(event.agentId!)));
}

export function auditRoutedCopilotTurn(events:NativeEvents){
 assertRoutedCopilotModelProgress(events);
 assertTestModelEvents(events);
 const turns=events.filter(event=>event.type==='assistant.turn_start'&&!event.agentId).length;
 assert.ok(turns>0);
 assert.equal(events.filter(event=>event.type==='user.message'&&!event.agentId).length,1);
 for(const event of events.filter(event=>event.type==='session.usage_record')){
  assert.equal(event.data?.usage?.model,testModel.modelId);
  assert.equal(event.data?.usage?.reasoningEffort,testModel.reasoningEffort);
 }
 return {turns,delegates:events.filter(event=>event.type==='subagent.started').length,usage:usageSummary(events)};
}

/** Admit only a configured child of the owned root task, once per permitted scope. */
export function claimRoutedCopilotWitness(binding:RoutedCopilotPromptBinding,session:string,
 input:WitnessInput,events:NativeEvents,expectedCall?:string):boolean{
 const {agentId}=input;
 if(!binding.witnessCwd||session!==binding.session||!agentId||agentId===session||input.sessionId!==agentId||
  input.parentAgentId!==session||input.agentType!=='general-purpose'||!input.cwd||!input.prompt)return false;
 try{
  if(realpathSync.native(input.cwd)!==realpathSync.native(binding.witnessCwd))return false;
  const grant=readFileSync(binding.grant,'utf8'),claim=readFileSync(binding.grant+'.claimed','utf8');
  if(grant!==claim||JSON.parse(grant).session!==session)return false;
  const children=events.filter(event=>event.type==='subagent.started');
  if(binding.review?children.length>routedReviewAxes.length:children.length!==1)return false;
  const child=children.filter(event=>event.agentId===agentId);
  if(child.length!==1||child[0]!.data?.agentType!=='general-purpose'||child[0]!.data?.model!==testModel.modelId)return false;
  const call=child[0]!.data?.toolCallId;
  if(typeof call!=='string'||!call||(expectedCall!==undefined&&expectedCall!==call))return false;
  const task=events.filter(event=>event.type==='tool.execution_start'&&!event.agentId&&
   event.data?.toolCallId===call&&event.data.toolName==='task'&&event.data.arguments?.agent_type==='general-purpose');
  if(task.length!==1)return false;
  let scope;
  if(binding.review){
   if(task[0]!.data?.arguments?.mode!=='sync')return false;
   const {prefix,prompts}=binding.review;
   const matching=routedReviewAxes.filter(axis=>typeof prompts[axis]==='string'&&prompts[axis]&&
    task[0]!.data?.arguments?.prompt===prompts[axis]&&input.prompt===prefix+prompts[axis]);
   if(matching.length!==1)return false;
   scope=matching[0];
  }
  if(events.some(event=>event.data?.toolCallId===call&&((event.agentId===agentId&&
   (event.type==='subagent.failed'||event.type==='subagent.completed'||event.type==='subagent.cancelled'))||
   (!event.agentId&&event.type==='tool.execution_complete'))))return false;
  const configuration=events.filter(event=>event.type==='subagent.configured'&&event.agentId===agentId);
  if(!configuration.length||!configuration.every(event=>event.data?.model===testModel.modelId&&
   event.data?.reasoningEffort===testModel.reasoningEffort))return false;
  writeFileSync(binding.grant+'.witness'+(scope?'-'+scope:''),JSON.stringify({session,agentId,call}),{flag:'wx'});
  return true;
 }catch{return false;}
}

export function readRoutedCopilotWitness(binding:RoutedCopilotPromptBinding,session:string,callback:Pick<WitnessInput,'agentId'|'prompt'>){
 if(!binding.witnessJournal||!callback.agentId||!callback.prompt||
  (session!==binding.session&&session!==callback.agentId))return {allowed:false,records:0};
 try{
  const bytes=readFileSync(binding.witnessJournal,'utf8');
  const lines=bytes.split('\n');
  if(!bytes.endsWith('\n'))lines.pop();
  const events=lines.filter(Boolean).map(line=>JSON.parse(line)) as NativeEvents;
  const roots=events.filter(event=>event.type==='session.start'&&!event.agentId);
  if(roots.length!==1||roots[0]!.data?.sessionId!==binding.session)return {allowed:false,records:events.length};
  const starts=events.filter(event=>event.type==='hook.start'&&event.agentId===callback.agentId&&
   event.data?.hookType==='userPromptSubmitted'&&event.data?.input?.prompt===callback.prompt);
  const hook=starts[0]?.data;
  if(starts.length!==1||typeof hook?.parentToolCallId!=='string'||!hook.parentToolCallId||hook.input?.agentId!==callback.agentId)
   return {allowed:false,records:events.length};
  return {allowed:claimRoutedCopilotWitness(binding,binding.session,hook.input,events,hook.parentToolCallId),records:events.length};
 }catch{return {allowed:false,records:0};}
}

/** Consume one externally issued grant after reading the exact native session's current settings. */
export async function admitRoutedCopilotPrompt(binding:RoutedCopilotPromptBinding,session:string,prompt:unknown,
 readRoot:()=>Promise<{modelId:string;reasoningEffort?:string}>,
 readAgents:()=>Promise<Record<string,Record<string,unknown>>|undefined>):Promise<boolean>{
 if(session!==binding.session||typeof prompt!=='string'||!prompt)return false;
 try{
  const sha256=createHash('sha256').update(prompt).digest('hex');
  const issued=readFileSync(binding.grant,'utf8'),grant=JSON.parse(issued);
  if(grant.session!==session||grant.sha256!==sha256)return false;
  const readiness=readFileSync(binding.ready,'utf8'),ready=JSON.parse(readiness);
  if(ready.session!==session||!Array.isArray(ready.agents)||!ready.agents.length||
   !ready.agents.every((name:unknown)=>typeof name==='string'&&name.length>0))return false;
  const agents=await readAgents();
  if(!agents||Object.keys(agents).length!==ready.agents.length||new Set(ready.agents).size!==ready.agents.length)return false;
  for(const name of ready.agents){
   const setting=Object.hasOwn(agents,name)?agents[name]:undefined;
   if(setting?.model!==testModel.modelId||setting.effortLevel!==testModel.reasoningEffort||setting.modelPolicy!=='required')return false;
  }
  const choice=await readRoot();
  if(choice.modelId!==testModel.modelId||choice.reasoningEffort!==testModel.reasoningEffort)return false;
  if(readFileSync(binding.grant,'utf8')!==issued||readFileSync(binding.ready,'utf8')!==readiness)return false;
  writeFileSync(binding.grant+'.claimed',JSON.stringify({session,sha256}),{flag:'wx'});
  return true;
 }catch{return false;}
}
