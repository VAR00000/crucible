import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {appendFileSync,closeSync,existsSync,lstatSync,mkdirSync,openSync,readdirSync,readFileSync,realpathSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {checkCredentialPath,dashboardCredentials,dashboardPreview,dashboardRecordFile,legacyDashboardCredentials,ownerOrigin} from './platform/dashboard-auth.ts';

/** The address people open: the per-install owner origin, where the owner session lives. The listener itself stays on 127.0.0.1 for probes. */
export const dashboardAddress=(state:string,port:number)=>ownerOrigin(state,port)+'/';
import {dashboardNodeOptions} from './dashboard/dashboard-runtime.ts';
import {herdrCoreExecutable} from './agents/herdr-view.ts';
import {linuxListeners,linuxLoopbackPorts} from './platform/linux-listeners.ts';
import type {TemporalSettings} from './platform/installation-profile.ts';
import {processIdentity} from './platform/process-identity.ts';
import {stopOwnedProcess,withWindowsJobExecutable} from './platform/windows-job.ts';
import {FactoryStore} from './store.ts';
import {activationInProgress,lockInstallationStartup,ownsWorker} from './worker-ownership.ts';
import {lockDashboardLaunch} from './dashboard/dashboard-launch-lock.ts';

export const factoryRoot = fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../':'../../',import.meta.url));
const entry = fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'./dashboard.ts':'./dashboard.js',import.meta.url));
export const DEFAULT_PORT = 8240;
const PORTS = 20;

/** The code identity of a checkout: path, size and modification time of every runtime source file. */
export function codeIdentity(root=factoryRoot):string {
  const hash = createHash('sha256');
  const visit = (directory:string) => {
    let entries;
    try {entries = readdirSync(directory,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name));} catch {return;}
    for (const item of entries) {
      const path = join(directory,item.name);
      if (item.isDirectory()) {if (!['node_modules','test','.factory'].includes(item.name)) visit(path);}
      else if (/\.(ts|mjs|js|css|html|svg)$/.test(item.name)) {
        try {const {size,mtimeMs} = statSync(path);hash.update(relative(root,path)+':'+size+':'+Math.trunc(mtimeMs)+'\n');} catch {/* Raced with an edit. */}
      }
    }
  };
  for (const directory of ['src','tools/dashboard']) visit(join(root,directory));
  return hash.digest('hex').slice(0,16);
}

const key = (path:string) => {
  let full = resolve(path);
  try {full = realpathSync.native(full);} catch {/* A missing state compares by its resolved path. */}
  return process.platform==='win32' ? full.toLowerCase() : full;
};
interface ServerRecord {port:number;pid:number;processIdentity:string;identity:string;root:string;instance:string;state?:string}
export interface Listener {port:number;pid:number;address:string}
/** Listening sockets from `netstat -ano` text. A TCP listener has no remote address; this also works with localized state labels. */
export function netstatListeners(output:string):Listener[] {
  return output.split(/\r?\n/).flatMap(line=>{
    const fields=/^\s*TCP\s+(\S+):(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)\s*$/.exec(line);
    return fields?[{address:fields[1]!,port:Number(fields[2]),pid:Number(fields[3])}]:[];
  });
}

/** Sockets from the Windows helper's `tcp-listeners` lines ("address port pid"). */
export function helperListeners(output:string):Listener[] {
  return output.split(/\r?\n/).flatMap(line=>{
    const fields=/^(\S+) (\d+) (\d+)$/.exec(line.trim());
    return fields?[{address:fields[1]!,port:Number(fields[2]),pid:Number(fields[3])}]:[];
  });
}

/** Both readings together, each socket once: either source alone can miss a socket the other reports. */
export function mergeListeners(...sources:(Listener[]|undefined)[]):Listener[] {
  const seen=new Map<string,Listener>();
  for(const item of sources.flatMap(source=>source??[]))seen.set(item.address+' '+item.port+' '+item.pid,item);
  return [...seen.values()];
}

/**
 * Some Windows builds (26220, #863) report listener states that netstat cannot name, and netstat then omits those
 * sockets, including the dashboard's. The helper reads the kernel's TCP table directly and keeps every socket with no
 * remote end; netstat stays as a second reading for an installed helper that predates that command.
 */
