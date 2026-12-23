import {spawn,execFile,type ChildProcess} from 'node:child_process';
import {appendFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync} from 'node:fs';
import {join,resolve,} from 'node:path';
import {homedir} from 'node:os';
import {randomBytes,createHash} from 'node:crypto';
import {promisify,isDeepStrictEqual} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import type {BackendBinding} from './backend-config.ts';
import type {CliCommand} from '../platform/cli-runtime.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {samePath} from '../platform/path-identity.ts';
import {connectCodex,CodexRpcError,CodexRpcTimeoutError,DEFER_CODEX_SERVER_REQUEST,type CodexConnection,type CodexNotification,type CodexServerRequest} from './codex-connection.ts';
import type {codexForegroundCost,proxyCodexForeground} from './codex-foreground-cost.ts';
import {configureCodexSkills} from './codex-skills.ts';
import {observeCodexPaneStatus,type FactoryPane} from '../platform/terminal-appearance.ts';
import type {InstructionSnapshot} from '../contracts/engineering-skills.ts';
import {readCodexHooks,admitCodexMvpHook,CodexHookPrerequisiteError} from './codex-hooks.ts';
import {waitForCodexUiReadiness,codexStatusLine} from './codex-ui.ts';
import {validBackendVersion} from './backend-preflight.ts';
import {readCodexModels} from './codex-catalog.ts';
import {codexSessionModels} from './codex-model.ts';
import {codexInstructionBoundary,type CodexInstructionSource} from './codex-instructions.ts';
import {codexWorkspacePermission,qualifiedCodexPermissions,validateCodexPermissions} from './codex-permissions.ts';
import type {PreparedMvpHooks} from '../guard/mvp-native-hooks.ts';
import {defaultHerdrCorePath} from './herdr-core-path.ts';

export interface CodexSessionEnd {component:string;code:number|null;signal?:NodeJS.Signals|null;error?:Error}
export async function admitCodexWorkerViewer(binding:BackendBinding,getCurrent:()=>Promise<{modelId:string;reasoningEffort?:string}>,
 ready:(actual:{modelId:string;reasoningEffort?:string})=>void,show:()=>Promise<void>,unavailable:(error:unknown)=>void){
 const actual=await getCurrent();
 if(actual.modelId!==binding.model||actual.reasoningEffort!==binding.reasoning)
  throw Error('Native Codex model/effort does not match the role binding before the worker turn');
 ready(actual);
 void show().catch(unavailable);
}
export function validateCodexThreadDirectory(actual:unknown,expected:string):void{
 // Codex may report the real path of a workspace the Factory named through a junction (a migrated state home).
 if(typeof actual!=='string'||!samePath(actual,expected))
  throw Error('Native Codex thread directory does not match the selected workspace');
}
export interface CodexSessionOptions {
 id:string;command:CliCommand;cwd:string;directory:string;binding:BackendBinding;prompt:string;session?:string;resumePath?:string;assignmentAtTurn?:boolean;workspace?:boolean;instructions?:InstructionSnapshot;role?:string;
 mvpHooks?:PreparedMvpHooks['codexHooks'];mvpHookCommand?:string;
 factoryPane?:FactoryPane;
 backgroundViewer?:boolean;
 foregroundCost?:ReturnType<typeof codexForegroundCost>;
 record:(name:string,value:unknown)=>void;diagnostics:(data:Buffer)=>void;
 notification?:(event:CodexNotification)=>void;
 continueAfterNotificationError?:boolean;
 serverRequest?:(request:CodexServerRequest)=>Promise<unknown>;
 /** The worker terminal's Herdr status: blocked with a kind means a prompt is visible there. */
 terminalStatus?:(status:{state:string;kind?:string})=>void;
 serverReady?:(server:{pid:number;identity:string;endpoint:string;token:string})=>void|Promise<void>;
 threadReady?:(session:string)=>void|Promise<void>;
 sessionReady?:(persisted:{id:string;path:string})=>void|Promise<void>;
 contextReady?:(source:CodexInstructionSource)=>void|Promise<void>;
}

