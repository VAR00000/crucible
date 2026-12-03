import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {defaultStateDirectory,stateOverride} from './state-home.ts';
import {repositoryState} from './startup.ts';
import type {WatchEvent,WatchKind} from './watch-events.ts';
import {copyLegacyWatchQueue,WatchDetectorOffline,WatchQueue,type WatchWake} from './watch-queue.ts';
import {prepareHookRegistration} from './watch-security.ts';

export type WatchCommand='register'|'list'|'unregister'|'wait'|'ack';

function wakeMethod(fields:ReadonlyMap<string,string>,args?:string[]):WatchWake {
  const command=fields.get('command'),webhook=fields.get('webhook'),secret=fields.get('secret-file');
  const logOutput=fields.has('log-output');
  if(command)return {method:'command',cwd:process.cwd(),command:args?{executable:command,args}:{line:command},...(logOutput?{logOutput:true}:{})};
  if(webhook) {
    let url:URL;
    try {url=new URL(webhook);}catch {throw Error('Provide an HTTP or HTTPS watcher URL.');}
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('Provide an HTTP or HTTPS watcher URL without embedded credentials.');
    return {method:'webhook',url:url.href,secretFile:resolve(secret!)};
  }
  return {method:'wait'};
}

const printEvent=(event:WatchEvent)=>writeFileSync(1,JSON.stringify(event)+'\n');

async function approveProtection(notice:string,yes:boolean) {
  writeFileSync(2,notice+'\n');
  if(yes)return true;
  if(!process.stdin.isTTY||!process.stderr.isTTY)return false;
  const input=createInterface({input:process.stdin,crlfDelay:Infinity});
  try {
    writeFileSync(2,'Change watcher permissions? [y/N] ');
    const reply=await input[Symbol.asyncIterator]().next();
    return !reply.done&&/^(y|yes)$/i.test(reply.value.trim());
  } finally {input.close();}
}

export async function watchCommand(command:WatchCommand,fields:ReadonlyMap<string,string>,id?:string,commandArgs?:string[]) {
  const name=fields.get('name');
  const wake=command==='register'?wakeMethod(fields,commandArgs):undefined;
  const stateFlag=fields.get('state');
  const explicit=stateFlag??stateOverride();
  const selected=explicit?resolve(explicit):await repositoryState(process.cwd(),defaultStateDirectory());
  let state=selected;
  if(wake&&wake.method!=='wait') {
    const prepared=await prepareHookRegistration(selected,notice=>approveProtection(notice,fields.has('yes')),copyLegacyWatchQueue);
    state=prepared.state;
    if(prepared.removed?.length)writeFileSync(2,`Register these watcher hooks again (${prepared.removed.join(', ')}).\n`);
    if(prepared.skipped)writeFileSync(2,`Skipped ${prepared.skipped} invalid legacy watcher ${prepared.skipped===1?'row':'rows'}.\n`);
    for(const path of prepared.movedAside??[])writeFileSync(2,`A conflicting watcher path was moved to '${path}'.\n`);
    if(prepared.retired)writeFileSync(2,`The old watcher directory was retained at '${prepared.retired}'.\n`);
  }
  const queue=new WatchQueue(state,{busyMs:25});
  try {
    switch(command) {
      case 'register': {
        const events=fields.get('events')?.split(',') as WatchKind[]|undefined;
        queue.register({name:name!,project:fields.get('project'),goal:fields.get('goal'),events,wake});
        break;
      }
      case 'list':
        if(name)while(queue.progress(name,printEvent)){/* Drain queued progress without waking. */}
        else writeFileSync(1,JSON.stringify(queue.list())+'\n');
        break;
      case 'unregister':
        if(!queue.unregister(name!))throw Error('No watcher is registered as '+name+'.');
        break;
      case 'wait': {
        const seconds=fields.get('timeout'),timeoutMs=seconds===undefined?undefined:Number(seconds)*1000;
        try {await queue.wait(name!,{timeoutMs,write:printEvent,detectorCheck:!fields.has('no-detector-check')});}
        catch(error) {
          if(!(error instanceof WatchDetectorOffline))throw error;
          writeFileSync(2,error.message+'\n');
          return 3;
        }
        break;
      }
      case 'ack':
        if(!queue.acknowledge(name!,id!))throw Error('No matching owner request is in this watcher’s scope.');
        break;
    }
  } finally {queue.close();}
}
