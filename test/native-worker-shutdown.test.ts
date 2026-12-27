import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {setTimeout} from 'node:timers/promises';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';

/** Runs the wrapper with a native journal and process double until it has recorded its result: no provider or model is invoked. */
async function nativeRole(answer:string,end:string,observe:(root:string,directory:string)=>void,role:'developer'|'verifier'='developer'){
 const root=mkdtempSync(join(tmpdir(),'hf-native-shutdown-')),id=crypto.randomUUID();
 const directory=join(root,'invocation');mkdirSync(directory);
 const cli=join(root,'native-double.cjs');
 writeFileSync(cli,`const fs=require('node:fs'),path=require('node:path');
 const args=process.argv.slice(2),session=args[args.indexOf('--session-id')+1],prompt=args[args.indexOf('-i')+1];
 const name=args[args.indexOf('--name')+1];
 if(name.includes(String.fromCharCode(34)))process.exit(1);
 fs.writeFileSync(path.join(process.cwd(),'native-name.txt'),name);
 const dir=path.join(process.env.COPILOT_HOME,'session-state',session);fs.mkdirSync(dir,{recursive:true});
 const events=[['session.start',{sessionId:session,copilotVersion:'1.0.105',context:{cwd:process.cwd()}}],
 ['user.message',{content:prompt}],${answer}];
 fs.writeFileSync(path.join(dir,'events.jsonl'),events.map(([type,data])=>JSON.stringify({type,data})).join('\\n')+'\\n');
 ${end}`);
 const manifest=join(directory,'invocation.json');
 writeFileSync(manifest,JSON.stringify({id,directory,cwd:root,executable:process.execPath,args:[cli],stdin:'fixture assignment',agent:{role,name:'Developer: Repair "README.md"'},nativeCopilot:true,codebaseMemory:false,timeoutMs:0,
  instructions:captureInstructions(root)}));
 const wrapper=spawn(process.execPath,[fileURLToPath(new URL('../src/invocation-worker.ts',import.meta.url)),manifest],{
  env:{...process.env,COPILOT_HOME:join(root,'copilot'),HERDR_CORE_PATH:process.execPath,HC_TERMINAL_ID:'test-no-input'},windowsHide:true,stdio:'ignore'});
 const identity=processIdentity(wrapper.pid!);
 try{
  const deadline=Date.now()+8000;
  while(!existsSync(join(directory,'result.json'))&&Date.now()<deadline)await setTimeout(50);
  observe(root,directory);
 }finally{
  if(existsSync(join(directory,'containment.json')))inspectWorkerJob(id,true);
  else if(processIdentity(wrapper.pid!)===identity)wrapper.kill();
  for(let i=0;i<50&&processIdentity(wrapper.pid!)===identity;i++)await setTimeout(20);
  assert.notEqual(processIdentity(wrapper.pid!),identity,'owned wrapper must stop');
 }
}

test('completed native worker stops its owned child without terminal input',()=>nativeRole(
 `['assistant.message',{content:JSON.stringify({waiting:{kind:'external',reason:'fixture',resumeCondition:'fixture',evidence:['fixture']}})}],['assistant.turn_end',{}]`,
 'setInterval(()=>{},1000);',(root,directory)=>{
  assert.ok(existsSync(join(directory,'result.json')),'completion must not depend on typing /exit into a terminal');
  assert.ok(existsSync(join(directory,'native-completion.json')),'acknowledged role result must be retained independently of process exit');
  const result=JSON.parse(readFileSync(join(directory,'result.json'),'utf8'));
  assert.equal(result.exitCode,0,JSON.stringify(result));
  assert.equal(readFileSync(join(root,'native-name.txt'),'utf8'),'Developer: Repair README.md');
  const child=JSON.parse(readFileSync(join(directory,'child.json'),'utf8'));
  assert.notEqual(processIdentity(child.childPid),child.childIdentity);
 }));

test('a Copilot role whose process the system ended counts as vanished; one that ends by itself keeps its failure (#1115)',async()=>{
 const partial=`['assistant.message',{content:'Reading the brief.'}]`;
 for(const [end,code,words,role] of [
  ["setTimeout(()=>{if(process.platform==='win32')process.exit(-1073741819);else process.kill(process.pid,'SIGKILL');},300);",'ROLE_PROCESS_KILLED',/^Copilot CLI was ended from outside before it gave a result \((SIGKILL|0xC0000005)\)$/],
  ['setTimeout(()=>process.exit(1),300);',undefined,/^Native worker exited before completing its assigned turn$/],
  // A Verifier only reads, so one that ends without a verdict runs again whatever its exit code says.
  ['setTimeout(()=>process.exit(143),300);','ROLE_PROCESS_KILLED',/^Copilot CLI ended before it gave a result \(exit code 143\)$/,'verifier']] as const)
  await nativeRole(partial,end,(_root,directory)=>{
   const result=JSON.parse(readFileSync(join(directory,'result.json'),'utf8'));
   assert.equal(result.failureCode,code);assert.match(result.failure,words);
  },role);
});
