import {execFile,spawn} from 'node:child_process';
import {existsSync,readFileSync} from 'node:fs';
import {basename,join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {FactoryStore,type Intake} from './store.ts';
import {factoryRoot} from './dashboard-launch.ts';
import {projectFile} from './dashboard-actions.ts';
import {assertNotFactoryRepository} from './self-target.ts';
import {herdrApp,herdrAppExecutable,herdrCoreExecutable} from './herdr-view.ts';

const exec = promisify(execFile);

/** The Herdr calls the button needs; tests replace them with a fake App and Core. */
export interface Herdr {
  app(command:string,args?:Record<string,unknown>):Promise<any>;
  /** Whether a Core terminal is live. */
  live(terminal:string):Promise<boolean>;
  /** Opens the App window when it is not open. */
  openWindow():Promise<void>;
}
export const realHerdr:Herdr = {
  app:herdrApp,
  async live(terminal) {
    try {return JSON.parse((await exec(herdrCoreExecutable(),['get','--json',terminal],{windowsHide:true,timeout:10_000})).stdout).state==='live';}
    catch {return false;}
  },
  async openWindow() {
    const child = spawn(herdrAppExecutable(),[],{detached:true,stdio:'ignore'});
    await new Promise<void>((resolve,reject)=>{child.once('spawn',()=>{child.unref();resolve();});child.once('error',reject);});
  },
};

/** The project's live interactive Orchestrator terminal, if any: the one its native frontend owns and Core still runs. */
export async function liveOrchestrator(store:FactoryStore,project:string,herdr:Herdr=realHerdr,intakes?:Intake[]):Promise<string|undefined> {
  for (const intake of store.nativeFrontends(project,intakes)) {
    const owner = intake.native?.owner;
    if (owner?.terminal && !owner.retiring && await herdr.live(owner.terminal)) return owner.terminal;
  }
}

/** An interactive Orchestrator holds one model slot while its worker needs another, as the CLI enforces. */
export const capacityProblem = (project:{concurrency?:number}) => (project.concurrency??Infinity)<2
  ? `This project allows ${project.concurrency} model at a time (concurrency in its project file); an interactive Orchestrator needs 2.` : undefined;

/** The project as the CLI will load it: from the project file the CLI last used, when there is one. */
export function fileProject(file:string|undefined):{concurrency?:number}|undefined {
  try {return file ? JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,'')) : undefined;} catch {return;}
}

export type OrchestratorButton = {state:'show';terminal:string}|{state:'open'}|{state:'blocked';reason:string};
/** What the Open Orchestrator button says for a project. */
export function orchestratorButton(running:string|undefined,missing:string[]):OrchestratorButton {
  if (running) return {state:'show',terminal:running};
  if (missing.length) return {state:'blocked',reason:missing[0]!};
  return {state:'open'};
}

/** The prerequisites an interactive start needs, checked in a child process so the dashboard never blocks; cached a minute. */
const checked = new Map<string,{at:number;missing:Promise<string[]>;result?:string[];failed?:number;}>();
/** Render immediately. An explicit launch always waits for the current prerequisite check. */
export function prerequisiteStatus(file:string|undefined):string[]{
  void missingFor(file);
  return checked.get(file??'')?.result??['Checking Orchestrator prerequisites.'];
}
/** With retryFailed (an explicit launch), a failed probe is run again at once. */
export function missingFor(file:string|undefined,retryFailed=false):Promise<string[]> {
  const key = file ?? '';
  const cached = checked.get(key);
  // A failed probe says nothing about the machine: recheck it after a few seconds instead of a minute.
  const fresh=cached?.failed?(retryFailed?-1:cached.failed*5_000):60_000;
  if (cached && (!cached.result||Date.now()-cached.at<fresh)) return cached.missing;
  const script = `const {missingPrerequisites}=await import(${JSON.stringify(new URL('./prerequisites.ts',import.meta.url).href)});
const {readBackendConfiguration,projectBackendLayer}=await import(${JSON.stringify(new URL('./backend-config.ts',import.meta.url).href)});
const file=${JSON.stringify(file??null)};
console.log(JSON.stringify(missingPrerequisites(readBackendConfiguration(process.env.LOCALAPPDATA,file?projectBackendLayer(file):undefined))));`;
  let failed=false;
  const missing = exec(process.execPath,['--no-warnings','--input-type=module','-e',script],{windowsHide:true,timeout:45_000,cwd:factoryRoot})
    .then(({stdout})=>JSON.parse(stdout.trim().split('\n').at(-1)!) as string[])
    .catch(()=>{failed=true;return ['Could not check Orchestrator prerequisites. Run crucible doctor.'];});
  // Keep showing the last result while a stale one is rechecked.
  checked.set(key,{at:Date.now(),missing,...(cached?.result?{result:cached.result}:{})});
  // Repeated failures back off: 5, 10, 20, 40 s, then once a minute.
  const failures=Math.min((cached?.failed??0)*2||1,12);
  void missing.then(result=>checked.set(key,{at:Date.now(),missing,result,...(failed?{failed:failures}:{})}));
  return missing;
}

