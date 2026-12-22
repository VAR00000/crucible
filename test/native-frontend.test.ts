import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {executeFixture,fixtureProcessTimeoutMs} from './fixture-process.ts';
import {once} from 'node:events';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout} from 'node:timers/promises';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {GitDelivery} from '../src/project/git.ts';

import {openNativeFactory} from '../src/frontend/native-tools.ts';
import type {BackendSelection} from '../src/agents/backend-config.ts';
import {claimTestRunner as claimRunnerFor} from './runner-fixture.ts';
import {currentSkillBundleIdentity,skillFreshnessDirectory} from '../src/superagent/skill-freshness.ts';
import {MachineLeases} from '../src/runtime/machine-leases.ts';

const bridge=resolve('src/frontend/native-bridge.ts');

for(const previousCli of ['copilot','codex'])test(`configured Copilot foreground uses its global tuple and owned lifetime after ${previousCli}`,async()=>{
 const f=await fixture(false),home=join(f.root,'copilot'),environment={COPILOT_HOME:home,COPILOT_EXECUTABLE:'must-not-use-env',HC_TERMINAL_ID:'owned-test-terminal',HERDR_APP_PATH:join(f.root,'no-desktop.exe')},release=claimRunnerFor(f.store,environment);
 try{
  const history=join(home,'session-state',f.session);mkdirSync(history,{recursive:true});
  writeFileSync(join(history,'events.jsonl'),JSON.stringify({id:randomUUID(),type:'user.message',data:{content:'Earlier native history'}})+'\n');
  const current=f.store.intake(f.intake.id);
  f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:undefined,
   backend:{cli:previousCli as 'copilot'|'codex',model:'old-native-model',reasoning:'medium'}}});
  f.store.setModelPreference(f.project.id,'orchestrator',{modelId:'project-model-must-not-win',reasoningEffort:'medium'});
  const binding={cli:'copilot',model:testModel.modelId,reasoning:'low'} as const,startup:BackendSelection={configuration:{version:1,roles:{orchestrator:binding,developer:binding,verifier:binding}},
   commands:{copilot:{executable:'qualified-copilot.exe',args:['qualified-prefix']}}};
  const selected=f.store.requestSelection(f.project,startup);f.store.completeSelection(selected.revision,f.project.id);
  const launched=join(f.root,'configured-launch.json');
  const script=`import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
   import {nativeChat} from ${JSON.stringify(new URL('../src/frontend/native-frontend.ts',import.meta.url).href)};
   import childProcess from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';import {writeFileSync} from 'node:fs';
   Object.defineProperty(process.stdin,'isTTY',{value:true});Object.defineProperty(process.stdout,'isTTY',{value:true});
   const spawn=childProcess.spawn;childProcess.spawn=(executable,args,options)=>{writeFileSync(${JSON.stringify(launched)},JSON.stringify({executable,args}));return spawn(process.execPath,['--version'],options);};syncBuiltinESMExports();
   const store=new FactoryStore(${JSON.stringify(join(f.root,'factory.sqlite'))});
   await nativeChat(store,${JSON.stringify(f.project)},${JSON.stringify(f.root)},'unused-cli',${JSON.stringify(f.intake.id)},${JSON.stringify(startup)});store.close();`;
  await executeFixture(process.execPath,['--input-type=module','-e',script],{
   env:{...process.env,...environment}});
  const launch=JSON.parse(readFileSync(launched,'utf8')),native=f.store.intake(f.intake.id).native!;
  assert.equal(launch.executable,'qualified-copilot.exe');assert.equal(launch.args[0],'qualified-prefix');
  assert.equal(launch.args[launch.args.indexOf('--model')+1],testModel.modelId);assert.equal(launch.args[launch.args.indexOf('--reasoning-effort')+1],'low');
  const session=launch.args[launch.args.indexOf('--session-id')+1];
  if(previousCli==='copilot')assert.equal(session,f.session);else assert.notEqual(session,f.session,'Foreign native IDs are never resumed');
  assert.deepEqual(native.backend,binding);assert.ok(native.owner?.job);assert.equal(native.owner.origin,f.intake.id);
  assert.equal(f.store.nativeFrontends(f.project.id).length,0,'The dedicated process exited and closed containment');
  assert.equal(f.store.project(f.project.id).modelPreferences!.orchestrator!.modelId,'project-model-must-not-win');
 }finally{release();f.store.close();}
});