function notificationFailureCause(error:unknown):string{
 const code=error instanceof Error?(error as NodeJS.ErrnoException).code:undefined;
 if(code&&['EACCES','EBUSY','EIO','EISDIR','ENOENT','ENOSPC','ENOTDIR','EPERM','EROFS','ERR_SQLITE_ERROR'].includes(code))return code;
 if(error instanceof TypeError)return 'TypeError';
 if(error instanceof SyntaxError)return 'SyntaxError';
 return error instanceof Error?'Error':'NonError';
}

export function codexSessionNotifications(options:Pick<CodexSessionOptions,'directory'|'record'|'notification'|'continueAfterNotificationError'>){
 const journal=join(options.directory,'codex-events.jsonl');
 const failed=(event:CodexNotification,source:'journal'|'callback',error:unknown)=>{
  const method=event.method.length<=120&&/^[A-Za-z][\w.-]*(?:\/[\w.-]+)*$/.test(event.method)
   ?event.method:'invalid notification method';
  const diagnostic={method,source,cause:notificationFailureCause(error)};
  try{options.record('native-observer-error',diagnostic);}
  catch{process.stderr.write('Codex notification observer failed '+JSON.stringify(diagnostic)+'\n');}
  if(!options.continueAfterNotificationError)throw error;
 };
 return (event:CodexNotification)=>{
  try{appendFileSync(journal,JSON.stringify(event)+'\n');}
  catch(error){failed(event,'journal',error);}
  // The live observer can still capture input when its recovery journal is temporarily unwritable.
  try{options.notification?.(event);}
  catch(error){failed(event,'callback',error);}
 };
}

/** Native sandbox ACL setup must only traverse this process's scratch files.
 * Keep Windows scratch outside the deep invocation tree: nested build/test repos
 * otherwise exceed ordinary tool path limits. Do not inherit a parent's TEMP.
 */
export function codexSessionEnvironment(directory:string){
 let temporary:string;
 if(process.platform==='win32'){
  // LOCALAPPDATA may itself be an isolated provider profile inside the deep
  // state tree. Anchor scratch to the OS user profile, not provider overrides.
  const root=join(homedir(),'AppData','Local','Temp');
  mkdirSync(root,{recursive:true});temporary=mkdtempSync(join(root,'hf-cdx-'));
 }else{
  temporary=resolve(directory,'native-tmp');mkdirSync(temporary,{recursive:true});
 }
 return {...process.env,TEMP:temporary,TMP:temporary,TMPDIR:temporary};
}

/** The workspace profile plus network to the named hosts only; Codex enforces it with its managed network proxy. */
export const CODEX_NETWORK_PROFILE='herdr-factory-network';
export function codexNetworkProfile(hosts:readonly string[]){
 return {features:{network_proxy:true},permissions:{[CODEX_NETWORK_PROFILE]:{extends:':workspace',
  network:{enabled:true,domains:Object.fromEntries(hosts.map(host=>[host,'allow']))}}}};
}

