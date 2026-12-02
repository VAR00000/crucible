import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {defaultStateDirectory,stateOverride} from './state-home.ts';
import {repositoryState} from './startup.ts';
import type {WatchEvent,WatchKind} from './watch-events.ts';
import {WatchDetectorOffline,WatchQueue,type WatchWake} from './watch-queue.ts';

const options={register:['name','project','goal','events','wake','command','webhook','secret-file','log-output'],
  list:['name','progress'],unregister:['name'],wait:['name','timeout','no-detector-check'],ack:['name']} as const;
type Command=keyof typeof options;
export const isWatchCommand=(arg:string|undefined):arg is Command=>!!arg&&Object.hasOwn(options,arg);

const usage=`Usage: crucible watch register --name <name> [--project <id>] [--goal <id>] [--events <a,b>]
       [--command "<cmd>" [--log-output] | --webhook <url> --secret-file <path>]
       crucible watch list [--name <name> --progress]
       crucible watch unregister --name <name>
       crucible watch wait --name <name> [--timeout <seconds>] [--no-detector-check]
       crucible watch ack --name <name> <event-id-or-hold>
Use --state <directory> to select a state. For a direct command, put --command <executable> -- [args...] last.`;

function parse(command:Command,args:string[]) {
  const allowed=new Set<string>(['state',...options[command]]);
  const fields=new Map<string,string>(),positional:string[]=[];
  let commandArgs:string[]|undefined;
  for(let index=0;index<args.length;index++) {
    const arg=args[index]!;
    if(arg==='--') {commandArgs=args.slice(index+1);break;}
    if(!arg.startsWith('--')) {positional.push(arg);continue;}
    const flag=arg.slice(2);
    if(!allowed.has(flag)||fields.has(flag))throw Error('Unexpected or repeated watcher option '+arg+'.');
    const value=flag==='progress'||flag==='no-detector-check'||flag==='log-output'?'true':args[++index];
    if(!value||value.startsWith('--'))throw Error(arg+' requires a value.');
    fields.set(flag,value);
  }
  if(positional.length!==(command==='ack'?1:0)||commandArgs&&!fields.has('command'))throw Error(usage);
  const name=fields.get('name');
  if(command==='list'&&!!name!==fields.has('progress'))throw Error('To read progress, use watch list --name <name> --progress.');
  if(command!=='list'&&!name)throw Error('--name is required.');
  return {fields,name,commandArgs,id:positional[0]};
}

function wakeMethod(fields:Map<string,string>,args?:string[]):WatchWake {
  const command=fields.get('command'),webhook=fields.get('webhook'),secret=fields.get('secret-file');
  if(command&&webhook||!!webhook!==!!secret)throw Error('Choose a command or a webhook with --secret-file.');
  const method=command?'command':webhook?'webhook':'wait';
  if(fields.has('wake')&&fields.get('wake')!==method)throw Error('--wake must match the configured wait, command or webhook method.');
  const logOutput=fields.has('log-output');
  if(logOutput&&!command)throw Error('--log-output requires --command.');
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

export async function watchCommand(args:string[]) {
  const [command,...rest]=args;
  if(!command||command==='--help'||rest.includes('--help')&&!rest.includes('--')) {writeFileSync(1,usage+'\n');return;}
  if(!isWatchCommand(command))throw Error(usage);
  const {fields,name,commandArgs,id}=parse(command,rest);
  const stateFlag=fields.get('state');
  const explicit=stateFlag??stateOverride();
  const state=explicit?resolve(explicit):await repositoryState(process.cwd(),defaultStateDirectory());
  const queue=new WatchQueue(state,{busyMs:25});
  try {
    switch(command) {
      case 'register': {
        const events=fields.get('events')?.split(',') as WatchKind[]|undefined;
        queue.register({name:name!,project:fields.get('project'),goal:fields.get('goal'),events,wake:wakeMethod(fields,commandArgs)});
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
        if(seconds!==undefined&&(!/^\d+(?:\.\d+)?$/.test(seconds)||!Number.isFinite(timeoutMs)))throw Error('--timeout requires a non-negative number of seconds.');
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
