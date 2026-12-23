import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync,spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {processIdentity} from '../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';
import {FactoryStore} from '../src/store.ts';
import {nativeCodexChat,codexResumeSession,publishCodexThread,codexFrontendCommand} from '../src/frontend/codex-frontend.ts';

test('foreground bridge overrides only transport keys and retains native per-server policy',()=>{
 const policy=['-c','mcp_servers.herdr_factory.enabled=false','-c','mcp_servers.herdr_factory.disabled_tools=["factory-answer"]'];
 const command={executable:'native-codex.exe',args:policy},binding=join(tmpdir(),'factory binding.json');
 const actual=codexFrontendCommand(command,binding,{});
 assert.deepEqual(command,{executable:'native-codex.exe',args:policy});
 assert.deepEqual(actual.args.slice(0,policy.length),policy);
 const overrides=actual.args.slice(policy.length).filter((_,index)=>index%2===1);
 assert.deepEqual(overrides.map(value=>value.split('=')[0]),['mcp_servers.herdr_factory.command','mcp_servers.herdr_factory.args']);
 assert.deepEqual(JSON.parse(overrides[1]!.slice(overrides[1]!.indexOf('=')+1)).slice(1),[binding]);
});

test('foreground bridge retains explicit Herdr paths without forwarding unrelated environment or replacing native policy',()=>{
 const policy=['-c','mcp_servers.herdr_factory.enabled=false','-c','mcp_servers.herdr_factory.env_vars=["CUSTOM_SETTING"]'];
 const environment={herdr_core_path:'C:\\custom core\\hc.exe',HERDR_APP_PATH:'C:\\custom app\\herdr-app.exe',UNRELATED_TOKEN:'private-value'};
 const actual=codexFrontendCommand({executable:'codex.exe',args:policy},join(tmpdir(),'binding.json'),environment);
 assert.deepEqual(actual.args.slice(0,policy.length),policy);
 for(const [name,value] of [['HERDR_CORE_PATH',environment.herdr_core_path],['HERDR_APP_PATH',environment.HERDR_APP_PATH]])
  assert.ok(actual.args.includes('mcp_servers.herdr_factory.env.'+name+'='+JSON.stringify(value)),name+' must cross the MCP environment boundary');
 assert.ok(!actual.args.join(' ').includes('UNRELATED_TOKEN'));
 assert.ok(!actual.args.join(' ').includes('private-value'));
});

for(const change of ['retire','replace','layout'])test(`deferred native thread publication respects a concurrent owner ${change}`,async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-publication-')),store=new FactoryStore(join(root,'factory.sqlite'));
 store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID(),inputReady:false};
 const intake=store.createNativeIntake('p',{session:'placeholder',owner});
 let acknowledge!:(thread:string)=>void;
 const publication=new Promise<string>(resolve=>{acknowledge=resolve;}).then(thread=>publishCodexThread(store,intake.id,owner,thread));
 try{
  const changed=store.updateIntake(intake.id,intake.revision,{native:{...intake.native!,owner:{...owner,
   ...(change==='retire'?{retiring:true}:change==='replace'?{token:randomUUID()}:{space:'new-layout'})}}});
  acknowledge('native-thread');
  if(change==='layout'){
   await publication;assert.equal(store.intake(intake.id).native!.owner!.space,'new-layout');
   assert.equal(store.intake(intake.id).native!.session,'native-thread');
  }else{
   await assert.rejects(publication,/retir|owner/i);assert.deepEqual(store.intake(intake.id),changed);
  }
 }finally{store.close();}
});

test('Codex foreground requires the real Herdr PTY before reserving conversation ownership',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-front-'));
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 const store=new FactoryStore(join(root,'factory.sqlite')),project={id:'p',repo:root,target:'main',checks:[]};store.registerProject(project);
 const backend={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
 try{
  const before=store.selection();
  await assert.rejects(nativeCodexChat(store,project,root,{executable:'must-not-launch',args:[]},
   {version:1,roles:{orchestrator:backend,developer:backend,verifier:backend}}),/native Herdr PTY/);
  assert.deepEqual(store.selection(),before);assert.deepEqual(store.intakes(),[]);
 }finally{store.close();}
});

test('a vanished frontend PID cannot release ownership while its verified kernel job still contains processes',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-owner-')),job=randomUUID(),script=join(root,'owned.mjs');
 writeFileSync(script,`import {attachWorkerJob} from ${JSON.stringify(new URL('../src/platform/windows-job.ts',import.meta.url).href)};
 import {processIdentity} from ${JSON.stringify(new URL('../src/platform/process-identity.ts',import.meta.url).href)};
 attachWorkerJob(${JSON.stringify(job)},process.pid,processIdentity(process.pid));console.log('ready');setInterval(()=>{},1000);`);
 const child=spawn(process.execPath,[script],{windowsHide:true,stdio:['ignore','pipe','pipe']});
 const identity=processIdentity(child.pid!)!;const exited=new Promise(resolve=>child.once('exit',resolve));
 const store=new FactoryStore(join(root,'factory.sqlite'));store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 try{
  await new Promise<void>((resolve,reject)=>{child.stdout.once('data',()=>resolve());child.once('error',reject);child.once('exit',()=>reject(Error('Owned fixture exited before readiness')));});
  store.createNativeIntake('p',{session:'native',owner:{pid:process.pid,identity:'stale',token:'fixture',job}});
  assert.equal(store.nativeFrontends('p').length,1,'The owned job is still live despite the stale wrapper identity');
  assert.equal(processIdentity(child.pid!),identity);inspectWorkerJob(job,true);await exited;
  assert.deepEqual(store.nativeFrontends('p'),[]);
 }finally{if(processIdentity(child.pid!)===identity)inspectWorkerJob(job,true);await exited;store.close();}
});

test('failed native startup placeholders cannot poison restart and missing rollouts retain the intake for a fresh session',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-restart-')),store=new FactoryStore(join(root,'factory.sqlite'));
 store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 const backend={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
 try{
  const intake=store.createNativeIntake('p',{session:'placeholder',backend,input:{id:'human',prompt:'Retain this real goal',kind:'message',human:true,intentRevisions:{}}});
  assert.equal(codexResumeSession(store.intake(intake.id).native,backend),undefined);
  const path=join(root,'rollout.jsonl');writeFileSync(path,'native history fixture');
  const published=store.updateIntake(intake.id,intake.revision,{native:{...intake.native!,session:'actual',codexSession:{id:'actual',path}}});
  assert.equal(codexResumeSession(published.native,backend),'actual');
  assert.equal(codexResumeSession(published.native,{...backend,model:'another-codex-model'}),'actual','Same-provider model changes preserve native conversation history');
  assert.equal(codexResumeSession(published.native,{...backend,cli:'copilot'}),undefined,'Foreign providers never inherit native session IDs');
  rmSync(path);
  assert.equal(codexResumeSession(store.intake(intake.id).native,backend),undefined);
  assert.equal(store.intake(intake.id).native!.input!.prompt,'Retain this real goal');
 }finally{store.close();}
});
