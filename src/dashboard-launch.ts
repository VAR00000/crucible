import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {existsSync,readdirSync,readFileSync,realpathSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs';
import {join,relative,resolve,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {checkCredentialPath,dashboardCredentials,dashboardRecordFile} from './dashboard-auth.ts';
import {processIdentity} from './process-identity.ts';
import {stopOwnedProcess} from './windows-job.ts';
import {FactoryStore} from './store.ts';
import {activationInProgress,ownsWorker} from './worker-ownership.ts';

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
  for (const directory of ['src','tools/dashboard','experiments/temporal']) visit(join(root,directory));
  return hash.digest('hex').slice(0,16);
}

const key = (path:string) => {
  let full = resolve(path);
  try {full = realpathSync.native(full);} catch {/* A missing state compares by its resolved path. */}
  return process.platform==='win32' ? full.toLowerCase() : full;
};
interface ServerRecord {port:number;pid:number;processIdentity:string;identity:string;root:string;instance:string}
interface Listener {port:number;pid:number;address:string}
export function dashboardListeners():Listener[] {
  const output=execFileSync(join(process.env.SystemRoot??'C:/Windows','System32','netstat.exe'),['-ano'],
    {encoding:'utf8',windowsHide:true,timeout:5000});
  return output.split(/\r?\n/).flatMap(line=>{
    // A TCP listener has no remote address; this also works with localized state labels.
    const fields=/^\s*TCP\s+(\S+):(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)\s*$/.exec(line);
    return fields?[{address:fields[1]!,port:Number(fields[2]),pid:Number(fields[3])}]:[];
  });
}

export function readDashboardRecord(directory:string):ServerRecord|undefined {
  try {
    const item=JSON.parse(readFileSync(dashboardRecordFile(directory),'utf8')) as ServerRecord;
    return Number.isInteger(item.port)&&item.port>0&&item.port<=65535
      &&Number.isSafeInteger(item.pid)&&item.pid>0&&/^\d+$/.test(item.processIdentity)&&typeof item.root==='string'
      &&typeof item.identity==='string'&&typeof item.instance==='string'?item:undefined;
  } catch {return;}
}

export async function checkDashboard(state:string,{signal,ensure=ensureDashboard,activating=activationInProgress}:
  {signal?:AbortSignal;ensure?:typeof ensureDashboard;activating?:()=>boolean}={}) {
  const record = readDashboardRecord(dashboardCredentials(state));
  if (!record || signal?.aborted) return;
  const timeout = AbortSignal.timeout(5000);
  try {
    const response = await fetch(`http://127.0.0.1:${record.port}/api/health`,{
      signal:signal?AbortSignal.any([signal,timeout]):timeout,redirect:'error'});
    if (response.ok) {
      const health = await response.json() as Partial<ServerRecord>&{state?:string};
      if (health.state && key(health.state)===key(state) && health.pid===record.pid
        && health.identity===record.identity && health.instance===record.instance && typeof health.root==='string' && key(health.root)===key(record.root)) return;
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
    catch (error) {console.warn('Factory dashboard supervision failed',error);}
  }
}

function ownsListener(directory:string,record:ServerRecord,sockets:Listener[]):boolean {
  if(key(record.root)!==key(factoryRoot)
    ||!sockets.some(item=>item.address==='127.0.0.1'&&item.port===record.port&&item.pid===record.pid))return false;
  checkCredentialPath(dashboardRecordFile(directory));
  return processIdentity(record.pid)===record.processIdentity;
}

function launch(state:string,port:number,instance:string) {
  const args = ['--no-warnings',entry,'--state',state,'--port',String(port),'--launch-id',instance];
  // A detached child still inherits the Herdr terminal's Windows Job Object; Herdr Core gives it its own lifetime.
  const localAppData = process.env.LOCALAPPDATA;
  const core = process.platform==='win32' && process.env.HC_TERMINAL_ID
    ? process.env.HERDR_CORE_PATH ?? (localAppData?join(localAppData,'Programs','herdr-core','hc.exe'):'hc') : undefined;
  const command = core ?? process.execPath;
  const argv = core ? ['run','--bg','--no-parent','--no-notify','--rm','--cwd',factoryRoot,'--label','factory-dashboard='+port,'--',process.execPath,...args] : args;
  const child = spawn(command,argv,{cwd:factoryRoot,detached:true,stdio:'ignore',windowsHide:true});
  child.once('error',()=>{});
  child.unref();
  return {child,viaCore:!!core};
}

/**
 * Makes sure this state's dashboard runs current code: one dashboard per state, on its recorded port or the first free
 * port from 8240. An earlier dashboard is replaced only after checking its process identity and listening socket.
 */
export async function ensureDashboard(state:string,{force=false,expectedPort,restart,startOnly=false}:{
  force?:boolean;expectedPort?:number;restart?:ServerRecord;startOnly?:boolean
}={}):Promise<{url:string;port:number;instance:string;started:boolean}|undefined> {
  try {
    if (!force && (process.env.HERDR_FACTORY_DASHBOARD==='off' || process.env.NODE_TEST_CONTEXT)) return;
    if (!force && activationInProgress()) return;
    if (!existsSync(join(state,'factory.sqlite'))) return;
    const configured = Number(process.env.CRUCIBLE_DASHBOARD_PORT);
    const configuredState = process.env.CRUCIBLE_DASHBOARD_STATE;
    if (expectedPort===undefined && Number.isInteger(configured) && configured>=1024 && configured<=65535 &&
        (!configuredState || key(configuredState)===key(state))) expectedPort=configured;
    // A state in the temporary directory belongs to a test or a throwaway run; it only gets a dashboard on request.
    if (!force && key(state).startsWith(key(tmpdir())+sep)) return;
    const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
    try {
      const owner=store.runnerOwner();
      if(owner?.temporal && owner.installation && !ownsWorker(state,owner)) throw Error('This Factory state is owned by another checkout');
    } catch(error) {
      // A newly created SQLite file may predate the first worker claim and schema initialization.
      if(!(error instanceof Error) || error.message!=='no such table: runner_lock') throw error;
    } finally {store.close();}
    const directory=dashboardCredentials(state),identity=codeIdentity();
    checkCredentialPath(directory,true);
    const current=readDashboardRecord(directory);
    if (restart) {
      // A CLI invocation may already have replaced the dashboard while the health probe was in flight.
      if (!current || current.instance!==restart.instance) return;
      expectedPort = restart.port;
    }
    let sockets=dashboardListeners();
    const result=(port:number,instance:string,started:boolean)=>({url:`http://127.0.0.1:${port}/`,port,instance,started});
    const expectedOwner=(pid:number,items:Listener[])=>expectedPort===undefined||items.every(item=>item.port!==expectedPort||item.pid===pid);
    if(current&&ownsListener(directory,current,sockets)){
      if(!restart&&current.identity===identity&&(expectedPort===undefined||expectedPort===current.port)&&expectedOwner(current.pid,sockets))
        return result(current.port,current.instance,false);
      if (startOnly) throw Error('A dashboard already owns this state. Use its existing dashboard or update the installation.');
      stopOwnedProcess(current.pid,current.processIdentity);
      sockets=dashboardListeners();
    }
    const preferred=current?.port??DEFAULT_PORT;
    const ports=expectedPort===undefined?[preferred,...Array.from({length:PORTS},(_,index)=>DEFAULT_PORT+index).filter(port=>port!==preferred)]:[expectedPort];
    const port=ports.find(port=>!sockets.some(item=>item.port===port&&(expectedPort!==undefined||item.address==='127.0.0.1'||item.address==='0.0.0.0')));
    if(port===undefined){
      if(restart)throw Error('The recorded dashboard port '+restart.port+' is still occupied.');
      return;
    }
    const instance=randomUUID(),{child,viaCore}=launch(state,port,instance);
    if(!force&&!restart)return result(port,instance,true);
    const deadline=Date.now()+8000;
    while(Date.now()<deadline){
      const record=readDashboardRecord(directory);
      if(record?.port===port&&record.instance===instance&&record.identity===identity
        &&(viaCore||record.pid===child.pid)){
        const sockets=dashboardListeners();
        if(expectedOwner(record.pid,sockets)&&ownsListener(directory,record,sockets))return result(port,instance,true);
      }
      if(child.exitCode!==null&&(!viaCore||child.exitCode!==0))break;
      await delay(100);
    }
    throw Error('The dashboard could not verify ownership of its listener.');
  } catch(error) {if(force||restart)throw error;}
  return;
}

/** Called by the dashboard once it listens, so the state keeps its port. */
export function recordDashboard(directory:string,port:number,identity:string,instance:string) {
  const owner=processIdentity(process.pid);
  if(!owner)throw Error('The dashboard could not verify its process identity.');
  const lastRestartAt = readDashboardRecord(directory) ? new Date().toISOString() : null;
  const file=dashboardRecordFile(directory),temp=file+'.'+instance+'.tmp';
  writeFileSync(temp,JSON.stringify({port,pid:process.pid,processIdentity:owner,identity,root:factoryRoot,instance}),{flag:'wx',mode:0o600});
  try{renameSync(temp,file);}finally{if(existsSync(temp))unlinkSync(temp);}
  return lastRestartAt;
}

/** Print where the dashboard is when an automatic launch started it. */
export async function announceDashboard(state:string):Promise<void> {
  const result = await ensureDashboard(state);
  // Only the explicit crucible dashboard command shows the owner link; automatic starts (and the logs they write to) get the address.
  if (result?.started) console.error(`Factory dashboard: ${result.url} (to act on it, open the link crucible dashboard prints)`);
}