export function dashboardListeners():Listener[] {
  if(process.platform==='linux')return linuxListeners();
  const executable=join(process.env.SystemRoot??'C:/Windows','System32','netstat.exe');
  if(!isAbsolute(executable))throw Error('The Windows netstat executable path must be absolute.');
  let table:Listener[]|undefined;
  try{
    table=helperListeners(withWindowsJobExecutable(path=>execFileSync(path,['tcp-listeners'],
      {encoding:'utf8',windowsHide:true,timeout:10_000,stdio:['ignore','pipe','pipe']})));
  }catch{/* An installed helper built before this command; netstat alone decides. */}
  let netstat:Listener[]|undefined;
  try{netstat=netstatListeners(execFileSync(executable,['-ano'],{encoding:'utf8',windowsHide:true,timeout:5000}));}
  catch(error){if(!table)throw error;}
  return mergeListeners(table,netstat);
}

export function readDashboardRecord(directory:string):ServerRecord|undefined {
  try {
    const file=dashboardRecordFile(directory);
    if(!lstatSync(file,{throwIfNoEntry:false})?.isFile())return;
    const item=JSON.parse(readFileSync(file,'utf8')) as ServerRecord;
    return Number.isInteger(item.port)&&item.port>0&&item.port<=65535
      &&Number.isSafeInteger(item.pid)&&item.pid>0&&typeof item.processIdentity==='string'&&/^\d+$/.test(item.processIdentity)&&typeof item.root==='string'
      &&typeof item.identity==='string'&&typeof item.instance==='string'
      &&(item.state===undefined||typeof item.state==='string'&&isAbsolute(item.state))?item:undefined;
  } catch {return;}
}

function readStateDashboardRecord(directory:string,state:string):ServerRecord|undefined {
  const record=readDashboardRecord(directory);
  if(record?.state&&key(record.state)!==key(state))return;
  return record;
}

/** Old listener records can be attributed only when their directory matches a known state. */
export function inspectDashboardRuntimes(base:string,knownStates:string[]):string[] {
  const findings:string[]=[];
  if(!lstatSync(base,{throwIfNoEntry:false})?.isDirectory())return findings;
  const known=new Map<string,string[]>();
  for(const state of knownStates)for(const path of [dashboardCredentials(state,base),legacyDashboardCredentials(state,base)]){
    const name=path.toLowerCase();
    known.set(name,[...(known.get(name)??[]),state]);
  }
  for(const entry of readdirSync(base,{withFileTypes:true})){
    if(!entry.isDirectory()||!/^(?:crucible|herdr-factory)-dashboard-[a-f0-9]{24}$/i.test(entry.name))continue;
    const directory=join(base,entry.name);
    if(!lstatSync(directory,{throwIfNoEntry:false})?.isDirectory())continue;
    const record=readDashboardRecord(directory);
    const aliases=known.get(directory.toLowerCase())??[];
    const state=record?.state??aliases[0];
    if(!record||!state||[state,...aliases].some(path=>lstatSync(path,{throwIfNoEntry:false})))continue;
    findings.push(`${directory} (missing state ${state}, recorded port ${record.port}, PID ${record.pid}). `+
      'Delete it by hand once nothing listens for that state.');
  }
  return findings;
}

export async function checkDashboard(state:string,{signal,ensure=ensureDashboard,activating=activationInProgress}:
  {signal?:AbortSignal;ensure?:typeof ensureDashboard;activating?:()=>boolean}={}) {
  if(dashboardPreview())return;
  const directory = dashboardCredentials(state);
  const record = readStateDashboardRecord(directory,state);
  if (!record || signal?.aborted) return;
  const timeout = AbortSignal.timeout(5000);
  try {
    const response = await fetch(`http://127.0.0.1:${record.port}/api/health`,{
      signal:signal?AbortSignal.any([signal,timeout]):timeout,redirect:'error'});
    if (response.ok) {
      const health = await response.json() as Partial<ServerRecord>&{state?:string};
      if (health.state && key(health.state)===key(state) && health.pid===record.pid
        && health.identity===record.identity && health.instance===record.instance && typeof health.root==='string' &&
        key(health.root)===key(record.root) && ownsListener(directory,record,dashboardListeners())) return;
    } else await response.body?.cancel();
  } catch {/* An absent, hung or invalid listener is treated as unhealthy. */}
  if (!signal?.aborted&&!activating()) return ensure(state,{restart:record});
}