test('an open Orchestrator can await delivery while an exclusive suite runs before the next check',async()=>{
 const f=await fixture(false),home=join(f.root,'copilot');
 const environment={COPILOT_HOME:home,HC_TERMINAL_ID:'owned-test-terminal',HERDR_APP_PATH:join(f.root,'no-desktop.exe'),CRUCIBLE_MACHINE_LEASES:'1'};
 const release=claimRunnerFor(f.store,environment),table=new MachineLeases();
 const ready=join(f.root,'orchestrator-open'),delivery=join(f.root,'delivered'),check=join(f.root,'check');
 mkdirSync(check);
 const initial=f.store.intake(f.intake.id);
 f.store.updateIntake(initial.id,initial.revision,{native:{...initial.native!,owner:undefined}});
 const binding={cli:'copilot',model:testModel.modelId,reasoning:'low'} as const,startup:BackendSelection={configuration:{version:1,
  roles:{orchestrator:binding,developer:binding,verifier:binding}},commands:{copilot:{executable:'mock-copilot.exe',args:[]}}};
 const selected=f.store.requestSelection(f.project,startup);f.store.completeSelection(selected.revision,f.project.id);
 const foreground=`const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(ready)},'open');
   const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(delivery)}))clearInterval(timer);},20);`;
 const script=`import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
   import {nativeChat} from ${JSON.stringify(new URL('../src/frontend/native-frontend.ts',import.meta.url).href)};
   import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
   Object.defineProperty(process.stdin,'isTTY',{value:true});Object.defineProperty(process.stdout,'isTTY',{value:true});
   const spawn=cp.spawn;cp.spawn=(exe,args,options)=>exe==='mock-copilot.exe'?spawn(process.execPath,['-e',${JSON.stringify(foreground)}],options):spawn(exe,args,options);
   syncBuiltinESMExports();
   const store=new FactoryStore(${JSON.stringify(join(f.root,'factory.sqlite'))});
   try{await nativeChat(store,${JSON.stringify(f.project)},${JSON.stringify(f.root)},'unused',${JSON.stringify(f.intake.id)},${JSON.stringify(startup)});}finally{store.close();}`;
 const session=spawn(process.execPath,['--input-type=module','-e',script],{windowsHide:true,stdio:['ignore','ignore','pipe'],env:{...process.env,...environment}});
 const sessionClosed=once(session,'close');
 let sessionError='';session.stderr.setEncoding('utf8').on('data',data=>{sessionError+=data;});
 const checkManifest=join(check,'manifest.json'),ran=join(check,'ran');
 writeFileSync(checkManifest,JSON.stringify({id:randomUUID(),directory:check,cwd:check,checkName:'delivery',executable:process.execPath,timeoutMs:8_000,
  args:['-e',`require('node:fs').writeFileSync(${JSON.stringify(ran)},'passed')`]}));
 const controller=new AbortController();
 const until=async(condition:()=>boolean)=>{
  const deadline=Date.now()+fixtureProcessTimeoutMs;
  while(!condition()){
   assert.ok(Date.now()<deadline,`The fixture condition was not reached within ${fixtureProcessTimeoutMs} ms. ${sessionError}`);
   await setTimeout(30,undefined,{signal:controller.signal});
  }
 };
 const within=async<T>(pending:Promise<T>,ms:number,message:string)=>{
  const timeout=new AbortController();
  try{
   return await Promise.race([pending,setTimeout(ms,undefined,{signal:timeout.signal,ref:false}).then(()=>{throw Error(message);})]);
  }finally{timeout.abort();}
 };
 let worker:ReturnType<typeof spawn>|undefined,workerClosed:Promise<unknown[]>|undefined;
 let suite:Awaited<ReturnType<MachineLeases['acquire']>>|undefined;
 try{
  await Promise.race([until(()=>existsSync(ready)),sessionClosed.then(()=>{throw Error('Orchestrator exited before delivery: '+sessionError);})]);
  suite=await table.acquire({kind:'suite',exclusive:true,waitMs:fixtureProcessTimeoutMs,signal:controller.signal});
  worker=spawn(process.execPath,['src/invocation-worker.ts',checkManifest],{env:{...process.env,...environment},stdio:'ignore',windowsHide:true});
  workerClosed=once(worker,'close');
  const pid=worker.pid;
  void workerClosed.catch(()=>{});
  assert.ok(pid,'The check worker did not start');
  {
   // The suite already opened the private lease table. Poll its queue without rerunning the ACL probe.
   using leases=new DatabaseSync(table.path,{readOnly:true,timeout:5000});
   const waiting=leases.prepare("SELECT 1 FROM leases WHERE pid=? AND work='local' AND acquiredAt IS NULL");
   await Promise.race([until(()=>!!waiting.get(pid)),workerClosed.then(([code,signal])=>{
    throw Error(`The check worker exited before admission (code ${code}, signal ${signal})`);
   })]);
  }
  assert.equal(session.exitCode,null,'the Orchestrator is still waiting for delivery');
  assert.equal(existsSync(ran),false,'the next check is waiting for the running suite');
  assert.ok(table.release(suite.id,suite));
  suite=undefined;
  assert.deepEqual(await within(workerClosed,fixtureProcessTimeoutMs,'The check worker did not exit'),[0,null]);
  assert.ok(existsSync(ran));
  assert.equal(session.exitCode,null);
  writeFileSync(delivery,'');
  assert.deepEqual(await within(sessionClosed,fixtureProcessTimeoutMs,`The Orchestrator did not exit. ${sessionError}`),[0,null]);
 }finally{
  controller.abort();
  try{
   writeFileSync(delivery,'');
   if(suite)table.release(suite.id,suite);
  }finally{
   const childrenClosed=Promise.allSettled([workerClosed,sessionClosed]);
   try{
    await within(childrenClosed,10_000,'Fixture children did not exit after delivery and lease release');
   }catch(error){
    for(const child of [worker,session])if(child?.pid&&child.exitCode===null&&child.signalCode===null)child.kill();
    await within(childrenClosed,10_000,'Fixture children did not close after termination');
    throw error;
   }finally{
    try{release();}finally{f.store.close();}
   }
  }
 }
});

