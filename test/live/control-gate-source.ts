/** Controller-owned live-test gate. A ready marker never permits completion. */
export function controlGateSource(ready:string,heartbeat:string){
 return `import {writeFileSync,readFileSync,existsSync,renameSync} from 'node:fs';import {resolve} from 'node:path';
 import {processIdentity} from ${JSON.stringify(new URL('../../src/platform/process-identity.ts',import.meta.url).href)};
 if(process.argv[2]!=='1')throw Error('Unknown controller gate');
 const owner={pid:process.pid,identity:processIdentity(process.pid),workspace:resolve(process.argv[3])};
 if(!owner.identity)throw Error('No process identity');
 if(existsSync(${JSON.stringify(ready)})){
  const bytes=readFileSync(${JSON.stringify(ready)}),previous=JSON.parse(bytes);
  if(processIdentity(previous.pid)===previous.identity)throw Error('A prior gate owner is still live');
  writeFileSync(${JSON.stringify(ready)}+'.prior-'+previous.identity,bytes,{flag:'wx'});
 }
 writeFileSync(${JSON.stringify(ready+'.tmp')},JSON.stringify(owner));renameSync(${JSON.stringify(ready+'.tmp')},${JSON.stringify(ready)});
 let sequence=0,blocked=false;const pulse=()=>{writeFileSync(${JSON.stringify(heartbeat+'.tmp')},JSON.stringify({...owner,sequence:sequence++}));
 try{renameSync(${JSON.stringify(heartbeat+'.tmp')},${JSON.stringify(heartbeat)});blocked=false;}
 catch(error){
  if(process.platform!=='win32'||error.code!=='EPERM'||error.syscall!=='rename')throw error;
  if(!blocked)console.error('Controller heartbeat publication is blocked: '+error.code);blocked=true;
 }};pulse();setInterval(pulse,500);
 console.log('Controller gate ready; await the human pause. No completion permit exists.');`;
}