/** Native thread configuration, shared by foregrounds and durable roles. */
export async function prepareCodexThread(connection:Pick<CodexConnection,'request'>,
 options:Pick<CodexSessionOptions,'binding'|'cwd'|'prompt'|'session'|'workspace'|'instructions'>&Partial<Pick<CodexSessionOptions,'directory'|'role'|'command'|'record'|'mvpHooks'>>&{yolo?:boolean}){
 const {binding}=options;
 if(binding.cli!=='codex'||!options.prompt.trim())throw Error('Invalid native Codex thread instructions');
 const yolo=options.yolo??options.command?.args.includes('--yolo')??false;
 const permissionSettings=options.command&&await qualifiedCodexPermissions(connection,options.cwd,options.command,yolo);
 if(options.instructions){
  const skills=await configureCodexSkills(connection,options.cwd,options.instructions,{role:options.role,directory:options.directory});options.record?.('native-skills',skills);
 }
 // Hosts the project lets a sandboxed worker reach: Codex's managed network proxy allows exactly these domains.
 const hosts=!yolo&&options.workspace?options.command?.network??[]:[];
 const permission=!yolo&&options.workspace&&(!options.session||hosts.length)?await codexWorkspacePermission(connection,options.cwd):undefined;
 const requestedPermission=permission&&hosts.length?CODEX_NETWORK_PROFILE:permission?.id;
 const context={model:binding.model,cwd:options.cwd,developerInstructions:options.prompt,
  config:{model_reasoning_effort:binding.reasoning,...(permission?{projects:permission.projects}:{}),
    ...(permission&&hosts.length?codexNetworkProfile(hosts):{}),
    ...(options.mvpHooks?{hooks:options.mvpHooks}:{})},
  ...(requestedPermission?{permissions:requestedPermission}:{}),
  ...(yolo?{approvalPolicy:'never',sandbox:'danger-full-access'}:{})};
 let started=options.session
  ?await connection.request<any>('thread/resume',{...context,threadId:options.session,excludeTurns:true})
  :await connection.request<any>('thread/start',{...context,ephemeral:false,historyMode:'legacy',allowProviderModelFallback:false});
 if(options.session&&!yolo&&started.approvalPolicy==='never'&&started.sandbox?.type==='dangerFullAccess'){
  // Native resume retains historical overrides. Read current provider defaults
  // through a zero-turn ephemeral thread before reopening an elevated session.
  const baseline=await connection.request<any>('thread/start',{model:binding.model,cwd:options.cwd,
   config:{model_reasoning_effort:binding.reasoning},ephemeral:true,allowProviderModelFallback:false});
  const modes:Record<string,string>={readOnly:'read-only',workspaceWrite:'workspace-write',dangerFullAccess:'danger-full-access'};
  const sandbox=modes[baseline.sandbox?.type];
  if(!sandbox||baseline.approvalPolicy==null)throw Error('Native Codex default permission policy is unavailable');
  const profile=typeof permissionSettings?.default_permissions==='string'?baseline.activePermissionProfile?.id:undefined;
  const released=await connection.request<any>('thread/unsubscribe',{threadId:options.session});
  if(!['unsubscribed','notLoaded'].includes(released?.status))throw Error('Native Codex elevated thread could not be unloaded for policy restoration');
  started=await connection.request<any>('thread/resume',{...context,threadId:options.session,excludeTurns:true,
   approvalPolicy:baseline.approvalPolicy,...(profile?{permissions:profile}:{sandbox}),
   ...(baseline.approvalsReviewer?{approvalsReviewer:baseline.approvalsReviewer}:{})});
  if(!isDeepStrictEqual(started.approvalPolicy,baseline.approvalPolicy)||!isDeepStrictEqual(started.sandbox,baseline.sandbox))
   throw Error('Native Codex did not restore the current default permission policy');
 }
 if(!validBackendVersion(started.thread?.cliVersion)||started.model!==binding.model||started.reasoningEffort!==binding.reasoning)
  throw Error('Native Codex version/model/effort does not match the role binding');
 const thread=started.thread.id;
 if(typeof thread!=='string'||!thread||options.session&&thread!==options.session)throw Error('Native Codex thread identity changed');
 if(yolo&&(started.approvalPolicy!=='never'||started.sandbox?.type!=='dangerFullAccess'))
  throw Error('Native Codex did not apply the requested yolo policy');
 if(!yolo){
  let expectedProfile=requestedPermission;
  // A resumed worker can retain the profile selected at fresh start without a launch override.
  if(options.session&&options.workspace&&permissionSettings&&permissionSettings.sandbox_mode==null&&
    permissionSettings.default_permissions==null&&started.activePermissionProfile?.id===':workspace'){
   expectedProfile=(await codexWorkspacePermission(connection,options.cwd))?.id;
   if(!expectedProfile)throw Error('Native Codex did not apply its qualified permission settings: retained workspace profile is no longer allowed');
  }
  validateCodexPermissions(expectedProfile
   ?{...permissionSettings,default_permissions:expectedProfile}:permissionSettings,started);
 }
 return {...started,requestedPermission};
}

interface CheckpointJournal {path:string;live:()=>boolean}
const CHECKPOINT_INITIALIZATION_MS=60_000;

function checkpointRecords(bytes:Buffer){
 const records:{start:number;end:number;value:any}[]=[];
 let start=0;
 for(;;){
  const end=bytes.indexOf(10,start);if(end<0)return records;
  const line=bytes.toString('utf8',start,end);
  if(line.trim())records.push({start,end:end+1,value:JSON.parse(line)});
  start=end+1;
 }
}

