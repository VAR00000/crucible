import {spawnSync} from 'node:child_process';
import {planAffectedCheck} from './checks/affected-checks.ts';
import {commandLaunch} from './platform/windows-command.ts';

const {HERDR_CHECK_BASE:base,HERDR_CHECK_CANDIDATE:candidate}=process.env;
try{
  const {commands,unmapped,fallbackReason}=planAffectedCheck(process.cwd(),process.argv[2]??'',base,candidate);
  console.log(`Affected checks for ${base}..${candidate}`);
  if(fallbackReason)console.log(`Unmapped paths ${JSON.stringify(unmapped)} — ${fallbackReason}`);
  for(const {executable,args} of commands)console.log(JSON.stringify([executable,...args]));
  for(const {executable,args} of commands){
    const launch=commandLaunch(executable,args,process.cwd());
    const result=spawnSync(launch.executable,launch.args,{stdio:'inherit',windowsHide:true,windowsVerbatimArguments:launch.windowsVerbatimArguments});
    if(result.error||result.status===null)throw result.error??Error(`Check terminated by ${result.signal}`);
    if(result.status!==0){process.exitCode=result.status;break;}
  }
}catch(error){
  console.error(error instanceof Error?error.message:String(error));
  process.exitCode=1;
}
