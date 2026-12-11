export interface Invocation {
  id: string;
  directory: string;
  cwd: string;
  executable: string;
  args: string[];
  stdin?: string;
  /** Immutable input before any inline amendment in stdin. */
  stdinArtifact?: { sha256: string };
  /** Approved Temporal issue receipts checked by the native worker before provider launch. */
  temporalIssueSources?: readonly import('./issues.ts').RetainedIssue[];
  /** Approved architecture rules checked before a planning launch. */
  planningArchitectureRules?: { files:import('./architecture.ts').ArchitectureRuleSnapshot; settings?:import('./architecture.ts').ArchitectureSettings };
  timeoutMs?: number;
  /** Bounds Temporal recovery for a final goal reviewer. */
  finalReviewAttempt?:'single';
  /** A ticket scope or existing-target verification turn with scoped read tools. */
  readOnlyTicketCheck?:true;
  /** Stop this read-only turn when the provider reports this much token usage. */
  ticketCheckTokenLimit?:number;
  /** Queue a required command on the Windows host before starting its deadline. */
  verificationSlot?: true;
  verificationClass?: 'short';
  /** Serialises this check with every other run of the same exclusive project check (see exclusiveCheckKey). */
  exclusiveCheck?: string;
  sharedCheck?: {key:string};
  waitForExclusiveCheck?: true;
  checkName?:string;
  mutation?: {maxSurvivors:number;files:string[]};
  checkTier?: import('./check-budget.ts').CheckTier;
  checkAdmission?: {candidate:string;base:string;target?:import('./git.ts').GitProject};
  checkWorkspace?: 'clean' | 'developer';
  /** Stable check identity when cwd is a particular clean checkout. */
  checkLogicalCwd?: string;
  crossBaseInputs?: {exclude:string[];policyHash:string};
  /** Declarative component selection requires fresh integration execution. */
  affectedCheck?: true;
  agent?: {role:'developer'|'verifier';name:string;task?:string;parent?:string};
  remoteWriter?: {project:string;goal:string;ticket:string;ticketLabel:string;maxConcurrent:number;protectedPaths?:string[];
    tracker?:import('./tracker.ts').TrackerConfig;checks?:string[]};
  decisionRole?:import('./backend-config.ts').DecisionRole;
  nativeCopilot?: boolean;
  /** An attended Codex role can require its native viewer before its first turn. */
  codexViewerRequired?: true;
  /** Reserved runtime supports startup-bound native model read receipts. */
  modelObservation?:1;
  nativeResume?:{provider:'codex'|'copilot'|'claude';session:string;path:string;invocation:string;directory:string;required?:true;
    codexRollout?:{identity:string;bytes:number;sha256:string}};
  backend?: import('./backend-config.ts').BackendBinding;
  backendCommand?:import('./cli-runtime.ts').CliCommand;
  /** The dispatched goal owns this binding for the lifetime of its work. */
  backendAdmitted?:true;
  instructions?: import('./engineering-skills.ts').InstructionSnapshot;
  codebaseMemory?:boolean;
  codebaseMemoryStatus?:import('./codebase-memory.ts').CodebaseMemoryStatus;
  codebaseMemoryLaunchArgs?:string[];
  /** Optional caller-bound startup expectation, checked before any native model launch. */
  expectedCodebaseMemory?:import('./codebase-memory.ts').CodebaseMemoryExpectation;
  /** Bound at Runner reservation, never derived from model text. */
  mvpMode?: 'change'|'review'|'answer';
  mvpAllowedPaths?: string[];
  mvpChecks?: string[];
  mvpArtifactDirectory?:string;
  mvpGit?:import('./mvp-read-shell.ts').GitReadBinding;
  mvpReadSources?:import('./mvp-read-scope.ts').ReadSources;
  mvpEvidenceReader?:import('./recovery-evidence.ts').RecoveryReaderBinding;
  verifierTransportPredecessor?:{id:string;directory:string;
    revision?:{candidate:string;base:string;target?:import('./git.ts').GitProject};
    control?:{workflowId:string;runId:string;revision:string};
    fenceDispatch?:true};
  /** Exact historical candidates and isolated ownership supplied by the runtime. */
  routineApproval?:{job:string;generation:number;workspace:import('./git.ts').Workspace;repository:string;target:string;commits:string[];
    upstream?:{remote:string;branch:string}};
}
export const OBSOLETE_CHECK_INPUT='OBSOLETE_CHECK_INPUT';
export interface Handle { id: string; address: string; directory: string }
export interface VerificationTiming {
  queuedAt: string;
  startedAt: string;
  queueMs: number;
  runMs?: number;
  slot: 'acquired' | 'inherited';
}
export interface Observation {
  state: 'running' | 'completed' | 'interrupted';
  exitCode?: number;
  failure?: string;
  failureCode?: string;
  missingCheckLauncher?: true;
  verificationTiming?: VerificationTiming;
  checkContention?: import('./shared-check.ts').CheckContention;
}

