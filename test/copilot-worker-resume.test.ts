import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {inspectWorkerJob,readProcessIdentity} from '../src/platform/windows-job.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';

for(const mode of ['acknowledged','early exit','rewritten journal'] as const)test(`the contained Copilot worker resumes with ${mode}`,async()=>{
 const acknowledged=mode!=='early exit',rewritten=mode==='rewritten journal',success=mode==='acknowledged';
 const root=mkdtempSync(join(tmpdir(),'hf-copilot-worker-resume-')),home=join(root,'copilot'),session=randomUUID(),id=randomUUID(),directory=join(root,'invocation');
 mkdirSync(directory);const journal=join(home,'session-state',session,'events.jsonl');mkdirSync(join(journal,'..'),{recursive:true});
 const events=[{type:'session.start',data:{sessionId:session,copilotVersion:'1.0.105',context:{cwd:root}}},
  {type:'user.message',data:{content:'Old assignment'}},{type:'assistant.message',data:{content:'Old result'}},{type:'assistant.turn_end',data:{}}];
 const retained=events.map(event=>JSON.stringify(event)).join('\n')+'\n';
 writeFileSync(journal,retained);
 const provider=join(root,'provider-double.mjs'),argumentsFile=join(root,'arguments.json'),stop=join(root,'fixture-stop');
 writeFileSync(provider,`import assert from 'node:assert/strict';import {appendFileSync,existsSync,watch,writeFileSync} from 'node:fs';
 import {dirname} from 'node:path';
 const waitForFile=file=>new Promise(resolve=>{
   const check=()=>{if(existsSync(file)){watcher.close();resolve();}};
   const watcher=watch(dirname(file),check);check();
 });
 const args=process.argv.slice(2),session=args[args.indexOf('--session-id')+1],prompt=args[args.indexOf('-i')+1],plugin=args[args.lastIndexOf('--plugin-dir')+1];
 assert.equal(session,${JSON.stringify(session)});assert.ok(!args.includes('--name'));assert.ok(prompt.includes('stdin.txt'));
 writeFileSync(${JSON.stringify(argumentsFile)},JSON.stringify({session,plugin,prompt,cwd:process.cwd()}));
 const tail=[{type:'assistant.message',data:{content:'Late old result'}},{type:'assistant.turn_end',data:{}},
 ...(${acknowledged}?[{type:'user.message',data:{content:prompt}},{type:'assistant.message',data:{content:'{"message":"new-role-result"}'}},{type:'assistant.turn_end',data:{}}]:[])]
 .map(event=>JSON.stringify(event)).join('\\n')+'\\n';
 ${rewritten?`writeFileSync(${JSON.stringify(journal)},${JSON.stringify(retained.replace('Old result','New prefix'))}+tail);
 await waitForFile(${JSON.stringify(stop)});`:`appendFileSync(${JSON.stringify(journal)},tail);
 ${success?'setInterval(()=>{},60_000);':`await waitForFile(${JSON.stringify(join(directory,'child.json'))});`}`}
 `);
 const preload=join(root,'stop-double.mjs');
 if(rewritten)writeFileSync(preload,`import childProcess from 'node:child_process';
 import {writeFileSync} from 'node:fs';
 import {syncBuiltinESMExports} from 'node:module';
 const spawn=childProcess.spawn;
 childProcess.spawn=function(executable,args,options){
   const child=spawn(executable,args,options);
   if(args[0]===${JSON.stringify(provider)})child.kill=()=>{writeFileSync(${JSON.stringify(stop)},'');return false;};
   return child;
 };
 syncBuiltinESMExports();`);
 const invocation={id,directory,cwd:root,executable:process.execPath,args:[provider],stdin:'Current complete assignment',timeoutMs:0,nativeCopilot:true,codebaseMemory:false,
  instructions:captureInstructions(root),
  backend:{cli:'copilot',model:testModel.modelId,reasoning:'low'},agent:{role:'developer',name:'Owned role'},
  nativeResume:{provider:'copilot',session,path:journal,invocation:randomUUID(),directory:join(root,'previous')}};
 const manifest=join(directory,'invocation.json');writeFileSync(manifest,JSON.stringify(invocation));
 const execution=promisify(execFile)(process.execPath,[...(rewritten?['--import',pathToFileURL(preload).href]:[]),resolve('src/invocation-worker.ts'),manifest],
  {cwd:root,windowsHide:true,timeout:10000,env:{...process.env,COPILOT_HOME:home}});
 if(success)await execution;else await assert.rejects(execution);
 const result=JSON.parse(readFileSync(join(directory,'result.json'),'utf8'));assert.equal(result.exitCode,success?0:-1);
 if(success)assert.equal(result.failure,undefined);
 else assert.match(result.failure,rewritten?/journal rewrote observed bytes/:/before completing/);
 if(rewritten){
  assert.equal(existsSync(join(directory,'native-completion.json')),false);
  assert.match(readFileSync(join(directory,'native-stop-error.json'),'utf8'),/Owned native child stop was not accepted/);
 }
 const launched=JSON.parse(readFileSync(argumentsFile,'utf8'));assert.equal(launched.session,session);assert.equal(launched.cwd,root);
 assert.ok(readFileSync(join(launched.plugin,'com.github.copilot/extensions/model-observer/extension.mjs'),'utf8').includes(JSON.stringify(session)));
 const output=readFileSync(join(directory,'stdout.log'),'utf8');if(acknowledged)assert.match(output,/new-role-result/);assert.doesNotMatch(output,/Old result|Late old result|Old assignment/);
 if(acknowledged){const checkpoint=JSON.parse(readFileSync(join(directory,'native-checkpoint.json'),'utf8'));assert.equal(checkpoint.session,session);assert.equal(checkpoint.id,id);assert.equal(checkpoint.path,journal);}
 else assert.equal(existsSync(join(directory,'native-checkpoint.json')),false,'Old journal identity is not proof that the replacement joined its assignment');
 // On Linux the check watcher outlives the worker until the job's keeper scans again.
 for(const deadline=Date.now()+5000;inspectWorkerJob(id)>0&&Date.now()<deadline;)await delay(20);
 assert.equal(inspectWorkerJob(id),-1);
 for(const [file,role] of [['started','wrapper'],['child','child']]){const record=JSON.parse(readFileSync(join(directory,file+'.json'),'utf8'));assert.notEqual(readProcessIdentity(record[role+'Pid']),record[role+'Identity']);}
});