function checkpointRecord(records:ReturnType<typeof checkpointRecords>,thread:string,checkpoint:string,start:number){
 const headers=records.filter(record=>record.value.type==='session_meta');
 if(!headers.length)return;
 if(headers.length!==1||headers[0]!.value.payload?.id!==thread)throw Error('Native Codex checkpoint journal has another session');
 const matches=records.filter(record=>record.value.type==='response_item'&&record.value.payload?.type==='message'&&record.value.payload?.role==='developer')
  .flatMap(record=>(Array.isArray(record.value.payload.content)?record.value.payload.content:[]).map((content:any)=>({start:record.start,end:record.end,content})))
  .filter(record=>record.content.type==='input_text'&&record.content.text===checkpoint);
 if(matches.length>1)throw Error('Native Codex checkpoint was duplicated');
 const match=matches[0];if(match&&match.start>=start)return match;
}

function checkpointEffect(path:string,thread:string,checkpoint:string,boundary?:ReturnType<typeof codexInstructionBoundary>){
 if(!existsSync(path))return;
 const before=codexInstructionBoundary(path);
 if(boundary&&(before.identity!==boundary.identity||before.offset<boundary.offset))throw Error('Native Codex checkpoint journal changed');
 const match=checkpointRecord(checkpointRecords(readFileSync(path)),thread,checkpoint,boundary?.offset??0);
 if(!match)return;
 const after=codexInstructionBoundary(path);
 if(after.identity!==before.identity||after.offset<before.offset)throw Error('Native Codex checkpoint journal changed during observation');
 return {...after,checkpointStart:match.start,checkpointEnd:match.end,sha256:createHash('sha256').update(checkpoint).digest('hex')};
}

async function reconcileCheckpoint(journal:CheckpointJournal,thread:string,checkpoint:string,boundary:ReturnType<typeof codexInstructionBoundary>|undefined,started:number){
 // The configured native MCP startup window is one minute. Keep observing the
 // single original write during that window; never submit another checkpoint.
 const deadline=started+CHECKPOINT_INITIALIZATION_MS;
 while(journal.live()){
  const effect=checkpointEffect(journal.path,thread,checkpoint,boundary);
  if(effect&&journal.live())return effect;
  if(performance.now()>=deadline)return;
  await delay(50);
 }
}

export async function persistCodexThread(connection:Pick<CodexConnection,'request'>,
 options:Pick<CodexSessionOptions,'id'|'prompt'|'session'|'assignmentAtTurn'>&Partial<Pick<CodexSessionOptions,'record'>>&{checkpoint?:CheckpointJournal},thread:string):Promise<void>{
 const guidance=createHash('sha256').update(options.prompt).digest('hex');
 const checkpoint=options.session&&!options.assignmentAtTurn?options.prompt:'Factory session persistence checkpoint. Assignment instructions are supplied through native developer or application context. '
  +'This is machine context, not a human request or new authorization. '+JSON.stringify({invocation:options.id,guidanceSha256:guidance});
 const started=performance.now(),subject={session:thread,invocation:options.id};
 const journal=!options.session?options.checkpoint:undefined;
 const boundary=journal&&existsSync(journal.path)?codexInstructionBoundary(journal.path):undefined;
 options.record?.('native-checkpoint-started',subject);
 try{
  await connection.request('thread/inject_items',{threadId:thread,items:[{type:'message',role:'developer',
   content:[{type:'input_text',text:checkpoint}]}]});
 }catch(error){
  options.record?.('native-checkpoint-outcome',{...subject,elapsedMs:Math.round(performance.now()-started),
   ...(error instanceof CodexRpcError?{status:'provider-error',code:error.code}
    :{status:'unconfirmed',cause:error instanceof CodexRpcTimeoutError?'deadline':'transport'})});
  if(error instanceof CodexRpcTimeoutError&&journal){
   const observation={...subject,path:journal.path,guidanceSha256:guidance,...(boundary?{boundary}:{})};
   try{
    const effect=await reconcileCheckpoint(journal,thread,checkpoint,boundary,started);
    options.record?.('native-checkpoint-reconciliation',{...observation,status:effect?'persisted':'unavailable',
     elapsedMs:Math.round(performance.now()-started),...(effect??{})});
    if(effect)return;
   }catch{
    options.record?.('native-checkpoint-reconciliation',{...observation,status:'unavailable',cause:'journal-observation',elapsedMs:Math.round(performance.now()-started)});
   }
  }
  throw error;
 }
 options.record?.('native-checkpoint-outcome',{...subject,status:'acknowledged',elapsedMs:Math.round(performance.now()-started)});
}

