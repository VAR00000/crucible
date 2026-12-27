import {CommandClock} from './command-time.ts';
export type UsageProvider='codex'|'copilot'|'claude';
export interface TokenSample {
 input?:number;
 output?:number;
 cached?:number;
 cacheCreation?:number;
 model?:string;
 effort?:string;
}
/** Claude Code's per-model totals, in a result's `modelUsage` and in the transcript's `cost-state`. */
export type ClaudeModelUsage=Record<string,{inputTokens?:unknown;outputTokens?:unknown;cacheReadInputTokens?:unknown;cacheCreationInputTokens?:unknown}>;
const count=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:undefined;
const label=(value:unknown)=>typeof value==='string'&&value.trim()?value:undefined;

function sample(input:unknown,output:unknown,cached:unknown,cacheCreation?:unknown,model?:unknown,effort?:unknown):TokenSample{
 const result={input:count(input),output:count(output),cached:count(cached),cacheCreation:count(cacheCreation),
  model:label(model),effort:label(effort)};
 return Object.fromEntries(Object.entries(result).filter(([,value])=>value!==undefined));
}

/** Codex reports cumulative thread counters, Copilot reports API calls, and Claude reports print-mode results. */
export class ProviderUsage {
 private readonly reported=new Map<string,TokenSample>();
 private readonly observedCodexTurns=new Set<string>();
 private codexAttempt=0;
 private codexTurn?:string;
 private readonly baselines=new Map<string,TokenSample>();
 private readonly codexTotals=new Map<string,TokenSample>();
 private readonly claudeMessages=new Map<string,string>();
 private readonly claudeSettled=new Set<string>();
 /** Per sub-agent, its newest message. While background work runs, it may still be writing it. */
 private readonly claudeOpen=new Map<string,string>();
 private claudeBackground=false;
 private readonly claudeTurns=new Map<number,{count:number;tokens:number}>();
 private readonly claudeRestored=new Map<number,ClaudeModelUsage>();
 private baselineFromLast:boolean;
 readonly commands=new CommandClock();
 private readonly provider:UsageProvider;
 private readonly changed:(samples:TokenSample[],pending?:true)=>void;
 constructor(provider:UsageProvider,changed:(samples:TokenSample[],pending?:true)=>void=()=>{},resumed=false){
  this.provider=provider;this.changed=changed;this.baselineFromLast=resumed;
 }
 samples(){return [...this.reported.values()];}
 beginDay(){
  this.commands.reset();
  this.reported.clear();
  this.baselineFromLast=true;
  for(const [thread,total] of this.codexTotals)this.baselines.set(thread,total);
 }
 private record(key:string,value:TokenSample,force=false){
  if(!force&&JSON.stringify(this.reported.get(key))===JSON.stringify(value))return;
  this.reported.set(key,value);
  this.changed(this.samples());
 }
 private pending(key:string){
  if(this.reported.has(key))return;
  this.reported.set(key,{});
  this.changed(this.samples(),true);
 }
 beginCodex(){
  this.codexTurn=undefined;
  this.pending('codex-turn:'+ ++this.codexAttempt);
 }
 bindCodex(thread:string,turn:string){
  this.codexTurn=JSON.stringify([thread,turn]);
  const observed=this.observedCodexTurns.has(this.codexTurn);
  this.observedCodexTurns.clear();
  if(observed&&this.reported.delete('codex-turn:'+this.codexAttempt))this.changed(this.samples());
 }
 /** One command of a Codex thread or its agents, as it starts or ends. */
 codexItem(params:any,ended:boolean){
  if(params?.item?.type!=='commandExecution'||!label(params.item.id))return;
  const id=JSON.stringify([params.threadId,params.item.id]);
  if(ended)this.commands.end(id);else this.commands.start(id);
 }
 /** Copilot's journal says when a tool started and ended. Reading a shell waits for the command in it. */
 copilotTool(event:any){
  const id=label(event?.data?.toolCallId),at=Date.parse(event?.timestamp);
  if(!id)return;
  if(event.type==='tool.execution_start'&&/^(read_)?(bash|powershell)$/.test(String(event.data.toolName)))this.commands.start(id,Number.isFinite(at)?at:undefined);
  if(event.type==='tool.execution_complete')this.commands.end(id,Number.isFinite(at)?at:undefined);
 }
 private claudeCommands(row:any){
  if(row?.type==='system'&&row.subtype==='background_tasks_changed'&&Array.isArray(row.tasks))
   this.commands.background(row.tasks.filter((task:any)=>task?.task_type==='local_bash').map((task:any)=>String(task.task_id)));
  const content=row?.message?.content;
  if(!Array.isArray(content))return;
  for(const block of content){
   if(row.type==='assistant'&&block?.type==='tool_use'&&(block.name==='Bash'||block.name==='PowerShell')&&label(block.id))this.commands.start(block.id);
   if(row.type==='user'&&block?.type==='tool_result')this.commands.end(String(block.tool_use_id));
  }
 }
 /** `restored` is what the resumed session had used before this process; Claude Code counts on from there. */
 beginClaude(attempt:number,restored?:ClaudeModelUsage){
  this.claudeBackground=false;
  if(restored)this.claudeRestored.set(attempt,restored);
  this.pending(attempt+':pending');
 }
 codex(params:any){
  const key=label(params?.threadId),total=params?.tokenUsage?.total;
  if(this.provider!=='codex'||!key||!total)return;
  const turn=label(params.turnId);
  let observed=false;
  if(this.codexAttempt&&turn){
   const identity=JSON.stringify([key,turn]);
   if(identity===this.codexTurn)observed=this.reported.delete('codex-turn:'+this.codexAttempt);
   else if(!this.codexTurn)this.observedCodexTurns.add(identity);
  }
  const tokens=sample(total.inputTokens,total.outputTokens,total.cachedInputTokens);
  this.codexTotals.set(key,tokens);
  if(!this.baselineFromLast){this.record(key,tokens,observed);return;}
  if(!this.baselines.has(key)){
   const last=params.tokenUsage.last;
   this.baselines.set(key,last?difference(tokens,sample(last.inputTokens,last.outputTokens,last.cachedInputTokens)):{});
  }
  this.record(key,difference(tokens,this.baselines.get(key)!),observed);
 }
 copilot(usage:any){
  if(this.provider!=='copilot')return;
  const key=label(usage?.apiCallId);
  if(!key){this.record('',{});return;}
  this.record(key,sample(usage.inputTokens,usage.outputTokens,usage.cacheReadTokens,
   usage.cacheWriteTokens,usage.model,usage.reasoningEffort));
 }
 claude(row:any,attempt:number){
  if(this.provider!=='claude')return;
  this.claudeCommands(row);
  const prefix=attempt+':',agent=label(row?.parent_tool_use_id),channel=prefix+(agent??'');
  if(row?.type==='system'&&row.subtype==='background_tasks_changed'&&Array.isArray(row.tasks)){this.claudeBackground=row.tasks.length>0;return;}
  if(row?.type==='result'&&row.usage){this.claudeResult(row,attempt,prefix);return;}
  if(row?.type==='assistant'){
   // Counts at the message's start, so its output stays unknown until the result: a stopped worker keeps this much.
   const {id,usage,model}=row.message??{},key=prefix+label(id);
   // Claude Code writes its own error messages as a model of this name.
   if(!label(id)||!usage||model==='<synthetic>'||this.reported.has(key)||this.claudeSettled.has(key))return;
   if(agent)this.claudeOpen.set(channel,key);
   this.reported.delete(prefix+'pending');
   this.record(key,sample(usage.input_tokens,undefined,usage.cache_read_input_tokens,usage.cache_creation_input_tokens,model));
   return;
  }
  if(row?.type!=='stream_event')return;
  const event=row.event;
  if(event?.type==='message_start'){
   const message=event.message,usage=message?.usage,id=label(message?.id);
   if(!usage||!id)return;
   const key=prefix+id;
   if(this.claudeSettled.has(key))return;
   this.claudeMessages.set(channel,key);
   if(agent)this.claudeOpen.set(channel,key);
   this.reported.delete(prefix+'pending');
   this.record(key,sample(usage.input_tokens,usage.output_tokens,usage.cache_read_input_tokens,usage.cache_creation_input_tokens,message.model));
  }else if(event?.type==='message_delta'){
   const key=this.claudeMessages.get(channel),output=count(event.usage?.output_tokens);
   if(key&&output!==undefined&&this.reported.has(key))this.record(key,{...this.reported.get(key),output});
  }
 }
 /**
  * One process can report several results: a background command that ends after the final answer starts another turn.
  * `usage` covers that turn's main loop only. `modelUsage` covers the session with its sub-agents and background calls.
  */
 private claudeResult(row:any,attempt:number,prefix:string){
  const {usage}=row,breakdown:ClaudeModelUsage=row.modelUsage??{},models=Object.keys(breakdown);
  const amounts=sample(usage.input_tokens,usage.output_tokens,usage.cache_read_input_tokens,usage.cache_creation_input_tokens,
   models.length===1?models[0]:models.length?'unknown':undefined);
  const turns=this.claudeTurns.get(attempt)??{count:0,tokens:0};
  turns.count++;turns.tokens+=tokens([amounts]);
  this.claudeTurns.set(attempt,turns);
  const entries=claudeProcessUsage(breakdown,this.claudeRestored.get(attempt),turns.tokens);
  const total=prefix+'total:',turn=prefix+'turn:';
  const open=this.claudeUnfinished(entries,prefix);
  for(const key of this.reported.keys()){
   if(!key.startsWith(prefix)||open.has(key))continue;
   const settled=key.startsWith(total)||key.startsWith(turn);
   if(!settled)this.claudeSettled.add(key);
   if(entries||!settled)this.reported.delete(key);
  }
  if(entries)for(const entry of entries)this.reported.set(total+entry.model,entry);
  else this.reported.set(turn+turns.count,amounts);
  this.changed(this.samples());
 }
 /**
  * A background sub-agent can be in the middle of a message when a result arrives, so the breakdown may not hold it yet.
  * It stays until a result without background work: with its input where the breakdown is short by that much, else only as output not known.
  */
 private claudeUnfinished(entries:TokenSample[]|undefined,prefix:string){
  const seen=[...this.reported].filter(([key])=>key.startsWith(prefix)).map(([,value])=>value),open=new Map<string,TokenSample>();
  if(!this.claudeBackground)return open;
  for(const [channel,key] of this.claudeOpen){
   const value=this.reported.get(key);
   if(value&&channel.startsWith(prefix))open.set(key,value);
  }
  let missing=entries?prompt(seen)-prompt(entries):0;
  for(const [key,value] of [...open].sort(([,a],[,b])=>prompt([b])-prompt([a]))){
   const size=prompt([value]);
   if(size<=missing)missing-=size;
   else this.reported.set(key,{model:value.model,input:0,cached:0,cacheCreation:0});
  }
  return open;
 }
}

