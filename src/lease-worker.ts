import {spawn} from 'node:child_process';
import {MachineLeases,type MachineLease} from './runtime/machine-leases.ts';
import {commandLaunch} from './platform/windows-command.ts';
import {readLiveProcessIdentity} from './platform/windows-job.ts';

// The lease runner hands off the process-bound lease and Job Object before sending the command.
interface RunRequest {args:[string,...string[]];lease:MachineLease}
async function run({args:[executable,...args],lease}:RunRequest):Promise<number>{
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
  const stopHeartbeat=table.heartbeat({...lease,...owner},console.error);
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
  }finally{stopHeartbeat();process.off('SIGINT',ignore);}
}

process.once('message',(request:RunRequest)=>{
  void run(request).then(code=>{process.exitCode=code;},error=>{console.error(error);process.exitCode=1;});
});
