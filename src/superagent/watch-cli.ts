import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';
import {defaultStateDirectory,stateOverride} from '../platform/state-home.ts';
import {repositoryState} from '../project/startup.ts';
import {assertRegisteredScope} from './registered-scope.ts';
import type {WatchEvent,WatchKind} from './watch-events.ts';
import {copyLegacyWatchQueue,WatchDetectorOffline,WatchQueue,type WatchWake} from './watch-queue.ts';
import {prepareHookRegistration} from './watch-security.ts';
import {splitList} from '../platform/option-list.ts';
import {reportOutput} from '../platform/report-output.ts';
import type {SuperagentActor} from './superagent-queue.ts';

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

export async function watchCommand(command:WatchCommand,fields:ReadonlyMap<string,string>,id?:string,commandArgs?:string[],selectedState?:string,actor?:SuperagentActor) {
  const name=fields.get('name');
  const wake=command==='register'?wakeMethod(fields,commandArgs):undefined;
  const stateFlag=fields.get('state');
  const explicit=stateFlag??stateOverride();
  const selected=selectedState??(explicit?resolve(explicit):await repositoryState(process.cwd(),defaultStateDirectory()));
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
  const output=reportOutput(state),printEvent=(event:WatchEvent)=>writeFileSync(1,output.json(event)+'\n');
  try {
    if(!actor&&queue.superagents.hasSuperagents())
      queue.superagents.record({superagent:'owner',action:'watch '+command,event:command==='ack'?id:undefined,result:'requested'});
    if(command==='ack'&&!actor&&queue.superagents.markWarningHandled(id!)){
      writeFileSync(1,'Warning marked handled.\n');
      return;
    }
    if(name&&!actor&&(command==='ack'||command==='list')&&queue.superagents.requiresWatchCredential(name))
      throw Error('Use --as with the installed superagent’s credential to read or acknowledge that registration.');
    switch(command) {
      case 'register': {
        const events=fields.has('events')?splitList(fields.get('events')) as WatchKind[]:undefined;
        assertRegisteredScope(state,{project:fields.get('project'),goal:fields.get('goal')});
        queue.register({name:name!,project:fields.get('project'),goal:fields.get('goal'),events,wake});
        break;
      }
      case 'list':
        if(name)while(queue.progress(name,printEvent)){/* Drain queued progress without waking. */}
        else writeFileSync(1,output.json(queue.list().filter(item=>!actor||item.name===actor.name))+'\n');
        break;
      case 'unregister':
        if(!queue.unregister(name!))throw Error('No watcher is registered as '+name+'.');
        break;
      case 'wait': {
        const seconds=fields.get('timeout'),timeoutMs=seconds===undefined?undefined:Number(seconds)*1000;
        try {
          const event=await queue.wait(name!,{timeoutMs,write:printEvent,detectorCheck:!fields.has('no-detector-check'),actor});
          if(actor&&event)queue.superagents.record({superagent:actor.name,action:'watch wait',event:event.id,result:'delivered'});
        }
        catch(error) {
          if(!(error instanceof WatchDetectorOffline))throw error;
          writeFileSync(2,error.message+'\n');
          return 3;
        }
        break;
      }
      case 'ack':
        if(!name)throw Error('Use --name to acknowledge an owner request for one watcher.');
        if(actor&&!queue.isOwnEscalation(id!,actor.name))queue.superagents.event(id!,actor);
        const acknowledged=queue.acknowledge(name!,id!);
        if(!acknowledged)throw Error('No matching owner request is in this watcher’s scope.');
        if(actor)queue.superagents.record({superagent:actor.name,action:'watch ack',event:id,result:'ok'});
        // Say what happened: an escalation stays open for the owner after the watcher's copy is acknowledged (public #59).
        // Owner authority covering it closes the owner's copy too, as the owner's Mark handled does (#76).
        writeFileSync(1,`acknowledged ${id}${queue.isEscalation(id!)?'; owner copy kept open'+(actor&&queue.superagents.ownerCovers(actor.name,queue.superagents.warningProject(id!))
          ?`. Close it as the owner would with crucible notify handled ${id} --as ${actor.name}`:''):''}\n`);
        break;
    }
  } finally {queue.close();}
}