const tokens=(samples:TokenSample[])=>samples.reduce((sum,{input,output,cached,cacheCreation})=>
 sum+(input??0)+(output??0)+(cached??0)+(cacheCreation??0),0);

/** Without the output, which a message reports only at its end. */
const prompt=(samples:TokenSample[])=>tokens(samples.map(value=>({...value,output:undefined})));

/** What this process used per model, or nothing when the breakdown is incomplete or smaller than its own turns' usage. */
function claudeProcessUsage(breakdown:ClaudeModelUsage,restored:ClaudeModelUsage|undefined,turns:number):TokenSample[]|undefined{
 for(const base of restored?[restored,{}]:[{}]){
  const entries=Object.entries(breakdown).map(([model,value])=>{
   const rest=(field:keyof ClaudeModelUsage[string])=>{
    const upper=count(value?.[field]),lower=count((base as ClaudeModelUsage)[model]?.[field])??0;
    return upper!==undefined&&upper>=lower?upper-lower:undefined;
   };
   return sample(rest('inputTokens'),rest('outputTokens'),rest('cacheReadInputTokens'),rest('cacheCreationInputTokens'),model);
  });
  const used=entries.filter(entry=>tokens([entry]));
  if(entries.length&&tokens(entries)>=turns&&entries.every(entry=>
   (['input','output','cached','cacheCreation'] as const).every(field=>entry[field]!==undefined)))return used.length?used:entries;
 }
 return undefined;
}

function difference(total:TokenSample,base:TokenSample):TokenSample{
 const result:TokenSample={};
 for(const field of ['input','output','cached'] as const){
  const upper=total[field],lower=base[field];
  if(upper!==undefined&&lower!==undefined&&upper>=lower)result[field]=upper-lower;
 }
 return result;
}
