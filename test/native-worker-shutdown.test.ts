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

test('completed native worker stops its owned child without terminal input',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-native-shutdown-')),id=crypto.randomUUID();
 const directory=join(root,'invocation');mkdirSync(directory);
 const cli=join(root,'native-double.cjs');
 // Native journal/process double: no provider or model is invoked.
 writeFileSync(cli,`const fs=require('node:fs'),path=require('node:path');
 const args=process.argv.slice(2),session=args[args.indexOf('--session-id')+1],prompt=args[args.indexOf('-i')+1];
 const name=args[args.indexOf('--name')+1];
 if(name.includes(String.fromCharCode(34)))process.exit(1);
 fs.writeFileSync(path.join(process.cwd(),'native-name.txt'),name);
 const dir=path.join(process.env.COPILOT_HOME,'session-state',session);fs.mkdirSync(dir,{recursive:true});
 const events=[['session.start',{sessionId:session,copilotVersion:'1.0.105',context:{cwd:process.cwd()}}],
 ['user.message',{content:prompt}],['assistant.message',{content:JSON.stringify({waiting:{kind:'external',reason:'fixture',resumeCondition:'fixture',evidence:['fixture']}})}],['assistant.turn_end',{}]];
 fs.writeFileSync(path.join(dir,'events.jsonl'),events.map(([type,data])=>JSON.stringify({type,data})).join('\\n')+'\\n');
 setInterval(()=>{},1000);`);
 const manifest=join(directory,'invocation.json');
 writeFileSync(manifest,JSON.stringify({id,directory,cwd:root,executable:process.execPath,args:[cli],stdin:'fixture assignment',agent:{role:'developer',name:'Developer: Repair "README.md"'},nativeCopilot:true,codebaseMemory:false,timeoutMs:0,
  instructions:captureInstructions(root)}));
 const wrapper=spawn(process.execPath,[fileURLToPath(new URL('../src/invocation-worker.ts',import.meta.url)),manifest],{
  env:{...process.env,COPILOT_HOME:join(root,'copilot'),HERDR_CORE_PATH:process.execPath,HC_TERMINAL_ID:'test-no-input'},windowsHide:true,stdio:'ignore'});
 const identity=processIdentity(wrapper.pid!);
 try{
  const deadline=Date.now()+8000;
  while(!existsSync(join(directory,'result.json'))&&Date.now()<deadline)await setTimeout(50);
  assert.ok(existsSync(join(directory,'result.json')),'completion must not depend on typing /exit into a terminal');
  assert.ok(existsSync(join(directory,'native-completion.json')),'acknowledged role result must be retained independently of process exit');
  const result=JSON.parse(readFileSync(join(directory,'result.json'),'utf8'));
  assert.equal(result.exitCode,0,JSON.stringify(result));
  assert.equal(readFileSync(join(root,'native-name.txt'),'utf8'),'Developer: Repair README.md');
  const child=JSON.parse(readFileSync(join(directory,'child.json'),'utf8'));
  assert.notEqual(processIdentity(child.childPid),child.childIdentity);
 }finally{
  if(existsSync(join(directory,'containment.json')))inspectWorkerJob(id,true);
  else if(processIdentity(wrapper.pid!)===identity)wrapper.kill();
  for(let i=0;i<50&&processIdentity(wrapper.pid!)===identity;i++)await setTimeout(20);
  assert.notEqual(processIdentity(wrapper.pid!),identity,'owned wrapper must stop');
 }
});
