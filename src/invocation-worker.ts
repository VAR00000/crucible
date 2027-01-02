import {workerUsage} from './runtime/invocation-cost.ts';
import {mutationFailure,mutationReportLimit} from './checks/mutation-check.ts';
import {evaluateCoverage} from './checks/coverage-check.ts';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { closeSync, openSync, readFileSync, renameSync, writeFileSync, writeSync,existsSync,realpathSync,statSync } from 'node:fs';
import { join } from 'node:path';
import { OBSOLETE_CHECK_INPUT, type Invocation, type VerificationTiming } from './agents/herdr.ts';
import {RoleProcessKilled,roleGone} from './agents/role-process.ts';
import { GitDelivery } from './project/git.ts';
import { readInvocationInput } from './contracts/invocation-input.ts';
import { claimInvocationStartup, invocationStartupDecision } from './agents/invocation-startup.ts';
import { assertTemporalIssueSources } from './project/issues.ts';
import { processIdentity } from './platform/process-identity.ts';
import { DEFAULT_COMMAND_TIMEOUT_MS } from './platform/timeouts.ts';
import {checkComparisonBase,checkEnvironment,checkInputFiles,failedCheckInputs} from './checks/check-environment.ts';
import {CHECK_FIXTURE_PREREQUISITE} from './contracts/temporal-evidence-signatures.ts';
import {observeSharedCheck,retainedBusyCheckOutput,type CheckContention} from './runtime/shared-check.ts';
import {providerContinuePrompt,ProviderWaits,runClaudeWorker,waitForProvider,waitsForConnection,type ProviderHold} from './agents/claude-worker.ts';
import {commandLaunch} from './platform/windows-command.ts';
import {applyBackendRebind} from './agents/backend-rebind.ts';
import {fallbackGitIdentity} from './platform/git-identity.ts';
import {projectGitEnvironment} from './platform/project-git-environment.ts';
import {NativeWorkerJournal,nativeWorkerJournalPath,nativeWorkerPrompt} from './agents/native-worker.ts';
import {inspectCopilotCatalog} from './agents/copilot-catalog.ts';
import {validBackendVersion} from './agents/backend-preflight.ts';
import {nativeModelPlugin} from './agents/native-worker-model.ts';
import {prepareMvpHooks} from './guard/mvp-native-hooks.ts';
import {copilotForegroundEnv,reportFactoryPane} from './platform/terminal-appearance.ts';
import {nativeCompletion} from './agents/native-worker-completion.ts';
import {acquireExclusiveCheck,acquireVerificationSlot,attachWorkerJob,inspectWorkerJob,markWorkerJob,readWorkerJobScope,watchCheckOwner} from './platform/windows-job.ts';
import {listLinuxProcesses} from './platform/linux-process-identity.ts';
import {admitVerifierTransportStartup} from './checks/verifier-transport-dispatch.ts';
import {assertExpectedCodebaseMemory,codebaseMemoryCacheRoot,codebaseMemoryGuidance,codebaseMemoryProjectId,codebaseMemoryProviderArgs,
 codebaseMemoryRuntimeRoot,prepareCodebaseMemory,admitIndexedCodebaseMemory} from './memory/codebase-memory.ts';
import {indexInvocationCodebaseMemory,previouslyIndexedHead} from './memory/codebase-memory-hooks.ts';
import {readRefreshState,reconcileStartupRefresh,refreshWaitMs,settleBackgroundRefresh,writeInvocationRecord} from './memory/codebase-memory-refresh.ts';
import {resolveCodebaseMemoryLimits,startupIndexBudgetMs,trackedFileListingBudgetMs} from './memory/codebase-memory-limits.ts';
import {readCodebaseMemoryUsage} from './memory/codebase-memory-usage.ts';
import {TicketCheckTokenBudget} from './contracts/ticket-need-budget.ts';

// A startup backend change rebinds captured durable work; the retained manifest itself stays unchanged.
const invocation = applyBackendRebind(JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as Invocation);
if (invocationStartupDecision(invocation)==='cancel') process.exit(1);
// An agent's commands inherit this, so `crucible` can tell a worker of this state from the owner.
if(invocation.agent||invocation.nativeCopilot||invocation.backend||invocation.mvpMode)process.env.CRUCIBLE_WORKER_INVOCATION=invocation.directory;
const reviewBoundary = 'Current Verifier authority supersedes execution or delegation directions in retained role text. Assess standards and requirements in one context using source, diffs and retained evidence. The Runner owns all check and qualification execution.';
function roleInput():string|undefined{
 const input=readInvocationInput(invocation);
 return input!==undefined&&invocation.agent?.role==='verifier'&&(invocation.nativeCopilot||invocation.backend?.cli==='codex'||invocation.backend?.cli==='claude')
  ?reviewBoundary+'\n\n'+input:input;
}
const report=(state:string)=>{
  if(!invocation.agent&&!invocation.nativeCopilot)return;
  const app=invocation.agent?(invocation.agent.role==='developer'?'Developer':'Verifier'):'Worker';
  const task=invocation.agent?.task;
  reportFactoryPane(app,state,invocation.agent?.name??'Factory worker',task);
};
report('working');
const cost=workerUsage(invocation);
function record(name: string, value: unknown): void {
  const temporary = join(invocation.directory, `${name}.tmp`);
  // On the disk before it gets its name, as publishInvocationArtifact does.
  writeFileSync(temporary, JSON.stringify(value), { flush: true });
  renameSync(temporary, join(invocation.directory, `${name}.json`));
  if(name==='model-selection')cost?.selection(value);
}

