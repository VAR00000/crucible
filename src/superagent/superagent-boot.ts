import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {WatchQueue} from './watch-queue.ts';

/**
 * The boot step beside the dashboard autostart (public #55 item E): the first time a dashboard instance is seen, every connected chat is
 * queued one resume digest, which the dashboard's delivery sends through the same path as every chat message (Claude, Codex and
 * Copilot). The same instance never queues it twice, and a chat that cannot be reached keeps the digest for its next contact.
 * Never throws: a failure is logged and the boot goes on.
 */
export function queueBootResume(state:string,instance:string|undefined,log:(line:string)=>void,now=Date.now()):string[] {
  if(!instance||!existsSync(join(state,'watcher','queue.sqlite')))return [];
  let queue:WatchQueue|undefined;
  try{
    queue=new WatchQueue(state);
    const names=queue.bootResume(instance,now);
    if(names.length)log(`Queued the resume digest for ${names.join(', ')}.`);
    return names;
  }catch(error){
    log('The resume digest could not be queued: '+(error instanceof Error?error.message:String(error)));
    return [];
  }finally{
    try{queue?.close();}catch{/* The boot goes on. */}
  }
}
