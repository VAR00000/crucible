import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {defaultStateDirectory,stateOverride} from './state-home.ts';
import {repositoryState} from './startup.ts';
import type {WatchEvent,WatchKind} from './watch-events.ts';
import {WatchDetectorOffline,WatchQueue,type WatchWake} from './watch-queue.ts';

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

export async function watchCommand(command:WatchCommand,fields:ReadonlyMap<string,string>,id?:string,commandArgs?:string[]) {
  const name=fields.get('name');
  const wake=command==='register'?wakeMethod(fields,commandArgs):undefined;
  const stateFlag=fields.get('state');
  const explicit=stateFlag??stateOverride();
  const state=explicit?resolve(explicit):await repositoryState(process.cwd(),defaultStateDirectory());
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
