import {execFile} from 'node:child_process';
import {isAbsolute,join} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {promisify} from 'node:util';
import type {FactoryStore} from './store.ts';
import {defaultHerdrCorePath} from './herdr-core-path.ts';

const execute=promisify(execFile);
function herdrExecutable(file:string) {
  if(!isAbsolute(file))throw Error('The Herdr executable path must be absolute.');
  return file;
}
export const herdrAppExecutable=()=>herdrExecutable(process.env.HERDR_APP_PATH??join(process.env.LOCALAPPDATA??'','Programs/herdr-app/herdr-app.exe'));
export const herdrCoreExecutable=()=>herdrExecutable(process.env.HERDR_CORE_PATH??defaultHerdrCorePath());
class HerdrAppRejection extends Error {}

export async function herdrApp(command:string,args?:Record<string,unknown>):Promise<any>{
  let result;
  try{
    result=JSON.parse((await execute(herdrAppExecutable(),args?['do',command,JSON.stringify(args)]:[command],{windowsHide:true,timeout:15000,maxBuffer:4*1024*1024})).stdout);
  }catch(error){
    const failure=error as {code?:number;killed?:boolean;stdout?:string};
    if(failure.code!==1||failure.killed||!failure.stdout)throw error;
    try{result=JSON.parse(failure.stdout);}catch{throw error;}
    if(typeof result?.error!=='string')throw error;
  }
  if(result?.error){
    const message=String(result.error);
    if(message==='the window did not answer'||message==='This terminal already has a pane change in progress.')throw Error(message);
    throw new HerdrAppRejection(message);
  }
  return result;
}

// Retain the call shape for already-running foreground extensions.
export async function openWorkerView(store:FactoryStore,_state:string,id:string,_space?:string,_automatic=false,_nodeExecutable=process.execPath):Promise<string|undefined>{
  const job=store.get(id),invocation=job.invocation,terminal=invocation?.handle?.address;
  if(!terminal||!['developer','verifier'].includes(invocation!.kind)||terminal.startsWith('retained:'))return;
  const frontends=store.nativeFrontends(job.project),frontend=frontends.find(item=>item.id===job.goal?.intake)??frontends[0];
  return openInvocationView(invocation!.spec.id,terminal,frontend?.native?.owner?.terminal);
}

type WorkerHandle={address:string};
interface WorkerAdapter {find(view:{id:string}):Promise<WorkerHandle|undefined>;observe(handle:WorkerHandle):Promise<{state:string}>}
export const finishedWorkerMessage=(intake:string)=>
  `That worker has already finished; its result is on the dashboard and in \`crucible status --intake ${intake}\`.`;
/**
 * Shows each running worker's terminal. A worker that finishes before or while its pane is placed is reported in
 * `finished` instead of failing the request.
 */
export async function attachWorkerViews(views:{id:string}[],adapter:WorkerAdapter,parent:string|undefined,
  eligible:()=>boolean=()=>true,open=openInvocationView){
  const terminals:{invocation:string;terminal:string}[]=[],finished:string[]=[];
  const running=async(handle:WorkerHandle)=>(await adapter.observe(handle).catch(()=>({state:'unknown'}))).state==='running';
  for(const view of views){
    const handle=await adapter.find(view);
    if(!handle||!await running(handle)){finished.push(view.id);continue;}
    if(!eligible())throw Error('Native parent changed');
    try{
      const terminal=await open(view.id,handle.address,parent,undefined,eligible);
      if(terminal)terminals.push({invocation:view.id,terminal});
      else if(!await running(handle))finished.push(view.id);
    }catch(error){
      if(await running(handle))throw error;
      finished.push(view.id);
    }
  }
  return {terminals,finished};
}

