import {createHash} from 'node:crypto';
import {closeSync,fstatSync,openSync,readFileSync,readSync,readdirSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {claudeTranscriptPath} from '../agents/claude-worker.ts';
import {recordForegroundCost,startForegroundCost} from '../runtime/invocation-cost.ts';
import type {openNativeFactory} from './native-tools.ts';
import {nativeWorkerJournalPath} from '../agents/native-worker.ts';
import {ProviderUsage} from '../agents/provider-usage.ts';

type Factory=ReturnType<typeof openNativeFactory>;
type Prompt=Parameters<Factory['capture']>[0];
interface NativeTurn {
 owner:string;
 cost:ReturnType<typeof startForegroundCost>;
 session:string;
 cwd:string;
 offsets:Record<string,number>;
 report?:string;
}

const spendFile=(bindingPath:string)=>join(dirname(bindingPath),'foreground-spend.json');
const digest=(prompt:string)=>createHash('sha256').update(prompt).digest('hex');
const block=(error:unknown)=>({decision:'block' as const,reason:error instanceof Error?error.message:String(error)});

function journals(turn:Pick<NativeTurn,'session'|'cwd'>,provider:NativeTurn['cost']['provider']){
 if(provider==='copilot')return {main:nativeWorkerJournalPath(turn.session)};
 const transcript=claudeTranscriptPath(turn.session,turn.cwd);
 const agents=join(dirname(transcript),turn.session,'subagents');
 let entries;
 try{entries=readdirSync(agents,{withFileTypes:true});}
 catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;return {main:transcript};}
 const children=entries
  .filter(entry=>entry.isFile()&&entry.name.endsWith('.jsonl'))
  .map(entry=>[entry.name,join(agents,entry.name)]);
 return {main:transcript,...Object.fromEntries(children)} as Record<string,string>;
}

function readTurn(bindingPath:string,owner:string):NativeTurn|undefined{
 try{
  const turn=JSON.parse(readFileSync(spendFile(bindingPath),'utf8')) as NativeTurn;
  if(turn.owner===owner)return turn;
 }catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
}

export function finishNativeForegroundTurn(bindingPath:string,owner:string){
 const turn=readTurn(bindingPath,owner);
 if(!turn)return;
 const {cost}=turn,usage=new ProviderUsage(cost.provider);
 for(const [name,path] of Object.entries(journals(turn,cost.provider))){
  let fd;
  try{fd=openSync(path,'r');}
  catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error;}
  try{
   const offset=turn.offsets[name]??0,size=fstatSync(fd).size;
   if(size<offset)throw Error('Native foreground journal was truncated during the turn');
   const buffer=Buffer.alloc(size-offset);
   const length=readSync(fd,buffer,0,buffer.length,offset);
   for(const line of buffer.toString('utf8',0,length).split(/\r?\n/)){
    let row;
    try{row=JSON.parse(line);}catch{continue;}
    if(cost.provider==='copilot'&&row.type==='session.usage_record')usage.copilot(row.data?.usage);
    if(cost.provider==='claude'&&row.type==='assistant'&&row.message?.model!=='<synthetic>'){
     usage.claude({type:'stream_event',parent_tool_use_id:name,event:{type:'message_start',message:row.message}},0);
     if(name==='main'&&typeof row.effort==='string')cost.effort=row.effort;
    }
   }
  }finally{closeSync(fd);}
 }
 recordForegroundCost(cost,usage.samples(),true);
 rmSync(spendFile(bindingPath),{force:true});
}

export function nativeForegroundMeter(factory:Factory,bindingPath:string){
 const owner=factory.binding().token;
 const begin=(intake:ReturnType<Factory['boundContext']>['intake'],session:string,cwd:string,report?:string)=>{
  finishNativeForegroundTurn(bindingPath,owner);
  const backend=intake.native?.backend,provider=backend?.cli==='claude'?'claude':'copilot';
  const offsets=Object.fromEntries(Object.entries(journals({session,cwd},provider)).map(([name,path])=>
   [name,statSync(path,{throwIfNoEntry:false})?.size??0]));
  const cost=startForegroundCost(factory.store,intake,provider,backend?.model,backend?.reasoning);
  const path=spendFile(bindingPath),temporary=path+'.tmp';
  writeFileSync(temporary,JSON.stringify({owner,cost,session,cwd,offsets,report} satisfies NativeTurn));
  renameSync(temporary,path);
 };
 return {
  submit(data:Prompt){
   if(data.agentId)return;
   try{
    return factory.capture(data,undefined,intake=>{
     if(readTurn(bindingPath,owner)?.report===digest(data.prompt.trim()))return;
     begin(intake,data.sessionId,factory.store.project(intake.project).repo);
    });
   }catch(error){return block(error);}
  },
  report(prompt:string){
   const {intake,binding}=factory.boundContext();
   begin(intake,binding.session,factory.store.project(intake.project).repo,digest(prompt));
  },
  stop(reason:string,agentId?:string){
   if(agentId)return;
   factory.boundContext();
   finishNativeForegroundTurn(bindingPath,owner);
   const continuation=factory.stop(reason);
   if(continuation){
    const {intake,binding}=factory.boundContext();
    try{begin(intake,binding.session,factory.store.project(intake.project).repo);}
    catch(error){process.stderr.write(block(error).reason+'\n');return;}
   }
   return continuation;
  },
 };
}
