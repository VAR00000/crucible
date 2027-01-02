import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {delimiter,dirname} from 'node:path';
import {processIdentity} from '../platform/process-identity.ts';
import {runSuperagentLauncher,type SuperagentCredentials,type SuperagentHook} from './superagent-launcher.ts';
import {attachWorkerJob,markWorkerJob} from '../platform/windows-job.ts';
import type {WatchWake} from './watch-queue.ts';

// The wrapper joins a kill-on-close job before launching anything. Only the owner-supplied line uses a shell.
const disconnected=()=>process.exit(1);
process.once('disconnect',disconnected);
function finish(code:number) {
  process.removeListener('disconnect',disconnected);
  process.exitCode=code;
  if(process.connected)process.disconnect?.();
}
process.once('message',(request:Extract<WatchWake,{method:'command'}>|SuperagentHook)=>{
  try {
    if(request.method==='superagent'){
      const identity=processIdentity(process.pid);
      if(!identity||!process.send)throw Error('Missing superagent process identity.');
      attachWorkerJob(request.id,process.pid,identity);
      // Unlike a ticket's agent, a wake ends whole, as in its Job Object on Windows: a service its CLI starts must not outlive it as the wake.
      markWorkerJob(request.id);
      // An npm CLI starts with `#!/usr/bin/env node`, and a dashboard service's PATH can lack the Node that runs it.
      if(process.platform==='linux')process.env.PATH=[process.env.PATH,dirname(process.execPath)].filter(Boolean).join(delimiter);
      process.once('message',(credentials:SuperagentCredentials)=>{
        void runSuperagentLauncher(request,credentials,session=>process.send?.({session}),failure=>process.send?.({failure}))
          .then(result=>finish(result==='finished'?0:125),()=>finish(125));
      });
      process.send({ready:identity});
      return;
    }
    const {command,cwd}=request;
    if(process.platform==='win32'||process.platform==='linux') {
      const identity=processIdentity(process.pid);
      if(!identity)throw Error('Missing watcher command process identity');
      const id=randomUUID();
      attachWorkerJob(id,process.pid,identity);
      markWorkerJob(id);
    }
    const child='line' in command
      ? spawn(command.line,{cwd,shell:true,stdio:'inherit',windowsHide:true})
      : spawn(command.executable,command.args,{cwd,stdio:'inherit',windowsHide:true});
    child.once('error',error=>{process.stderr.write(`Watcher command could not start: ${error.message}\n`);finish(125);});
    child.once('exit',code=>finish(code??125));
  } catch(error) {
    process.stderr.write(`Watcher command could not establish process containment: ${(error as Error).message}\n`);
    finish(125);
  }
});
