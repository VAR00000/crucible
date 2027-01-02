import {appendFileSync,readFileSync} from 'node:fs';
import {dirname,join,} from 'node:path';
import {samePath} from './platform/path-identity.ts';
import {evaluateMvpHook,mvpHookResponse,readMvpHookPolicy} from './guard/mvp-hook.ts';
import {guardCommandShape} from './guard/guard-command-corpus.ts';
import {codebaseMemoryHookUsagePath} from './memory/codebase-memory-usage.ts';
import {indexedGraphNote,isCodebaseMemoryCommitTool,isCodebaseMemoryGraphTool,nativeHookToolCall,recordCodebaseMemoryUsage,upstreamCodebaseMemoryContext} from './memory/codebase-memory-hooks.ts';

const provider=process.argv[2],path=process.argv[3];
if(provider!=='copilot'&&provider!=='codex'&&provider!=='claude')throw Error('Unsupported factory hook host');
const deny=(reason:string)=>{
 const response=mvpHookResponse(provider,{allowed:false,reason});
 process.stdout.write(JSON.stringify(response)+'\n');
};
let passive=false;
try{
 if(!path)throw Error('Missing task-bound factory policy');
 let input='';
 for await(const chunk of process.stdin){
  input+=String(chunk);
  if(input.length>2*1024*1024)throw Error('Hook input exceeds bounded parser limit');
 }
 if(!input.trim())throw Error('Hook received no tool event');
 const payload=JSON.parse(input);
 if(!payload||typeof payload!=='object'||Array.isArray(payload))throw Error('Invalid hook event payload');
 const rawEvent=(provider==='copilot'?process.argv[4]:undefined)??payload.hook_event_name??payload.hookEventName;
 const event=typeof rawEvent==='string'?rawEvent.charAt(0).toUpperCase()+rawEvent.slice(1):undefined;
 passive=event==='SessionStart'||event==='SubagentStart'||event==='PostToolUse';
 const policy=readMvpHookPolicy(path),memory=policy.codebaseMemory,directory=dirname(path),invocationDirectory=dirname(directory);
 let response:Record<string,unknown>|undefined;
 if(event==='SessionStart'||event==='SubagentStart'){
  if(memory){
   response=await upstreamCodebaseMemoryContext(memory,provider,event,payload);
   if(!response&&typeof payload.cwd==='string'&&samePath(payload.cwd,memory.workspace))try{
    const index=JSON.parse(readFileSync(join(invocationDirectory,'codebase-memory-index.json'),'utf8'));
    if(index.status==='indexed'&&index.project===memory.project){
     const additionalContext=indexedGraphNote(memory.project);
     response=provider==='copilot'?{additionalContext}:{hookSpecificOutput:{hookEventName:event,additionalContext}};
    }
   }catch{/* The prompt already carries the source fallback. */}
  }
 }else if(event==='PostToolUse'){
  if(memory&&policy.refreshCodebaseMemory&&isCodebaseMemoryCommitTool(payload)){
   // The refresh runs detached and lease-guarded, never inside this hook, so the worker is not held up and no hook timeout limits it.
   // Loaded here only: every tool call starts this process, and only a commit needs the refresh.
   const {beginCommitRefresh}=await import('./memory/codebase-memory-refresh.ts');
   const {notice}=await beginCommitRefresh(invocationDirectory,path,memory.workspace);
   if(notice){
    response=provider==='copilot'?{additionalContext:notice}:{hookSpecificOutput:{hookEventName:'PostToolUse',additionalContext:notice}};
   }
  }else if(memory&&(provider==='copilot'||provider==='claude'))response=await upstreamCodebaseMemoryContext(memory,provider,event,payload);
 }else{
  let decision=evaluateMvpHook(policy,provider,payload,path);
  if(decision.readDenial||!decision.allowed)try{
   const called=nativeHookToolCall(payload)?.command,at=new Date().toISOString();
   const tool=payload.tool_name??payload.toolName;
   const command=called&&called.length<=4096?called:undefined;
   appendFileSync(join(directory,'events.jsonl'),JSON.stringify({
    type:decision.readDenial?'tool.read_denied':'tool.guard_denied',at,invocation:policy.invocation,provider,
    role:policy.role??({change:'developer',review:'verifier',answer:'orchestrator'} as const)[policy.mode],
    tool,toolUseId:payload.tool_use_id??payload.toolCallId,observed:decision.allowed,
    rule:decision.readDenial?.rule??decision.classification??'INVOCATION_SCOPE',path:decision.readDenial?.path,
    reason:decision.reason,buildStep:decision.buildStep,revision:decision.revision,command:command??called?.slice(0,4096)??tool,
   })+'\n');
   if(tool&&isCodebaseMemoryGraphTool(String(tool)))appendFileSync(codebaseMemoryHookUsagePath(directory),JSON.stringify({kind:'graphRejected',at:Date.now()})+'\n','utf8');
   if(!decision.allowed&&policy.mode==='change'&&decision.reason&&command)
    decision={...decision,reason:decision.reason+'\nGuard denial record '+JSON.stringify({command,at})};
  }catch(error){process.stderr.write('Could not record the guard event: '+String(error)+'\n');}
  response=mvpHookResponse(provider,decision);
  if(decision.allowed){
   if(memory&&provider!=='copilot')response=await upstreamCodebaseMemoryContext(memory,provider,'PreToolUse',payload);
   const call=nativeHookToolCall(payload);
   if(call?.command&&policy.mode==='change'){
    // Persist the admitted call before the hook lets the shell run it.
    const row={mode:policy.mode,tool:call.name,cwd:'.',command:call.command};
    appendFileSync(join(directory,'admitted-commands.jsonl'),JSON.stringify(row)+'\n');
   }else if(call?.command&&(payload.cwd===undefined||typeof payload.cwd==='string'&&samePath(payload.cwd,policy.cwd))&&
    (call.args.workdir===undefined||typeof call.args.workdir==='string'&&samePath(call.args.workdir,policy.cwd)))try{
    const shape=guardCommandShape(policy.mode,call.name,call.command);
    if(shape)appendFileSync(join(directory,'admitted-commands.jsonl'),JSON.stringify(shape)+'\n');
   }catch(error){process.stderr.write('Could not retain the guard command shape: '+String(error)+'\n');}
   try{recordCodebaseMemoryUsage(directory,payload);}catch(error){process.stderr.write(String(error)+'\n');}
  }
 }
 if(response)process.stdout.write(JSON.stringify(response)+'\n');
}catch(error){
 // Fail closed at the supported host pre-action boundary. Timeouts are a
 // separate native host behavior and must be verified in live acceptance.
 if(!passive)deny('Crucible scope guard failed: '+String(error));
}