/** The caller owns kernel containment before any native process is launched. */
export async function openCodexSession(options:CodexSessionOptions){
 if(!process.stdin.isTTY||!process.stdout.isTTY||!process.env.HC_TERMINAL_ID)throw Error('Codex requires a native Herdr PTY');
 const binding=options.binding;
 if(binding.cli!=='codex'||!binding.model||!binding.reasoning||!options.prompt)throw Error('Invalid native Codex session binding');
 if(options.session&&!options.resumePath)throw Error('Native Codex resume context journal is unavailable');
 const previous=options.session?codexInstructionBoundary(options.resumePath!):undefined;
 const run=promisify(execFile),token=randomBytes(32).toString('base64url'),hash=createHash('sha256').update(token).digest('hex');
 const lifetime=new AbortController(),owned:{child:ChildProcess;identity:string}[]=[];
 let connection:CodexConnection|undefined,connectionEnded=false;
 let relay:Awaited<ReturnType<typeof proxyCodexForeground>>|undefined;
 let stopped!:(value:CodexSessionEnd)=>void;
 const closed=new Promise<CodexSessionEnd>(resolve=>{stopped=resolve;});
 const completed=closed.then(end=>{throw end.error??Error(`Native Codex ${end.component} exited (${end.code})`);});
 // Observers can reject before the completion race is installed during setup.
 void completed.catch(()=>{});
 const own=(child:ChildProcess,name:string,required=true)=>{
  const ended=(code:number|null,error?:Error,signal?:NodeJS.Signals|null)=>{
   if(required)stopped({component:name,code,signal,error});
   else if(!lifetime.signal.aborted)options.record('native-viewer-exited',{id:options.id,code,error:error?.message});
  };
  child.once('error',error=>ended(-1,error));
  child.once('close',(code,signal)=>ended(code,undefined,signal));
  const identity=child.pid?processIdentity(child.pid):undefined;
  if(!child.pid||!identity)throw Error('Cannot establish native Codex process ownership');
  owned.push({child,identity});options.record(name,{id:options.id,childPid:child.pid,childIdentity:identity});
  return child;
 };
 const close=()=>{
  lifetime.abort();connection?.close();relay?.close();
  for(const {child,identity} of owned.reverse())if(child.pid&&processIdentity(child.pid)===identity)child.kill();
 };
 try{
  const environment=codexSessionEnvironment(options.directory);
  // A resumed thread can retain the version that created its history. The TUI
  // header belongs to the executable running now, not that historical version.
  const versionResult=await run(options.command.executable,[...options.command.args,'--version'],
   {cwd:options.cwd,windowsHide:true,timeout:15000,maxBuffer:1024*1024,env:environment});
  const version=/^codex-cli (\S+)$/.exec(versionResult.stdout.trim())?.[1];
  if(!validBackendVersion(version))throw Error('Cannot identify the native Codex executable version');
  options.record('native-cli',{id:options.id,provider:'codex',version});
  options.record('native-environment',{temporary:environment.TEMP});
  const server=own(spawn(options.command.executable,[...options.command.args,'app-server','--listen','ws://127.0.0.1:0',
   '--ws-auth','capability-token','--ws-token-sha256',hash],{cwd:options.cwd,windowsHide:true,stdio:['ignore','pipe','pipe'],env:environment}),'child');
  server.stdout!.resume();
  const serverEndpoint=await Promise.race([completed.then(()=>{throw Error('Codex role ended during startup');}),new Promise<string>((resolve,reject)=>{
   let buffer='';const timer=setTimeout(()=>reject(Error('Native Codex server endpoint was not observed')),15000);
   const abort=()=>{clearTimeout(timer);};lifetime.signal.addEventListener('abort',abort,{once:true});
   server.stderr!.on('data',(data:Buffer)=>{
    options.diagnostics(data);buffer=(buffer+data.toString('utf8')).slice(-8192);
    const found=[...buffer.matchAll(/ws:\/\/127\.0\.0\.1:(\d+)/g)].find(match=>Number(match[1])>0);
    if(found){clearTimeout(timer);lifetime.signal.removeEventListener('abort',abort);resolve(found[0]);}
   });
  })]);
  if(options.foregroundCost){
   const {proxyCodexForeground}=await import('./codex-foreground-cost.ts');
   relay=await proxyCodexForeground(serverEndpoint,token,options.foregroundCost);
  }
  const endpoint=relay?.endpoint??serverEndpoint;
  await options.serverReady?.({pid:server.pid!,identity:owned[0]!.identity,endpoint,token});
  connection=await connectCodex({endpoint,token,signal:lifetime.signal,serverRequest:request=>options.serverRequest?.(request)??Promise.resolve(DEFER_CODEX_SERVER_REQUEST),
   notification:codexSessionNotifications(options)});
  void connection.ended.then(()=>{connectionEnded=true;});
  const yolo=options.command.args.includes('--yolo');
  const started=await prepareCodexThread(connection,{...options,yolo});
  validateCodexThreadDirectory(started.thread.cwd,options.cwd);
  const thread=started.thread.id;
  await options.threadReady?.(thread);
  options.record('native-session',{id:options.id,provider:'codex',session:thread,version:started.thread.cliVersion,model:started.model,reasoning:started.reasoningEffort,cwd:started.thread.cwd});
  options.record('native-permissions',{session:thread,requested:started.requestedPermission??null,active:started.activePermissionProfile??null,
   sandbox:started.sandbox?.type,approvalPolicy:started.approvalPolicy,approvalsReviewer:started.approvalsReviewer});
  const hooks=await readCodexHooks(connection,options.cwd);options.record('hook-readiness',hooks);
  if(hooks.errors||hooks.needsReview.length)throw new CodexHookPrerequisiteError('Native Codex hooks require ordinary provider review or loading-error repair before role execution');
  const guidance=createHash('sha256').update(options.prompt).digest('hex');
  options.record('native-guidance',{session:thread,status:'supplied',transport:'developerInstructions',sha256:guidance});
  const path=started.thread.path;
  if(typeof path!=='string'||!path)throw Error('Native Codex session has no persistent rollout path');
  await persistCodexThread(connection,{...options,checkpoint:{path,live:()=>!lifetime.signal.aborted&&!connectionEnded&&server.exitCode===null&&server.signalCode===null}},thread);
  const persistenceDeadline=Date.now()+15000;
  while(!existsSync(path)&&Date.now()<persistenceDeadline)await delay(50);
  if(!existsSync(path))throw Error('Native Codex checkpoint persistence was not observed');
  if(options.mvpHooks){
   if(!options.mvpHookCommand)throw new CodexHookPrerequisiteError('Native Codex MVP hook command is unavailable');
   const admitted=await admitCodexMvpHook(connection,options.cwd,thread,options.mvpHookCommand,async state=>{
    const released=await connection!.request<any>('thread/unsubscribe',{threadId:thread});
    if(!['unsubscribed','notLoaded'].includes(released?.status))throw new CodexHookPrerequisiteError('Native Codex worker could not unload its zero-turn checkpoint for scoped hook approval');
    const resumed=await prepareCodexThread(connection!,{...options,session:thread,yolo,mvpHooks:{...options.mvpHooks!,state}});
    validateCodexThreadDirectory(resumed.thread.cwd,options.cwd);
    if(['approvalPolicy','sandbox','approvalsReviewer','activePermissionProfile'].some(key=>!isDeepStrictEqual(resumed[key],started[key])))
     throw new CodexHookPrerequisiteError('Native Codex worker permissions changed during scoped hook approval');
   },options.mvpHooks);
   const checked=await readCodexHooks(connection,options.cwd);options.record('hook-readiness',checked);
   if(checked.errors||checked.needsReview.length)throw new CodexHookPrerequisiteError('Native Codex hooks changed or failed loading; ordinary provider review or repair is required before role execution');
   options.record('native-mvp-hook-readiness',{thread,...admitted});
  }
  await options.sessionReady?.({id:thread,path});
  const boundary=codexInstructionBoundary(path);
  if(previous&&(previous.identity!==boundary.identity||boundary.offset<previous.offset))throw Error('Native Codex resume context journal changed during startup');
  const source={session:thread,path,start:previous?.offset??0,identity:boundary.identity};
  options.record('native-context-source',source);await options.contextReady?.(source);
  const models=codexSessionModels(connection,thread,()=>{
   if(lifetime.signal.aborted||connectionEnded)throw Error('Native Codex backend exited during UI readiness');
  });
  const showViewer=async()=>{
   const catalog=await readCodexModels((method,params)=>connection!.request(method,params)),selected=catalog.find(model=>model.id===binding.model);
   if(!selected?.name)throw Error('Native Codex role display name is absent from the native catalog');
   const settings=await connection!.request<any>('config/read',{cwd:options.cwd,includeLayers:false});
   const statusLine=codexStatusLine(settings?.config?.tui?.status_line);
   const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
   if(options.factoryPane)observeCodexPaneStatus(core,process.env.HC_TERMINAL_ID!,options.factoryPane,lifetime.signal,
     error=>options.record('native-pane-status-unavailable',{id:options.id,error:error.message}),options.terminalStatus);
   if(lifetime.signal.aborted||connectionEnded)throw Error('Native Codex session closed before its viewer opened');
   const ui=own(spawn(options.command.executable,['--remote',endpoint,'--remote-auth-token-env','HERDR_FACTORY_CODEX_WORKER_TOKEN',
    '--model',binding.model,'-c','model_reasoning_effort='+JSON.stringify(binding.reasoning),
    '-c','tui.status_line='+JSON.stringify(statusLine),
    ...(options.factoryPane?['-c','tui.terminal_title=[]']:[]),
    '--no-alt-screen','resume',thread],
    {cwd:options.cwd,windowsHide:true,stdio:'inherit',env:{...environment,HERDR_FACTORY_CODEX_WORKER_TOKEN:token}}),'native-ui',!options.backgroundViewer);
   let lastScreen:unknown,terminal:unknown;
   try{terminal=await waitForCodexUiReadiness({modelId:binding.model,modelName:selected.name,reasoning:binding.reasoning,session:thread},{
    isLive:()=>!lifetime.signal.aborted&&!connectionEnded&&server.exitCode===null&&server.signalCode===null&&ui.exitCode===null&&ui.signalCode===null,
    read:async()=>{const screen=JSON.parse((await run(core,['read','--json',process.env.HC_TERMINAL_ID!],{windowsHide:true,timeout:3000,maxBuffer:2*1024*1024})).stdout);lastScreen=screen;return screen;},
    readBinding:async()=>{const actual=await models.getCurrent();options.record('native-ui-binding',{session:thread,...actual});return actual;},
    observationFailed:error=>options.record('native-ui-observation-error',{id:options.id,session:thread,error:String(error)})
   });}catch(error){if(lastScreen)options.record('native-ui-last-screen',lastScreen);throw error;}
   options.record('native-ui-screen',terminal);
   options.record('native-ui-ready',{id:options.id,session:thread,terminal:process.env.HC_TERMINAL_ID,evidence:'native-session-footer-and-thread-binding',cliVersion:version,cwd:started.thread.cwd,observedAt:new Date().toISOString()});
  };
  if(options.backgroundViewer){
   await admitCodexWorkerViewer(binding,models.getCurrent,actual=>
    options.record('native-worker-ready',{id:options.id,session:thread,...actual,cwd:started.thread.cwd,observedAt:new Date().toISOString()}),
    showViewer,error=>{if(!lifetime.signal.aborted)options.record('native-viewer-unavailable',{id:options.id,session:thread,error:String(error)});});
  }else await showViewer();
  return {connection,thread,closed,close};
 }catch(error){close();throw error;}
}
