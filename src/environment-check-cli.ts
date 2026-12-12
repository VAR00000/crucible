import {spawn} from 'node:child_process';
import {environmentUnavailableMarker, runEnvironmentProbe, type EnvironmentCheckSpec} from './environments.ts';
import {commandLaunch} from './windows-command.ts';

/**
 * Runs one environment check (#615): the profile's probe first, retried a few times, then the check's own command.
 * A probe that keeps failing is an infrastructure failure: the last line carries the unavailable marker and the Runner
 * retries the check instead of sending a finding to the Developer. The command's own failure is an ordinary finding.
 */
const delay=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const attempts=Math.max(1,Number(process.env.CRUCIBLE_ENVIRONMENT_PROBE_ATTEMPTS)||3);
const retryMs=Number(process.env.CRUCIBLE_ENVIRONMENT_PROBE_RETRY_MS)||10_000;
try{
  const spec=JSON.parse(process.argv[2]??'') as EnvironmentCheckSpec;
  const profile={name:spec.environment,purpose:'',level:spec.level,tools:[],probe:spec.probe,...(spec.signIn?{signIn:spec.signIn}:{})};
  console.log(`Environment check against ${spec.environment} (${spec.level}).`);
  let detail='';
  for(let attempt=1;attempt<=attempts;attempt++){
    const probe=await runEnvironmentProbe(profile,process.cwd());
    if(probe.ok){detail='';break;}
    detail=probe.detail;
    console.log(`Probe attempt ${attempt} of ${attempts}: ${detail}`);
    if(attempt<attempts)await delay(retryMs);
  }
  if(detail){
    console.log(`${environmentUnavailableMarker} ${spec.environment}. ${detail}`);
    process.exitCode=75;
  }else{
    const launch=commandLaunch(spec.command.executable,spec.command.args,process.cwd());
    const child=spawn(launch.executable,launch.args,{stdio:'inherit',windowsHide:true,windowsVerbatimArguments:launch.windowsVerbatimArguments});
    process.exitCode=await new Promise<number>((resolve,reject)=>{
      child.on('error',reject);
      child.on('close',(status,signal)=>signal?reject(Error(`Check terminated by ${signal}`)):resolve(status??1));
    });
  }
}catch(error){
  console.error(error instanceof Error?error.message:String(error));
  process.exitCode=1;
}
