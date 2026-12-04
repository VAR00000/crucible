import {spawn} from 'node:child_process';
import {MachineLeases} from './machine-leases.ts';
import {commandLaunch} from './windows-command.ts';
import {readLiveProcessIdentity} from './windows-job.ts';

// The lease runner hands off the process-bound lease and Job Object before sending the command.
async function run([executable,...args]:[string,...string[]]):Promise<number>{
  process.disconnect?.();
  const table=new MachineLeases(),owner=table.owner(),id=process.env.CRUCIBLE_LEASE_ID!;
  const launch=commandLaunch(executable,args,process.cwd());
  const child=spawn(launch.executable,launch.args,{stdio:'inherit',windowsHide:true,windowsVerbatimArguments:launch.windowsVerbatimArguments});
  const finished=new AbortController();
  const closed=new Promise<number>(resolve=>{
    child.once('error',error=>console.error(error.message));
    child.once('close',code=>{finished.abort();resolve(code??1);});
  });
  const ignore=()=>{};
  process.on('SIGINT',ignore);
  try{
    try{
      const pid=child.pid,identity=pid&&readLiveProcessIdentity(pid);
      if(pid&&identity)await table.recordCommand(id,owner,{pid,identity},finished.signal);
    }catch(error){
      if(!finished.signal.aborted){
        child.kill();
        await closed;
        throw error;
      }
    }
    return await closed;
  }finally{process.off('SIGINT',ignore);}
}

process.once('message',(args:[string,...string[]])=>{
  void run(args).then(code=>{process.exitCode=code;},error=>{console.error(error);process.exitCode=1;});
});