for(const cli of ['copilot','codex'] as const)test(`a delayed ${cli} producer cannot redirect selection or overwrite project settings`,async()=>{
 const f=await fixture();try{
  const initial=f.store.intake(f.intake.id);f.store.updateIntake(initial.id,initial.revision,{native:{...initial.native!,owner:undefined}});
  const binding={cli,model:testModel.modelId,reasoning:'low'},configuration={version:1 as const,roles:{orchestrator:binding,developer:binding,verifier:binding}};
  const command={executable:'must-not-launch',args:[]},startup:BackendSelection={configuration,commands:{[cli]:command}};
  const first=f.store.requestSelection(f.project,startup);f.store.completeSelection(first.revision,f.project.id);const revision=f.store.selection().revision;
  const other={...f.project,id:'q'},next=f.store.requestSelection(other,startup);f.store.completeSelection(next.revision,other.id);
  const selection=f.store.selection(),project=f.store.project(f.project.id),stale={...f.project,checks:[{...f.project.checks[0]!,name:'stale-check-must-not-win'}]};
  const script=`import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
   import {nativeChat} from ${JSON.stringify(new URL('../src/frontend/native-frontend.ts',import.meta.url).href)};
   import {nativeCodexChat} from ${JSON.stringify(new URL('../src/frontend/codex-frontend.ts',import.meta.url).href)};
   Object.defineProperty(process.stdin,'isTTY',{value:true});Object.defineProperty(process.stdout,'isTTY',{value:true});
   const store=new FactoryStore(${JSON.stringify(join(f.root,'factory.sqlite'))});
   try{${cli==='copilot'
    ?`await nativeChat(store,${JSON.stringify(stale)},${JSON.stringify(f.root)},'unused',${JSON.stringify(f.intake.id)},${JSON.stringify(startup)},${revision});`
    :`await nativeCodexChat(store,${JSON.stringify(stale)},${JSON.stringify(f.root)},${JSON.stringify(command)},${JSON.stringify(configuration)},${JSON.stringify(f.intake.id)},${JSON.stringify(startup)},${revision});`}
    throw Error('Stale launch unexpectedly succeeded');}catch(error){if(!/superseded/.test(String(error)))throw error;}finally{store.close();}`;
  await executeFixture(process.execPath,['--input-type=module','-e',script],{
   env:{...process.env,HC_TERMINAL_ID:'owned-test-terminal',HERDR_APP_PATH:join(f.root,'no-desktop.exe')}});
  assert.deepEqual(f.store.selection(),selection);assert.deepEqual(f.store.project(f.project.id),project);
 }finally{f.store.close();}
});
async function fixture(codebaseMemory=true){
  const root=mkdtempSync(join(tmpdir(),'hf-native-front-')),repo=join(root,'repo');mkdirSync(repo);const git=new GitDelivery();
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Test');await git.command(repo,'config','user.email','factory@example.invalid');writeFileSync(join(repo,'README.md'),'Original');await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
  const project={id:'p',repo,target:'main',codebaseMemory,checks:[{name:'docs',kind:'test' as const,executable:process.execPath,args:['--version']}]};
  const store=new FactoryStore(join(root,'factory.sqlite'));store.registerProject(project);const initial=store.createIntake('p','Document the project');
  const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
  const intake=store.updateIntake(initial.id,initial.revision,{pending:false,ready:true,brief:{outcome:caseOutcome('Document','README explains the project.'),acceptance:['README explains the project'],dependencies:[]},native:{session,owner}} as any);
  const binding=join(root,'native.json');writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,bootstrap:'Load factory context.'}));
  return {root,repo,store,intake,session,owner,binding,project,git};
}
async function command(binding:string,name:string,args:unknown={},env:NodeJS.ProcessEnv=process.env){
  const previous=process.env.COPILOT_HOME,factory=openNativeFactory(binding);
  if(env.COPILOT_HOME!==undefined)process.env.COPILOT_HOME=env.COPILOT_HOME;
  try{return await factory.tools.find(tool=>tool.name==='factory-'+name)!.handler(args);}
  finally{factory.close();if(previous===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=previous;}
}

test('factory context can read current skill freshness without presenting a stale bundle as current',async()=>{
  const f=await fixture(false),previous=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=join(f.root,'local-app-data');
  try{
    const directory=skillFreshnessDirectory(f.root);
    mkdirSync(directory,{recursive:true});
    const bundleIdentity=currentSkillBundleIdentity(),checkedAt=new Date(Date.now()-1000).toISOString();
    const report={status:'current',bundleIdentity,checkedAt,sourceIdentities:{release:{alpha:{'SKILL.md':'blob'}}}};
    const read=async()=>JSON.parse((await command(f.binding,'context',{skill_freshness:true})).textResultForLlm);
    writeFileSync(join(directory,'freshness.json'),JSON.stringify({bundle:bundleIdentity,report,lastSuccess:report}));
    const observed=await read();
    assert.deepEqual(observed.report,report);
    assert.ok(observed.lastSuccessAgeMs>=1000);
    writeFileSync(join(directory,'freshness.json'),JSON.stringify({bundle:'previous-bundle',report,lastSuccess:report}));
    const stale=await read();
    assert.equal(stale.status,'unchecked');
    assert.equal(stale.report,undefined);
    assert.deepEqual(stale.lastSuccess,report);
    assert.ok(stale.lastSuccessAgeMs>=1000);
  }finally{
    if(previous===undefined)delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA=previous;
    f.store.close();
  }
});

async function prompt(binding:string,sessionId:string,cwd:string,text:string){
  const child=executeFixture(process.execPath,[bridge,'hook',binding]);child.child.stdin!.end(JSON.stringify({sessionId,cwd,prompt:text}));await child;
}

test('native tools require captured human delegation, retain the settled brief and reject fabricated approval',async()=>{
  const f=await fixture();try{
    let response=await command(f.binding,'delegate',{authorized:true});assert.equal(response.resultType,'failure');assert.deepEqual(f.store.list(),[]);
    await prompt(f.binding,f.session,f.repo,'What is the status?');response=await command(f.binding,'delegate',{authorized:true});assert.equal(response.resultType,'failure');assert.deepEqual(f.store.list(),[]);
    const settled=f.store.intake(f.intake.id);f.store.updateIntake(settled.id,settled.revision,{pending:false,ready:true});
    await prompt(f.binding,f.session,f.repo,'implement');response=await command(f.binding,'delegate');assert.notEqual(response.resultType,'failure',JSON.stringify(response));
    assert.equal(f.store.list().length,1);assert.equal(f.store.list()[0]!.phase,'Queued');assert.equal(f.store.list()[0]!.outcome,f.intake.brief!.outcome);
    assert.equal(await f.git.command(f.repo,'status','--porcelain'),'');
  }finally{f.store.close();}
});

test('continuing an existing assignment never requires a keyword or creates another job',async()=>{
  const f=await fixture();try{
    await prompt(f.binding,f.session,f.repo,'implement');await command(f.binding,'delegate');const assigned=f.store.list()[0]!;
    await prompt(f.binding,f.session,f.repo,'continue the implementation');
    const result=await command(f.binding,'delegate');assert.equal(result.resultType,'success',result.textResultForLlm);
    assert.deepEqual(f.store.list(),[assigned]);
  }finally{f.store.close();}
});

test('native steering is captured from the actual session journal when no prompt hook fires',async()=>{
  const f=await fixture(),home=join(f.root,'copilot'),directory=join(home,'session-state',f.session);mkdirSync(directory,{recursive:true});
  try{
    await prompt(f.binding,f.session,f.repo,'Load factory context.');
    writeFileSync(join(directory,'events.jsonl'),[
      {type:'user.message',id:'bootstrap-event',data:{content:'Load factory context.',delivery:'idle'}},
      {type:'user.message',id:'steering-event',data:{content:'Use JSON in the guide instead.',delivery:'steering'}},
      {type:'user.message',id:'machine-event',data:{content:'implement',delivery:'steering',source:'system'}},
      {type:'user.message',id:'child-event',agentId:'native-helper',data:{content:'Inspect the guide for the parent',delivery:'steering'}},
      {type:'user.message',id:'hook-continuation',data:{content:'Retain the captured human turn using factory-context and factory-answer before ending. Refresh stale context; do not ask the human to repeat an already recorded steering message.',delivery:'idle'}},
    ].map(event=>JSON.stringify(event)).join('\n')+'\n');
    const response=await command(f.binding,'context',{}, {...process.env,COPILOT_HOME:home}),context=JSON.parse(response.textResultForLlm);
    assert.equal(context.intake.native.input.prompt,'Use JSON in the guide instead.');assert.equal(context.intake.native.input.kind,'message');
    await command(f.binding,'context',{}, {...process.env,COPILOT_HOME:home});
    assert.equal(f.store.intake(f.intake.id).messages.filter(item=>item.content==='Use JSON in the guide instead.').length,1,'Journal replay must not duplicate user turns');assert.deepEqual(f.store.list(),[]);
  }finally{f.store.close();}
});

test('a new native Copilot session starts a separate intake while retaining the earlier delegated goal',async()=>{
  const f=await fixture();try{
    await prompt(f.binding,f.session,f.repo,'implement');await command(f.binding,'delegate');const job=f.store.list()[0]!;
    await prompt(f.binding,randomUUID(),f.repo,'A separate documentation goal');
    const result=await command(f.binding,'context'),current=JSON.parse(result.textResultForLlm);
    assert.notEqual(current.intake.id,f.intake.id);assert.equal(current.intake.job,undefined);assert.equal(current.intake.ready,false);assert.equal(f.store.list().length,1);assert.equal(f.store.get(job.id).id,job.id);assert.equal(f.store.nativeFrontends('p').length,1);
  }finally{f.store.close();}
});

test('native context leads with delegated job state without flooding the model with historical conversation',async()=>{
  const f=await fixture();try{
    await prompt(f.binding,f.session,f.repo,'implement');await command(f.binding,'delegate');const current=f.store.intake(f.intake.id);
    f.store.updateIntake(current.id,current.revision,{messages:[...current.messages,...Array.from({length:30},()=>({role:'assistant' as const,content:'Earlier intake: awaiting implementation. '.repeat(100)}))]});
    const response=await command(f.binding,'context'),raw=response.textResultForLlm,context=JSON.parse(raw);
    assert.ok(raw.length<16000,'Current state must fit in a normal tool response despite long retained history');assert.equal(context.delegated,true);assert.equal(context.jobs[0].phase,'Queued');assert.equal(context.intake.id,f.intake.id);
    assert.ok(f.store.intake(f.intake.id).messages.length>30,'Complete history remains retained in the store');
  }finally{f.store.close();}
});

test('requested publication can inspect exact retained validation without flooding ordinary context',async()=>{
  const f=await fixture();try{
    await prompt(f.binding,f.session,f.repo,'implement');await command(f.binding,'delegate');let job=f.store.list()[0]!;
    const candidate=await f.git.command(f.repo,'rev-parse','HEAD');
    const verification={candidate,base:candidate,invocation:'independent-review',directory:join(f.root,'review'),evidence:['Standards: inspected repository rules','Spec: exercised the guide']};
    job=f.store.update(job.id,job.revision,'retained-proof',{candidate,verification,
      evidence:[{candidate,base:candidate,invocation:'check',directory:join(f.root,'check'),check:'guide'}],
      development:[{candidate,invocation:'author',directory:join(f.root,'author'),summary:'Guide',evidence:['Observed before and after'],assumptions:[]}]});
    const ordinary=JSON.parse((await command(f.binding,'context')).textResultForLlm);assert.equal(ordinary.jobs[0].evidence,undefined);
    const detailed=JSON.parse((await command(f.binding,'context',{evidence_for:job.id})).textResultForLlm);
    assert.deepEqual(detailed.jobs[0].evidence,{checks:job.evidence,development:job.development,verification});
    assert.deepEqual(f.store.get(job.id),job,'Reading publication evidence cannot change delivery or source ownership');
    assert.equal((await command(f.binding,'context',{evidence_for:'not-a-current-job'})).resultType,'failure');
  }finally{f.store.close();}
});

test('planning artifacts have a retained location outside target source and active job worktrees',async()=>{
  const f=await fixture();try{
    const before=f.store.intake(f.intake.id),context=JSON.parse((await command(f.binding,'context')).textResultForLlm);
    assert.equal(context.artifactDirectory,join(f.root,'native',f.intake.id,'artifacts'));
    assert.ok(!context.artifactDirectory.startsWith(f.repo));
    mkdirSync(context.artifactDirectory,{recursive:true});writeFileSync(join(context.artifactDirectory,'prototype.html'),'<h1>Exploratory state model</h1>');
    assert.equal(await f.git.command(f.repo,'status','--porcelain'),'');assert.deepEqual(f.store.list(),[]);
    assert.equal(f.store.intake(f.intake.id).notes,before.notes);
    const reopened=JSON.parse((await command(f.binding,'context')).textResultForLlm);assert.equal(reopened.artifactDirectory,context.artifactDirectory);
    assert.ok(existsSync(join(reopened.artifactDirectory,'prototype.html')));
  }finally{f.store.close();}
});

test('native startup resumes an unanswered retained human turn instead of replacing it with bootstrap',async()=>{
  const f=await fixture();try{
    await prompt(f.binding,f.session,f.repo,'implement');await command(f.binding,'delegate');
    const pending=f.store.requestIntakeMessage(f.intake.id,'/stauts');
    f.store.updateIntake(pending.id,pending.revision,{native:{...pending.native!,input:undefined}});
    await prompt(f.binding,f.session,f.repo,'Load factory context.');const current=f.store.intake(f.intake.id);
    assert.equal(current.native!.input!.prompt,'/stauts');assert.equal(current.native!.input!.completed,false);assert.equal(current.native!.input!.recorded,true);assert.equal(f.store.list().length,1);
  }finally{f.store.close();}
});

for(const cli of ['copilot','claude'] as const)test(`${cli} Orchestrator launch attaches or excludes profile MCP servers, records them, and removes its temp file on exit (#855)`,async()=>{
 const f=await fixture(false),home=join(f.root,'owner home');mkdirSync(join(home,'.copilot'),{recursive:true});
 const environment={HOME:home,USERPROFILE:home,COPILOT_HOME:join(home,'.copilot'),HC_TERMINAL_ID:'owned-test-terminal',HERDR_APP_PATH:join(f.root,'no-desktop.exe'),TMPDIR:join(f.root,'scratch dir')};
 mkdirSync(environment.TMPDIR);
 writeFileSync(join(home,'.claude.json'),JSON.stringify({mcpServers:{azure:{command:'azure-mcp'},deployer:{command:'deploy'}}}));
 writeFileSync(join(home,'.copilot','mcp-config.json'),JSON.stringify({mcpServers:{azure:{command:'azure-mcp'},deployer:{command:'deploy'}}}));
 const release=claimRunnerFor(f.store,environment);
 try{
  const current=f.store.intake(f.intake.id);f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:undefined}});
  const binding={cli,model:testModel.modelId,reasoning:'low'} as const,startup:BackendSelection={configuration:{version:1,roles:{orchestrator:binding,developer:binding,verifier:binding}},
   commands:{[cli]:{executable:'qualified-'+cli+'.exe',args:[]}}};
  const selected=f.store.requestSelection(f.project,startup);f.store.completeSelection(selected.revision,f.project.id);
  const project={...f.project,environments:[{name:'staging',purpose:'Staging',level:'unattended',probe:{executable:'node',args:['-e','0']},
   tools:[{name:'azure',kind:'mcp',access:'read'},{name:'absent',kind:'mcp',access:'read'},{name:'deployer',kind:'mcp',access:'write'}]}]};
  const launched=join(f.root,'launch.json');
  const script=`import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
   import {nativeChat} from ${JSON.stringify(new URL('../src/frontend/native-frontend.ts',import.meta.url).href)};
   import childProcess from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';import {existsSync,readFileSync,writeFileSync} from 'node:fs';
   Object.defineProperty(process.stdin,'isTTY',{value:true});Object.defineProperty(process.stdout,'isTTY',{value:true});
   const spawn=childProcess.spawn;childProcess.spawn=(executable,args,options)=>{
    const file=args.find((arg,index)=>args[index-1]==='--mcp-config'&&arg.includes('crucible-env-mcp-')),ours=!!file;
    writeFileSync(${JSON.stringify(launched)},JSON.stringify({executable,args,file:ours?file:undefined,existed:ours&&existsSync(file),servers:ours?Object.keys(JSON.parse(readFileSync(file,'utf8')).mcpServers):undefined}));
    return spawn(process.execPath,['--version'],options);};syncBuiltinESMExports();
   const store=new FactoryStore(${JSON.stringify(join(f.root,'factory.sqlite'))});
   await nativeChat(store,${JSON.stringify(project)},${JSON.stringify(f.root)},'unused-cli',${JSON.stringify(f.intake.id)},${JSON.stringify(startup)});store.close();`;
  await executeFixture(process.execPath,['--input-type=module','-e',script],{env:{...process.env,...environment}});
  const launch=JSON.parse(readFileSync(launched,'utf8'));
  const recorded=JSON.parse(readFileSync(join(f.root,'native',f.intake.id,'binding.json'),'utf8')).environmentMcp;
  assert.deepEqual(recorded,{attached:['azure'],unavailable:['absent']},'the planning turn reads what the launch recorded');
  if(cli==='copilot'){
   assert.ok(launch.args.includes('--disable-mcp-server=deployer')&&launch.args.includes('--disable-mcp-server=absent'));
   assert.ok(!launch.args.includes('--disable-mcp-server=azure')&&!launch.args.some((arg:string)=>arg.includes('mcp-config')));
  }else{
   assert.equal(launch.existed,true);assert.deepEqual(launch.servers,['azure']);assert.ok(launch.args.includes('--strict-mcp-config'));
   assert.ok(launch.file.startsWith(process.platform==='win32'?join(home,'AppData','Local','Temp'):environment.TMPDIR)&&launch.file.includes(' '),'the file lives in the platform scratch root: TMPDIR, or the user profile on Windows');
   assert.equal(existsSync(launch.file),false,'the credential file is removed when the session exits');
  }
 }finally{release();f.store.close();}
});

