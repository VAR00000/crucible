import {execFile} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {promisify} from 'node:util';

const execute=promisify(execFile);

/** Build a native executable named `executable` that only waits, for fixtures that need a non-Node image name. */
export async function buildHoldExecutable(directory:string,executable:string,env:NodeJS.ProcessEnv=process.env):Promise<string>{
 const target=join(directory,executable);
 if(process.platform==='win32'){
  const source=join(directory,'hold.cs');
  writeFileSync(source,'class Hold { static void Main() { System.Threading.Thread.Sleep(-1); } }');
  await execute(join(process.env.WINDIR!,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),
   ['/nologo','/out:'+target,source],{env,windowsHide:true,timeout:15_000});
 }else{
  const source=join(directory,'hold.c');
  writeFileSync(source,'#include <unistd.h>\nint main(void){for(;;)pause();}\n');
  await execute(process.env.CC??'cc',['-o',target,source],{env,timeout:15_000});
 }
 return target;
}