export const INVOCATION_DEADLINE='INVOCATION_DEADLINE';

function lastInvocationOutput(directory:string) {
  return ['stdout.log','stderr.log'].flatMap(name=>{
    try{
      const file=statSync(join(directory,name));
      return file.size?[{name,bytes:file.size,modifiedAt:file.mtime.toISOString()}]:[];
    }catch{return [];}
  }).sort((left,right)=>right.modifiedAt.localeCompare(left.modifiedAt))[0];
}

function commandAdmission(directory:string,verification:boolean) {
  const path=join(directory,verification?'verification-started.json':'machine-admitted.json');
  return existsSync(path)?JSON.parse(readFileSync(path,'utf8')):undefined;
}

export function invocationCostWait(invocation:Pick<Invocation,'id'|'directory'>):{waiting:true}|{waiting:false;deadlineAt:number|null}|undefined{
  const path=join(invocation.directory,'cost-wait.json');
  if(!existsSync(path))return;
  const wait=JSON.parse(readFileSync(path,'utf8'));
  if(wait.id!==invocation.id)throw Error('Cost wait identity mismatch');
  if(wait.waiting===true||wait.waiting===false&&(wait.deadlineAt===null||Number.isFinite(wait.deadlineAt)))return wait;
  throw Error('Invalid cost wait evidence');
}

export function invocationProgress(handle:Pick<Handle,'id'|'directory'>) {
  try{
    const started=JSON.parse(readFileSync(join(handle.directory,'started.json'),'utf8'));
    const admitted=commandAdmission(handle.directory,true)??commandAdmission(handle.directory,false);
    const elapsedMs=Date.now()-Date.parse(admitted?.startedAt??started.startedAt);
    if(started.id===handle.id&&Number.isFinite(elapsedMs)&&Number.isSafeInteger(started.timeoutMs)){
      if(admitted&&admitted.id!==handle.id)return;
      if(!admitted&&(started.machineLeasePending||started.timeoutMs>0&&started.deadlineAt===null))return;
      return {elapsedMs,timeoutMs:started.timeoutMs,lastOutput:lastInvocationOutput(handle.directory)};
    }
  }catch{/* Invocation startup may still be pending. */}
}

type InvocationDeadlineRecord = Pick<Observation,'verificationTiming'|'checkContention'> & {
  id: string; timeoutMs: number; deadlineAt: number; timedOutAt: string;
};

function readInvocationRecord(path:string, optional:boolean):unknown {
  if(!optional||existsSync(path))return JSON.parse(readFileSync(path,'utf8'));
}

function deadlineObservation(handle:Pick<Handle,'id'|'directory'>,path:string,
  record=readInvocationRecord(path,false) as InvocationDeadlineRecord):Observation {
  if(record.id!==handle.id||!Number.isSafeInteger(record.timeoutMs)||record.timeoutMs<=0||
    !Number.isFinite(record.deadlineAt)||!Number.isFinite(Date.parse(record.timedOutAt)))throw Error('Invalid invocation deadline evidence');
  const elapsed=Date.parse(record.timedOutAt)-(record.deadlineAt-record.timeoutMs);
  const latest=lastInvocationOutput(handle.directory);
  return {state:'interrupted',failureCode:INVOCATION_DEADLINE,
    failure:`Invocation deadline exceeded after ${elapsed} ms (budget ${record.timeoutMs} ms).`+
      (latest?` Last output: ${latest.name}, ${latest.bytes} bytes at ${latest.modifiedAt}.`:'')+
      ` Retained deadline evidence: ${path}`,
    ...(record.verificationTiming?{verificationTiming:record.verificationTiming}:{}),
    ...(record.checkContention?{checkContention:record.checkContention}:{})};
}

export function readInvocationResult(handle: Pick<Handle, 'id' | 'directory'>, deadlineFile?:'deadline.json'|'deadline-observed.json',
  readRecord=readInvocationRecord): Observation {
  if(deadlineFile){
    const path=join(handle.directory,deadlineFile);
    return deadlineObservation(handle,path,readRecord(path,false) as InvocationDeadlineRecord);
  }
  for(const name of ['deadline.json','deadline-observed.json']){
    const path=join(handle.directory,name);
    const deadline=readRecord(path,true) as InvocationDeadlineRecord|undefined;
    if(deadline!==undefined)return deadlineObservation(handle,path,deadline);
  }
  const result = readRecord(join(handle.directory,'result.json'),true) as (Omit<Observation,'state'> & {id:string})|undefined;
  if (result === undefined) return { state: 'interrupted' };
  if (result.id !== handle.id || !Number.isInteger(result.exitCode)) throw new Error('Invalid invocation completion record');
  return { state: 'completed', exitCode: result.exitCode,
    ...(result.checkContention?{checkContention:result.checkContention}:{}),
    ...(result.missingCheckLauncher===true?{missingCheckLauncher:true as const}:{}),
    ...(result.verificationTiming ? { verificationTiming: result.verificationTiming } : {}),
    ...(result.failure || result.failureCode ? { failure: result.failure, failureCode: result.failureCode } : {}) };
}