test('the context environments line uses the servers recorded at launch, not the live owner configuration (#855)',async()=>{
 const f=await fixture(false),home=join(f.root,'live home');mkdirSync(home);
 const saved={HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,COPILOT_HOME:process.env.COPILOT_HOME};
 try{
  f.store.registerProject({...f.project,environments:[{name:'staging',purpose:'Staging',level:'unattended',probe:{executable:'node',args:['-e','0']},
   tools:[{name:'azure',kind:'mcp',access:'read'},{name:'absent',kind:'mcp',access:'read'}]}]} as any);
  mkdirSync(join(home,'.copilot'));writeFileSync(join(home,'.copilot','mcp-config.json'),JSON.stringify({mcpServers:{azure:{command:'x'},absent:{command:'y'}}}));
  Object.assign(process.env,{HOME:home,USERPROFILE:home,COPILOT_HOME:join(home,'.copilot')});
  const line=async()=>JSON.parse((await command(f.binding,'context')).textResultForLlm).environments as string;
  const binding=JSON.parse(readFileSync(f.binding,'utf8'));
  writeFileSync(f.binding,JSON.stringify({...binding,environmentMcp:{attached:['azure'],unavailable:['absent']}}));
  assert.match(await line(),/azure \(mcp\), absent \(mcp, unavailable in this session \(not configured/,'live config offers both, the launch record wins');
  // The unavailable set follows the current profile: a server absent from the launch's attached list is unavailable, whatever the record's own unavailable list says.
  writeFileSync(f.binding,JSON.stringify({...binding,environmentMcp:{attached:['azure'],unavailable:[]}}));
  assert.match(await line(),/azure \(mcp\), absent \(mcp, unavailable in this session/);
  writeFileSync(f.binding,JSON.stringify(binding));
  assert.match(await line(),/azure \(mcp, unavailable in this session/,'a binding without a launch record claims nothing is attached');
 }finally{for(const [key,value] of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}f.store.close();}
});
