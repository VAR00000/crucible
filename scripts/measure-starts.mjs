// node measure.mjs <checkout>: what starts again and again, in one checkout.
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {cpus,tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
const root=resolve(process.argv[2]),load=file=>import(pathToFileURL(join(root,file)).href);
process.chdir(root);process.env.HERDR_FACTORY_TEST_HARNESS='1';
const fast=existsSync(join(root,'src/platform/program-file.ts'));
const median=times=>times.sort((a,b)=>a-b)[times.length>>1].toFixed(0);
const {developerWorktree}=await load('test/mvp-hook-cli-fixture.ts');
const guard=fast?(await load('src/platform/program-file.ts')).programFile('mvp-hook-cli'):join(root,'src/mvp-hook-cli.ts');
const fixture=developerWorktree(),env={...process.env};delete env.NODE_OPTIONS;
const run=(args,input,status)=>{
  const times=[];
  for(let i=0;i<15;i++){const start=performance.now(),out=spawnSync(process.execPath,args,{input,cwd:fixture.cwd,env,windowsHide:true});times.push(performance.now()-start);if(out.status!==0)throw Error(String(out.stderr));}
  return median(times);
};
console.log('guard program',guard.slice(root.length));
console.log('ms Node alone',run(['-e','0']));
for(const [tool,input] of [['Read',{file_path:join(fixture.cwd,'README.md')}],['Bash',{command:'git diff --stat'}]])
  console.log('ms guard',tool,run([guard,'claude',fixture.policy],JSON.stringify({cwd:fixture.cwd,hook_event_name:'PreToolUse',tool_name:tool,tool_input:input})));
const {HerdrAdapter}=await load('src/agents/herdr.ts');
const changes=fast?(await load('src/agents/invocation-changes.ts')).InvocationChanges:undefined;
const adapter=new HerdrAdapter(process.env.HERDR_CORE_PATH),directory=mkdtempSync(join(tmpdir(),'hf-measure-'));
const launch=code=>{const id=randomUUID();return adapter.launch({id,directory:join(directory,id),cwd:directory,executable:process.execPath,args:['-e',code],timeoutMs:60000});};
async function watch(handle,until){
  using seen=changes?new changes(handle.directory):undefined;
  const signal=new AbortController().signal;
  while(performance.now()<until){if((await adapter.observe(handle)).state!=='running')return;if(seen)await seen.next(signal);else await delay(100);}
}
const turns=[];
for(let i=0;i<9;i++){const start=performance.now();await watch(await launch('0'),Infinity);turns.push(performance.now()-start);}
console.log('ms from starting a check that does nothing to seeing its end',median(turns));
const busy=()=>cpus().reduce((sum,{times})=>sum+times.user+times.sys+times.irq+(times.nice??0),0);
const cores=async work=>{const start=performance.now(),before=busy();await work(start+10000);return (busy()-before)/(performance.now()-start);};
const handles=[];for(let i=0;i<4;i++)handles.push(await launch('setTimeout(()=>{},30000)'));
await delay(3000);
const idle=await cores(until=>delay(until-performance.now()));
const watching=await cores(until=>Promise.all(handles.map(handle=>watch(handle,until))));
console.log('cores used for watching four quiet agents',(watching-idle).toFixed(2),'(the machine alone '+idle.toFixed(2)+')');
for(const handle of handles)await watch(handle,Infinity);
