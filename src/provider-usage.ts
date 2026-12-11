export type UsageProvider='codex'|'copilot'|'claude';
export interface TokenSample {
 input?:number;
 output?:number;
 cached?:number;
 cacheCreation?:number;
 model?:string;
 effort?:string;
}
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
 private readonly claudeResults=new Set<number>();
 private baselineFromLast:boolean;
 private readonly provider:UsageProvider;
 private readonly changed:(samples:TokenSample[],pending?:true)=>void;
 constructor(provider:UsageProvider,changed:(samples:TokenSample[],pending?:true)=>void=()=>{},resumed=false){
  this.provider=provider;this.changed=changed;this.baselineFromLast=resumed;
 }
 samples(){return [...this.reported.values()];}
 beginDay(){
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
 beginClaude(attempt:number){this.pending(attempt+':pending');}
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
  const prefix=attempt+':';
  if(row?.type==='result'&&row.usage){
   this.claudeResults.add(attempt);
   const {usage}=row,models=Object.keys(row.modelUsage??{});
   for(const key of this.reported.keys())if(key.startsWith(prefix))this.reported.delete(key);
   const amounts=sample(usage.input_tokens,usage.output_tokens,usage.cache_read_input_tokens,usage.cache_creation_input_tokens,
    models.length===1?models[0]:models.length?'unknown':undefined);
   // Claude Code's per-model breakdown also covers background and subagent calls that the top-level totals can leave out,
   // so a complete breakdown is priced per model; otherwise the totals stand.
   const byModel=models.map(model=>{
    const value=row.modelUsage[model];
    return sample(value?.inputTokens,value?.outputTokens,value?.cacheReadInputTokens,value?.cacheCreationInputTokens,model);
   });
   const complete=byModel.length>1&&byModel.every(value=>
    (['input','output','cached','cacheCreation'] as const).every(field=>value[field]!==undefined));
   if(complete){
    for(const entry of byModel)this.reported.set(prefix+entry.model,entry);
    this.changed(this.samples());
   }else this.record(prefix,amounts);
   return;
  }
  if(row?.type!=='stream_event'||this.claudeResults.has(attempt))return;
  const event=row.event,channel=prefix+(label(row.parent_tool_use_id)??'');
  if(event?.type==='message_start'){
   const message=event.message,usage=message?.usage,id=label(message?.id);
   if(!usage||!id)return;
   const key=prefix+id;
   this.claudeMessages.set(channel,key);
   this.reported.delete(prefix+'pending');
   this.record(key,sample(usage.input_tokens,usage.output_tokens,usage.cache_read_input_tokens,usage.cache_creation_input_tokens,message.model));
  }else if(event?.type==='message_delta'){
   const key=this.claudeMessages.get(channel),output=count(event.usage?.output_tokens);
   if(key&&output!==undefined)this.record(key,{...this.reported.get(key),output});
  }
 }
}

function difference(total:TokenSample,base:TokenSample):TokenSample{
 const result:TokenSample={};
 for(const field of ['input','output','cached'] as const){
  const upper=total[field],lower=base[field];
  if(upper!==undefined&&lower!==undefined&&upper>=lower)result[field]=upper-lower;
 }
 return result;
}
