import type {ProviderUsage} from './provider-usage.ts';
import {existsSync,writeSync} from 'node:fs';
import type {Invocation} from './herdr.ts';
import {openCodexSession,type CodexSessionEnd} from './codex-session.ts';
import {ROLE_PROCESS_KILLED,RoleProcessKilled,roleGone} from './role-process.ts';
import {auditCodexResultReceipts} from './codex-receipts.ts';
import {readCodexFamily} from './codex-family.ts';
import {CodexRoleEvents} from './codex-role-events.ts';
import type {CodexConnection} from './codex-connection.ts';
import type {BackendBinding} from './backend-config.ts';
import {codexInstructionJournal,readCodexResumeRollout,type CodexInstructionSource} from './codex-instructions.ts';
import {createHash,randomUUID} from 'node:crypto';
import {join,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {instructionRoot} from '../contracts/engineering-skills.ts';
import {observeCodexWorkerModel} from './codex-worker-model.ts';
import {prepareMvpHooks} from '../guard/mvp-native-hooks.ts';
import {NativeCommandApprovals} from '../guard/native-command-approvals.ts';
import {roleReminder} from '../checks/role-result.ts';
import {authorizeProviderRetry,codexAccountChanged,ProviderWaits,providerContinuePrompt,waitRecord,waitsForConnection} from './claude-worker.ts';
import {TicketCheckTokenBudget} from '../contracts/ticket-need-budget.ts';
import {CODEBASE_MEMORY_SERVER,codebaseMemoryProviderArgs,codebaseMemoryRuntimeStatus,codebaseMemoryStartupDisposition,nativeMcpStartupStatus,type NativeMcpStartupObservation} from '../memory/codebase-memory.ts';

export function codexRoleCommand(invocation:Invocation){
 const captured=invocation.backendCommand,permissions=captured?.codexPermissions;
 // The admitted network hosts and approval wait travel with the launch; the session maps them onto native policy.
 const command={executable:invocation.executable,args:invocation.args,...(permissions?{codexPermissions:permissions}:{}),
  ...(captured?.network?.length?{network:[...captured.network]}:{}),...(captured?.approvalWaitMinutes!==undefined?{approvalWaitMinutes:captured.approvalWaitMinutes}:{})};
 if(!invocation.instructions)return command;
 if(!isAbsolute(invocation.directory))throw Error('Captured Codex resources require an absolute invocation directory');
 instructionRoot(invocation.instructions);
 const extension=import.meta.url.endsWith('.ts')?'ts':'js',module=fileURLToPath(new URL('../codex-instruction-mcp.'+extension,import.meta.url));
 // Replace transport keys while retaining native per-server policy, including enabled=false.
 return {...command,args:[...command.args,
  ...(invocation.agent?.role==='verifier'||invocation.ticketCheckTokenLimit!==undefined?['-c','features.multi_agent=false']:[]),
  ...(invocation.codebaseMemoryStatus?.status==='ready'?invocation.codebaseMemoryLaunchArgs??codebaseMemoryProviderArgs('codex',invocation.cwd,invocation.codebaseMemoryStatus.executable!,true,process.env,invocation.directory):[]),
  '-c','mcp_servers.herdr_factory.command='+JSON.stringify(process.execPath),
  '-c','mcp_servers.herdr_factory.args='+JSON.stringify([module,join(invocation.directory,'invocation.json')])]};
}

/** Called only by the already-contained invocation wrapper. */
export async function runCodexWorker(invocation:Invocation,stdout:number,stderr:number,record:(name:string,value:unknown)=>void,options:{usage?:ProviderUsage;admitFollowUp?:(signal:AbortSignal)=>void|Promise<void>;deadlineAt?:()=>number|null}={}):Promise<void>{
 if(invocation.backend?.cli!=='codex'||invocation.nativeCopilot||!invocation.stdin)throw Error('Invalid native Codex role binding');
 const resume=invocation.nativeResume;
 if(resume&&(resume.provider!=='codex'||!resume.session||!resume.path))throw Error('Invalid native Codex role resume binding');
 const resuming=resume&&existsSync(resume.path);
 if(resume?.required){
  if(!resuming)throw Error('Required native Codex resume rollout is unavailable');
  if(!isDeepStrictEqual(readCodexResumeRollout(resume.path,resume.session,invocation.cwd),resume.codexRollout))
   throw Error('Required native Codex resume rollout changed after the predecessor stopped');
 }
 let source:CodexInstructionSource|undefined;
 let events:CodexRoleEvents|undefined;
 const budget=invocation.ticketCheckTokenLimit===undefined?undefined:new TicketCheckTokenBudget(invocation.ticketCheckTokenLimit);
 const mvp=prepareMvpHooks(invocation);
 const approvals=new NativeCommandApprovals(invocation,record);
 const mcpStartup:NativeMcpStartupObservation[]=[];
 const waits=new ProviderWaits({waitsForConnection:waitsForConnection(invocation),deadlineAt:options.deadlineAt});
 const session=await openCodexSession({id:invocation.id,command:codexRoleCommand(invocation),
  backgroundViewer:!invocation.codexViewerRequired,
  ...(mvp?{mvpHooks:mvp.codexHooks,mvpHookCommand:mvp.command}:{}),
  cwd:invocation.cwd,directory:invocation.directory,binding:invocation.backend,prompt:invocation.stdin,instructions:invocation.instructions,role:invocation.agent?.role,record,assignmentAtTurn:true,workspace:Boolean(invocation.agent),
  factoryPane:invocation.agent?{role:invocation.agent.role==='verifier'?'Verifier':'Developer',title:invocation.agent.name,task:invocation.agent.task}:undefined,
  session:resuming?resume.session:undefined,resumePath:resuming?resume.path:undefined,
  threadReady:thread=>approvals.bindThread(thread),serverRequest:request=>approvals.decide(request),
  terminalStatus:status=>record('terminal-prompt',{...status,at:new Date().toISOString()}),
  sessionReady:checkpoint=>record('native-checkpoint',{id:invocation.id,provider:'codex',session:checkpoint.id,path:checkpoint.path,cwd:invocation.cwd}),
  contextReady:value=>{source=value;},
  diagnostics:data=>writeSync(stderr,data),notification:event=>{
   approvals.observe(event);
   if(event.method==='mcpServer/startupStatus/updated'&&event.params&&typeof event.params==='object'){
    const params=event.params as Record<string,unknown>,name=params.name??params.serverName,status=params.status;
    if(typeof name==='string'&&['starting','ready','failed','cancelled'].includes(String(status)))
     mcpStartup.push({threadId:typeof params.threadId==='string'?params.threadId:undefined,name,status:status as NativeMcpStartupObservation['status'],
      ...(typeof params.error==='string'&&params.error?{reason:params.error}:{}),
      ...(typeof params.failureReason==='string'&&params.failureReason?{reason:params.failureReason}:{})});
   }
   const memory=codebaseMemoryRuntimeStatus(event);if(memory)record('codebase-memory-runtime',{provider:'codex',workspace:invocation.cwd,...memory});
   if(event.method==='item/completed'&&!['userMessage','error'].includes((event.params as {item?:{type?:string}}|undefined)?.item?.type??'error')){
    const attempt=waits.answered();
    if(attempt!==undefined)record('provider-answered',{id:invocation.id,attempt});
   }
   events?.accept(event);
  }});
 const modelObservation=new AbortController();
 approvals.bindSteer((threadId,expectedTurnId,text)=>session.connection.request('turn/steer',{threadId,expectedTurnId,input:[{type:'text',text}]}));
 try{
  let rolePrompt=invocation.stdin;
  if(invocation.expectedCodebaseMemory){
   const servers=[CODEBASE_MEMORY_SERVER,'herdr_factory'],deadline=Date.now()+60_000;
   for(;;){
    const states=nativeMcpStartupStatus(mcpStartup,session.thread,servers),failure=states.find(item=>item.status==='failed'||item.status==='cancelled');
    if(failure)throw Error(`Guarded Codebase Memory session MCP ${failure.server} ${failure.status}: ${failure.reason??'startup failed'}`);
    if(states.every(item=>item.status==='ready')){record('native-mcp-admission',{thread:session.thread,workspace:invocation.cwd,servers:states});break;}
    if(Date.now()>=deadline)throw Error(`Guarded Codebase Memory MCP readiness timed out: ${JSON.stringify(states)}`);
    await Promise.race([new Promise<void>(resolve=>setTimeout(resolve,100)),session.closed.then(end=>{
     throw codexEnd(invocation,end,'guarded MCP readiness');
    })]);
   }
  }else if(invocation.codebaseMemoryStatus?.status==='ready'){
   const deadline=Date.now()+10_000;
   for(;;){
    const disposition=codebaseMemoryStartupDisposition(mcpStartup,session.thread);
    if(disposition.status==='ready'){
     record('native-mcp-admission',{thread:session.thread,workspace:invocation.cwd,servers:[{server:CODEBASE_MEMORY_SERVER,status:'ready'}]});break;
    }
    if(disposition.status==='degraded'||Date.now()>=deadline){
     const reason=disposition.status==='degraded'?disposition.reason:'startup readiness timed out';
     record('codebase-memory-runtime',{provider:'codex',workspace:invocation.cwd,status:'failed',reason});
     rolePrompt+=`\n\nCodebase Memory MCP startup was unavailable for this session (${reason??'unknown startup failure'}). Do not retry startup or graph calls repeatedly. Continue with current-source investigation, mark graph evidence unavailable, and do not claim graph use.`;
     break;
    }
    await Promise.race([new Promise<void>(resolve=>setTimeout(resolve,100)),session.closed.then(end=>{
     throw codexEnd(invocation,end,'MCP readiness');
    })]);
   }
  }
  events=new CodexRoleEvents(session.thread,value=>writeSync(stdout,JSON.stringify(value)+'\n'),invocation.decisionRole==='rulingReview',budget,options.usage);
  if(invocation.instructions)events.observeResources({invocation:invocation.id,snapshot:invocation.instructions});
  if(!source)throw Error('Native Codex role instruction source is unavailable');
  await Promise.race([collectCodexRole(session.connection,session.thread,invocation.backend,events,record,{id:invocation.id,prompt:rolePrompt,source,resumed:!!resuming},
   {input:invocation.stdin,decisionRole:invocation.decisionRole,singleTurn:!!budget,waits,admitFollowUp:options.admitFollowUp&&(()=>options.admitFollowUp!(modelObservation.signal)),authorizeRetry:attempt=>authorizeProviderRetry(invocation,attempt,record)}),
   observeCodexWorkerModel(session.connection,session.thread,invocation.directory,record,modelObservation.signal),
   codexRoleEnd(invocation,session.closed,session.connection.ended)]);
 }catch(error){
  const failure=budget?.failure??error;
  throw invocation.agent&&codexAccountChanged(String((failure as Error)?.message))?Object.assign(Error((failure as Error).message),{code:ROLE_PROCESS_KILLED}):failure;
 }
 finally{modelObservation.abort();session.close();}
}


const codexEnd=(invocation:Pick<Invocation,'agent'|'decisionRole'>,end:CodexSessionEnd,before:string):Error=>
 end.error??(roleGone(invocation,end,true)?new RoleProcessKilled('Codex',end):Error(`Native Codex ${end.component} exited before ${before} (${end.code})`));

/** Rejects when the app-server or its connection ends first. A killed server loses its connection before its exit is known. */
export async function codexRoleEnd(invocation:Pick<Invocation,'agent'|'decisionRole'>,closed:Promise<CodexSessionEnd>,ended:Promise<{reason:Error}>,exitMs=2_000):Promise<never>{
 const first=await Promise.race([closed.then(end=>({end})),ended.then(({reason})=>({reason}))]);
 const end='end' in first?first.end:await Promise.race([closed,new Promise<undefined>(resolve=>setTimeout(resolve,exitMs,undefined).unref())]);
 if('reason' in first&&!(end&&!end.error&&roleGone(invocation,end,true)))throw first.reason;
 throw codexEnd(invocation,end!,'role completion');
}

/** The request boundary is native app-server RPC; events remain bound to its acknowledged root turn. */
export async function collectCodexRole(connection:Pick<CodexConnection,'request'>,thread:string,backend:BackendBinding,events:CodexRoleEvents,
 record:(name:string,value:unknown)=>void,instructions?:{id:string;prompt:string;source:CodexInstructionSource;resumed?:boolean},
 followUp:{input?:string;decisionRole?:Invocation['decisionRole'];singleTurn?:boolean;waits?:ProviderWaits;admitFollowUp?:()=>void|Promise<void>;sleep?:(ms:number)=>Promise<void>;authorizeRetry?:(attempt:number)=>Promise<void>}={}):Promise<void>{
 const asked=new Set<string>();let reminded=false;const waits=followUp.waits??new ProviderWaits({waitsForConnection:false});
 const expected=instructions?.prompt.trim(),sha256=instructions?createHash('sha256').update(instructions.prompt).digest('hex'):undefined;
 const observation=instructions?codexInstructionJournal(instructions.source,{applicationAssignment:instructions.resumed,validate:()=>{
  if(instructions.source.session!==thread)throw Error('Native Codex role instruction source belongs to another session');
 },publish:evidence=>{
  const {text,...proof}=evidence??{text:undefined};
  record('native-instruction-evidence',{invocation:instructions.id,expectedSha256:sha256,
   status:text?.trim()===expected?'observed':'unavailable',...proof});
 }}):undefined;
 const observe=(turn:string)=>{
  try{observation?.accept({method:'turn/started',params:{threadId:thread,turn:{id:turn}}});observation?.refresh();}
  catch(error){record('native-instruction-evidence',{invocation:instructions!.id,status:'unavailable',expectedSha256:sha256,error:String(error)});}
 };
 let observedTurn:string|undefined;
 const stopObserving=observation?events.observeProgress(turn=>{
  if(turn!==observedTurn)return;
  try{observation.refresh();}
  catch(error){record('native-instruction-evidence',{invocation:instructions!.id,status:'unavailable',expectedSha256:sha256,error:String(error)});}
 }):undefined;
 try{
 if(instructions?.resumed){
  // Native additionalContext truncates each value to 1,000 tokens. Reuse the
  // owned full-context append and its producer/acknowledgment observation fence.
  const checkpoint={id:randomUUID(),sha256:sha256!};
  observation!.expectInjection(checkpoint);
  const guidance={invocation:instructions.id,session:thread,transport:'factoryInjection',sha256,checkpoint:checkpoint.id};
  record('native-guidance',{...guidance,status:'prepared'});
  await connection.request('thread/inject_items',{threadId:thread,items:[{type:'message',role:'developer',content:[{type:'input_text',text:
   `<herdr-factory-guidance id="${checkpoint.id}">\n${instructions.prompt}\n</herdr-factory-guidance>`}]}]});
  const acknowledgedAfter=observation!.acknowledgeInjection(checkpoint.id);
  record('native-guidance',{...guidance,status:'supplied',acknowledgedAfter});
 }
 let first=true,text='Execute the complete factory assignment supplied in developer context. Return its required structured result, collecting any delegated work before finishing.';
 for(;;){
  if(!first){
   const held=followUp.admitFollowUp?.();
   if(held!==undefined)await held;
  }
  events.startUsage();
  let sentAt:string|undefined;
  const observeDispatch=(status:'sent'|'settled')=>{
   if(!instructions)return;
   try{record('codex-turn-dispatch',{id:instructions.id,sentAt,status});}
   catch{/* Dashboard evidence is optional for role execution. */}
  };
  const turn=await connection.request<any>('turn/start',{threadId:thread,...(first?{model:backend.model,effort:backend.reasoning}:{}),
   input:[{type:'text',text}]},()=>{sentAt=new Date().toISOString();observeDispatch('sent');})
   .finally(()=>{if(sentAt)observeDispatch('settled');});
  first=false;events.bindTurn(turn.turn?.id);observe(turn.turn.id);observedTurn=turn.turn.id;await events.settled;
  if(events.error){
   if(followUp.singleTurn)throw Error(events.error);
   // A usage limit, a missing sign-in or a lost connection is a wait, not a failure: the same thread continues afterwards.
   const wait=waits.next(events.error);
   if(!wait)throw Error(events.error);
   const {hold,ms,attempt}=wait;
   record('provider-wait',waitRecord(instructions?.id,'codex',wait));
   await (followUp.sleep??(ms=>new Promise<void>(resolve=>setTimeout(resolve,ms))))(ms);
   await followUp.authorizeRetry?.(attempt);
   record('provider-wait-ended',{id:instructions?.id,provider:'codex',at:new Date().toISOString(),attempt});
   events.beginFollowUp();text=providerContinuePrompt(hold);continue;
  }
  observe(turn.turn.id);
  const targets=new Map<string,string>();
  for(;;){
   const revision=events.activityRevision,family=await readCodexFamily(connection,thread);
   if(followUp.singleTurn&&family.threads.length)throw Error('A ticket check delegated to another agent');
   const receipts=events.complete&&!family.outstanding.length?await auditCodexResultReceipts(connection,thread,turn.turn.id,events.resultText!,family.threads):undefined;
   if(events.error)throw Error(events.error);
   if(events.familyChanged(revision,family.threads))continue;
   record('native-family',{root:thread,...family});
   for(const child of family.threads)if(child.agentPath)targets.set(child.id,child.agentPath);
   events.requireCollection(family.outstanding);
   if(receipts){
    record('native-receipts',{thread,turn:turn.turn.id,...receipts});
    for(const receipt of receipts.receipts)targets.set(receipt.child,receipt.actor);
    events.requireCollection(receipts.outstanding);
    if(events.complete){
     // A final answer without the JSON result (or a verdict without every invariant) gets one reminder each in the same thread.
     const reminder=followUp.singleTurn||followUp.input===undefined?undefined:roleReminder(events.resultText!,followUp.input,asked,followUp.decisionRole);
     if(reminder){record('codex-format-retry',{id:instructions?.id,thread,reminder,requestedAt:new Date().toISOString()});events.beginFollowUp();text=reminder;reminded=true;break;}
     const resources=events.resourceEvidence(family.threads);if(resources)record('native-resource-evidence',resources);
     observe(turn.turn.id);events.publish(receipts.receipts);return;
    }
   }
   break;
  }
  if(reminded){reminded=false;continue;}
  if(followUp.singleTurn)throw Error('A ticket check did not complete in one turn');
  const children=events.beginCollection(),conversations=children.flatMap(id=>targets.has(id)?[{id,path:targets.get(id)}]:[]);record('native-collection',{thread,previousTurn:turn.turn.id,children,conversations});
  text=`Continue the same factory assignment. These existing native children still need collection: ${JSON.stringify(children)}. Existing native conversation paths: ${JSON.stringify(conversations)}. Collect their results and follow up in their existing conversations as needed. Retain unfinished responsibility and return your required structured result only after the delegated work is resolved.`;
 }
 }finally{stopObserving?.();observation?.close();}
}