/** The owned Temporal worker checks its state's recorded dashboard without a separate process. */
export async function watchDashboard(state:string,signal:AbortSignal) {
  if (process.env.HERDR_FACTORY_DASHBOARD==='off' || process.env.NODE_TEST_CONTEXT) return;
  while (!signal.aborted) {
    try {await delay(60_000,undefined,{signal,ref:false});}
    catch (error) {if (signal.aborted) return;throw error;}
    try {await checkDashboard(state,{signal});}
    catch (error) {console.warn('Crucible dashboard supervision failed',error);}
  }
}

function ownsListener(directory:string,record:ServerRecord,sockets:Listener[],root=factoryRoot):boolean {
  if(key(record.root)!==key(root)
    ||!sockets.some(item=>item.address==='127.0.0.1'&&item.port===record.port&&item.pid===record.pid))return false;
  checkCredentialPath(dashboardRecordFile(directory));
  return processIdentity(record.pid)===record.processIdentity;
}

/** What the dashboard's process wrote while it ended without its own log line, such as out of memory. One previous log is kept. */
export const dashboardErrorLog=(state:string)=>join(state,'dashboard','crash.log');
function openErrorLog(state:string):number|'ignore' {
  try{
    const file=dashboardErrorLog(state);
    mkdirSync(dirname(file),{recursive:true});
    keepOnePrevious(file);
    return openSync(file,'a');
  }catch{return 'ignore';/* Logging must not stop the dashboard from starting. */}
}

function launch(state:string,port:number,instance:string) {
  const args = [...dashboardNodeOptions,'--no-warnings',entry,'--state',state,'--port',String(port),'--launch-id',instance];
  // A detached child still inherits the Herdr terminal's Windows Job Object; Herdr Core gives it its own lifetime.
  // On Linux a detached child starts its own session, which already outlives the terminal.
  const core = process.platform==='win32' && process.env.HC_TERMINAL_ID ? herdrCoreExecutable() : undefined;
  const command = core ?? process.execPath;
  const argv = core ? ['run','--bg','--no-parent','--no-notify','--rm','--cwd',factoryRoot,'--label','factory-dashboard='+port,'--',process.execPath,...args] : args;
  const errors=openErrorLog(state);
  const child = spawn(command,argv,{cwd:factoryRoot,detached:true,stdio:['ignore','ignore',errors],windowsHide:true});
  if(errors!=='ignore')closeSync(errors);
  child.once('error',()=>{});
  child.unref();
  return {child,viaCore:!!core};
}

export interface DashboardPreviewReady {port:number;instance:string;link:string}