/** `crucible open <intake>`: the goal's running Developer and Verifier terminals, beside the focused pane. */
export async function openGoalWorkers(store:FactoryStore,intake:string){
  const {inspectTemporalWorkerViews}=await import('./temporal-assignment-status.ts');
  const {HerdrAdapter}=await import('./herdr.ts');
  const views=await inspectTemporalWorkerViews(store,intake,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233');
  const result=await attachWorkerViews(views,new HerdrAdapter() as unknown as WorkerAdapter,store.intake(intake).native?.owner?.terminal);
  return {...result,...(!result.terminals.length?{message:result.finished.length?finishedWorkerMessage(intake):'No Developer or Verifier is running for this goal now.'}:{})};
}

let openingView:Promise<unknown>=Promise.resolve();

export async function releaseInvocationView(invocationId:string,terminal:string,parent:string):Promise<void>{
  if(terminal.startsWith('retained:'))return;
  const detail=JSON.parse((await execute(herdrCoreExecutable(),['get','--json',terminal],{windowsHide:true,timeout:15000})).stdout);
  if(detail.state!=='finished'||detail.labels?.['factory-invocation']!==invocationId)return;
  const before=await herdrApp('status'),layout=await herdrApp('ls');
  const panes=layout.spaces?.flatMap((space:any)=>space.tabs?.flatMap((tab:any)=>tab.terminals??[])??[])??[];
  const worker=panes.find((pane:any)=>pane.terminal===terminal),orchestrator=panes.find((pane:any)=>pane.terminal===parent);
  if(!worker)return;
  await herdrApp('terminal.park',{terminal});
  if(before.focused_pane===worker.pane&&orchestrator)await herdrApp('pane.focus',{pane:orchestrator.pane});
}

/** Shows a worker's terminal as a pane beside its Orchestrator, only when the human asks (Orchestrator tool or CLI). */
export function openInvocationView(invocationId:string,terminal:string,parent?:string,signal?:AbortSignal,eligible=()=>true):Promise<string|undefined>{
  let rejectQueued!:(reason:unknown)=>void;
  const cancelled=new Promise<never>((_resolve,reject)=>{rejectQueued=reject;});
  const abort=()=>rejectQueued(signal!.reason);
  signal?.addEventListener('abort',abort,{once:true});
  if(signal?.aborted)abort();
  const opening=openingView.then(()=>{
    signal?.removeEventListener('abort',abort);
    return attachInvocationView(invocationId,terminal,parent,signal,eligible);
  });
  openingView=opening.catch(()=>{});
  return signal?Promise.race([opening,cancelled]):opening;
}

async function attachInvocationView(invocationId:string,terminal:string,parent:string|undefined,signal:AbortSignal|undefined,eligible:()=>boolean):Promise<string|undefined>{
  const canPlace=()=>{
    signal?.throwIfAborted();
    return eligible();
  };
  if(!canPlace()||terminal.startsWith('retained:'))return;
  const detail=JSON.parse((await execute(herdrCoreExecutable(),['get','--json',terminal],{windowsHide:true,timeout:15000})).stdout);
  if(!canPlace()||detail.state!=='live'||detail.labels?.['factory-invocation']!==invocationId)return;
  const before=await herdrApp('status');
  if(!canPlace())return;
  const tabs=(layout:any)=>layout.spaces?.flatMap((space:any)=>space.tabs??[])??[];
  const tabFor=(layoutTabs:any[],address:string|undefined)=>
    layoutTabs.find(tab=>tab.terminals?.some((pane:any)=>pane.terminal===address));
  const allTabs=tabs(await herdrApp('ls')),parentTab=tabFor(allTabs,parent);
  if(!canPlace())return;
  const existing=tabFor(allTabs,terminal);
  if(existing){
    if(parent&&existing!==parentTab)throw Error('Worker pane is outside its recorded parent tab');
    return terminal;
  }
  const anchor=parent?parentTab?.terminals.find((pane:any)=>pane.terminal===parent)?.pane:before.focused_pane;
  if(!anchor)throw Error('Open the Orchestrator pane before opening its workers');
  let keep:'pending'|'confirmed'|undefined,placed=false,attachedPane:string|undefined;
  try{
    if(before.focused_pane!==anchor)await herdrApp('pane.focus',{pane:anchor});
    if(!canPlace())return;
    keep='pending';
    try{await herdrApp('terminal.keep',{terminal,place:'right'});}
    catch(error){
      if(error instanceof HerdrAppRejection)keep=undefined;
      throw error;
    }
    keep='confirmed';
    const end=Date.now()+3000;
    while(Date.now()<end){
      if(!canPlace())return;
      const shownTabs=tabs(await herdrApp('ls'));
      const tab=tabFor(shownTabs,terminal);
      attachedPane=tab?.terminals.find((pane:any)=>pane.terminal===terminal)?.pane;
      if(tab){
        // Both terminal locations must come from the same layout observation.
        if(!parent||tab===tabFor(shownTabs,parent))break;
        throw Error('Herdr focus changed while attaching the worker; retry beside its parent');
      }
      await setTimeout(100,undefined,{signal});
    }
    if(!attachedPane)throw Error('Herdr has not yet shown the running worker');
    if(!canPlace())return;
    placed=true;
    return terminal;
  }finally{
    const focused=await herdrApp('status').then(status=>status.focused_pane).catch(()=>undefined);
    if(before.focused_pane&&focused!==before.focused_pane&&(focused===anchor||focused===attachedPane))
      await herdrApp('pane.focus',{pane:before.focused_pane}).catch(()=>{});
    // Undo a pane this request placed but could not confirm.
    if(!placed&&keep==='confirmed')await herdrApp('terminal.park',{terminal}).catch(()=>{});
    if(!placed)signal?.throwIfAborted();
  }
}
