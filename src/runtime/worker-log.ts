import {closeSync,fstatSync,openSync,readFileSync,readSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {stripVTControlCharacters} from 'node:util';
import {workerLogger} from '../platform/dashboard-log.ts';
import {inspectFactoryTerminal} from '../agents/chat.ts';
import {nativeChildEnvironment} from '../platform/native-launch-environment.ts';
import type {RunnerOwner} from '../store.ts';
import {ownsWorker} from '../worker-ownership.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {observeWorkerExit,readLiveProcessIdentity} from '../platform/windows-job.ts';
import {redactCredentials} from '../platform/report-output.ts';

export {workerLogger} from '../platform/dashboard-log.ts';
interface WorkerEvent {
  at:string; event:string; pid?:number; identity?:string; terminal?:string;
  code?:number|null; signal?:string|null; reason?:string; detail?:string;
  stderr?:string; peakWorkingSetBytes?:number|'not available'; uptimeMs?:number|'not available'; stopRequested?:boolean;
  supervisorPid?:number; supervisorIdentity?:string;
}

const unknownExit = 'cause unknown: OS exit code and termination evidence unavailable';
const stderrLimit = 8192;
const stderrPath = (state:string) => join(state,'worker-stderr.json');
const exitReceipt = (state:string) => join(state,'worker-exit.txt');
const stderrLines = (value:string) => redactCredentials(value.trimEnd().split(/\r?\n/).slice(-12).join('\n'));

/** Drain the child's actual stderr pipe and retain a bounded tail if the supervisor disappears. */
export function captureWorkerStderr(state:string,pid:number|undefined,identity:string|undefined) {
  let tail=Buffer.alloc(0);
  const read=()=>stderrLines(tail.toString('utf8'));
  return {
    read,
    append(bytes:Buffer) {
      tail=Buffer.concat([tail,bytes.subarray(-stderrLimit)]).subarray(-stderrLimit);
      if(!pid||!identity)return;
      const file=stderrPath(state), temporary=file+'.tmp';
      try {
        writeFileSync(temporary,JSON.stringify({pid,identity,stderr:read()}),{mode:0o600});
        renameSync(temporary,file);
      }catch{/* The supervisor retains the tail in memory. */}
    },
  };
}

export async function watchWorkerExit(state:string,pid:number,identity:string) {
  try {await observeWorkerExit(pid,identity,exitReceipt(state));}
  catch {/* The worker can run without the OS observer. */}
}

function readStderr(state:string,pid:number,identity:string):string|undefined {
  try {
    const item=JSON.parse(readFileSync(stderrPath(state),'utf8'));
    if(item.pid===pid&&item.identity===identity&&typeof item.stderr==='string')return item.stderr.slice(-stderrLimit);
  }catch{/* No matching stderr capture survived. */}
}

async function observedExit(state:string,pid:number,identity:string) {
  const deadline=Date.now()+500;
  for(;;){
    let receipt:string;
    try {receipt=readFileSync(exitReceipt(state),'utf8');}
    catch {return;}
    const [bound,result]=receipt.split(/\r?\n/);
    if(bound!==`${pid}|${identity}`)return;
    if(result){
      const fields=/^(\d*)\|(\d*)\|(\d*)$/.exec(result);
      if(!fields)return;
      const [code,peakWorkingSetBytes,uptimeMs]=fields.slice(1).map(value=>value===''?undefined:Number(value));
      return {code,peakWorkingSetBytes,uptimeMs};
    }
    if(Date.now()>=deadline)return;
    await delay(25);
  }
}

/** `absent`: there is no log at all, which is no fault while no worker has ever started. */
export function readWorkerLog(state:string):{events:WorkerEvent[];unavailable:boolean;reason?:string;absent?:true} {
  const events:WorkerEvent[]=[];
  let reason:string|undefined,missing=0;
  for(const name of ['worker.log.1','worker.log']) {
    let fd:number|undefined;
    try {
      fd=openSync(join(state,name),'r');
      const file=fstatSync(fd);
      if(!file.isFile()){reason??=name+' is not a regular file';continue;}
      if(file.size>256*1024){reason??=name+' exceeds the 256 KiB read limit';continue;}
      const buffer=Buffer.alloc(file.size);
      const length=readSync(fd,buffer);
      for(const line of buffer.toString('utf8',0,length).split('\n')){
        if(!line.trim())continue;
        try {
          const item=JSON.parse(line) as WorkerEvent|null;
          if(!item||typeof item.at!=='string'||typeof item.event!=='string'||
            [item.identity,item.reason,item.detail,item.signal].some(value=>value!=null&&typeof value!=='string')||
            (item.code!=null&&typeof item.code!=='number'))reason??=name+' contains an invalid worker event';
          else events.push(item);
        } catch {reason??=name+' contains invalid JSON';}
      }
    } catch (error) {
      const {code,message}=error as NodeJS.ErrnoException;
      if(code==='ENOENT')missing++;
      if(name==='worker.log'||code!=='ENOENT')reason??=name+' could not be read ('+(code??message)+')';
    } finally {
      if(fd!==undefined)try {closeSync(fd);}catch(error){reason??=name+' could not be closed ('+(error as Error).message+')';}
    }
  }
  return {events,unavailable:reason!==undefined,reason,...(missing===2?{absent:true}:{})};
}

export function workerEvents(state:string):WorkerEvent[] {
  return readWorkerLog(state).events;
}

export const workerLine = (text:string) => text.replace(/\s+/g,' ').trim().slice(0,320);

export function lastWorkerExit(events:WorkerEvent[],{includeClean=true}={}):string|undefined {
  const exit=events.findLast(item=>item.event==='exit');
  if(!exit || (!includeClean && isCleanWorkerStop(exit.reason))) return;
  const code=exit.code==null||exit.code===-1?'exit code unavailable':'code '+exit.code;
  const result=exit.signal ?? code;
  const reason=exit.reason==='process disappeared'||!exit.reason||(exit.reason==='crash'&&!exit.detail)
    ? workerTerminalExit({exit_code:exit.code??undefined,signal:exit.signal??undefined}).reason : exit.reason;
  const status=reason===`exited with ${code}, cause unknown`?'':` (${result})`;
  return workerLine(stripVTControlCharacters(
    `Last Crucible worker exit at ${exit.at}${status}: ${reason}${exit.detail?' — '+exit.detail:''}`));
}

export function isCleanWorkerStop(reason:string|undefined):boolean {
  return reason==='requested stop'||reason==='activation'||reason==='factory pause';
}

export function workerTerminalExit(terminal?:{exit_code?:number;signal?:string}) {
  // Core uses -1 when it lost the exit status. Windows' native receipt preserves the unsigned OS code.
  const code=terminal?.exit_code===-1?undefined:terminal?.exit_code;
  const signal=terminal?.signal;
  // Windows Job Object exit notifications alone don't identify the caller of TerminateProcess.
  // Windows exception statuses for access violation, illegal instruction, integer divide by zero,
  // stack overflow, heap corruption and fail-fast.
  const nativeCrash=process.platform==='win32'&&code!==undefined&&
    [0xc0000005,0xc000001d,0xc0000094,0xc00000fd,0xc0000374,0xc0000409].includes(code>>>0);
  return {code,signal,reason:nativeCrash?'crash':signal==='SIGKILL'?'killed externally':signal?`terminated with ${signal}`:
    code==null?unknownExit:`exited with code ${code}, cause unknown`};
}

export function liveWorkerIdentity(pid:number) {
  try {return readLiveProcessIdentity(pid);}catch{return processIdentity(pid);}
}

function reconcileWorkerExit(code:number|undefined,signal:string|undefined,report:WorkerEvent|undefined,requested:WorkerEvent|undefined) {
  const exit=workerTerminalExit({exit_code:code===undefined||code===-1?report?.code??undefined:code,signal});
  const matchingReport=report&&(exit.code===undefined||report.code===exit.code)?report:undefined;
  let reason=exit.reason;
  // A request can explain a successful exit. Native exceptions and OS signals already explain the exit.
  if(reason!=='crash'&&!signal){
    const reported=matchingReport?.reason;
    if(reported&&(!isCleanWorkerStop(reported)||exit.code===0))reason=reported;
    else if(exit.code===0&&requested?.reason)reason=requested.reason;
    // Activation stops the worker by force, so Windows reports code 1 or nothing. The recorded request is the cause (public #51).
    else if(requested?.reason==='activation'&&reason===exit.reason&&reason.includes('cause unknown'))reason='activation';
  }
  const reportDetail=report?.reason===reason?report?.detail:undefined;
  const requestDetail=requested?.reason===reason?requested?.detail:undefined;
  return {code:exit.code??null,signal:signal??matchingReport?.signal??null,reason,detail:reportDetail??requestDetail,
    stopRequested:!!requested||!!report?.stopRequested};
}

/** Reconcile the child's exit report with the OS status and the supervisor's stderr. */
export async function recordSupervisedWorkerExit(state:string,terminal:string|undefined,pid:number|undefined,
  identity:string|undefined,code:number|undefined,signal:string|undefined,stderr:string,uptimeMs:number|undefined,detail?:string) {
  const events=pid===undefined?[]:workerEvents(state).filter(event=>event.pid===pid);
  const terminalEvents=events.filter(event=>event.terminal===terminal&&(!identity||!event.identity||event.identity===identity));
  const report=terminalEvents.findLast(event=>event.event==='exit-report');
  identity??=report?.identity??terminalEvents.findLast(event=>event.event==='start')?.identity;
  const observed=pid!==undefined&&identity?await observedExit(state,pid,identity):undefined;
  const requested=identity?events.findLast(event=>event.event==='stop-request'&&event.identity===identity):undefined;
  const exit=reconcileWorkerExit(observed?.code??code,signal,report,requested);
  workerLogger(state)('exit',{terminal,pid,identity,...exit,detail:exit.detail??detail,stderr,
    peakWorkingSetBytes:observed?.peakWorkingSetBytes??report?.peakWorkingSetBytes??'not available',
    uptimeMs:observed?.uptimeMs??uptimeMs??report?.uptimeMs??'not available'});
}

/** Call under the startup gate. A Windows termination can bypass Node's exit handlers. */
export async function recordMissingWorkerExit(state:string,owner:RunnerOwner|undefined):Promise<void> {
  if(owner&&!ownsWorker(state,owner))return;
  const logged=workerEvents(state);
  // An older worker can release its SQLite row. Its start receipt still identifies the process that disappeared.
  const start=owner??logged.findLast(item=>item.event==='start'&&item.pid&&item.identity);
  const pid=start?.pid,identity=start?.identity;
  if(pid===undefined||!Number.isSafeInteger(pid)||pid<=0||!identity||!/^\d+$/.test(identity))return;
  const events=logged.filter(item=>item.pid===pid&&item.identity===identity);
  if(events.some(item=>item.event==='exit')) return;
  // The observer can still hold an exited process handle, so identity alone does not establish liveness.
  if(liveWorkerIdentity(pid)===identity) return;
  const workerStart=events.findLast(item=>item.event==='start');
  if(workerStart?.supervisorPid&&workerStart.supervisorIdentity){
    // Let the supervisor finish draining stderr and release its terminal before a replacement launch.
    const deadline=Date.now()+1_000;
    while(liveWorkerIdentity(workerStart.supervisorPid)===workerStart.supervisorIdentity){
      if(Date.now()>=deadline)return;
      await delay(100);
    }
    if(workerEvents(state).some(item=>item.event==='exit'&&item.pid===pid&&item.identity===identity))return;
  }
  const environment=nativeChildEnvironment(process.env,owner?.launchEnvironment);
  const terminalId=owner?.terminal??events.findLast(item=>item.event==='start')?.terminal;
  const inspect=()=>terminalId ? inspectFactoryTerminal(state,terminalId,environment).catch(()=>undefined) : undefined;
  let terminal=await inspect();
  if(terminal?.state==='live'){
    await delay(250);
    terminal=await inspect();
  }
  const ended=terminal?.state==='finished' && (!terminal.pid || terminal.pid===pid) ? terminal : undefined;
  const observed=await observedExit(state,pid,identity);
  const latest=workerEvents(state).filter(item=>item.pid===pid&&item.identity===identity);
  if(latest.some(item=>item.event==='exit')) return;
  const requested=latest.findLast(item=>item.event==='stop-request');
  const report=latest.findLast(item=>item.event==='exit-report');
  const exit=reconcileWorkerExit(observed?.code??ended?.exit_code,ended?.signal,report,requested);
  workerLogger(state)('exit',{pid,identity,terminal:terminalId,...exit,
    stderr:readStderr(state,pid,identity)??'not available',
    peakWorkingSetBytes:observed?.peakWorkingSetBytes??report?.peakWorkingSetBytes??'not available',
    uptimeMs:observed?.uptimeMs??report?.uptimeMs??'not available'});
}