function isRecoverableCoreRestart(error: unknown): boolean {
  const stderr = (error as { stderr?: unknown } | null)?.stderr;
  if (typeof stderr !== 'string') return false;
  try {
    const parsed = JSON.parse(stderr) as { error?: { kind?: unknown; message?: unknown; hint?: unknown } };
    return parsed.error?.kind === 'unavailable' &&
      parsed.error.message === 'the core restarted while this ran (an update?)' &&
      parsed.error.hint === 'run the command again; terminals kept running';
  } catch {
    return false;
  }
}

/** Only the mkdir before manifest inspection and Core dispatch can raise this error. */
export class InvocationDirectoryError extends Error {
  constructor(cause: NodeJS.ErrnoException) {
    super(cause.message, { cause });
    Object.assign(this, cause);
    this.name = 'InvocationDirectoryError';
  }
}

export function exceedsWindowsComponentLimit(directory: string): boolean {
  if (process.platform !== 'win32' || !/^[a-z]:[\\/]$/i.test(parse(directory).root)) return false;
  return resolve(directory).slice(3).split(sep).some(part => part.replace(/[ .]+$/, '').length > 255);
}

export class HerdrAdapter {
  private readonly nextTargetRead = new Map<string, number>();
  private readonly executable: string;
  private readonly environment: NodeJS.ProcessEnv;

  constructor(executable?: string, environment: NodeJS.ProcessEnv = process.env) {
    this.environment = environment;
    this.executable = executable ?? process.env.HERDR_CORE_PATH ??
      (process.platform === 'win32' ? defaultHerdrCorePath() : 'hc');
  }

  private async command(args: string[]): Promise<Record<string, unknown>> {
    const { stdout } = await execute(this.executable, args, { windowsHide: true, timeout: 15000, env: this.environment });
    return JSON.parse(stdout) as Record<string, unknown>;
  }

  async checkEnvironmentDebug(cwd:string):Promise<unknown> {
    const module=new URL(import.meta.url.endsWith('.ts')?'./check-environment.ts':'./check-environment.js',import.meta.url);
    const code=`import {checkEnvironmentDebug} from ${JSON.stringify(module.href)}; console.log(JSON.stringify({keys:checkEnvironmentDebug(process.env,JSON.parse(process.argv[1]))}));`;
    try{
      const result=await this.command(['exec','--cwd',cwd,'--timeout','5','--',process.execPath,'--input-type=module','-e',code,
        JSON.stringify(nativeLaunchEnvironment(this.environment))]);
      return result.keys;
    }catch(error){return String(error);}
  }

  async checkEnvironment(cwd:string):Promise<string|undefined> {
    const module=new URL(import.meta.url.endsWith('.ts')?'./check-environment.ts':'./check-environment.js',import.meta.url);
    const code=`import {checkEnvironment} from ${JSON.stringify(module.href)}; console.log(JSON.stringify({digest:checkEnvironment(process.env,JSON.parse(process.argv[1]))}));`;
    try{
      const result=await this.command(['exec','--cwd',cwd,'--timeout','5','--',process.execPath,'--input-type=module','-e',code,
        JSON.stringify(nativeLaunchEnvironment(this.environment))]);
      if(typeof result.digest==='string'&&/^[a-f0-9]{64}$/.test(result.digest))return result.digest;
    }catch{/* An unobservable environment cannot authorize check reuse. */}
  }

  async checkRetryInputs(spec:Pick<Invocation,'cwd'|'checkLogicalCwd'|'executable'|'args'|'checkAdmission'|'affectedCheck'> & Partial<Pick<Invocation,'id'|'directory'>>):Promise<string|undefined>{
    const module=new URL(import.meta.url.endsWith('.ts')?'./check-environment.ts':'./check-environment.js',import.meta.url);
    const code=`import {failedCheckInputs} from ${JSON.stringify(module.href)};
      const [spec,overrides]=JSON.parse(process.argv[1]);
      for(const [key,value] of Object.entries(overrides)){
        if(value===null)delete process.env[key];else process.env[key]=value;
      }
      const inputs=failedCheckInputs(spec);
      console.log(JSON.stringify({digest:inputs?.ready?inputs.digest:null}));`;
    try{
      const {cwd,checkLogicalCwd,executable,args,checkAdmission,affectedCheck,id,directory}=spec;
      const result=await this.command(['exec','--cwd',cwd,'--timeout','5','--',process.execPath,'--input-type=module','-e',code,
        JSON.stringify([{cwd,checkLogicalCwd,executable,args,checkAdmission,affectedCheck,id,directory},nativeLaunchEnvironment(this.environment)])]);
      if(typeof result.digest==='string'&&/^[a-f0-9]{64}$/.test(result.digest))return result.digest;
    }catch{/* Unavailable input evidence cannot authorize a retry. */}
  }

