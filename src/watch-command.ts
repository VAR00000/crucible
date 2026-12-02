import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {processIdentity} from './process-identity.ts';
import {attachWorkerJob} from './windows-job.ts';
import type {WatchWake} from './watch-queue.ts';

// The wrapper joins a kill-on-close Windows job before launching anything. Only the owner-supplied line uses a shell.
const disconnected=()=>process.exit(1);
process.once('disconnect',disconnected);
function finish(code:number) {
  process.removeListener('disconnect',disconnected);
  process.exitCode=code;
  if(process.connected)process.disconnect?.();
}
process.once('message',({command,cwd}:Extract<WatchWake,{method:'command'}>)=>{
  try {
    if(process.platform==='win32') {
      const identity=processIdentity(process.pid);
      if(!identity)throw Error('Missing watcher command process identity');
      attachWorkerJob(randomUUID(),process.pid,identity);
    }
    const child='line' in command
      ? spawn(command.line,{cwd,shell:true,stdio:'inherit',windowsHide:true})
      : spawn(command.executable,command.args,{cwd,stdio:'inherit',windowsHide:true});
    child.once('error',()=>{process.stderr.write('Watcher command could not start.\n');finish(125);});
    child.once('exit',code=>finish(code??125));
  } catch {
    process.stderr.write('Watcher command could not establish process containment.\n');
    finish(125);
  }
});
