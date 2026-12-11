import { ensureTemporalRoute } from './temporal-route.ts';
import {delegateSelectedTemporalIntake,processTemporalConsoleTurn} from './temporal-delegation.ts';
import { execFile, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import {randomUUID} from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import {RUNNER_PROTOCOL,type FactoryStore,type Intake} from './store.ts';
import type { Project } from './project.ts';
import {writeNativeLaunch,nativeLaunchMismatch} from './native-launch-environment.ts';
import {workerLogger} from './worker-log.ts';
import {herdrApp} from './herdr-view.ts';
import {canonicalPath,samePath} from './path-identity.ts';
import {windowsPowerShellEnvironment} from './windows-powershell.ts';
import {defaultHerdrCorePath} from './herdr-core-path.ts';

const execute = promisify(execFile);
interface CoreTerminal {address:string;pid?:number;state:string;exit_code?:number;signal?:string;labels?:Record<string,string>}

export function assertRunnerNativeEnvironment(store:FactoryStore,environment=process.env):void{
 if(!store.runnerIsAlive())return;
 const owner=store.runnerOwner()!;
 if((owner.protocol??0)<RUNNER_PROTOCOL)return;
 const mismatch=nativeLaunchMismatch(owner,environment);
 if(mismatch)throw runnerNativeEnvironmentError(dirname(store.filename),mismatch);
}

export function runnerNativeEnvironmentError(state:string,mismatch:string):Error{
 const detail='The running factory uses a different native launch environment. '+mismatch+
  ' Preserve its work and restart with matching native settings.';
 workerLogger(state)('launch-environment-mismatch',{detail});
 return Error(detail);
}

function factoryCore(environment=process.env):string {
  return environment.HERDR_CORE_PATH??defaultHerdrCorePath(environment);
}

export function workerPaneName(state:string):string {
  const prefix='factory-worker-';
  return prefix+createHash('sha256').update(canonicalPath(state)).digest('hex').slice(0,32-prefix.length);
}

export async function launchFactoryProcess(state:string,entry:string,args:string[],
  foreground?:{name:string;context:string;cwd:string;environment:NodeJS.ProcessEnv},environment=process.env):Promise<string> {
  const core=factoryCore(environment);
  const prefix=foreground?'foreground':'runner';
  const launchId=randomUUID();
  const launcher=writeNativeLaunch(join(state,prefix+'-'+launchId+'.mjs'),entry,args,foreground?.environment??environment,!foreground);
  const name=foreground?.name??workerPaneName(state);
  const workerEntry=canonicalPath(entry);
  const labels=foreground?['--label','factory-foreground='+foreground.name,'--label','factory-foreground-context='+foreground.context]
    :['--label','factory-worker-entry='+workerEntry];
  let command=launcher;
  if(!foreground){
    // Keep Core's launch to one script and the worker's own launcher available for activation inventory.
    command=join(state,'worker-supervisor-'+launchId+'.mjs');
    const supervisor=new URL('./temporal/worker-process.mjs',import.meta.url);
    writeFileSync(command,`process.argv[2] = ${JSON.stringify(launcher)};
await import(${JSON.stringify(supervisor.href)});
`,{flag:'wx'});
  }
  let stdout:string;
  try{
    ({stdout}=await execute(core,['run','--json','--bg','--no-parent','--cwd',foreground?.cwd??state,
      '--name',name,'--label',`factory-state=${state}`,...labels,process.execPath,command],{env:environment,windowsHide:true,timeout:15000}));
  }catch(error){
    // Core admits only one live terminal under this name. Join the winner after binding its labels.
    const detail=await readCoreTerminal(name,environment).catch(()=>undefined);
    const expected=foreground?detail?.labels?.['factory-foreground']===name:detail?.labels?.['factory-worker-entry']===workerEntry;
    if(detail?.state!=='live'||detail.labels?.['factory-state']!==state||!expected)throw error;
    return detail.address;
  }
  const terminal=JSON.parse(stdout).address;
  if (typeof terminal !== 'string') throw new Error('Herdr returned no factory terminal');
  return terminal;
}

async function readCoreTerminal(terminal:string,environment=process.env):Promise<CoreTerminal>{
  return JSON.parse((await execute(factoryCore(environment),['get','--json',terminal],{env:environment,windowsHide:true,timeout:15000})).stdout);
}

export async function liveCoreTerminal(terminal:string){
  try{
    const detail=await readCoreTerminal(terminal);
    if(detail.state==='live')return detail;
  }catch(error){
    let kind;
    try{kind=JSON.parse((error as {stderr:string}).stderr).error?.kind;}catch{/* Keep the original Core error. */}
    if(kind!=='not_found')throw error;
  }
}

export async function callerCoreTerminal():Promise<string|undefined>{
  const terminal=process.env.HC_TERMINAL_ID;
  if(!terminal||!process.stdin.isTTY||!process.stdout.isTTY)return;
  const detail=await liveCoreTerminal(terminal),root=detail?.pid;
  if(detail?.address!==terminal||typeof root!=='number'||!Number.isSafeInteger(root)||root<=0)return;
  if(root===process.pid)return terminal;
  const powershell=join(process.env.SystemRoot!,'System32/WindowsPowerShell/v1.0/powershell.exe');
  try{
    const {stdout}=await execute(powershell,['-NoProfile','-NonInteractive','-Command',`
      $process = Get-CimInstance Win32_Process -Filter 'ProcessId=${process.pid}'
      while ($process.ParentProcessId -gt 0) {
        $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($process.ParentProcessId)"
        if (!$parent -or $parent.CreationDate -gt $process.CreationDate) { break }
        if ($parent.ProcessId -eq ${root}) { 'owned'; break }
        $process = $parent
      }`],{env:windowsPowerShellEnvironment(),windowsHide:true,timeout:5000});
    if(stdout.trim()==='owned')return terminal;
  }catch{/* An unverified caller opens or attaches through Core. */}
}

export async function readFactoryTerminalOutput(terminal:string):Promise<string>{
  return JSON.parse((await execute(factoryCore(),['read','--json','--lines','12',terminal],{windowsHide:true,timeout:15000})).stdout).text;
}

export async function inspectFactoryTerminal(state:string,terminal:string,environment=process.env){
  const detail=await readCoreTerminal(terminal,environment);
  const owner=detail.labels?.['factory-state'];
  if(!owner||!samePath(owner,state))throw Error('Factory startup terminal ownership changed');
  return detail;
}

type AppPane={terminal:string;pane:string};
async function appPanes():Promise<AppPane[]>{
  const layout:{spaces?:{tabs?:{terminals?:AppPane[]}[]}[]}=await herdrApp('ls');
  return layout.spaces?.flatMap(space=>space.tabs?.flatMap(tab=>tab.terminals??[])??[])??[];
}

export async function attachOrchestrator(store:FactoryStore,foreground:Intake,beforeAttach?:()=>void):Promise<number|undefined>{
  const owner=foreground.native?.owner,terminal=owner?.terminal;
  if(!owner||!terminal)return;
  const detail=await liveCoreTerminal(terminal);
  if(detail?.address!==terminal)return;
  const caller=await callerCoreTerminal();
  const panes=caller&&caller!==terminal?await appPanes().catch(()=>[]):[];
  const current=store.nativeFrontends(foreground.project).find(item=>item.id===foreground.id)?.native?.owner;
  if(current?.token!==owner.token||current.terminal!==terminal||current.retiring)return;
  beforeAttach?.();
  if(caller===terminal)return 0;
  if(caller&&panes.some(pane=>pane.terminal===caller)){
    let pane=panes.find(item=>item.terminal===terminal);
    if(!pane){
      await herdrApp('terminal.keep',{terminal});
      const deadline=Date.now()+3000;
      while(!pane&&Date.now()<deadline){
        pane=(await appPanes()).find(item=>item.terminal===terminal);
        if(!pane)await setTimeout(100);
      }
    }
    if(!pane)throw Error('Herdr has not yet shown the running Orchestrator');
    await herdrApp('pane.focus',{pane:pane.pane});
    return 0;
  }
  const viewer=spawnSync(factoryCore(),['attach',terminal],{stdio:'inherit',windowsHide:true});
  if(viewer.error)throw viewer.error;
  return viewer.status??1;
}

export async function chat(store: FactoryStore, project: Project, state: string, cli: string, id?: string, yolo?:boolean): Promise<void> {
  assertRunnerNativeEnvironment(store);
  store.registerProject(project);
  ensureTemporalRoute(store, project);
  let intake = id ? store.intake(id) : undefined;
  if (intake && intake.project !== project.id) throw new Error('Conversation belongs to another project');
  if (intake?.native) throw new Error('Reopen the retained conversation in its native frontend');
  const temporalStatus = await import('./temporal-assignment-status.ts');
  const controller = new AbortController();
  const address = process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  let closed = false;
  const ended = new Promise<undefined>(resolve => {
    terminal.once('close', () => { closed = true; controller.abort(); resolve(undefined); });
  });
  const showStatus = async () => {
    const current = intake && store.intake(intake.id);
    const execution = current && await temporalStatus.temporalConversationStatus(store, current.id, address);
    console.log(JSON.stringify(execution ?? current ?? {}, null, 2));
  };
  const requestControl = async (message: string) => {
    {
      if (!intake) throw new Error('This conversation has no delegated goal');
      const kind = message.slice(1) as 'pause' | 'resume' | 'cancel';
      if (kind === 'cancel') {
        console.log(JSON.stringify(await temporalStatus.requestTemporalControl(store, intake.id, address, { kind })));
        return;
      }
      const status = await temporalStatus.temporalConversationStatus(store, intake.id, address);
      const revision = status && 'control' in status ? (status.control as { controlRevision?: number })?.controlRevision : undefined;
      if (revision === undefined) throw new Error('An observed Temporal control revision is required');
      console.log(JSON.stringify(await temporalStatus.requestTemporalControl(store, intake.id, address,
        { kind, expectedRevision: revision, updateId: randomUUID() })));
    }
  };
  terminal.on('line', line => {
    if (!intake?.pending) return;
    const message = line.trim();
    if (['/pause', '/resume', '/cancel'].includes(message)) void requestControl(message).catch(error => console.error(String(error)));
    else if (message === '/status') void showStatus().catch(error => console.error(String(error)));
    else if (message === '/exit') terminal.close();
    else if (message) console.error('The current turn is pending. /pause, /resume, /cancel, /status and /exit are available.');
  });
  const show = (item: Intake) => {
    console.log(`\nConversation ${item.id}, revision ${item.revision}`);
    const response = item.messages.at(-1);
    if (response?.role === 'assistant') console.log(response.content);
    if (item.lastError) console.error(item.lastError);
    if (item.ready && !item.job && !item.temporalAdmission) console.log('When you want implementation to begin, enter /implement.');
    if (item.job) {
      const jobs = store.conversationJobs(item), status = store.goalStatus(item.id);
      console.log(`Delegated goal: ${status.phase}; ${status.delivered} changes delivered, ${status.completed} results completed, ${status.total} outcomes total.`);
      if (status.delivery) console.log(`Verified goal candidate: ${status.delivery.candidate}`);
      for(const result of status.results??[])console.log(`Verified result ${result.job}: ${result.report.summary}`);
      for (const job of jobs) console.log(`${job.id}: ${job.outcome} (${job.phase})`);
      console.log('Ask for status, corrections, pause, resume or cancellation here; /new starts another intake.');
    }
  };
  console.log('Discuss the goal here. /implement delegates the settled brief; /exit leaves authorized work running.');
  try {
    if (intake && !intake.pending) show(intake);
    while (!closed) {
      if (intake?.pending) {
        try { intake = await processTemporalConsoleTurn(store, state, intake.id, controller.signal); }
        catch (error) {
          if (closed) return;
          console.error(String(error));
          console.error('The pending turn is retained. Reopen this console to retry.');
          return;
        }
        if (closed) return;
        show(intake);
      }
      if (intake?.pending) {
        let error: string | undefined;
        while (!closed && store.intake(intake.id).pending) {
          const current = store.intake(intake.id);
          if (current.lastError && current.lastError !== error) { console.error(current.lastError); error = current.lastError; }
          await setTimeout(500);
        }
        if (closed) return;
        intake = store.intake(intake.id); show(intake);
      }
      let message: string;
      try {
        const line = await Promise.race([terminal.question('\nYou> '), ended]);
        if (line === undefined) return;
        message = line.trim();
      }
      catch (error) { if (closed) return; throw error; }
      if (!message) continue;
      if (message === '/exit') return;
      if (message === '/new') { intake = undefined; continue; }
      if (message === '/status') { await showStatus(); continue; }
      try {
        if (message === '/implement' || message.toLowerCase() === 'implement') {
          if (!intake) throw new Error('Discuss a goal first');
          const current = store.intake(intake.id);
          if (current.temporalAdmission) { await showStatus(); continue; }
          try {
            const {ownerStartsPlan}=await import('./superagent-actions.ts');
            console.log(JSON.stringify(await ownerStartsPlan(state, store, current.id, false,
              ownerStart => delegateSelectedTemporalIntake(store, state, current.id, intake!.revision, yolo, false, ownerStart))));
          } catch (error) {
            const latest=store.intake(current.id);
            if(latest.revision!==intake.revision)show(latest);
            throw error;
          } finally { intake=store.intake(current.id); }
        } else if (['/pause', '/resume', '/cancel'].includes(message)) {
          await requestControl(message);
        } else {
          if (intake && store.intake(intake.id).temporalAdmission) {
            throw new Error('Use the execution controls for the delegated goal or /new for another planning conversation');
          }
          intake = intake ? store.requestIntakeMessage(intake.id, message) : store.createIntake(project.id, message, {projectConfigFile:project.configFile});
          console.log(`Retained conversation ${intake.id}; the orchestrator will answer when capacity is available.`);
        }
      } catch (error) { console.error(String(error)); }
    }
  } finally { terminal.close(); }
}
