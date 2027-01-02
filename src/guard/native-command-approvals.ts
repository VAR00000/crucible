import type {Invocation} from '../agents/herdr.ts';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {DEFER_CODEX_SERVER_REQUEST,type CodexNotification,type CodexServerRequest} from '../agents/codex-connection.ts';
import {closeSync,existsSync,openSync,readFileSync,realpathSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {isDeepStrictEqual,promisify} from 'node:util';
import {GitDelivery,factoryWorkspaceBranch} from '../project/git.ts';
import {applyBackendRebind} from '../agents/backend-rebind.ts';

export interface NativeApprovalView {
 invocation:string;thread:string;turn:string;item:string;requestId:string|number;method:string;
 status:'pending'|'decision-issued'|'resolved'|'completed';command?:string;cwd?:string;reason?:string;
 observedAt:string;outcome?:string;exitCode?:number;
 authority?:{job:string;generation:number}&({candidate:string}|{upstream:{remote:string;branch:string}}|{local:string}|{network:string});
 /** When an undecided request is declined if nobody answers it. */
 waitUntil?:string;
 /** Who decided a request the Factory could not decide itself: the owner from the dashboard, or the bounded wait. */
 decision?:{by:'owner'|'timeout';decision:'accept'|'decline';at:string};
 /** What exactly an approval grants beyond the command: requested permissions, or the root a file change may write. */
 scopes?:string;
}
/** Requests a person answers; anything else stays with the native client. */
const OWNER_REQUESTS=new Set(['item/commandExecution/requestApproval','item/fileChange/requestApproval','item/permissions/requestApproval',
 'item/tool/requestUserInput','mcpServer/elicitation/request']);
export type ApprovalDecision='accept'|'decline';
/** Where the dashboard leaves the owner's answer to one request, beside the invocation's approval record. */
export function approvalAnswerPath(directory:string,thread:string,requestId:string|number):string{
 // The typed pair: request 1 and request "1" are different requests.
 return join(directory,`native-approval-answer.${createHash('sha256').update(JSON.stringify([thread,requestId])).digest('hex').slice(0,32)}.json`);
}
const MAX_SHOWN=20_000;
export function approvalPresentation(item:Pick<NativeApprovalView,'method'|'command'|'cwd'|'scopes'>){
 const truncated=[item.command,item.cwd,item.scopes].some(value=>(value?.length??0)>MAX_SHOWN);
 return {command:item.command?.slice(0,MAX_SHOWN),cwd:item.cwd?.slice(0,MAX_SHOWN),scopes:item.scopes?.slice(0,MAX_SHOWN),
  truncated,declineOnly:truncated||item.method==='item/tool/requestUserInput'||item.method==='mcpServer/elicitation/request'
   ||item.method==='item/commandExecution/requestApproval'&&(!item.command||!item.cwd)};
}
/** The single answer to a request: whoever creates the answer file first decides, the owner or the deadline. */
export function writeApprovalAnswer(directory:string,answer:{invocation:string;thread:string;requestId:string|number;decision:ApprovalDecision;by:'dashboard'|'timeout'},deadline?:number):boolean{
 const path=approvalAnswerPath(directory,answer.thread,answer.requestId);
 let file:number;
 try{file=openSync(path,'wx');}
 catch(error){if((error as NodeJS.ErrnoException).code==='EEXIST')return false;throw error;}
 let published=false;
 try{
  const at=Date.now();
  if(deadline!==undefined&&!(at<deadline))return false;
  writeFileSync(file,JSON.stringify({...answer,at:new Date(at).toISOString()}));
  published=true;
  return true;
 }finally{
  closeSync(file);
  if(!published)unlinkSync(path);
 }
}
/** The provider response for a decision, in each request's own protocol shape. */
export function approvalResponse(method:string,params:any,decision:ApprovalDecision):unknown{
 if(method==='item/permissions/requestApproval')return decision==='accept'?{permissions:params?.permissions??{},scope:'turn'}:{permissions:{}};
 if(method==='item/tool/requestUserInput')return {answers:{}};
 if(method==='mcpServer/elicitation/request')return {action:decision};
 const available=Array.isArray(params?.availableDecisions)?params.availableDecisions:undefined;
 return {decision:decision==='decline'&&available&&!available.includes('decline')&&available.includes('cancel')?'cancel':decision};
}
const statuses=new Set(['pending','decision-issued','resolved','completed']);
const pathKey=(path:string)=>process.platform==='win32'?realpathSync(path).toLowerCase():realpathSync(path);
const execute=promisify(execFile);

function windowsApprovalCommand(displayed:string|undefined):{shell:string;command:string}|undefined{
 const windows=process.env.WINDIR;
 if(process.platform!=='win32'||!windows||!displayed)return;
 const shell=join(windows,'System32','WindowsPowerShell','v1.0','powershell.exe');
 // Codex renders the executable as a JSON string, followed by one script in single or double quotes.
 for(const quote of ["'",'"']){
  const prefix=JSON.stringify(shell)+' -Command '+quote;
  if(displayed.slice(0,prefix.length).toLowerCase()!==prefix.toLowerCase()||!displayed.endsWith(quote))continue;
  const command=displayed.slice(prefix.length,-1);
  // Inside double quotes PowerShell still expands $ and backtick sequences.
  if(!command||/[\r\n]/.test(command)||command.includes(quote)||quote==='"'&&/[$`]/.test(command))return;
  return {shell,command};
 }
 return;
}
function approvalOperation(command:string|undefined):string|undefined{
 return (windowsApprovalCommand(command)?.command??command)?.replace(/^git\.exe /,'git ');
}
async function powerShellStartupProfiles(shell:string,cwd:string):Promise<unknown>{
 // This observed Codex argv permits startup profiles. Inspect the actual
 // interpreter's paths without loading any profile or command from it.
 const {stdout}=await execute(shell,['-NoProfile','-NonInteractive','-Command',
  '@($PROFILE.AllUsersAllHosts,$PROFILE.AllUsersCurrentHost,$PROFILE.CurrentUserAllHosts,$PROFILE.CurrentUserCurrentHost) | ConvertTo-Json -Compress'],
 {cwd,windowsHide:true,timeout:3000,maxBuffer:16*1024});
 return JSON.parse(stdout);
}

function retainedApprovals(invocation:Pick<Invocation,'id'|'directory'>):NativeApprovalView[]{
 const path=join(invocation.directory,'native-approvals.json');
 if(!existsSync(path))return [];
 if(statSync(path).size>2*1024*1024)throw Error('Native approval evidence exceeds its readable bound');
 const record=JSON.parse(readFileSync(path,'utf8'));
 if(record?.version!==1||record.invocation!==invocation.id||!Array.isArray(record.requests)
  ||record.requests.some((item:any)=>item?.invocation!==invocation.id||!statuses.has(item.status)
   ||!['thread','turn','item','method','observedAt'].every(key=>typeof item[key]==='string')
   ||!['string','number'].includes(typeof item.requestId)
   ||['command','cwd','reason'].some(key=>item[key]!==undefined&&typeof item[key]!=='string')))
  throw Error('Native approval evidence does not match its invocation');
 return record.requests;
}

export class NativeCommandApprovals {
 private thread?:string;
 /** Hosts the project allows: a managed-network approval for one of them is accepted. */
 private network:string[];
 private waitMs:number;
 private sleep:(ms:number)=>Promise<void>;
 private startupProfiles:typeof powerShellStartupProfiles;
 private steer?:(thread:string,turn:string,text:string)=>Promise<unknown>;
 private turn?:string;
 private requests:NativeApprovalView[];
 private previous:NativeApprovalView[]|undefined;
 private invocation:Invocation;
 private record:(name:string,value:unknown)=>void;
 constructor(invocation:Invocation,record:(name:string,value:unknown)=>void,options:{
  waitMs?:number;sleep?:(ms:number)=>Promise<void>;startupProfiles?:typeof powerShellStartupProfiles;
 }={}){
  this.invocation=invocation;this.record=record;this.requests=retainedApprovals(invocation);
  this.network=(invocation.backendCommand?.network??[]).map(host=>host.toLowerCase());
  this.waitMs=options.waitMs??(invocation.backendCommand?.approvalWaitMinutes??30)*60_000;
  this.sleep=options.sleep??(ms=>new Promise(resolve=>setTimeout(resolve,ms)));
  this.startupProfiles=options.startupProfiles??powerShellStartupProfiles;
  const resume=invocation.nativeResume;
  this.previous=!resume?[]:existsSync(join(resume.directory,'native-approvals.json'))
   ?retainedApprovals({id:resume.invocation,directory:resume.directory}).filter(item=>item.thread===resume.session):undefined;
 }
 bindThread(thread:string):void{
  if(!thread||this.thread&&this.thread!==thread)throw Error('Native approval owner changed');
  this.thread=thread;
  this.save();
 }
 /** Lets a timed-out decline tell the worker why, in its running turn. */
 bindSteer(steer:(thread:string,turn:string,text:string)=>Promise<unknown>):void{this.steer=steer;}
 private save():void{this.record('native-approvals',{version:1,invocation:this.invocation.id,requests:this.requests});}
 private async noStartupProfile(shell:string,cwd:string):Promise<boolean>{
  const paths=await this.startupProfiles(shell,cwd);
  return Array.isArray(paths)&&paths.length===4&&paths.every(path=>typeof path==='string'&&isAbsolute(path)&&!existsSync(path));
 }
 observe(event:CodexNotification):void{
  const params=event.params as any;if(!this.thread||typeof params?.threadId!=='string')return;
  if(params.threadId===this.thread&&event.method==='turn/started'&&typeof params.turn?.id==='string')this.turn=params.turn.id;
  let changed=false;
  for(const request of this.requests){
   if(request.thread!==params.threadId)continue;
   if(event.method==='serverRequest/resolved'&&params.requestId===request.requestId&&request.status!=='completed'){
    request.status='resolved';changed=true;
   }
   if(event.method==='item/completed'&&params.turnId===request.turn&&params.item?.id===request.item){
    request.status='completed';request.outcome=String(params.item.status??'unknown');
    if(Number.isInteger(params.item.exitCode))request.exitCode=params.item.exitCode;changed=true;
   }
   if(event.method==='turn/completed'&&params.turn?.id===request.turn&&['pending','decision-issued'].includes(request.status)){
    request.status='resolved';request.outcome='turn ended';changed=true;
   }
  }
  if(params.threadId===this.thread&&event.method==='turn/completed'&&params.turn?.id===this.turn)this.turn=undefined;
  if(changed)this.save();
 }
 private current():boolean{
  try{
   const manifest=JSON.parse(readFileSync(join(this.invocation.directory,'invocation.json'),'utf8')) as Invocation;
   const saved=applyBackendRebind({...manifest,directory:this.invocation.directory});
   return saved.id===this.invocation.id&&saved.cwd===this.invocation.cwd&&saved.agent?.role===this.invocation.agent?.role
    &&isDeepStrictEqual(saved.backend,this.invocation.backend)&&isDeepStrictEqual(saved.backendCommand,this.invocation.backendCommand)
    &&isDeepStrictEqual(saved.routineApproval,this.invocation.routineApproval)
    &&!['stop-requested.json','result.json','deadline.json','deadline-observed.json','tree-stop-error.json']
     .some(name=>existsSync(join(this.invocation.directory,name)));
  }catch{return false;}
 }
/**
  * The worker's answer to a server request: a routine decision, a managed-network request for a host the project allows,
  * else the owner's answer from the dashboard, else a decline after the bounded wait. The worker terminal may answer first.
  */
 async decide(request:CodexServerRequest):Promise<unknown>{
  const routine=await this.handle(request);
  if(routine!==DEFER_CODEX_SERVER_REQUEST)return routine;
  const params=request.params as any;
  const pending=this.requests.find(item=>item.requestId===request.id&&item.thread===params?.threadId&&item.status==='pending');
  if(!pending)return DEFER_CODEX_SERVER_REQUEST;
  const host=typeof params?.networkApprovalContext?.host==='string'?params.networkApprovalContext.host.toLowerCase():undefined;
  if(host&&this.network.includes(host)&&params.additionalPermissions==null&&request.method==='item/commandExecution/requestApproval'&&this.current()){
   pending.authority={job:this.invocation.routineApproval?.job??this.invocation.id,generation:this.invocation.routineApproval?.generation??1,network:host};
   pending.status='decision-issued';this.save();
   return {decision:'accept'};
  }
  const until=Date.now()+this.waitMs;
  pending.waitUntil=new Date(until).toISOString();this.save();
  for(;;){
   // Answered in the worker terminal, ended with its turn, or the invocation stopped: nothing is left to answer.
   if(pending.status!=='pending'||!this.current())return DEFER_CODEX_SERVER_REQUEST;
   let answer=readApprovalAnswer(this.invocation.directory,pending);
   if(!answer&&Date.now()>=until){
    // The deadline answers through the same file as the owner, so exactly one of them decides.
    const mine={invocation:pending.invocation,thread:pending.thread,requestId:pending.requestId,decision:'decline' as const,by:'timeout' as const};
    let created=true;
    try{created=writeApprovalAnswer(this.invocation.directory,mine);}catch{/* Unwritable: the deadline still declines. */}
    answer=created?{decision:'decline',by:'timeout'}:readApprovalAnswer(this.invocation.directory,pending)??{decision:'decline',by:'timeout'};
   }
   if(answer){
    const decision=answer.decision;
    pending.status='decision-issued';pending.decision={by:answer.by==='timeout'?'timeout':'owner',decision,at:new Date().toISOString()};this.save();
    if(answer.by==='timeout'&&pending.turn){
     const minutes=Math.round(this.waitMs/60_000);
     const text=`Crucible declined your request${pending.command?` to run ${pending.command}`:''} because nobody answered it within ${minutes} minute${minutes===1?'':'s'}`+
      `${pending.reason?` (your reason: ${pending.reason})`:''}. Continue without it. If the assignment cannot be completed without it, return your result as blocked and name exactly what you need, `+
      'for example a host to add under permissions.network in the project configuration.';
     void this.steer?.(pending.thread,pending.turn,text)?.catch(()=>{/* The decline itself already reached the worker. */});
    }
    return approvalResponse(request.method,params,decision);
   }
   await this.sleep(Math.min(1000,Math.max(1,until-Date.now())));
  }
 }
 async handle(request:CodexServerRequest):Promise<unknown>{
  const params=request.params as any;
  if(!OWNER_REQUESTS.has(request.method)||!this.thread||typeof params?.threadId!=='string')return DEFER_CODEX_SERVER_REQUEST;
  if(this.requests.some(item=>item.thread===params.threadId&&item.requestId===request.id))return DEFER_CODEX_SERVER_REQUEST;
  const described=describedCommand(request.method,params);
  const scopes=request.method==='item/commandExecution/requestApproval'
   ?Object.fromEntries(['additionalPermissions','networkApprovalContext'].filter(key=>params[key]!=null).map(key=>[key,params[key]]))
   :undefined;
  const pending:NativeApprovalView={invocation:this.invocation.id,thread:params.threadId,turn:typeof params.turnId==='string'?params.turnId:'',
   item:typeof params.itemId==='string'?params.itemId:'',requestId:request.id,method:request.method,status:'pending',observedAt:new Date().toISOString(),
   ...(described?{command:described}:{}),...(typeof params.cwd==='string'?{cwd:params.cwd}:{}),
   ...(scopes&&Object.keys(scopes).length?{scopes:JSON.stringify(scopes,null,1)}:{}),
   ...(request.method==='item/permissions/requestApproval'&&params.permissions?{scopes:JSON.stringify(params.permissions,null,1)}:{}),
   ...(request.method==='item/fileChange/requestApproval'&&typeof params.grantRoot==='string'?{scopes:'write under '+params.grantRoot}:{}),
   ...(typeof params.reason==='string'?{reason:params.reason}:typeof params.message==='string'?{reason:params.message}:{})};
  // A delegated child's request, or one that is not a command, is recorded for the owner; only the worker's own commands can be routine.
  if(params.threadId!==this.thread||request.method!=='item/commandExecution/requestApproval'
   ||typeof params.turnId!=='string'||typeof params.itemId!=='string'){this.requests.push(pending);this.save();return DEFER_CODEX_SERVER_REQUEST;}
  const wrapped=windowsApprovalCommand(pending.command);
  const operation=approvalOperation(pending.command);
  // A request the stopped predecessor left undecided is not a repeat of a decided one.
  const decided=(this.previous??[]).filter(item=>item.authority||!['pending','resolved'].includes(item.status));
  const repeated=this.previous===undefined||[...decided,...this.requests].some(item=>{
   if(approvalOperation(item.command)!==operation)return false;
   if(item.cwd===pending.cwd)return true;
   try{return !!item.cwd&&!!pending.cwd&&pathKey(item.cwd)===pathKey(pending.cwd);}catch{return false;}
  });
  this.requests.push(pending);this.save();
  const binding=this.invocation.routineApproval;
  if(repeated||!binding||this.invocation.agent?.role!=='developer'||this.invocation.mvpMode==='review'
   ||request.method!=='item/commandExecution/requestApproval'||params.turnId!==this.turn||!this.current()
   ||!Array.isArray(params.availableDecisions)||!params.availableDecisions.includes('accept')
   ||params.networkApprovalContext!=null||params.additionalPermissions!=null)return DEFER_CODEX_SERVER_REQUEST;
  // Staging and committing in the assignment's own worktree write its Git metadata, which lives in the repository's
  // common .git directory outside the workspace sandbox. Plain commands there are routine; hooks or shell syntax are not.
  const local=/^git (add|commit|rm|mv|restore|reset|status|diff)( [^;&|`$<>(){}\\]*)?$/.exec(operation??'')?.[1];
  if(local){
   if(/(^| )(-c|--exec-path|--git-dir|--work-tree|--hard|--recurse-submodules)( |=|$)/.test(operation!.slice(4)))return DEFER_CODEX_SERVER_REQUEST;
   // The accept decision never adopts a proposed exec-policy amendment, so only the command itself is checked.
   if(wrapped&&(params.kind!=='command'||params.environmentId!=='local'
    ||!isDeepStrictEqual(params.commandActions,[{type:'unknown',command:wrapped.command}])))return DEFER_CODEX_SERVER_REQUEST;
   try{
    const git=new GitDelivery(),workspace=binding.workspace;
    if(!pending.cwd||pathKey(pending.cwd)!==pathKey(workspace.path)||pathKey(this.invocation.cwd)!==pathKey(workspace.path)
     ||pathKey(binding.repository)===pathKey(workspace.path)||workspace.branch!==factoryWorkspaceBranch(binding.job))return DEFER_CODEX_SERVER_REQUEST;
    if(await git.command(workspace.path,'rev-parse','--abbrev-ref','HEAD')!==workspace.branch)return DEFER_CODEX_SERVER_REQUEST;
    for(const hook of ['pre-commit','prepare-commit-msg','commit-msg','post-commit','post-checkout','post-index-change','reference-transaction']){
     if(existsSync(resolve(workspace.path,await git.command(workspace.path,'rev-parse','--git-path','hooks/'+hook))))return DEFER_CODEX_SERVER_REQUEST;
    }
    if(wrapped&&!await this.noStartupProfile(wrapped.shell,workspace.path))return DEFER_CODEX_SERVER_REQUEST;
    if(!this.current()||pending.status!=='pending'||this.turn!==pending.turn)return DEFER_CODEX_SERVER_REQUEST;
    pending.authority={job:binding.job,generation:binding.generation,local:operation!};
    pending.status='decision-issued';this.save();
    return {decision:'accept'};
   }catch{return DEFER_CODEX_SERVER_REQUEST;}
  }
  if(wrapped){
   const proposed=params.proposedExecpolicyAmendment;
   if(params.kind!=='command'||params.environmentId!=='local'
    ||!isDeepStrictEqual(params.commandActions,[{type:'unknown',command:wrapped.command}])
    ||proposed!=null&&(!Array.isArray(proposed)||proposed.length!==3||typeof proposed[0]!=='string'
     ||proposed[0].toLowerCase()!==wrapped.shell.toLowerCase()||proposed[1]!=='-Command'||proposed[2]!==wrapped.command))
    return DEFER_CODEX_SERVER_REQUEST;
  }
  const candidate=/^git merge --ff-only ([a-f0-9]{40}|[a-f0-9]{64})$/.exec(operation??'')?.[1];
  const fetchBranch=/^git fetch --dry-run origin ([a-zA-Z0-9][a-zA-Z0-9._/-]*)$/.exec(operation??'')?.[1];
  if(!pending.cwd||!(candidate&&binding.commits.includes(candidate)
   ||fetchBranch&&binding.upstream?.remote==='origin'&&binding.upstream.branch===fetchBranch))return DEFER_CODEX_SERVER_REQUEST;
  try{
   const git=new GitDelivery(),workspace=binding.workspace;
   if(workspace.branch!==factoryWorkspaceBranch(binding.job)||workspace.branch===binding.target
    ||!Number.isSafeInteger(binding.generation)||binding.generation<1
    ||pathKey(pending.cwd)!==pathKey(workspace.path)||pathKey(this.invocation.cwd)!==pathKey(workspace.path)
    ||pathKey(binding.repository)===pathKey(workspace.path))return DEFER_CODEX_SERVER_REQUEST;
   const located=await git.inspectWorkspace(binding.repository,workspace);
   if(!['AT_BASE','MOVED'].includes(located.status)||!('commit' in located)||located.commit===candidate)return DEFER_CODEX_SERVER_REQUEST;
   if(candidate){
    if(await git.command(workspace.path,'status','--porcelain','--ignore-submodules=none'))return DEFER_CODEX_SERVER_REQUEST;
    if(await git.command(workspace.path,'rev-parse','--verify',candidate+'^{commit}')!==candidate)return DEFER_CODEX_SERVER_REQUEST;
    await git.command(workspace.path,'merge-base','--is-ancestor',located.commit!,candidate);
    // A configured post-merge hook is additional execution outside this exact operation.
    const hook=await git.command(workspace.path,'rev-parse','--git-path','hooks/post-merge');
    if(existsSync(resolve(workspace.path,hook)))return DEFER_CODEX_SERVER_REQUEST;
   }else{
    await git.command(workspace.path,'check-ref-format','--branch',fetchBranch!);
    const upstream=await Promise.all([binding.repository,workspace.path].map(cwd=>Promise.all([
     git.command(cwd,'config','--get',`branch.${binding.target}.remote`),
     git.command(cwd,'config','--get',`branch.${binding.target}.merge`),
     git.command(cwd,'remote','get-url','--all','origin'),
    ])));
    if(upstream.some(([remote,branch,url])=>remote!=='origin'||branch!=='refs/heads/'+fetchBranch
     ||!url||/[\r\n]/.test(url))||upstream[0]![2]!==upstream[1]![2])return DEFER_CODEX_SERVER_REQUEST;
   }
   if(wrapped&&!await this.noStartupProfile(wrapped.shell,workspace.path))return DEFER_CODEX_SERVER_REQUEST;
   if(await git.command(workspace.path,'rev-parse','HEAD')!==located.commit||!this.current()
    ||pending.status!=='pending'||this.turn!==pending.turn)return DEFER_CODEX_SERVER_REQUEST;
   pending.authority={job:binding.job,generation:binding.generation,...(candidate?{candidate}:{upstream:{...binding.upstream!}})};
   pending.status='decision-issued';this.save();
   return {decision:'accept'};
  }catch{return DEFER_CODEX_SERVER_REQUEST;}
 }
}

function describedCommand(method:string,params:any):string|undefined{
 if(typeof params?.command==='string')return params.command;
 if(method==='item/permissions/requestApproval'){
  const wanted=[params?.permissions?.network?.enabled?'network access':'',params?.permissions?.fileSystem?'file access outside the workspace':''].filter(Boolean);
  return 'Grant '+(wanted.join(' and ')||'more permissions');
 }
 if(method==='item/fileChange/requestApproval')return 'Change files'+(typeof params?.grantRoot==='string'?' under '+params.grantRoot:'');
 if(method==='item/tool/requestUserInput')return (Array.isArray(params?.questions)?params.questions:[]).map((item:any)=>item?.question??item?.header)
  .filter((item:unknown)=>typeof item==='string').join(' / ')||'Answer a question';
 if(method==='mcpServer/elicitation/request')return 'Input for '+(typeof params?.serverName==='string'?params.serverName:'an MCP server');
}

/** Whether the worker of this directory waits for the owner: for the answer to a permission it asked for, or at a prompt of its terminal. */
export function ownerWaiting(directory:string):boolean{
 const read=(name:string)=>{try{return JSON.parse(readFileSync(join(directory,name),'utf8'));}catch{return undefined;}};
 const record=read('native-approvals.json') as {invocation?:string;requests?:NativeApprovalView[]}|undefined,invocation=record?.invocation;
 return !!invocation&&(record!.requests??[]).some(item=>item.status==='pending'&&typeof item.thread==='string'&&item.requestId!==undefined&&
  !readApprovalAnswer(directory,{...item,invocation}))||read('terminal-prompt.json')?.state==='blocked';
}
export function readApprovalAnswer(directory:string,pending:Pick<NativeApprovalView,'invocation'|'thread'|'requestId'|'method'|'command'|'cwd'|'scopes'|'waitUntil'>):{decision:ApprovalDecision;by:'dashboard'|'timeout'}|undefined{
 try{
  const answer=JSON.parse(readFileSync(approvalAnswerPath(directory,pending.thread,pending.requestId),'utf8'));
  if(answer?.invocation!==pending.invocation||answer.thread!==pending.thread||answer.requestId!==pending.requestId)return;
  const by=answer.by;
  if(by==='timeout')return answer.decision==='decline'?{decision:'decline',by}:undefined;
  if(by!=='dashboard'||!(Date.parse(answer.at)<Date.parse(pending.waitUntil??'')))return;
  return answer.decision==='accept'&&!approvalPresentation(pending).declineOnly?{decision:'accept',by}:answer.decision==='decline'?{decision:'decline',by}:undefined;
 }catch{return;}
}