async function show(herdr:Herdr,terminal:string) {
  const layout = await herdr.app('ls');
  const pane = layout.spaces?.flatMap((space:any)=>space.tabs??[]).flatMap((tab:any)=>tab.terminals??[]).find((item:any)=>item.terminal===terminal);
  if (pane) {await herdr.app('pane.focus',{pane:pane.pane});return;}
  await herdr.app('terminal.keep',{terminal});
  await herdr.app('pane.focus',{terminal}).catch(()=>{});
}
async function ensureWindow(herdr:Herdr) {
  if (await herdr.app('status').catch(()=>undefined)) return;
  await herdr.openWindow();
  for (let attempt=0; attempt<40; attempt++) {
    if (await herdr.app('status').catch(()=>undefined)) return;
    await delay(250);
  }
  throw Error('The Herdr window did not open.');
}

const starting = new Map<string,number>();
/**
 * Shows the project's running Orchestrator in Herdr, or starts it there exactly as `crucible` in its folder would:
 * in a new space named after the project, from this checkout and this state. Never starts a second one.
 */
export async function openProjectOrchestrator(state:string,projectId:string,herdr:Herdr=realHerdr,
  check:(file:string|undefined)=>Promise<string[]>=file=>missingFor(file,true)):Promise<{ok:boolean;message:string;started?:boolean}> {
  const store = new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  try {
    const project = store.projects().find(item=>item.id===projectId);
    if (!project) return {ok:false,message:'Choose a registered project.'};
    try {assertNotFactoryRepository(project.repo,undefined,false,state);} catch (error) {return {ok:false,message:String((error as Error).message)};}
    const name = basename(project.repo) || project.id;
    const running = await liveOrchestrator(store,project.id,herdr);
    if (running) {
      await ensureWindow(herdr);
      await show(herdr,running);
      return {ok:true,message:`The ${name} Orchestrator is shown in Herdr.`};
    }
    if (Date.now()-(starting.get(state+'\n'+projectId)??0)<90_000)
      return {ok:true,message:`The ${name} Orchestrator is starting in Herdr.`};
    const file = projectFile(state,project);
    const capacity = capacityProblem(fileProject(file) ?? project);
    const missing = capacity ? [capacity] : await check(file);
    if (missing.length) return {ok:false,message:missing[0]!};
    starting.set(state+'\n'+projectId,Date.now());
    await ensureWindow(herdr);
    const cli = join(factoryRoot,'src','cli.ts');
    if (!existsSync(cli)) return {ok:false,message:'The Factory checkout has no src/cli.ts.'};
    await herdr.app('space.new',{name,folder:project.repo,
      argv:[process.execPath,'--no-warnings',cli,'chat',...(file?[file]:[]),'--native','--state',state]});
    return {ok:true,started:true,message:`Starting the ${name} Orchestrator in a new Herdr space. Its CLI may ask once to trust the folder.`};
  } catch (error) {
    starting.delete(state+'\n'+projectId);
    return {ok:false,message:error instanceof Error ? error.message.slice(0,300) : 'Herdr could not open the Orchestrator.'};
  } finally {store.close();}
}
