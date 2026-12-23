import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,rmSync,mkdirSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {assertCopilotCodingInvocation,assertStoppedCopilotAttempt} from './live/copilot-coding-policy.ts';
import type {Invocation} from '../src/agents/herdr.ts';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {processIdentity} from '../src/platform/process-identity.ts';

test('coding qualification distinguishes model roles from tool checks and rejects mixed or incomplete launches',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-coding-policy-')),executable=join(root,'copilot.exe');writeFileSync(executable,'pinned');
 t.after(()=>{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});});
 const policy={executable,policyRoot:root};
 const tool:Invocation={id:'check',directory:root,cwd:root,executable:process.execPath,args:['--version']};
 assertCopilotCodingInvocation(tool,policy);
 const prefix=['--no-auto-update','--plugin-dir',join(root,'test-model-policy')],model=['--model',testModel.modelId,'--reasoning-effort','low'];
 const role:Invocation={...tool,executable,nativeCopilot:true,backend:{cli:'copilot',model:testModel.modelId,reasoning:'low'},
  backendCommand:{executable,args:prefix},args:[...prefix,...model]};
 assertCopilotCodingInvocation(role,policy);
 for(const patch of [
  {nativeCopilot:false}, {backend:undefined}, {backendCommand:undefined},
  {backend:{cli:'codex' as const,model:testModel.modelId,reasoning:'low'}},
  {backend:{cli:'copilot' as const,model:testModel.modelId,reasoning:'high'}},
  {executable:process.execPath},
  {backendCommand:{executable,args:[]}},
  {args:model},
  {args:['--no-auto-update','--plugin-dir',join(root,'foreign-policy'),...model]},
  {args:['--model','gpt-6.1-sol','--reasoning-effort','low']},
 ])assert.throws(()=>assertCopilotCodingInvocation({...role,...patch},policy));
 assert.throws(()=>assertCopilotCodingInvocation({...tool,agent:{role:'developer',name:'Developer'}},policy));
});

test('a pre-checkpoint exclusion requires a stopped real owner, exact canonical history and no assignment request',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-unstarted-audit-')),directory=join(root,'attempt'),home=join(root,'home'),session='11111111-1111-4111-8111-111111111111';
 mkdirSync(directory);mkdirSync(join(home,'session-state',session),{recursive:true});
 t.after(()=>{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});});
 const path=join(home,'session-state',session,'events.jsonl'),id='22222222-2222-4222-8222-222222222222';
 const prefix=JSON.stringify({type:'session.start',timestamp:'2026-01-01T00:00:00.000Z',data:{sessionId:session,
  selectedModel:testModel.modelId,reasoningEffort:'low',context:{cwd:root}}})+'\n';writeFileSync(path,prefix);
 const policy={executable:process.execPath,policyRoot:root,home},args=['--no-auto-update','--plugin-dir',join(root,'test-model-policy')];
 const spec:Invocation={id,directory,cwd:root,executable:process.execPath,nativeCopilot:true,backend:{cli:'copilot',model:testModel.modelId,reasoning:'low'},
  backendCommand:{executable:process.execPath,args},args:[...args,'--model',testModel.modelId,'--reasoning-effort','low'],
  nativeResume:{provider:'copilot',session,path,invocation:session,directory:root}};
 writeFileSync(join(directory,'invocation.json'),JSON.stringify(spec));writeFileSync(join(directory,'stdout.log'),'');
 const proof={id,session,journalLength:Buffer.byteLength(prefix),journalHash:createHash('sha256').update(prefix).digest('hex')};
 const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
 const ended=new Promise(resolve=>child.once('exit',resolve));
 try{
  const identity=processIdentity(child.pid!);
  const owner={id,wrapperPid:child.pid,wrapperIdentity:identity,childPid:child.pid,childIdentity:identity,startedAt:new Date().toISOString()};
  for(const file of ['started.json','child.json'])writeFileSync(join(directory,file),JSON.stringify(owner));
  assert.throws(()=>assertStoppedCopilotAttempt(directory,policy,proof));
  assert.equal(processIdentity(child.pid!),identity);child.kill();await ended;
  assertStoppedCopilotAttempt(directory,policy,proof);
  assert.throws(()=>assertStoppedCopilotAttempt(directory,policy,{...proof,journalHash:'0'.repeat(64)}));
  assert.throws(()=>assertStoppedCopilotAttempt(directory,policy,{...proof,id:session}));
  writeFileSync(join(directory,'stdout.log'),'unexpected output');assert.throws(()=>assertStoppedCopilotAttempt(directory,policy,proof));
  writeFileSync(join(directory,'stdout.log'),'');writeFileSync(path,prefix+JSON.stringify({type:'user.message',data:{content:'Execute '+id}})+'\n');
  assert.throws(()=>assertStoppedCopilotAttempt(directory,policy,proof));
 }finally{
  // The ChildProcess owns the Windows process handle even if identity/publication failed.
  if(child.exitCode===null&&child.signalCode===null){child.kill();await ended;}
 }
});