  async launch(invocation: Invocation, beforeStart?: () => void | Promise<void>, retryDispatch = false,
    onRetained?:()=>void): Promise<Handle> {
    if (invocation.timeoutMs !== undefined && (!Number.isSafeInteger(invocation.timeoutMs) || invocation.timeoutMs < 0 || invocation.timeoutMs > MAX_TIMEOUT_MS)) {
      throw new Error(`Invocation timeout must be integer milliseconds from 0 to ${MAX_TIMEOUT_MS}; 0 means no deadline`);
    }
    try { mkdirSync(invocation.directory, { recursive: true }); }
    catch (error) {
      const failure = error as NodeJS.ErrnoException;
      if (failure.syscall === 'mkdir' && (failure.code === 'ENOENT' || failure.code === 'ENAMETOOLONG') &&
        exceedsWindowsComponentLimit(invocation.directory)) throw new InvocationDirectoryError(failure);
      throw error;
    }
    if (invocationStartupDecision(invocation)==='cancel') throw Error('Invocation startup was cancelled');
    const manifest = join(invocation.directory, 'invocation.json');
    if (existsSync(manifest) && readFileSync(manifest, 'utf8') !== JSON.stringify(invocation)) throw new Error('Invocation manifest mismatch');
    const existing = await this.find(invocation);
    if (existing) {
      if(this.requiresWorkerContainment(existing))await this.waitForWorkerContainment(existing);
      onRetained?.();
      return existing;
    }
    if (existsSync(manifest)) {
      if (existsSync(join(invocation.directory, 'started.json'))) {
        const retained={ id: invocation.id, address: `retained:${invocation.id}`, directory: invocation.directory };
        if(this.requiresWorkerContainment(retained))await this.waitForWorkerContainment(retained);
        onRetained?.();
        return retained;
      }
    } else if(!publishInvocationArtifact(manifest,JSON.stringify(invocation))&&readFileSync(manifest,'utf8')!==JSON.stringify(invocation))
      throw Error('Invocation manifest mismatch');
    const ownershipPath=join(invocation.directory,'containment-required.json');
    if(!existsSync(ownershipPath))publishInvocationArtifact(ownershipPath,JSON.stringify({id:invocation.id,version:2}));
    this.requiresWorkerContainment(invocation);
    const worker = fileURLToPath(new URL(
      import.meta.url.endsWith('.ts') ? './invocation-worker.ts' : './invocation-worker.js', import.meta.url));
    const launcher=writeNativeLaunch(join(invocation.directory,'launch.mjs'),worker,[manifest],this.environment);
    const task=invocation.agent?.task?.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,13);
    const name=retryDispatch ? `verify-${createHash('sha256').update(invocation.id).digest('hex').slice(0,25)}` :
      invocation.agent?[invocation.agent.role,task,invocation.id.slice(0,8)].filter(Boolean).join('-'):undefined;
    if(beforeStart)await beforeStart();
    if(invocationStartupDecision(invocation)==='cancel')throw Error('Invocation startup was cancelled');
    const terminal = await this.command([
      'run', '--json', '--bg',
      // Core permits one live terminal with this name. Finished terminals can be
      // removed because the wrapper retains the exact process and result records.
      ...(retryDispatch?['--rm']:[]),
      // Never a Core sub-agent of the Orchestrator: Herdr App lists sub-agents in their parent's tab. Viewing is explicit (herdr-view.ts).
      '--no-parent',
      ...(name?['--name',name]:[]),
      '--cwd', invocation.cwd,
      '--label', `factory-invocation=${invocation.id}`,
      ...(invocation.agent?['--label',`factory-role=${invocation.agent.role}`]:[]),
      process.execPath, launcher,
    ]);
    if (typeof terminal.address !== 'string') throw new Error('Herdr returned no terminal address');
    const handle={ id: invocation.id, address: terminal.address, directory: invocation.directory };
    await this.waitForWorkerContainment(handle);
    return handle;
  }

  fenceUnstartedInvocation(invocation: Pick<Invocation,'id'|'directory'>): boolean {
    const decision=invocationStartupDecision(invocation);
    if(decision)return decision==='cancel';
    const {directory}=invocation;
    // A launcher written by an older worker may have dispatched without the startup decision.
    if(this.workerContainmentVersion(invocation)!==2&&
      (existsSync(join(directory,'launch.mjs'))||hasNativeLaunchEvidence(directory)))return false;
    return claimInvocationStartup(invocation,'cancel');
  }

  async find(invocation: Pick<Invocation,'id'|'directory'>): Promise<Handle | undefined> {
    const args = ['ls', '--all', '--json', '--label', `factory-invocation=${invocation.id}`];
    let response: Record<string, unknown>;
    try {
      response = await this.command(args);
    } catch (error) {
      if (!isRecoverableCoreRestart(error)) throw error;
      response = await this.command(args);
    }
    const terminals = response.terminals as { address: string }[];
    if (!Array.isArray(terminals) || terminals.length > 1) throw new Error('Ambiguous invocation terminals');
    const terminal = terminals[0];
    return terminal ? { id: invocation.id, directory: invocation.directory, address: terminal.address } : undefined;
  }

  private async terminal(handle: Handle): Promise<Record<string, unknown> | undefined> {
    const manifest = JSON.parse(readFileSync(join(handle.directory, 'invocation.json'), 'utf8')) as Invocation;
    if (manifest.id !== handle.id) throw new Error('Invocation identity mismatch');
    const found = await this.find(manifest);
    if (!found) return undefined;
    let terminal;
    try { terminal = await this.command(['get', '--json', found.address]); }
    catch (error) {
      let kind;
      try { kind = JSON.parse((error as { stderr: string }).stderr).error?.kind; } catch { /* Preserve other observation errors. */ }
      if (kind === 'not_found') return undefined;
      throw error;
    }
    const labels = terminal.labels as Record<string, string> | undefined;
    if (labels?.['factory-invocation'] !== handle.id) throw new Error('Invocation identity mismatch');
    return terminal;
  }

  private recordedProcessIsAlive(handle: Handle): boolean {
    const path = join(handle.directory, 'started.json');
    if (!existsSync(path)) return false;
    const started = JSON.parse(readFileSync(path, 'utf8'));
    if (started.id !== handle.id) throw new Error('Invocation identity mismatch');
    const childPath = join(handle.directory, 'child.json');
    const child = existsSync(childPath) ? JSON.parse(readFileSync(childPath, 'utf8')) : started;
    if (child.id !== handle.id) throw new Error('Invocation child identity mismatch');
    return [['wrapper', started], ['child', child]].some(([role, record]) => {
      const pid = record[`${role}Pid`];
      if (!Number.isSafeInteger(pid)) return false;
      const actual = processIdentity(pid);
      return actual !== undefined && (record[`${role}Identity`] === undefined || actual === record[`${role}Identity`]);
    });
  }

  private treeStopRecord(handle:Handle):{pid:number;identity:string;confirmed?:boolean}|undefined {
    const path=join(handle.directory,'tree-stop-error.json');
    if(!existsSync(path))return;
    const failure=JSON.parse(readFileSync(path,'utf8'));
    if(failure.id!==handle.id||!Number.isSafeInteger(failure.pid)||typeof failure.identity!=='string'||!failure.identity||
      (failure.confirmed!==undefined&&typeof failure.confirmed!=='boolean'))
      throw new Error('Invalid native tree-stop evidence');
    return failure;
  }

  private hasWorkerJob(handle:Handle, expectedScope?: string):'ready'|'pending'|'unowned' {
    const path=join(handle.directory,'containment.json');
    if(!existsSync(path))return 'pending';
    const manifest=JSON.parse(readFileSync(join(handle.directory,'invocation.json'),'utf8')) as Invocation;
    if(manifest.id!==handle.id)throw new Error('Invocation identity mismatch');
    const record=JSON.parse(readFileSync(path,'utf8'));
    if (expectedScope && record.jobScope !== expectedScope) return 'pending';
    const started=JSON.parse(readFileSync(join(handle.directory,'started.json'),'utf8'));
    if(record.version!==1||record.id!==handle.id||started.id!==handle.id||
      record.wrapperPid!==started.wrapperPid||record.wrapperIdentity!==started.wrapperIdentity||
      !Number.isSafeInteger(record.wrapperPid)||typeof record.wrapperIdentity!=='string')
      throw new Error('Invalid native process containment evidence');
    const membership=this.workerJobMembership(handle.id,record.wrapperPid,record.wrapperIdentity);
    if(membership==='owned')return 'ready';
    if(membership==='unowned')return 'unowned';
    // The held native process handle proves the recorded process is stopped,
    // absent, or has been replaced. The receipt proves historical attachment;
    // the job remains the authority for any still-live descendants.
    inspectWorkerJob(handle.id);
    return 'ready';
  }

  private workerJobMembership(id:string,pid:number,identity:string):'owned'|'exited'|'absent'|'foreign'|'unowned'{
    return inspectWorkerJobMembership(id,pid,identity);
  }

  private workerJobScope(): string | undefined { return readWorkerJobScope(); }

  private workerContainmentVersion(handle:Pick<Handle,'id'|'directory'>):1|2|undefined{
    const path=join(handle.directory,'containment-required.json');
    if(!existsSync(path))return;
    const record=JSON.parse(readFileSync(path,'utf8'));
    if(record.id!==handle.id||(record.version!==1&&record.version!==2))throw new Error('Invalid native containment requirement');
    return record.version;
  }

  private requiresWorkerContainment(handle:Pick<Handle,'id'|'directory'>):boolean{
    return this.workerContainmentVersion(handle)!==undefined;
  }

  /** New workers are not stoppable until their exact kernel owner is published. */
  private async waitForWorkerContainment(handle:Handle):Promise<void>{
    const deadline=Date.now()+15000;let unownedDeadline:number|undefined;
    while(Date.now()<deadline){
      const ownership=this.hasWorkerJob(handle);
      if(ownership==='ready')return;
      if(invocationStartupDecision(handle)==='cancel')throw Error('Invocation startup was cancelled');
      if(ownership==='unowned'){
        unownedDeadline??=Date.now()+250;
        if(Date.now()>=unownedDeadline)throw new Error('Native containment receipt does not match exact wrapper kernel ownership');
      }else unownedDeadline=undefined;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    throw new Error('Native process containment readiness remains unresolved');
  }

  /** Observe the exact recorded processes and their named job on this host. */
  inspectInvocationProcesses(invocation: Pick<Invocation, 'id' | 'directory'> | Invocation): 'LIVE' | 'NO_LIVE_PROCESSES' | 'UNAVAILABLE' {
    // Linux answers through the same worker job records (src/linux-job.ts); other platforms have none.
    if (process.platform !== 'win32' && process.platform !== 'linux') return 'UNAVAILABLE';
    const handle = { ...invocation, address: `retained:${invocation.id}` };
    try {
      const manifest = JSON.parse(readFileSync(join(handle.directory, 'invocation.json'), 'utf8')) as Invocation;
      if (manifest.id !== handle.id || manifest.directory !== handle.directory ||
          ('executable' in invocation && !isDeepStrictEqual(manifest, JSON.parse(JSON.stringify(invocation)))) ||
          !this.requiresWorkerContainment(handle)) {
        return 'UNAVAILABLE';
      }
      const scope = this.workerJobScope();
      if (!scope) return 'UNAVAILABLE';
      const ownership = this.hasWorkerJob(handle, scope);
      if (ownership === 'pending') return 'UNAVAILABLE';
      if (ownership === 'unowned' || inspectWorkerJob(handle.id) > 0 || this.recordedProcessIsAlive(handle)) return 'LIVE';
      const stop = this.treeStopRecord(handle);
      return stop && !stop.confirmed ? 'UNAVAILABLE' : 'NO_LIVE_PROCESSES';
    } catch { return 'UNAVAILABLE'; }
  }

  /** A checkout can be retired only after its retained invocations have lost physical write ownership. */
  workspaceWritersStopped(artifacts:string,worktree:string):boolean {
    const inspect=(directory:string):boolean=>{
      const root=lstatSync(directory,{throwIfNoEntry:false});
      if(!root)return true;
      if(!root.isDirectory()||!(samePath(artifacts,directory)||insidePath(artifacts,directory)))return false;
      const path=join(directory,'invocation.json');
      const entry=lstatSync(path,{throwIfNoEntry:false});
      if(entry){
        if(!entry.isFile())return false;
        const invocation=JSON.parse(readFileSync(path,'utf8')) as Invocation;
        if(typeof invocation?.cwd!=='string'||!isAbsolute(invocation.cwd))return false;
        if(samePath(worktree,invocation.cwd)||insidePath(worktree,invocation.cwd)){
          if(typeof invocation.id!=='string'||typeof invocation.directory!=='string'||!samePath(invocation.directory,directory)||
            (invocationStartupDecision(invocation)!=='cancel'&&this.inspectInvocationProcesses(invocation)!=='NO_LIVE_PROCESSES'))return false;
        }
      }
      return readdirSync(directory,{withFileTypes:true}).every(child=>
        !child.isDirectory()||child.name.toLowerCase()==='work'||inspect(join(directory,child.name)));
    };
    try{return inspect(artifacts);}catch{return false;}
  }

  private async stopObsoleteCheck(handle: Handle): Promise<Observation | undefined> {
    const {id, directory} = handle, result = join(directory, 'result.json');
    if (!existsSync(join(directory, 'verification-queued.json')) || existsSync(result)) {
      this.nextTargetRead.delete(id);
      return;
    }
    const intent = join(directory, 'obsolete-check.json');
    const stopping = existsSync(intent);
    if (!stopping && ((this.nextTargetRead.get(id) ?? 0) > Date.now() || existsSync(join(directory, 'stop-requested.json')))) return;
    const spec = JSON.parse(readFileSync(join(directory, 'invocation.json'), 'utf8')) as Invocation;
    const binding = spec.checkAdmission;
    if (!spec.verificationSlot || !binding?.target) {
      this.nextTargetRead.set(id, Infinity);
      return;
    }
    if (spec.id !== id || spec.directory !== directory ||
      JSON.parse(readFileSync(join(directory,'verification-queued.json'),'utf8')).id !== id) throw Error('Check invocation identity mismatch');
    if (!stopping) {
      this.nextTargetRead.set(id, Date.now() + 5_000);
      let head: string;
      try { head = await new GitDelivery().target(binding.target); } catch { return; }
      if (head === binding.base || head === binding.candidate || existsSync(result) || existsSync(join(directory, 'stop-requested.json'))) return;
      // Retain the decision so a replacement observer can finish an interrupted stop.
      publishInvocationArtifact(intent, JSON.stringify({id, binding, head}));
    }
    const recorded = JSON.parse(readFileSync(intent, 'utf8'));
    if (recorded.id !== id || !isDeepStrictEqual(recorded.binding, binding) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(recorded.head) ||
      recorded.head === binding.base || recorded.head === binding.candidate) throw Error('Invalid obsolete check binding');
    await this.stop(handle);
    // A completed command can race the stop. Its original receipt remains authoritative.
    publishInvocationArtifact(result, JSON.stringify({id, exitCode: -1, failureCode: OBSOLETE_CHECK_INPUT,
      failure: `Required check target ${binding.target.target} advanced from ${binding.base} to ${recorded.head}`,
      completedAt: new Date().toISOString()}));
    return readInvocationResult(handle);
  }

  async observe(handle: Handle): Promise<Observation> {
    if(this.requiresWorkerContainment(handle)){
      await this.waitForWorkerContainment(handle);
      const superseded=await this.stopObsoleteCheck(handle);
      if(superseded)return superseded;
    }
    const stopRecord=this.treeStopRecord(handle);
    if(stopRecord&&!stopRecord.confirmed){
      if(this.hasWorkerJob(handle)==='ready')await this.stop(handle);
      else throw new Error('Native process tree stop remains unresolved');
    }
    const manifestPath=join(handle.directory,'invocation.json');
    if(existsSync(join(handle.directory,'native-completion.json'))&&existsSync(manifestPath)){
      const manifest=JSON.parse(readFileSync(manifestPath,'utf8')) as Invocation;
      if(manifest.id!==handle.id)throw Error('Invocation completion identity mismatch');
      if(currentNativeCompletion(manifest,this.environment)){
        await this.stop(handle);
        if(!currentNativeCompletion(manifest,this.environment))
          return {state:'interrupted',failure:'Native activity changed during completion cleanup'};
        return {state:'completed',exitCode:0};
      }
    }
    const terminal = await this.terminal(handle);
    if (terminal?.state === 'live') {
      const manifest = JSON.parse(readFileSync(join(handle.directory, 'invocation.json'), 'utf8')) as Invocation;
      const startedPath = join(handle.directory, 'started.json');
      if (existsSync(startedPath)) {
        const started = JSON.parse(readFileSync(startedPath, 'utf8'));
        if (started.id !== handle.id || manifest.id !== handle.id) throw new Error('Invocation identity mismatch');
        const timeout=manifest.timeoutMs??DEFAULT_COMMAND_TIMEOUT_MS;
        const commandStart=commandAdmission(handle.directory,!!manifest.verificationSlot)??
          (manifest.verificationSlot||started.machineLeasePending?undefined:started);
        if(commandStart && commandStart.id!==handle.id) throw Error('Command admission identity mismatch');
        const costWait=manifest.agent||manifest.backend||manifest.nativeCopilot?invocationCostWait(handle):undefined;
        const deadlineAt=costWait?(costWait.waiting?null:costWait.deadlineAt):commandStart?Date.parse(commandStart.startedAt)+timeout:null;
        if (timeout>0&&commandStart&&deadlineAt!==null&&Date.now()>=deadlineAt) {
          const timedOutAt=new Date().toISOString();
          const elapsed=Date.parse(timedOutAt)-Date.parse(commandStart.startedAt);
          const path=join(handle.directory,'deadline-observed.json');
          if(!existsSync(path))writeFileSync(path,JSON.stringify({id:handle.id,timeoutMs:timeout,
            deadlineAt,timedOutAt,
            verificationTiming:manifest.verificationSlot?{...commandStart,runMs:elapsed}:undefined}));
          await this.stop(handle);
          return manifest.sharedCheck?readInvocationResult(handle):deadlineObservation(handle,path);
        }
      }
      return { state: 'running' };
    }
    if (this.recordedProcessIsAlive(handle)) return { state: 'running' };
    if(this.hasWorkerJob(handle)==='ready'&&inspectWorkerJob(handle.id)>0)return {state:'running'};
    this.nextTargetRead.delete(handle.id);
    return readInvocationResult(handle);
  }

  async stop(handle: Handle): Promise<void> {
    this.nextTargetRead.delete(handle.id);
    const manifestPath=join(handle.directory,'invocation.json');
    if(existsSync(manifestPath)){
      const manifest=JSON.parse(readFileSync(manifestPath,'utf8')) as Invocation;
      if(manifest.id!==handle.id)throw Error('Invocation stop identity mismatch');
      // Block new one-shot decisions before reconciling or stopping native processes.
      writeFileSync(join(handle.directory,'stop-requested.json'),JSON.stringify({id:handle.id,requestedAt:new Date().toISOString()}));
    }
    let ownership=this.hasWorkerJob(handle);
    if(ownership==='unowned'){
      await this.waitForWorkerContainment(handle);
      ownership='ready';
    }
    if(ownership==='ready'){
      const deadline=Date.now()+15000;
      let active=inspectWorkerJob(handle.id,true);
      while(Date.now()<deadline&&(active>0||this.recordedProcessIsAlive(handle))){
        await new Promise(resolve=>setTimeout(resolve,100));
        active=inspectWorkerJob(handle.id);
      }
      if(active>0||this.recordedProcessIsAlive(handle))throw new Error('Contained invocation processes remain alive');
      const terminal=await this.terminal(handle);
      if(terminal?.state==='live')await this.command(['kill','--json',String(terminal.address)]);
      const failurePath=join(handle.directory,'tree-stop-error.json');
      if(existsSync(failurePath))unlinkSync(failurePath);
      return;
    }
    if(this.requiresWorkerContainment(handle)){
      await this.waitForWorkerContainment(handle);
      return this.stop(handle);
    }
    const failure=this.treeStopRecord(handle),failurePath=join(handle.directory,'tree-stop-error.json');
    if(failure&&!failure.confirmed&&processIdentity(failure.pid)!==failure.identity)throw new Error('Native process tree stop remains unresolved after its root disappeared');
    let reconciled=!failure||failure.confirmed===true;
    let terminal = await this.terminal(handle);
    if(process.platform==='win32'){
      for(const role of ['wrapper','child']){
        const path=join(handle.directory,role==='wrapper'?'started.json':'child.json');
        if(!existsSync(path))continue;
        const record=JSON.parse(readFileSync(path,'utf8')),pid=record[role+'Pid'],identity=record[role+'Identity'];
        if(record.id!==handle.id)throw new Error('Native stop record has a different invocation identity');
        if(Number.isSafeInteger(pid)&&identity&&processIdentity(pid)===identity){
          writeFileSync(failurePath,JSON.stringify({id:handle.id,pid,identity,pending:true}));
          try{
            await execute('taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true,timeout:15000,env:this.environment});
            writeFileSync(failurePath,JSON.stringify({id:handle.id,pid,identity,confirmed:true}));
            if(failure&&failure.pid===pid&&failure.identity===identity)reconciled=true;
          }catch(error){
            writeFileSync(failurePath,JSON.stringify({id:handle.id,pid,identity,error:String(error)}));
            throw new Error('Native process tree stop remains unresolved',{cause:error});
          }
        }
      }
      if(terminal?.state==='live')terminal=await this.terminal(handle);
    }
    if (terminal?.state === 'live') await this.command(['kill', '--json', String(terminal.address)]);
    if (this.recordedProcessIsAlive(handle)) throw new Error('Invocation process remains alive; reconcile it before replacing the writer');
    if(!reconciled)throw new Error('Native process tree stop remains unresolved');
    if(existsSync(failurePath))unlinkSync(failurePath);
  }
}
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, parse, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';
import {defaultHerdrCorePath} from './herdr-core-path.ts';
import { processIdentity } from './process-identity.ts';
import { DEFAULT_COMMAND_TIMEOUT_MS, MAX_TIMEOUT_MS } from './timeouts.ts';
import {inspectWorkerJob,readWorkerJobScope,workerJobMembership as inspectWorkerJobMembership} from './windows-job.ts';
import {nativeLaunchEnvironment,writeNativeLaunch} from './native-launch-environment.ts';
import {currentNativeCompletion} from './native-worker-completion.ts';
import {GitDelivery} from './git.ts';
import {insidePath,samePath} from './path-identity.ts';
import {publishInvocationArtifact} from './invocation-input.ts';
import {claimInvocationStartup,hasNativeLaunchEvidence,invocationStartupDecision} from './invocation-startup.ts';

const execute = promisify(execFile);