const stdout = openSync(join(invocation.directory, 'stdout.log'), 'wx');
const stderr = openSync(join(invocation.directory, 'stderr.log'), 'wx');
const timeoutMs = invocation.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
const startedAt = new Date().toISOString();
let deadlineAt=timeoutMs===0||invocation.verificationSlot?null:Date.parse(startedAt)+timeoutMs;
const started = { id: invocation.id, wrapperPid: process.pid, wrapperIdentity: processIdentity(process.pid), startedAt, timeoutMs,
  deadlineAt,
  checkEnvironment:checkEnvironment() };
record('started', started);
let finishSharedCheck:ReturnType<typeof observeSharedCheck>|undefined;
function settleSharedCheck(failed:boolean):CheckContention|undefined{
  const finish=finishSharedCheck;
  finishSharedCheck=undefined;
  if(!finish)return;
  let busy=false;
  try{busy=!invocation.exclusiveCheck&&failed&&retainedBusyCheckOutput(invocation.directory);}
  catch(error){record('check-contention-error',{id:invocation.id,error:String(error)});}
  try{
    const overlap=finish(busy);
    if(busy)return overlap;
  }catch(error){record('check-contention-error',{id:invocation.id,error:String(error)});}
}
async function admitInvocationStartup(): Promise<void> {
  attachWorkerJob(invocation.id, process.pid, started.wrapperIdentity!);
  // An agent CLI can start a service its other sessions share, so only a command's job is named.
  if(!invocation.agent)markWorkerJob(invocation.id);
  record('containment', { id: invocation.id, version: 1, wrapperPid: process.pid, wrapperIdentity: started.wrapperIdentity,
    jobScope: readWorkerJobScope() });
  // Cancellation and the wrapper compete before the command can access its worktree.
  if(!claimInvocationStartup(invocation,'launch'))throw Error('Invocation startup was cancelled');
  if(invocation.readOnlyTicketCheck&&invocation.decisionRole&&invocation.ticketCheckTokenLimit===undefined)
    throw Error('This retained ticket check has no isolated token budget');
  const env=projectGitEnvironment();
  for(const key of Object.keys(process.env)){
    if(!Object.hasOwn(env,key))delete process.env[key];
  }
  if(env.GIT_TERMINAL_PROMPT==='0')process.env.GIT_TERMINAL_PROMPT='0';
  if(invocation.ticketCheckTokenLimit!==undefined)Object.assign(process.env,{GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1'});
  await admitVerifierTransportStartup(invocation);
  if(invocation.agent){
    // Role workers commit candidates. Providers inherit a command-scoped identity when needed.
    try{const identity=fallbackGitIdentity(invocation.cwd);if(Object.keys(identity).length){Object.assign(process.env,identity);record('git-identity',{supplied:true,name:identity.GIT_AUTHOR_NAME??identity.GIT_COMMITTER_NAME});}}
    catch(error){record('git-identity',{supplied:false,error:String(error)});}
  }
}
/** Kill root's live descendants, deepest first, then root, as taskkill /T /F does on Windows. */
function stopLinuxTree(root: number) {
  const processes = listLinuxProcesses(), order: number[] = [];
  const visit = (pid: number) => {
    for (const entry of processes.values()) if (entry.ppid === pid && entry.pid !== pid) visit(entry.pid);
    order.push(pid);
  };
  visit(root);
  for (const pid of order) {
    try { process.kill(pid, 'SIGKILL'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  }
}
function commandDeadline(expires: number | null) {
  if (expires===null) return;
  return setTimeout(() => {
    const checkContention=settleSharedCheck(true);
    record('deadline', { id: invocation.id, timeoutMs, deadlineAt: expires, timedOutAt: new Date().toISOString(),
      ...(checkContention?{checkContention}:{}),
      verificationTiming: completedVerificationTiming() });
    if (invocation.verificationSlot) {
      try {
        if (inspectWorkerJob(invocation.id, true) <= 0) throw Error('Verification containment is unavailable');
      } catch (error) {
        record('stop-error', { id: invocation.id, error: String(error) });
      }
      return;
    }
    // The wrapper is still alive and owns this PID. Stop its entire descendant tree.
    if (process.platform !== 'win32') {
      try { stopLinuxTree(process.pid); }
      catch (error) { record('stop-error', { id: invocation.id, error: String(error) }); }
      return;
    }
    execFile('taskkill.exe', ['/PID', String(process.pid), '/T', '/F'], { windowsHide: true }, error => {
      if (error) record('stop-error', { id: invocation.id, error: error.message });
    });
  }, Math.max(1, expires - Date.now()));
}
async function verifyCheckAdmission():Promise<void>{
 const binding=invocation.checkAdmission;
 if(!binding)return;
 const git=new GitDelivery();
 const [head,status,target]=await Promise.all([
  git.command(invocation.cwd,'rev-parse','HEAD'),
  git.command(invocation.cwd,'status','--porcelain','--ignore-submodules=none'),
  binding.target?git.target(binding.target):binding.base,
 ]);
 if(head!==binding.candidate||status||target!==binding.base&&target!==binding.candidate)
  throw Object.assign(Error('Required check inputs changed before command admission'),{code:OBSOLETE_CHECK_INPUT});
}
let deadline=commandDeadline(deadlineAt);
let verificationTiming: VerificationTiming | undefined;
let checkInputs:string|undefined;
let retryCheckInputs:string|undefined;
let missingCheckLauncher=false;
let coverageSince=0;
function fixturePrerequisite(detail:string):never{
  throw Object.assign(Error(`Required check fixture prerequisite: ${detail}`),{code:CHECK_FIXTURE_PREREQUISITE});
}
async function captureCheckInputs():Promise<void>{
  await verifyCheckAdmission();
  if(!invocation.checkAdmission)return;
  const inputs=failedCheckInputs(invocation,true);
  if(inputs?.fixturePrerequisites.length){
    retryCheckInputs=inputs.digest;
    fixturePrerequisite(inputs.fixturePrerequisites.join(', '));
  }
  checkInputs=checkInputFiles(invocation,fixturePrerequisite);
  retryCheckInputs=inputs?.digest;
  missingCheckLauncher=inputs?.ready===false;
}
let verificationRunStart = 0;
function completedVerificationTiming() {
  return verificationTiming && { ...verificationTiming, runMs: Math.round(performance.now() - verificationRunStart) };
}
// The role's time limit stands still while it waits: for a budget, a usage limit, a sign-in or a lost connection. Observers read the moved limit from the receipts.
let remaining:number|null|undefined;
const holdDeadline=()=>{remaining=deadlineAt===null?null:deadlineAt-Date.now();clearTimeout(deadline);};
const moveDeadline=()=>{
  if(remaining!==undefined){
    deadlineAt=remaining===null?null:Date.now()+remaining;
    remaining=undefined;
    deadline=commandDeadline(deadlineAt);
  }
  return deadlineAt;
};
/** Another turn of the role starts only within the cost limits. */
const admitFollowUp=cost?.followUp&&((signal?:AbortSignal)=>{
  const waiting=cost.followUp!(signal);
  if(!waiting)return;
  holdDeadline();
  record('cost-wait',{id:invocation.id,waiting:true});
  return waiting.then(()=>{
    record('cost-wait',{id:invocation.id,waiting:false,deadlineAt:moveDeadline()});
  });
});
// Every wait of this run, for its working time. The tries for one missing sign-in are one wait with one start.
const waited=new Map<string,number>();
let waitSince='';
const recordWait=(name:string,value:unknown)=>{
  if(name==='provider-wait'){
    waitSince=(value as {since:string}).since;
    holdDeadline();
    // The measured time is for the usage report only, so it never fails a role.
    try{cost?.pause();}catch(error){console.error('The wait could not be recorded: '+String(error));}
  }
  // Nobody stops a decision turn that its activity gave up on (two attempts), so it waits for its permit on its own time.
  if(name==='provider-wait-ready'&&invocation.decisionRole)moveDeadline();
  if(name==='provider-wait-ended'){
    waited.set(waitSince,Math.max(0,Date.now()-Date.parse(waitSince)));
    value={...value as object,deadlineAt:moveDeadline(),waitedMs:[...waited.values()].reduce((sum,ms)=>sum+ms,0)};
  }
  record(name,value);
};
if(invocation.backend?.cli==='codex'||invocation.backend?.cli==='claude'){
  // Only a Codex role loads the Codex host. It is loaded before the role waits for anything, so an update cannot change it underneath.
  const runNative=invocation.backend.cli==='claude'?runClaudeWorker:(await import('./agents/codex-worker.ts')).runCodexWorker;
  const ignoreInterrupt=()=>{};process.on('SIGINT',ignoreInterrupt);
  let failure:string|undefined,failureCode:string|undefined;
  try{
    await admitInvocationStartup();
    const watcher=await watchCheckOwner(invocation.id,process.pid,started.wrapperIdentity!);if(watcher)record('check-owner',watcher);
    invocation.stdin=roleInput();
    await prepareMemory();
    if(invocation.stdin!==undefined)writeFileSync(join(invocation.directory,'stdin.txt'),invocation.stdin,{flag:'wx',flush:true});
    assertTemporalIssueSources(invocation.temporalIssueSources, 'role launch');
    await runNative(invocation,stdout,stderr,recordWait,{usage:cost?.usage,admitFollowUp,deadlineAt:()=>deadlineAt});
    clearTimeout(deadline);
    if(invocation.agent?.role==='developer')await refreshWorkerMemoryAtExit();
  }catch(error){failure=String(error);failureCode=(error as NodeJS.ErrnoException).code;}
  finally{clearTimeout(deadline);process.removeListener('SIGINT',ignoreInterrupt);closeSync(stdout);closeSync(stderr);}
  try{cost?.finish();}catch(error){failure??=String(error);}
  const exitCode=failure?-1:0;
  record('result',{id:invocation.id,exitCode,failure,failureCode,...memoryUsage(),completedAt:new Date().toISOString()});
  report(failure?'idle':'done');process.exit(failure?1:0);
}
let input:number|undefined;
async function prepareMemory():Promise<void>{
 let indexed=false;
 const cli=invocation.backend?.cli??(invocation.nativeCopilot?'copilot':undefined);if(!cli)return;
 let memory=await prepareCodebaseMemory(invocation.cwd,invocation.codebaseMemory!==false,{listingTimeoutMs:trackedFileListingBudgetMs(deadlineAt)});
 let providerArgs=memory.status==='ready'?codebaseMemoryProviderArgs(cli,invocation.cwd,memory.executable!,true,process.env,invocation.directory):[];
 const expected=invocation.expectedCodebaseMemory;
 if(memory.status==='ready'){
  if(expected)assertExpectedCodebaseMemory(memory,expected,process.env,providerArgs);
  // A refresh runner an earlier worker of this invocation left behind would hold the graph lease for this worker's whole life.
  try{reconcileStartupRefresh(invocation.directory,invocation.id);}catch{/* Optional graph evidence cannot fail the role. */}
  const index=await indexWorkerMemory(memory.executable!,startupIndexBudgetMs(indexTimeoutMs(),deadlineAt),true);
  indexed=index.indexed;
  ({memory,providerArgs}=admitIndexedCodebaseMemory(cli,memory,index,providerArgs));
 }
 invocation.codebaseMemoryStatus=memory;record('codebase-memory',memory);
 if(expected)assertExpectedCodebaseMemory(memory,expected,process.env,providerArgs);
 if(memory.status==='ready'){
  const project=codebaseMemoryProjectId(invocation.cwd);
  if(expected)invocation.expectedCodebaseMemory={...expected,project,providerArgs};
  record('codebase-memory-admission',{status:'ready',workspace:memory.workspace,version:memory.version});
  record('codebase-memory-launch',{provider:cli,workspace:invocation.cwd,executable:memory.executable,
   cache:codebaseMemoryCacheRoot(process.env),runtime:codebaseMemoryRuntimeRoot(process.env),project,providerArgs});
 }
 invocation.codebaseMemoryLaunchArgs=providerArgs;
 if(invocation.stdin!==undefined){
  // First, so a long role prompt does not bury it.
  invocation.stdin=codebaseMemoryGuidance(memory,invocation.expectedCodebaseMemory?.project,indexed,cli)+'\n\n'+invocation.stdin;
  if(invocation.nativeCopilot)writeFileSync(join(invocation.directory,'stdin.txt'),invocation.stdin);
 }
}
/** The absolute ceiling for the worker's graph work; stalls fail earlier (codebaseMemoryLimits in config.json). */
function indexTimeoutMs():number{
 const configured=Number(process.env.HERDR_CODEBASE_MEMORY_INDEX_TIMEOUT_MS);
 return Number.isFinite(configured)&&configured>0?configured:resolveCodebaseMemoryLimits().ceilingMinutes*60_000;
}
function indexWorkerMemory(executable:string,budget:number,startup=false){
 return indexInvocationCodebaseMemory(invocation.directory,invocation.id,{
  executable,workspace:invocation.cwd,project:codebaseMemoryProjectId(invocation.cwd),
  cache:codebaseMemoryCacheRoot(process.env),runtime:codebaseMemoryRuntimeRoot(process.env),
 },budget,record,startup);
}
async function refreshWorkerMemoryAtExit():Promise<void>{
 const memory=invocation.codebaseMemoryStatus,budget=Math.min(indexTimeoutMs(),resolveCodebaseMemoryLimits().hookRefreshSeconds*1000);
 if(memory?.status!=='ready'||!memory.executable)return;
 // A refresh started by the last commit finishes or is stopped here, so none outlives the worker or keeps the graph lease.
 // It waits no longer than the deadline leaves; with no time left the runner is stopped at once.
 try{await settleBackgroundRefresh(invocation.directory,refreshWaitMs(budget,deadlineAt),undefined,undefined,undefined,undefined,process.platform==='win32'?invocation.id:undefined);}catch{/* Optional graph evidence cannot fail the role. */}
 // Leave time to publish the role result within the recorded deadline.
 if(deadlineAt!==null&&deadlineAt-Date.now()<=budget+1000)return;
 try{
  const result=await indexWorkerMemory(memory.executable,budget);
  const previous=readRefreshState(invocation.directory),now=Date.now();
  if(result.indexed&&result.commit&&!(previous?.status==='refreshed'&&previous.graphCommit===result.commit))
   writeInvocationRecord(invocation.directory,'codebase-memory-refresh',{status:'refreshed',head:result.commit,graphCommit:result.commit,startedAt:now,finishedAt:now});
  else if(!result.indexed&&previous?.status!=='failed')
   writeInvocationRecord(invocation.directory,'codebase-memory-refresh',{status:result.reason?.includes('holds this workspace graph lease')?'skipped':'failed',
    head:previous?.head??previouslyIndexedHead(invocation.directory)??'',graphCommit:previouslyIndexedHead(invocation.directory),startedAt:now,finishedAt:now,error:result.reason});
 }catch{/* Optional graph evidence cannot fail the role. */}
}
function memoryUsage(){
 const directory=join(invocation.directory,'mvp-guard');
 if(invocation.codebaseMemoryStatus?.status==='ready'||existsSync(join(directory,'policy.json')))try{
  return {codebaseMemoryUsage:{...readCodebaseMemoryUsage(directory,invocation.directory),...(invocation.codebaseMemoryStatus?.status==='ready'?{graphReady:true}:{})},codebaseMemoryRole:invocation.decisionRole??invocation.agent?.role};
 }
 catch(error){record('codebase-memory-usage-error',{reason:String(error)});}
 return {};
}
let journal:NativeWorkerJournal|undefined,args=invocation.args;
/** Prepares the next Copilot process of the role's session. Without a prompt it gets the assignment. */
let attachNative:((prompt?:string,resume?:boolean)=>void)|undefined;
let child:ChildProcess;
const startNative=()=>spawn(invocation.executable,args,{cwd:invocation.cwd,windowsHide:true,stdio:'inherit',env:copilotForegroundEnv(process.env,Boolean(process.stdout.isTTY))});
const observeCheck=()=>{
  const key=invocation.sharedCheck?.key??invocation.exclusiveCheck;
  if(key&&started.wrapperIdentity)finishSharedCheck=observeSharedCheck(key,
    {pid:process.pid,identity:started.wrapperIdentity,job:invocation.id});
};
const nativeBudget=invocation.nativeCopilot&&invocation.ticketCheckTokenLimit!==undefined
  ?new TicketCheckTokenBudget(invocation.ticketCheckTokenLimit):undefined;
try{
  await admitInvocationStartup();
  const watcher=await watchCheckOwner(invocation.id,process.pid,started.wrapperIdentity!);if(watcher)record('check-owner',watcher);
  invocation.stdin=roleInput();
  if(invocation.stdin!==undefined){
    const file=join(invocation.directory,'stdin.txt');writeFileSync(file,invocation.stdin,{flag:'wx',flush:true});if(!invocation.nativeCopilot)input=openSync(file,'r');
  }
  const resume=invocation.nativeCopilot?invocation.nativeResume:undefined;
  if(resume?.required&&!existsSync(resume.path))throw Error('Required native Copilot resume journal is unavailable');
  await prepareMemory();
  if(invocation.nativeCopilot){
    if(resume&&(resume.provider!=='copilot'||!/^[a-f\d-]{36}$/i.test(resume.session)))throw Error('Invalid native Copilot resume binding');
    const resuming=!!resume&&existsSync(resume.path),session=resuming?resume.session:invocation.id;
    if(resume?.required&&!resuming)throw Error('Required native Copilot resume journal is unavailable');
    if(resuming&&realpathSync.native(resume.path).toLowerCase()!==realpathSync.native(nativeWorkerJournalPath(session)).toLowerCase())throw Error('Native Copilot resume journal location changed');
    const prompt=nativeWorkerPrompt(invocation.directory);
    cost?.copilot(session);
    const mvp=prepareMvpHooks(invocation);
    const sessionName=(invocation.agent?.name??'Factory worker').replaceAll('"','')||'Factory worker';
    const roleArgs=[...invocation.args,...(invocation.codebaseMemoryLaunchArgs??[]),
      ...(invocation.agent?.role==='verifier'||nativeBudget?['--excluded-tools','task','write_agent']:[]),
      ...(mvp?['--plugin-dir',mvp.plugin]:[]),'--plugin-dir',nativeModelPlugin(invocation.directory,session,invocation.instructions,invocation.agent?.role),'--experimental','--session-id',session];
    attachNative=(expectedPrompt=prompt,resume=existsSync(nativeWorkerJournalPath(session)))=>{
      journal=new NativeWorkerJournal(session,stdout,{resume,expectedPrompt,budget:nativeBudget,usage:cost?.usage});
      args=[...roleArgs,...(resume?[]:['--name',sessionName]),'--add-dir',invocation.directory,'-i',expectedPrompt];
    };
    attachNative(prompt,resuming);
    if(resume?.required&&(!validBackendVersion(journal?.sessionInfo?.version)||!journal?.sessionInfo?.cwd||
      realpathSync.native(journal.sessionInfo.cwd).toLowerCase()!==realpathSync.native(invocation.cwd).toLowerCase()))
      throw Error('Required native Copilot resume journal workspace or version is invalid');
  }else if(invocation.mvpMode==='answer'&&!invocation.backend){
    const mvp=prepareMvpHooks(invocation)!;
    args=[...args,'--plugin-dir',mvp.plugin,'--add-dir',invocation.directory];
  }
  assertTemporalIssueSources(invocation.temporalIssueSources, 'role launch');
  if (invocation.verificationSlot) {
    const queuedAt = new Date().toISOString(), queueStart = performance.now();
    record('verification-queued', { id: invocation.id, queuedAt });
    // Take the exclusive check first, so waiting for it never holds a machine slot.
    if (invocation.exclusiveCheck) await acquireExclusiveCheck(invocation.exclusiveCheck, invocation.id, invocation.waitForExclusiveCheck?0:timeoutMs);
    const slot = await acquireVerificationSlot(watcher?.owner, invocation.verificationClass);
    await captureCheckInputs();
    verificationRunStart = performance.now();
    const startedAt = new Date().toISOString();
    verificationTiming = { queuedAt, startedAt, queueMs: Math.round(verificationRunStart - queueStart), slot };
    record('verification-started', { id: invocation.id, ...verificationTiming,
      ...(checkInputs?{checkInputs}:{}), ...(retryCheckInputs?{retryCheckInputs}:{}) });
    deadline = commandDeadline(timeoutMs===0?null:Date.parse(startedAt) + timeoutMs);
  }else if(invocation.checkAdmission)await captureCheckInputs();
  observeCheck();
  // A report older than this run is stale; the margin covers coarse file times.
  coverageSince=Date.now()-2000;
  // Agents and native sessions name executables; configured checks may name a Windows batch shim such as npm.
  const launch=invocation.agent||invocation.nativeCopilot?{executable:invocation.executable,args}:commandLaunch(invocation.executable,args,invocation.cwd);
  // A running-app capture (#897) saves beside this check's logs, where the Verifier reads it.
  const evidenceCapture=!invocation.agent&&args.some(arg=>/[\\/]app-evidence-cli\.[jt]s$/.test(arg));
  child=invocation.nativeCopilot?startNative():spawn(launch.executable, launch.args, {
  cwd: invocation.cwd, windowsHide: true, windowsVerbatimArguments: launch.windowsVerbatimArguments,
  stdio:[input??'ignore',invocation.agent?'pipe':stdout,invocation.agent?'pipe':stderr],
  ...(invocation.checkAdmission||invocation.mutation||evidenceCapture?{env:{...process.env,
    ...(evidenceCapture?{CRUCIBLE_EVIDENCE_DIR:join(invocation.directory,'evidence')}:{}),
    ...(invocation.checkAdmission?{HERDR_CHECK_BASE:checkComparisonBase(invocation.checkAdmission),
      HERDR_CHECK_CANDIDATE:invocation.checkAdmission.candidate}:{}),
    ...(invocation.mutation?{HERDR_MUTATION_FILES:JSON.stringify(invocation.mutation.files)}:{})}}:{}),
});}catch(error){
  try{finishSharedCheck?.(false);}catch{/* Report the command startup failure below. */}
  const failure=error as NodeJS.ErrnoException;
  clearTimeout(deadline);
  record('result',{id:invocation.id,exitCode:-1,failure:failure.message,failureCode:failure.code,
    ...(retryCheckInputs?{retryCheckInputs}:{}),
    verificationTiming:completedVerificationTiming(),completedAt:new Date().toISOString()});
  closeSync(stdout);closeSync(stderr);if(input!==undefined)closeSync(input);
  // `process.exit` joins V8's background threads while the heap still runs, so a background compilation that waits for a garbage
  // collection hangs it for good (nodejs/node#67596, seen on Windows with Node 24.24). An ordinary exit stops the compilations first.
  // The timer is for work that would keep the process open.
  process.exitCode=1;setTimeout(()=>process.exit(1),5000).unref();
  throw await new Promise<never>(()=>{});
}
if(input!==undefined)closeSync(input);
if(invocation.agent){
  child.stdout?.on('data',(data:Buffer)=>{writeSync(stdout,data);process.stdout.write(data);});
  child.stderr?.on('data',(data:Buffer)=>{writeSync(stderr,data);process.stderr.write(data);});
}
let failure: string | undefined;
let failureCode: string | undefined;
let closed=false,exitRequested=false,ownedChildIdentity:string|undefined,capture:NodeJS.Timeout|undefined;
let checkpointed=false,openedAt:number|undefined,turnStarted=false;
const nativeWaits=new ProviderWaits({waitsForConnection:waitsForConnection(invocation),deadlineAt:()=>deadlineAt});
/**
 * Copilot CLI shows its error only on the screen when it opens without a connection: it neither sends the prompt nor reports a session error.
 * Without a sign-in it does not even write a session. Its own answer about the sign-in then tells the two apart.
 */
const nativeStartMs=3*60_000,unstarted='Copilot CLI opened its session but did not start the turn.';
let launchedAt=Date.now(),signIn:'unread'|'reading'|'missing'|'other'='unread';
const readSignIn=async()=>{
  signIn='reading';
  const command=invocation.backendCommand??{executable:invocation.executable,args:[]};
  const missing=await inspectCopilotCatalog({executable:command.executable,args:command.args.filter(arg=>arg!=='--yolo')},process.env.LOCALAPPDATA??'').then(catalog=>!catalog.authenticated,()=>false);
  signIn=missing?'missing':'other';
};
const captureJournal=(mode?:'settled')=>{
  journal!.capture(mode);const info=journal!.sessionInfo;
  if(info)openedAt??=Date.now();
  if(!journal!.assignmentStarted&&!journal!.error&&!mode&&Date.now()-(openedAt??launchedAt)>nativeStartMs){
    if(signIn==='unread')void readSignIn();
    else if(signIn==='missing'){journal!.error='Copilot CLI is not signed in.';journal!.hold={reason:journal!.error,signedOut:true};}
    else if(signIn==='other'&&openedAt){journal!.error=unstarted;journal!.hold={reason:unstarted,offline:true};}
  }
  if(journal!.answered){
    const attempt=nativeWaits.answered();
    if(attempt!==undefined)record('provider-answered',{id:invocation.id,attempt});
  }
  if(checkpointed||!journal!.assignmentStarted||!info||!validBackendVersion(info.version)||typeof info.cwd!=='string')return;
  if(realpathSync.native(info.cwd).toLowerCase()!==realpathSync.native(invocation.cwd).toLowerCase())throw Error('Native Copilot journal workspace identity changed');
  record('native-session',{id:invocation.id,provider:'copilot',session:info.session,version:info.version});
  record('native-checkpoint',{id:invocation.id,provider:'copilot',session:info.session,path:info.path,cwd:info.cwd});checkpointed=true;
};
const ignoreInterrupt=()=>{};
if(journal)process.on('SIGINT',ignoreInterrupt);
const observeCompletion=()=>{
  const source=journal?.completionSource;
  if(!source)return;
  nativeBudget?.finish();
  const info=journal!.sessionInfo;
  if(!info?.cwd||realpathSync.native(info.cwd).toLowerCase()!==realpathSync.native(invocation.cwd).toLowerCase())
    throw Error('Native completion workspace changed');
  return nativeCompletion(invocation,info.session,source,{pid:process.pid,identity:started.wrapperIdentity!});
};
/** A usage limit, a missing sign-in or a lost connection is a wait, not a failure: Copilot then starts again in the same session (#1114). */
async function continueNative(hold:ProviderHold|undefined):Promise<boolean>{
  const wait=nativeBudget?undefined:nativeWaits.next(hold);
  if(!wait)return false;
  turnStarted||=journal!.assignmentStarted;
  await waitForProvider(invocation,'copilot',wait,recordWait);
  await admitFollowUp?.();
  attachNative!(turnStarted?providerContinuePrompt(wait.hold):undefined);
  report('working');
  child=startNative();
  superviseChild();
  return true;
}
function observeNative():void{
  const nativeJournal=journal!;
  if(closed)return;
  try{captureJournal();}catch(error){failure=String(error);failureCode=(error as NodeJS.ErrnoException).code;}
  if((!nativeJournal.complete&&!nativeJournal.error&&!failure)||exitRequested)return;
  if(!nativeJournal.error&&!failure){
    try{
      const staged=observeCompletion();
      if(!staged)return;
      record('native-completion',staged);
    }catch(error){failure??=String(error);failureCode??=(error as NodeJS.ErrnoException).code;}
  }
  report('idle');
  // Cleanup must never paste into a native composer. Latch before the effect:
  // an uncertain stop is retained for Runner reconciliation, never resent.
  exitRequested=true;
  try{
    if(!child.pid||!ownedChildIdentity||processIdentity(child.pid)!==ownedChildIdentity)
      throw Error('Native child identity is unavailable or changed before shutdown');
    record('native-stop-request',{id:invocation.id,pid:child.pid,identity:ownedChildIdentity});
    if(!child.kill())throw Error('Owned native child stop was not accepted');
  }catch(error){
    const stopError=String(error);
    if(!nativeJournal.error)failure??=stopError;
    record('native-stop-error',{id:invocation.id,error:stopError});
  }
}
function superviseChild():void{
  closed=false;exitRequested=false;openedAt=undefined;launchedAt=Date.now();signIn='unread';
  ownedChildIdentity=child.pid?processIdentity(child.pid):undefined;
  if(journal)capture=setInterval(observeNative,500);
  child.once('error', (error: NodeJS.ErrnoException) => { failure = error.message; failureCode = error.code; });
  record('child', {
    ...started, childPid: child.pid, childIdentity: ownedChildIdentity,
  });
  child.once('close', settleChild);
}
superviseChild();
async function settleChild(exitCode:number|null, signal:NodeJS.Signals|null):Promise<void>{
  closed=true;clearInterval(capture);
  const nativeJournal=journal;
  if(nativeJournal){
    try{
      captureJournal('settled');
      if(!failure&&await continueNative(nativeJournal.hold))return;
    }catch(error){failure??=String(error);failureCode??=(error as NodeJS.ErrnoException).code;}
    try{
      cost?.finish();
      failure??=nativeJournal.error;
      if(!failure&&!observeCompletion()){
        const killed=!exitRequested&&roleGone(invocation,{code:exitCode,signal},turnStarted||nativeJournal.assignmentStarted)?new RoleProcessKilled('Copilot CLI',{code:exitCode,signal}):undefined;
        failure=killed?.message??'Native worker exited before completing its assigned turn';failureCode??=killed?.code;
      }
    }catch(error){failure??=String(error);failureCode??=(error as NodeJS.ErrnoException).code;}
  }
  process.removeListener('SIGINT',ignoreInterrupt);
  clearTimeout(deadline);
  if(nativeJournal&&!failure&&invocation.agent?.role==='developer')await refreshWorkerMemoryAtExit();
  closeSync(stdout);
  closeSync(stderr);
  if(invocation.mutation&&exitCode===0&&!failure){
    const report=join(invocation.directory,'stdout.log');
    try{
      failure=statSync(report).size>mutationReportLimit?'Mutation report exceeds 64 KiB.':
        mutationFailure(readFileSync(report,'utf8'),invocation.mutation.maxSurvivors);
    }catch(error){failure=`Could not read the mutation report: ${String(error)}`;}
    if(failure)exitCode=1;
  }
  if(invocation.coverage&&exitCode===0&&!failure){
    const {files,...spec}=invocation.coverage;
    const measured=evaluateCoverage(invocation.cwd,spec,files,{base:invocation.checkAdmission?checkComparisonBase(invocation.checkAdmission):undefined,since:coverageSince});
    // The Verifier reads the retained summary beside the check's logs.
    if(measured.summary)writeFileSync(join(invocation.directory,'coverage.json'),JSON.stringify(measured.summary,null,2)+'\n');
    failure=measured.failure;
    if(failure)exitCode=1;
  }
  const ownedCompletion=exitRequested&&nativeJournal?.complete&&!nativeJournal.error&&!failure;
  const completedCode=ownedCompletion?0:failure&&exitCode===0?-1:exitCode??-1;
  const checkContention=settleSharedCheck(completedCode!==0);
  record('result', {
    id: invocation.id, exitCode: completedCode, signal, failure, failureCode, ...memoryUsage(),
    ...(checkContention?{checkContention}:{}),
    ...(completedCode!==0&&missingCheckLauncher?{missingCheckLauncher:true}:{}),
    ...(checkInputs?{checkInputs}:{}),
    ...(retryCheckInputs?{retryCheckInputs}:{}),
    verificationTiming: completedVerificationTiming(), completedAt: new Date().toISOString(),
  });
  process.exitCode = completedCode;
  report(completedCode===0?'done':'idle');
}
