import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {sameBackendCommand,sameBackendSelection} from '../src/agents/backend-config.ts';
import {FactoryStore} from '../src/store.ts';
import {GitDelivery} from '../src/project/git.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {resolveAdmissionBackend,retainedIntakeBackend} from '../src/agents/backend-startup.ts';
import {configureStartupBackend,prepareStartupBackend} from '../src/work/startup-backend.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import type {BackendConfiguration} from '../src/agents/backend-config.ts';
import {Connection,WorkflowClient} from '@temporalio/client';
import {rememberProjectFile} from '../src/dashboard/dashboard-actions.ts';
import {fakeTrackerTools} from './fake-tracker.ts';

test('legacy startup rejects a mismatched live Runner before publishing selection or inspecting a provider',async()=>{
 const f=await fixture(),old=process.env.COPILOT_HOME,oldCli=process.env.TEMPORAL_CLI;
 try{
  const before=f.store.selection();process.env.COPILOT_HOME=join(f.state,'different-native-home');
  const token='ghp_'+'a'.repeat(32);
  process.env.TEMPORAL_CLI=join(f.state,token,'temporal.exe');
  await assert.rejects(prepareStartupBackend(f.store,f.project,f.state,undefined),(error:Error)=>{
   assert.match(error.message,/different native launch environment/);
   assert.match(error.message,/COPILOT_HOME.*worker.*caller.*different-native-home/);
   assert.match(error.message,/TEMPORAL_CLI.*worker.*caller.*credential redacted/);
   assert.ok(!error.message.includes(token));
   assert.ok(readFileSync(join(f.state,'worker.log'),'utf8').includes('different-native-home'));
   return true;
  });
  assert.deepEqual(f.store.selection(),before);assert.equal(f.store.runnerIsAlive(),true);
 }finally{
  if(old===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=old;
  if(oldCli===undefined)delete process.env.TEMPORAL_CLI;else process.env.TEMPORAL_CLI=oldCli;
  f.close();
 }
});

async function fixture(claimRunner=true){
 const state=mkdtempSync(join(tmpdir(),'hf-backend-startup-')),git=new GitDelivery();await git.command(state,'init','-b','main');
 const project={id:'p',repo:state,target:'main',checks:[]},store=new FactoryStore(join(state,'factory.sqlite'));store.registerProject(project);
 const release=claimRunner?store.claimRunner():()=>{},binding={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
 const configuration:BackendConfiguration={version:1,roles:{orchestrator:binding,developer:binding,verifier:binding}};
 const qualified=async()=>({catalogs:[],executables:{codex:'qualified-codex.exe'}});
 return {state,git,project,store,configuration,qualified,close(){release();store.close();if(!claimRunner)rmSync(state,{recursive:true,force:true});}};
}

for(const command of ['chat','intake'])test(`public ${command} rejects invalid global configuration before project setup or runtime state creation`,async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-public-backend-')),app=join(root,'appdata'),state=join(root,'must-not-create');
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 mkdirSync(join(app,'herdr-factory'),{recursive:true});writeFileSync(join(app,'herdr-factory','config.json'),'not valid json');
 const message=join(root,'message.txt');
 if(command==='intake')writeFileSync(message,'Plan the fixture.');
 const args=[command,join(root,'missing-project.json'),command==='chat'?'--plain':message,'--state',state];
 await assert.rejects(promisify(execFile)(process.execPath,[resolve('src/cli.ts'),...args],
  {cwd:root,windowsHide:true,env:{...process.env,LOCALAPPDATA:app},timeout:5000}),{stderr:/Invalid backend configuration/});
 assert.equal(existsSync(state),false);
});

test('local-run preparation qualifies the backend before publishing a selection or starting a daemon',async()=>{
 const f=await fixture();try{
  const before=f.store.selection(),runner=f.store.runnerOwner();
  const backend=await prepareStartupBackend(f.store,f.project,f.state,f.configuration,{inspect:f.qualified});
  assert.deepEqual(backend,{configuration:f.configuration,commands:{codex:{executable:'qualified-codex.exe',args:[]}}});
  assert.deepEqual(f.store.selection(),before);assert.deepEqual(f.store.runnerOwner(),runner);assert.deepEqual(f.store.list(),[]);
 }finally{f.close();}
});

test('yolo is bound to the selected executable command and normal startup removes it',async()=>{
 const f=await fixture();try{
  const enabled=await prepareStartupBackend(f.store,f.project,f.state,f.configuration,{inspect:f.qualified,yolo:true});
  assert.deepEqual(enabled!.commands.codex,{executable:'qualified-codex.exe',args:['--yolo']});
  const normal=await prepareStartupBackend(f.store,f.project,f.state,f.configuration,{inspect:f.qualified});
  assert.deepEqual(normal!.commands.codex,{executable:'qualified-codex.exe',args:[]});
  assert.deepEqual(f.store.list(),[]);
 }finally{f.close();}
});

test('secondary assignment admission inherits the active launch instead of silently dropping its permissions',async()=>{
 const f=await fixture(false);try{
  const backend={configuration:f.configuration,commands:{codex:{executable:'qualified-codex.exe',args:['--yolo']}}};
  const selected=f.store.requestSelection(f.project,backend);f.store.completeSelection(selected.revision,f.project.id);
  const before=f.store.selection();
  const actual=await prepareStartupBackend(f.store,f.project,f.state,f.configuration,{inspect:f.qualified,inheritSelection:true});
  assert.deepEqual(actual,backend,'Recovery submission must retain the explicitly selected launch policy');
  const normal=await prepareStartupBackend(f.store,f.project,f.state,f.configuration,{inspect:f.qualified});
  assert.deepEqual(normal?.commands.codex?.args,[],'A normal human startup still restores native defaults');
  assert.deepEqual(f.store.selection(),before);assert.deepEqual(f.store.list(),[]);
  const switched={version:1 as const,roles:{...f.configuration.roles,developer:{...f.configuration.roles.developer,model:'another-model'}}};
  const fresh=await prepareStartupBackend(f.store,f.project,f.state,switched,{inspect:f.qualified,inheritSelection:true});
  assert.deepEqual(fresh?.configuration,switched,'A project file that names another model is not silently replaced by the active launch');
 }finally{f.close();}
});

test('secondary admission preserves strict launch overrides and honors an explicit permission change',async()=>{
 const f=await fixture(false);try{
  const args=['-c','model_catalog_json="guarded-model.json"','--yolo'];
  const backend={configuration:f.configuration,commands:{codex:{executable:'qualified-codex.exe',args}}};
  const selected=f.store.requestSelection(f.project,backend);f.store.completeSelection(selected.revision,f.project.id);
  const normal=await prepareStartupBackend(f.store,f.project,f.state,f.configuration,{inspect:f.qualified,inheritSelection:true,yolo:false});
  assert.deepEqual(normal?.commands.codex?.args,args.slice(0,2));
  assert.deepEqual(normal?.configuration,backend.configuration);
  assert.deepEqual(f.store.selection().backend,backend,'Assignment override does not rewrite the active launch');
 }finally{f.close();}
});

test('settled Temporal intake applies an explicit permission override to its next captured turn',async()=>{
 const f=await fixture(false);try{
  const args=['-c','model_catalog_json="guarded-model.json"','--yolo'];
  const backend={configuration:f.configuration,commands:{codex:{executable:'qualified-codex.exe',args}}};
  const intake=f.store.createIntake(f.project.id,'First turn',{backend});
  const settled=f.store.updateIntake(intake.id,intake.revision,{pending:false});
  const next=f.store.requestIntakeMessage(settled.id,'Next turn',{revision:settled.revision,backend:retainedIntakeBackend(settled,false)});
  assert.deepEqual(next.temporalBackend?.commands.codex?.args,args.slice(0,2));
  assert.deepEqual(next.temporalBackend?.configuration,backend.configuration);
  assert.deepEqual(settled.temporalBackend,backend,'The settled turn capture remains immutable');
  assert.deepEqual(retainedIntakeBackend({...next,pending:false},true),backend);
 }finally{f.close();}
});

test('pending Temporal intake retries retain their captured permissions and reject changes',async()=>{
 const f=await fixture(false);try{
  const backend={configuration:f.configuration,commands:{codex:{executable:'qualified-codex.exe',args:['--yolo']}}};
  const intake=f.store.createIntake(f.project.id,'Retained turn',{backend});
  const before=f.store.intake(intake.id);
  assert.deepEqual(retainedIntakeBackend(intake),backend);
  assert.deepEqual(retainedIntakeBackend(intake,true),backend);
  assert.throws(()=>retainedIntakeBackend(intake,false),/pending.*permissions/i);
  assert.throws(()=>retainedIntakeBackend({...intake,temporalBackend:null},true),/pending.*permissions/i);
  assert.deepEqual(f.store.intake(intake.id),before);
 }finally{f.close();}
});

test('a secondary assignment cannot inherit permissions from another project or an unfinished selection',async()=>{
 const f=await fixture(false);try{
  const backend={configuration:f.configuration,commands:{codex:{executable:'qualified-codex.exe',args:['--yolo']}}};
  const selected=f.store.requestSelection({...f.project,id:'other'},backend);f.store.completeSelection(selected.revision,'other');
  const normal=await prepareStartupBackend(f.store,f.project,f.state,f.configuration,{inspect:f.qualified,inheritSelection:true});
  assert.deepEqual(normal?.commands.codex?.args,[]);
  f.store.requestSelection(f.project,backend);
  await assert.rejects(prepareStartupBackend(f.store,f.project,f.state,f.configuration,{inspect:f.qualified,inheritSelection:true}),/selection.*reconcil/i);
 }finally{f.close();}
});

test('invalid provider preflight and unsafe foreground ownership cannot mutate startup selection or the old session',async()=>{
 const f=await fixture(false);try{
  const intake=f.store.createNativeIntake(f.project.id,{session:randomUUID(),owner:{pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()}});
  const before=f.store.selection(),native=f.store.intake(intake.id),runner=f.store.runnerOwner();
  await assert.rejects(configureStartupBackend(f.store,f.project,f.state,'unused',f.configuration,{native:false,inspect:async()=>{throw Error('Provider capability unavailable');}}),/capability unavailable/);
  assert.deepEqual(f.store.selection(),before);assert.deepEqual(f.store.intake(intake.id),native);
  await assert.rejects(configureStartupBackend(f.store,f.project,f.state,'unused',f.configuration,{native:false,inspect:f.qualified}),/containment/);
  assert.deepEqual(f.store.selection(),before);assert.deepEqual(f.store.intake(intake.id),native);assert.deepEqual(f.store.runnerOwner(),runner);
 }finally{f.close();}
});

test('unsupported foreground prerequisites and native-to-plain mode fail before provider probing or retirement',async()=>{
 const f=await fixture(false);try{
  const intake=f.store.createNativeIntake(f.project.id,{session:randomUUID(),owner:{pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()}});
  const before=f.store.selection(),native=f.store.intake(intake.id);let probes=0;
  const inspect=async()=>{probes++;return f.qualified();};
  await assert.rejects(configureStartupBackend(f.store,f.project,f.state,'unused',f.configuration,{native:true,inspect}),/Herdr PTY/);
  await assert.rejects(configureStartupBackend(f.store,{...f.project,concurrency:1},f.state,'unused',f.configuration,{native:true,inspect}),/capacity|slot/i);
  await assert.rejects(configureStartupBackend(f.store,f.project,f.state,'unused',f.configuration,{native:false,intake:intake.id,inspect}),/controlled|plain/i);
  assert.equal(probes,0);assert.deepEqual(f.store.selection(),before);assert.deepEqual(f.store.intake(intake.id),native);
 }finally{f.close();}
});

test('current worker permissions replace retained ones, an empty host list included, and count as a different launch',async()=>{
 const f=await fixture(false);try{
  const backend={configuration:f.configuration,commands:{codex:{executable:'qualified-codex.exe',args:[],network:['pypi.org'],approvalWaitMinutes:10}}};
  const selected=f.store.requestSelection(f.project,backend);f.store.completeSelection(selected.revision,f.project.id);
  const cleared=await prepareStartupBackend(f.store,f.project,f.state,f.configuration,{inspect:f.qualified,inheritSelection:true,yolo:false,
   permissions:{network:[],approvalWaitMinutes:30}});
  assert.deepEqual(cleared?.commands.codex,{executable:'qualified-codex.exe',args:[],approvalWaitMinutes:30},'removing the grant removes the host');
  assert.equal(sameBackendSelection(backend,cleared),false);
  assert.equal(sameBackendCommand(backend.commands.codex,cleared!.commands.codex),false);
  // An older capture without the fields equals the defaults.
  assert.equal(sameBackendCommand({executable:'x',args:[]},{executable:'x',args:[],network:[],approvalWaitMinutes:30}),true);
 }finally{f.close();}
});

for(const scenario of ['explicit','legacy','legacy-external','legacy-mismatch','rejected','raced','override','missing-file'] as const)test(`common admission ${scenario} intake`,async t=>{
 const f=await fixture(false);
 const app=join(f.state,'app');
 const oldApp=process.env.LOCALAPPDATA;
 process.env.LOCALAPPDATA=app;
 t.after(()=>{if(oldApp===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=oldApp;f.close();});
 const {delegateTemporalIntake}=await import(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href);
 const {loadProject}=await import('../src/project/project.ts');
 const config=join(f.project.repo,'.factory','project.json'),explicit=join(f.state,'custom.json');
 mkdirSync(join(f.project.repo,'.factory'));
 const captured={configuration:f.configuration,commands:{codex:{executable:'qualified-codex.exe',args:['--yolo'],network:['old.example'],approvalWaitMinutes:5}}};
 const updated={...f.configuration.roles.developer,model:'updated-model',reasoning:'medium'};
 const configuration={...f.configuration,roles:{...f.configuration.roles,developer:updated}};
 const projectDoc={...f.project,checks:[{name:'check',executable:process.execPath,args:['--version']}]};
 const writeConfig=(file:string,permissions:object)=>writeFileSync(file,JSON.stringify({...projectDoc,backend:{roles:configuration.roles},permissions}));
 writeConfig(config,{yolo:false,network:['fallback.example'],approvalWaitMinutes:21});
 writeConfig(explicit,{yolo:false,network:[],approvalWaitMinutes:14});
 const project=loadProject(explicit);
 const selected=f.store.requestSelection(project,{...captured,configuration});f.store.completeSelection(selected.revision,project.id);
 const attempt='admission-fixture';
 assert.deepEqual(f.store.fenceDrainedRepository(project.repo,attempt),[]);
 assert.deepEqual(f.store.selectTemporalRoute(project.repo,attempt),[]);
 const brief={outcome:caseOutcome('Plan','It works'),acceptance:['It works'],dependencies:[]};
 const legacy=scenario.startsWith('legacy');
 let intake=f.store.createIntake(project.id,'Plan',legacy?undefined:{project,brief,backend:captured});
 if(legacy){
  intake=f.store.updateIntake(intake.id,intake.revision,{brief,pending:false,ready:true});
  if(scenario!=='legacy')rememberProjectFile(f.state,project.id,explicit);
  if(scenario==='legacy-mismatch'){
   for(const mismatched of [{id:'other'},{repo:join(f.state,'other')},{target:'other'}]){
    writeFileSync(explicit,JSON.stringify({...projectDoc,...mismatched}));
    const client={options:{namespace:'default'},connection:{options:{address:'127.0.0.1:1'}},start:async()=>{throw Error('Started with an unverified project file');}};
    await assert.rejects(delegateTemporalIntake(f.store,f.state,intake.id,f.store.intake(intake.id).revision,
     async()=>({address:'127.0.0.1:1',namespace:'default',taskQueue:'test'}),client),/recorded project file.*does not match/i);
    assert.equal(f.store.intake(intake.id).projectConfigFile,undefined);
   }
   return;
  }
 }
 intake=f.store.intake(intake.id);
 let starts=0,workerCalls=0,execution:object;
 const worker={address:'127.0.0.1:1',namespace:'default',taskQueue:'test'};
 const startup=async()=>{
  workerCalls++;
  // The approval has pinned its instructions by now; a concurrent edit races the admission itself.
  if(scenario==='raced')f.store.updateIntake(intake.id,f.store.intake(intake.id).revision,{pending:true});
  return worker;
 };
 let manifest:unknown;
 const client={options:{namespace:worker.namespace},connection:{options:{address:worker.address}},
  getHandle:()=>({describe:async()=>execution}),
  start:async(type:string,request:{workflowId:string;taskQueue:string;memo:unknown;args:unknown[]})=>{
   [manifest]=request.args;
   starts++;execution={type,workflowId:request.workflowId,taskQueue:request.taskQueue,memo:request.memo,runId:'fixture-run'};
   return client.getHandle();
  }};
 if(scenario==='rejected'){
  await assert.rejects(delegateTemporalIntake(f.store,f.state,intake.id,intake.revision+1,startup,client),/current settled/);
  intake=f.store.updateIntake(intake.id,intake.revision,{pending:true});
  await assert.rejects(delegateTemporalIntake(f.store,f.state,intake.id,intake.revision,startup,client),/current settled/);
  assert.deepEqual(f.store.intake(intake.id),intake);
  assert.deepEqual(f.store.tickets(intake.id),[]);
  assert.equal(workerCalls,0);
  return;
 }
 if(scenario==='raced'){
  await assert.rejects(delegateTemporalIntake(f.store,f.state,intake.id,intake.revision,startup,client),/revision changed/i);
  const raced=f.store.intake(intake.id);
  assert.ok(raced.instructions);
  assert.equal(typeof raced.deliveryStartAt,'number');
  assert.deepEqual(raced,{...intake,instructions:raced.instructions,revision:intake.revision+2,pending:true,
    start:true,deliveryStartAt:raced.deliveryStartAt});
  assert.deepEqual(f.store.tickets(intake.id),[]);
  return;
 }
 if(scenario==='missing-file'){
  rmSync(explicit);
  await assert.rejects(delegateTemporalIntake(f.store,f.state,intake.id,intake.revision,startup,client),/Cannot read project configuration/);
  // Retain the approval and start time for recovery, without changing the captured launch.
  const retained=f.store.intake(intake.id);
  assert.ok(retained.instructions);
  assert.equal(typeof retained.deliveryStartAt,'number');
  assert.deepEqual(retained,{...intake,instructions:retained.instructions,revision:intake.revision+1,
    start:true,deliveryStartAt:retained.deliveryStartAt});
  assert.deepEqual(f.store.tickets(intake.id),[]);
  return;
 }
 await delegateTemporalIntake(f.store,f.state,intake.id,intake.revision,startup,client,scenario==='override'?true:undefined);
 const admitted=f.store.intake(intake.id);
 assert.deepEqual(admitted.temporalBackend?.configuration?.roles.developer,updated);
 assert.deepEqual(admitted.temporalBackend?.commands.codex,{executable:'qualified-codex.exe',args:scenario==='override'?['--yolo']:[],
  ...(scenario==='legacy'?{network:['fallback.example']}:{}),approvalWaitMinutes:scenario==='legacy'?21:14});
 assert.equal(admitted.projectConfigFile,scenario==='legacy'?config:explicit);
 assert.deepEqual(f.store.selection().backend,{...captured,configuration});
 if(scenario==='explicit'){
  await f.git.command(project.repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','Base');
  const {prepareGoalOutcome}=await import(new URL('../src/temporal/goal-preparation.ts',import.meta.url).href);
  const [developer]=await prepareGoalOutcome(manifest,{key:'outcome',effect:'change',dependencies:[]},'fixture-role');
  assert.deepEqual(developer.backend,updated);
  assert.deepEqual(developer.backendCommand,admitted.temporalBackend?.commands.codex);
  assert.equal(developer.backendAdmitted,true);
 }
 writeFileSync(scenario==='legacy'?config:explicit,'invalid configuration after start');
 await delegateTemporalIntake(f.store,f.state,intake.id,admitted.revision,startup,client);
 assert.deepEqual(f.store.intake(intake.id),admitted);
 assert.equal(starts,1);
});

test('two slow ticket bindings leave the first goal start a full RPC deadline',async t=>{
 const f=await fixture(false),{env,calls}=fakeTrackerTools(f.state);
 const saved={LOCALAPPDATA:process.env.LOCALAPPDATA,GH_EXECUTABLE:process.env.GH_EXECUTABLE,FAKE_TRACKER_LOG:process.env.FAKE_TRACKER_LOG};
 Object.assign(process.env,{LOCALAPPDATA:join(f.state,'app'),GH_EXECUTABLE:env.GH_EXECUTABLE,FAKE_TRACKER_LOG:env.FAKE_TRACKER_LOG});
 t.after(()=>{for(const [key,value] of Object.entries(saved)){if(value===undefined)delete process.env[key];else process.env[key]=value;}f.close();});
 const {delegateTemporalIntake}=await import(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href);
 const config=join(f.state,'herdr-factory.json'),project={...f.project,configFile:config,tracker:{type:'github',repo:'acme/widgets'} as const};
 writeFileSync(config,'{}');
 f.store.registerProject(project);
 assert.deepEqual(f.store.fenceDrainedRepository(project.repo,'fixture'),[]);
 assert.deepEqual(f.store.selectTemporalRoute(project.repo,'fixture'),[]);
 const intake=f.store.createIntake(project.id,'Plan',{project,brief:{outcome:'Plan',acceptance:['It works'],dependencies:[]}});
 const planned=f.store.updateIntake(intake.id,intake.revision,{plan:[
  {key:'first',outcome:caseOutcome('First ticket','First part works'),acceptance:['First part works'],covers:[0],dependencies:[]},
  {key:'second',outcome:caseOutcome('Second ticket','Second part works'),acceptance:['Second part works'],covers:[0],dependencies:['first']},
 ]});
 let now=Date.now(),deadline=0,remaining=0;
 t.mock.method(Date,'now',()=>now);
 const save=f.store.saveTicket.bind(f.store);
 t.mock.method(f.store,'saveTicket',(binding:Parameters<typeof save>[0])=>{now+=14_000;return save(binding);});
 const address='127.0.0.1:1',taskQueue='test';
 t.mock.method(Connection,'lazy',()=>({options:{address},ensureConnected:async()=>{},close:async()=>{},
  withDeadline:(until:number,dispatch:()=>unknown)=>{deadline=until;return dispatch();}}));
 let execution:object;
 const handle={describe:async()=>execution};
 t.mock.method(WorkflowClient.prototype,'getHandle',()=>handle);
 t.mock.method(WorkflowClient.prototype,'start',async(type:string,request:{workflowId:string;taskQueue:string;memo:unknown})=>{
  remaining=deadline-now;
  if(remaining<=0)throw Error('StartWorkflowExecution deadline expired');
  execution={type,workflowId:request.workflowId,taskQueue:request.taskQueue,memo:request.memo,runId:'fixture-run'};
  return handle;
 });
 const result=await delegateTemporalIntake(f.store,f.state,intake.id,planned.revision,async()=>({address,namespace:'default',taskQueue}));
 assert.equal(calls().filter(call=>call.args[1]==='create').length,2);
 assert.equal(remaining,25_000);
 assert.equal(result.runId,'fixture-run');
 assert.equal(f.store.intake(intake.id).temporalAdmission?.runId,'fixture-run');
});

test('running Temporal status reports provider launch evidence, excluding scheduled and finished work',async t=>{
 const f=await fixture(false);t.after(()=>f.close());
 const {routedAssignmentStatus}=await import('../src/work/temporal-assignment-status.ts');
 const attempt='status-fixture';
 assert.deepEqual(f.store.fenceDrainedRepository(f.project.repo,attempt),[]);
 assert.deepEqual(f.store.selectTemporalRoute(f.project.repo,attempt),[]);
 const intake=f.store.createIntake(f.project.id,'Work',{brief:{outcome:'Work',acceptance:['Done'],dependencies:[]}});
 const taskQueue='queue',fingerprint='fingerprint',namespace='default',runId='run';
 const pending=f.store.recordTemporalAdmission(intake.id,{revision:intake.revision,taskQueue,fingerprint,namespace,workflowType:'goalWorkflow'});
 f.store.claimTemporalStart(intake.id,pending.workflowId);
 f.store.recordTemporalAdmission(intake.id,pending,runId);
 const workerId='invocation',directory=join(f.state,'native',intake.id,'artifacts','temporal-0','outcome','developer');
 mkdirSync(directory,{recursive:true});
 writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:workerId,backend:f.configuration.roles.developer,agent:{role:'developer'}}));
 const childId=pending.workflowId+'/outcome',childRun='child-run';
 const child={describe:async()=>({workflowId:childId,runId:childRun,type:'invocationProof',taskQueue,status:{name:'RUNNING'},
  parentExecution:{workflowId:pending.workflowId,runId}}),query:async()=>({children:[],invocation:{id:workerId,directory}})};
 const root={describe:async()=>({workflowId:pending.workflowId,runId,type:'goalWorkflow',taskQueue,status:{name:'RUNNING'},memo:{assignmentFingerprint:fingerprint}}),
  query:async(name:string)=>name==='activeWorkerViews'?{children:[childId]}:[]};
 const client={options:{namespace},getHandle:(id:string)=>id===childId?child:root} as unknown as Parameters<typeof routedAssignmentStatus>[0];
 const status=()=>routedAssignmentStatus(client,f.store,intake.id);
 assert.equal((await status()).workers,undefined);
 writeFileSync(join(directory,'started.json'),'{}');
 writeFileSync(join(directory,'native-session.json'),JSON.stringify({id:workerId,provider:'codex',session:'session',model:'observed-model',reasoning:'medium'}));
 assert.deepEqual((await status()).workers,[{id:workerId,role:'developer',cli:'codex',model:'observed-model',reasoning:'medium'}]);
 writeFileSync(join(directory,'result.json'),'{}');
 assert.equal((await status()).workers,undefined);
});

