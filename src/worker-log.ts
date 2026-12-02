import {closeSync,fstatSync,openSync,readSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {jsonLineLogger} from './dashboard-log.ts';
import {inspectFactoryTerminal} from './chat.ts';
import {nativeChildEnvironment} from './native-launch-environment.ts';
import type {RunnerOwner} from './store.ts';
import {ownsWorker} from './worker-ownership.ts';
import {processIdentity} from './process-identity.ts';

export const workerLogger = (state:string) => jsonLineLogger(state,'worker');
interface WorkerEvent {
  at:string; event:string; pid?:number; identity?:string; terminal?:string;
  code?:number|null; signal?:string|null; reason?:string; detail?:string;
}

export function readWorkerLog(state:string):{events:WorkerEvent[];unavailable:boolean} {
  const events:WorkerEvent[]=[];
  let unavailable=false;
  for(const name of ['worker.log.1','worker.log']) {
    let fd:number|undefined;
    try {
      fd=openSync(join(state,name),'r');
      const file=fstatSync(fd);
      if(!file.isFile()||file.size>256*1024){unavailable=true;continue;}
      const buffer=Buffer.alloc(file.size);
      const length=readSync(fd,buffer);
      for(const line of buffer.toString('utf8',0,length).split('\n')){
        if(!line.trim())continue;
        try {
          const item=JSON.parse(line) as WorkerEvent|null;
          if(!item||typeof item.at!=='string'||typeof item.event!=='string'||
            [item.identity,item.reason,item.detail,item.signal].some(value=>value!=null&&typeof value!=='string')||
            (item.code!=null&&typeof item.code!=='number'))unavailable=true;
          else events.push(item);
        } catch {unavailable=true;}
      }
    } catch (error) {
      if(name==='worker.log'||(error as NodeJS.ErrnoException).code!=='ENOENT')unavailable=true;
    } finally {
      if(fd!==undefined)try {closeSync(fd);}catch {unavailable=true;}
    }
  }
  return {events,unavailable};
}

export function workerEvents(state:string):WorkerEvent[] {
  return readWorkerLog(state).events;
}

export const workerLine = (text:string) => text.replace(/\s+/g,' ').trim().slice(0,320);

export function lastWorkerExit(events:WorkerEvent[],{includeClean=true}={}):string|undefined {
  const exit=events.findLast(item=>item.event==='exit');
  if(!exit || (!includeClean && isCleanWorkerStop(exit.reason))) return;
  const result=exit.signal ?? (exit.code==null?'exit code unavailable':'code '+exit.code);
  return workerLine(`Last Factory worker exit at ${exit.at} (${result}): ${exit.reason??'unknown reason'}${exit.detail?' — '+exit.detail:''}`);
}

export function isCleanWorkerStop(reason:string|undefined):boolean {
  return reason==='requested stop'||reason==='activation';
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
  if(processIdentity(pid)===identity) return;
  const requested=events.findLast(item=>item.event==='stop-request');
  const environment=nativeChildEnvironment(process.env,owner?.launchEnvironment);
  const terminalId=owner?.terminal;
  const inspect=()=>terminalId ? inspectFactoryTerminal(state,terminalId,environment).catch(()=>undefined) : undefined;
  let terminal=await inspect();
  if(terminal?.state==='live'){
    await delay(250);
    terminal=await inspect();
  }
  const ended=terminal?.state==='finished' && (!terminal.pid || terminal.pid===pid) ? terminal : undefined;
  if(workerEvents(state).some(item=>item.event==='exit'&&item.pid===pid&&item.identity===identity)) return;
  workerLogger(state)('exit',{pid,identity,terminal:terminalId,code:ended?.exit_code??null,signal:ended?.signal??null,
    reason:requested?.reason??'process disappeared',detail:requested?.detail});
}