/** A preview binds a fresh port and reports readiness over its own child process channel. */
export async function startDashboardPreview(state:string,origin?:string) {
  if(!existsSync(join(state,'factory.sqlite')))throw Error('No Crucible state found at '+state);
  const args=[...dashboardNodeOptions,'--no-warnings',entry,'--state',state,'--port','0',...(origin?['--origin',origin]:[])];
  const child=spawn(process.execPath,args,{cwd:factoryRoot,env:{...process.env,HF_DASHBOARD_PREVIEW:'1'},
    detached:true,stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
  const exited=new AbortController();
  child.once('exit',()=>exited.abort());
  try{
    const signal=AbortSignal.any([exited.signal,AbortSignal.timeout(8000)]);
    const [ready]=await once(child,'message',{signal}) as [DashboardPreviewReady];
    return {...ready,url:`http://127.0.0.1:${ready.port}/`,started:true};
  }catch(error){
    child.kill();
    throw Error('The dashboard preview could not start.',{cause:error});
  }finally{
    if(child.connected)child.disconnect();
    child.unref();
  }
}

function configuredDashboardPort(state:string,env:NodeJS.ProcessEnv) {
  const port=Number(env.CRUCIBLE_DASHBOARD_PORT);
  const configuredState=env.CRUCIBLE_DASHBOARD_STATE;
  if(Number.isInteger(port)&&port>=1024&&port<=65535&&(!configuredState||key(configuredState)===key(state)))return port;
}

type DashboardEnsureResult = {status:'running'|'started';state:string;url:string} |
  {status:'waiting';state:string;reason:'temporal-unavailable'|'activation'|'disabled';message:string};

/** Waits between Temporal probes in one autostart run, capped at 30 s. */
export const temporalRetryDelaysMs=[2_000,4_000,8_000,15_000,30_000,30_000] as const;
/** One autostart run stops retrying before the scheduled task's two-minute time limit; probes take up to 8 s each. */
export const temporalRetryBudgetMs=90_000;
export interface TemporalRetry {
  delays:readonly number[];sleep:(ms:number)=>Promise<unknown>;log:(line:string)=>void;budgetMs?:number;now?:()=>number;
}

/** Keeps one previous log, so that a long outage cannot grow it without bound. */
function keepOnePrevious(file:string):void {
  if((statSync(file,{throwIfNoEntry:false})?.size??0)>1_000_000)renameSync(file,file+'.1');
}

/** The autostart task's retry: backs off up to 30 s and logs each retry to <state>/dashboard/autostart.log. */
export function autostartTemporalRetry(state:string):TemporalRetry{
  return {delays:temporalRetryDelaysMs,budgetMs:temporalRetryBudgetMs,sleep:ms=>delay(ms),log:line=>{
    try{
      const file=join(state,'dashboard','autostart.log');
      mkdirSync(dirname(file),{recursive:true});
      keepOnePrevious(file);
      appendFileSync(file,new Date().toISOString()+' '+line+'\n');
    }catch{/* Logging must not stop the dashboard from starting. */}
  }};
}

/** The parts of the installer's system that this check reads. */
export interface DashboardHost {
  env:NodeJS.ProcessEnv;
  health(port:number):Promise<{root:string;state:string;pid:number;instance:string}|undefined>;
  temporal(settings:TemporalSettings):Promise<{reachable:boolean;namespace:boolean}>;
}

/** A scheduled check reuses any dashboard already serving the selected state. */
export async function ensureServingDashboard(state:string, temporal:TemporalSettings,
  system:DashboardHost,{start=ensureDashboard,root=factoryRoot,retry}:
  {start?:typeof ensureDashboard;root?:string;retry?:TemporalRetry}={}):Promise<DashboardEnsureResult> {
  if(dashboardPreview(system.env)){
    const {url}=await startDashboardPreview(state);
    return {status:'started',state,url};
  }
  const port=configuredDashboardPort(state,system.env);
  const credentials=dashboardCredentials(state,system.env.LOCALAPPDATA);
  const serving=async()=>{
    const record=readStateDashboardRecord(credentials,state);
    if (!record) return;
    const health=await system.health(record.port);
    if (health && key(health.state)===key(state) && key(health.root)===key(record.root) &&
      health.pid===record.pid && health.instance===record.instance && ownsListener(credentials,record,dashboardListeners(),root))
      return {status:'running' as const,state,url:dashboardAddress(state,record.port)};
  };
  const healthy=await serving();
  if(healthy)return healthy;
  if(system.env.HERDR_FACTORY_DASHBOARD==='off')
    return {status:'waiting',state,reason:'disabled',message:'Dashboard startup is disabled by HERDR_FACTORY_DASHBOARD.'};
  if(!existsSync(join(state,'factory.sqlite')))throw Error('No Crucible state found at '+state);
  const waiting={status:'waiting',state,reason:'activation',message:'Dashboard startup is waiting for Crucible startup or activation.'} as const;
  if(activationInProgress(root))return waiting;
  // After a reboot Temporal can come up minutes after this task: retry with a bounded backoff instead of exiting at once.
  // When the retries run out, the task's next 5-minute run starts over, so autostart keeps trying until Temporal is up.
  const target=`Temporal at ${temporal.address} in namespace ${temporal.namespace}`;
  let attempt=0;
  const retries=()=>attempt+' '+(attempt===1?'retry':'retries');
  const clock=retry?.now??Date.now,begun=clock();
  while(!(await system.temporal(temporal)).namespace){
    const wait=retry?.delays[attempt];
    if(wait===undefined||retry?.budgetMs!==undefined&&clock()-begun+wait>retry.budgetMs){
      if(attempt)retry!.log(`${target} is still unavailable after ${retries()}; the next scheduled run tries again.`);
      return {status:'waiting',state,reason:'temporal-unavailable',message:`Waiting for ${target}.`};
    }
    attempt++;
    retry!.log(`${target} is unavailable; retry ${attempt} in ${wait/1000} s.`);
    await retry!.sleep(wait);
    if(activationInProgress(root))return waiting;
  }
  if(attempt)retry!.log(`${target} is reachable after ${retries()}; starting the dashboard.`);
  const gate=await lockInstallationStartup(root,false);
  if(!gate)return waiting;
  try {
    if(activationInProgress(root))return waiting;
    const current=await serving();
    if(current)return current;
    try {
      const result=await start(state,{force:true,startOnly:true,expectedPort:port});
      if(result)return {status:result.started?'started':'running',state,url:result.url};
    } catch (error) {
      const other=await serving();
      if(other)return other;
      throw error;
    }
    throw Error('The dashboard could not start. Check its selected port with crucible doctor.');
  } finally { gate.close(); }
}

/**
 * Makes sure this state's dashboard runs current code: one dashboard per state, on its recorded port or the first free
 * port from 8240. An earlier dashboard is replaced only after checking its process identity and listening socket.
 */
export async function ensureDashboard(state:string,{force=false,expectedPort,restart,startOnly=false}:{
  force?:boolean;expectedPort?:number;restart?:ServerRecord;startOnly?:boolean
}={}):Promise<{url:string;port:number;instance:string;started:boolean}|undefined> {
  const unavailable=(reason:string)=>{
    if(startOnly)throw Error(reason);
    return undefined;
  };
  try {
    if(dashboardPreview())return force?startDashboardPreview(state):unavailable('Dashboard startup is disabled in preview mode.');
    if (!force && (process.env.HERDR_FACTORY_DASHBOARD==='off' || process.env.NODE_TEST_CONTEXT))
      return unavailable('Dashboard startup is disabled.');
    if (!force && activationInProgress()) return unavailable('Dashboard startup is waiting for Crucible activation.');
    if (!existsSync(join(state,'factory.sqlite'))) return unavailable('The Crucible state database is missing.');
    expectedPort ??= configuredDashboardPort(state,process.env);
    // A state in the temporary directory belongs to a test or a throwaway run; it only gets a dashboard on request.
    if (!force && !startOnly && key(state).startsWith(key(tmpdir())+sep)) return;
    const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
    try {
      const owner=store.runnerOwner();
      if(owner?.temporal && owner.installation && !ownsWorker(state,owner)) throw Error('This Crucible state is owned by another checkout');
    } catch(error) {
      // A newly created SQLite file may predate the first worker claim and schema initialization.
      if(!(error instanceof Error) || error.message!=='no such table: runner_lock') throw error;
    } finally {store.close();}
    // The launch is one step per state: two launches that both found no record would pick the same port, and one would
    // fail on EADDRINUSE. The second waits here and then finds the first one's dashboard.
    const gate=await lockDashboardLaunch(state);
    try{return await launchDashboard(state,{force,expectedPort,restart,startOnly});}
    finally{gate?.close();}
  } catch(error) {if(force||restart||startOnly)throw error;}
  return;
}

/** Another Linux user's listener shows no PID, so `dashboardListeners` leaves it out; its port is taken all the same. */
const heldPorts=():ReadonlySet<number>=>process.platform==='linux'?linuxLoopbackPorts():new Set();

/** The port for a new dashboard: the expected one, else the preferred one or the first from 8240, as long as nobody listens there. */
export function dashboardPort({expected,preferred,reserved,sockets,held=heldPorts()}:{
  expected?:number;preferred:number;reserved?:number;sockets:Pick<Listener,'address'|'port'>[];held?:ReadonlySet<number>
}):number|undefined {
  const free=(port:number)=>!held.has(port)&&!sockets.some(item=>item.port===port&&
    (expected!==undefined||item.address==='127.0.0.1'||item.address==='0.0.0.0'));
  if(expected!==undefined)return free(expected)?expected:undefined;
  return [preferred,...Array.from({length:PORTS},(_,index)=>DEFAULT_PORT+index)].find(port=>port!==reserved&&free(port));
}

async function launchDashboard(state:string,{force,expectedPort,restart,startOnly}:{
  force:boolean;expectedPort?:number;restart?:ServerRecord;startOnly:boolean
}):Promise<{url:string;port:number;instance:string;started:boolean}|undefined> {
  const unavailable=(reason:string)=>{
    if(startOnly)throw Error(reason);
    return undefined;
  };
  {
    const directory=dashboardCredentials(state),identity=codeIdentity();
    checkCredentialPath(directory,true);
    const current=readStateDashboardRecord(directory,state);
    if (restart) {
      // A CLI invocation may already have replaced the dashboard while the health probe was in flight.
      if (!current || current.instance!==restart.instance) return;
      expectedPort = restart.port;
    }
    let sockets=dashboardListeners();
    const result=(port:number,instance:string,started:boolean)=>({url:dashboardAddress(state,port),port,instance,started});
    const expectedOwner=(pid:number,items:Listener[])=>expectedPort===undefined||items.every(item=>item.port!==expectedPort||item.pid===pid);
    if(current&&ownsListener(directory,current,sockets)){
      if(!restart&&current.identity===identity&&(expectedPort===undefined||expectedPort===current.port)&&expectedOwner(current.pid,sockets))
        return result(current.port,current.instance,false);
      if (startOnly) throw Error('A dashboard already owns this state. Use its existing dashboard or update the installation.');
      stopOwnedProcess(current.pid,current.processIdentity);
      sockets=dashboardListeners();
    }
    const preferred=current?.port??DEFAULT_PORT;
    const defaultState=process.env.CRUCIBLE_DASHBOARD_STATE;
    const reserved=defaultState&&key(defaultState)!==key(state)?configuredDashboardPort(defaultState,process.env):undefined;
    const port=dashboardPort({expected:expectedPort,preferred,reserved,sockets});
    if(port===undefined){
      if(restart)throw Error('The recorded dashboard port '+restart.port+' is still occupied.');
      return unavailable(expectedPort===undefined?'All candidate dashboard ports are occupied.':
        `Dashboard port ${expectedPort} is already occupied.`);
    }
    const instance=randomUUID(),{child,viaCore}=launch(state,port,instance);
    // An automatic launch does not wait for the dashboard to verify; it holds the launch gate until the dashboard
    // records itself, or briefly, so a launch that follows finds it instead of choosing the same port.
    if(!force&&!restart&&!startOnly){
      for(const until=Date.now()+10_000;Date.now()<until&&readStateDashboardRecord(directory,state)?.instance!==instance&&(child.exitCode===null||viaCore);)await delay(100);
      return result(port,instance,true);
    }
    // A fresh checkout on a machine with on-access scanning can take well over 8 s to load (#863).
    const deadline=Date.now()+30_000;
    let started:ServerRecord|undefined;
    while(Date.now()<deadline){
      const record=readStateDashboardRecord(directory,state);
      if(record?.port===port&&record.instance===instance&&record.identity===identity
        &&(viaCore||record.pid===child.pid)){
        started=record;
        const sockets=dashboardListeners();
        if(expectedOwner(record.pid,sockets)&&ownsListener(directory,record,sockets))return result(port,instance,true);
      }
      if(child.exitCode!==null&&(!viaCore||child.exitCode!==0))break;
      await delay(250);
    }
    // Stop the dashboard this call started, so a retry finds its port free instead of failing with EADDRINUSE.
    // A Herdr Core launch has no child to kill: a record written just after the deadline still names this instance.
    let cleanup='';
    try{
      const late=readStateDashboardRecord(directory,state);
      started??=late?.instance===instance&&late.port===port&&late.identity===identity?late:undefined;
      if(started)stopOwnedProcess(started.pid,started.processIdentity);
      else if(!viaCore&&child.exitCode===null)child.kill();
    }catch(error){cleanup=` Stopping the new dashboard also failed: ${(error as Error).message}`;}
    throw Error('The dashboard could not verify ownership of its listener. '+
      `Run crucible doctor to see what holds port ${port}, then run crucible dashboard --ensure.`+cleanup);
  }
}

/** Called by the dashboard once it listens, so the state keeps its port. */
export function recordDashboard(directory:string,port:number,identity:string,instance:string,state:string) {
  const owner=processIdentity(process.pid);
  if(!owner)throw Error('The dashboard could not verify its process identity.');
  const lastRestartAt = readStateDashboardRecord(directory,state) ? new Date().toISOString() : null;
  const file=dashboardRecordFile(directory),temp=file+'.'+instance+'.tmp';
  writeFileSync(temp,JSON.stringify({port,pid:process.pid,processIdentity:owner,identity,root:factoryRoot,instance,state:realpathSync.native(state)}),
    {flag:'wx',mode:0o600});
  try{renameSync(temp,file);}finally{if(existsSync(temp))unlinkSync(temp);}
  return lastRestartAt;
}

/** Print where the dashboard is when an automatic launch started it. */
export async function announceDashboard(state:string):Promise<void> {
  const result = await ensureDashboard(state);
  // Only the explicit crucible dashboard command shows the owner link; automatic starts (and the logs they write to) get the address.
  if (result?.started) console.error(`Crucible dashboard: ${result.url} (to act on it, open the link crucible dashboard prints)`);
}

/** The instance id of the dashboard serving this state, or undefined when no record names one. */
export function servingDashboardInstance(state:string,env:NodeJS.ProcessEnv=process.env):string|undefined {
  try{return readStateDashboardRecord(dashboardCredentials(state,env.LOCALAPPDATA),state)?.instance;}catch{return undefined;}
}