test('admission qualifies a changed provider without borrowing another project\'s launch',async t=>{
 const f=await fixture(false),app=join(f.state,'app'),saved=process.env.LOCALAPPDATA;
 process.env.LOCALAPPDATA=app;
 t.after(()=>{if(saved===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=saved;f.close();});
 const developer={cli:'claude',model:'claude-haiku-5-5',reasoning:'low'} as const;
 const configuration={...f.configuration,roles:{...f.configuration.roles,developer}};
 const other={configuration,commands:{codex:{executable:'other-codex.exe',args:['--yolo']},claude:{executable:'other-claude.exe',args:['--yolo']}}};
 const selection=f.store.requestSelection({...f.project,id:'other'},other);f.store.completeSelection(selection.revision,'other');
 const file=join(f.state,'herdr-factory.json');
 writeFileSync(file,JSON.stringify({backend:{roles:configuration.roles},permissions:{yolo:false}}));
 const intake=f.store.createIntake(f.project.id,'Plan',{backend:{configuration:f.configuration,commands:{codex:{executable:'old.exe',args:['--yolo']}}}});
 let probes=0;
 const launch=await resolveAdmissionBackend(f.store,f.project,intake,file,captureInstructions(f.state),undefined,{inspect:async desired=>{
  probes++;assert.deepEqual(desired,configuration);
  return {catalogs:[],executables:{codex:'new-codex.exe',claude:'new-claude.exe'}};
 }});
 assert.equal(probes,1);
 assert.deepEqual(launch.configuration,configuration);
 assert.deepEqual(launch.commands.claude,{executable:'new-claude.exe',args:[],approvalWaitMinutes:30});
 assert.deepEqual(f.store.selection().backend,other);
});

const triage={cli:'claude',model:'opus',reasoning:'high'} as const;
const rulingReview={cli:'copilot',model:testModel.modelId,reasoning:'low'} as const;

test('startup qualifies commands for CLIs used only by the decision roles',async t=>{
 const f=await fixture(false);t.after(f.close);
 const configuration={...f.configuration,roles:{...f.configuration.roles,triage,rulingReview}};
 const qualified=await prepareStartupBackend(f.store,f.project,f.state,configuration,{inspect:async desired=>{
  assert.deepEqual(desired,configuration);
  return {catalogs:[],executables:{codex:'codex.exe',claude:'claude.exe',copilot:'copilot.exe'}};
 }});
 assert.equal(qualified?.commands.claude?.executable,'claude.exe');
 assert.equal(qualified?.commands.copilot?.executable,'copilot.exe');
 await assert.rejects(prepareStartupBackend(f.store,f.project,f.state,configuration,{inspect:f.qualified}),
  /triage.*No qualified claude executable is available/);
});

test('admission requalifies retained selections missing a configured decision role or its command',async t=>{
 const f=await fixture(false),saved=process.env.LOCALAPPDATA;
 process.env.LOCALAPPDATA=join(f.state,'app');
 t.after(()=>{if(saved===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=saved;f.close();});
 const configuration={...f.configuration,roles:{...f.configuration.roles,triage}};
 const file=join(f.state,'project.json');
 writeFileSync(file,JSON.stringify({backend:{roles:configuration.roles},permissions:{yolo:false}}));
 const snapshot=captureInstructions(f.state);
 for(const retained of [f.configuration,configuration]){
  const backend={configuration:retained,commands:{codex:{executable:'old.exe',args:[]}}};
  const active=f.store.requestSelection(f.project,backend);f.store.completeSelection(active.revision,f.project.id);
  const intake=f.store.createIntake(f.project.id,'Plan',{backend});
  let probes=0;
  const launch=await resolveAdmissionBackend(f.store,f.project,intake,file,snapshot,undefined,{inspect:async desired=>{
   probes++;assert.deepEqual(desired,configuration);
   return {catalogs:[],executables:{codex:'codex.exe',claude:'claude.exe'}};
  }});
  assert.equal(probes,1);
  assert.deepEqual(launch.configuration,configuration);
  assert.equal(launch.commands.claude?.executable,'claude.exe');
  assert.deepEqual(f.store.intake(intake.id).temporalBackend,backend);
  assert.deepEqual(f.store.selection().backend,backend);
 }
});
