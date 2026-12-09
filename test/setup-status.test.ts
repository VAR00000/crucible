import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {FactoryStore} from '../src/store.ts';
import {loadProject} from '../src/project.ts';
import {superagentDefaults} from '../src/superagent-queue.ts';
import {WatchQueue} from '../src/watch-queue.ts';
import {readDashboardProject} from '../src/dashboard-project.ts';
import {testModel} from '../src/test-model.ts';

const cli=fileURLToPath(new URL('../scripts/crucible.mjs',import.meta.url));

function useGlobalConfig(t:TestContext,file:string){
  const previous=process.env.CRUCIBLE_CONFIG;
  process.env.CRUCIBLE_CONFIG=file;
  t.after(()=>{
    if(previous===undefined)delete process.env.CRUCIBLE_CONFIG;
    else process.env.CRUCIBLE_CONFIG=previous;
  });
}

test('setup status distinguishes empty, existing code without checks, ready and plain Git',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-setup-status-')),state=join(root,'state'),repo=join(root,'sample');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  const localAppData=root,configFile=join(root,'global.json');
  t.mock.method(process,'cwd',()=>repo);
  useGlobalConfig(t,configFile);
  const run=(...options:string[])=>spawnSync(process.execPath,[cli,'setup','status',...options,'--state',state],{
    cwd:repo,encoding:'utf8',env:{...process.env,LOCALAPPDATA:root,CRUCIBLE_CONFIG:configFile},
  });
  const git=(...args:string[])=>execFileSync('git',['-C',repo,...args],{stdio:'pipe'});

  const result=run('--json');
  assert.equal(result.status,0,result.stderr||result.stdout);
  const {readSetupStatus}=await import('../src/setup-status.ts');
  const read=(project?:string)=>readSetupStatus(state,project,{localAppData});
  const empty=await read();
  assert.equal(empty.repository.state,'empty');
  assert.equal(empty.repository.status,'missing');
  assert.equal(empty.checks.status,'missing');
  assert.equal(existsSync(state),false);
  assert.equal(existsSync(join(repo,'.git')),false);
  assert.equal(JSON.parse(result.stdout).repository.state,'empty');
  assert.match(run().stdout,/Repository.*missing/i);

  git('init','-b','main');
  assert.equal((await read(repo)).repository.state,'plain git');
  writeFileSync(join(repo,'package.json'),JSON.stringify({scripts:{test:'node --test'}}));
  const file=join(repo,'crucible.json');
  const config={id:'sample',repo:'.',target:'main',checks:[],intake:{workflow:'auto'},
    backend:{default:{cli:'codex',model:testModel.modelId,reasoning:testModel.reasoningEffort}},
    costBudgets:{projectDay:{tokens:100}},tracker:{type:'none'}};
  writeFileSync(file,JSON.stringify(config));
  const existing=await read(file);
  assert.equal(existing.repository.state,'existing code');
  assert.equal(existing.checks.status,'missing');
  assert.ok(existing.checks.candidates.some(check=>check.name==='npm run test'));
  assert.ok(existing.readiness.some(finding=>finding.kind==='checks'&&finding.status==='missing'));
  assert.equal(existing.models.status,'done');
  assert.deepEqual(existing.models.roles[0],{role:'orchestrator',backend:'codex',model:testModel.modelId,effort:testModel.reasoningEffort});
  assert.deepEqual(existing.budgets.limits,config.costBudgets);
  assert.equal(existing.repository.tracker.status,'declined');
  assert.equal(existing.repository.tracker.type,'none');
  assert.match(existing.problem??'',/crucible\.json cannot be loaded/);
  assert.deepEqual(existing.readiness.filter(finding=>finding.kind==='configuration'),[
    {kind:'configuration',status:'missing',reason:existing.problem},
  ]);

  writeFileSync(join(repo,'ARCHITECTURE.md'),'## Invariants\n\n1. Keep records ordered.\n');
  mkdirSync(join(repo,'docs','adr'),{recursive:true});
  writeFileSync(join(repo,'docs','adr','001.md'),'# Keep records ordered\n');
  git('remote','add','origin','https://opaque-credential@example.test/repository?token=opaque-query');
  writeFileSync(file,JSON.stringify({...config,checks:[
    {name:'Unit',executable:'node',args:['--test','opaque-argument'],env:{PRIVATE:'opaque-environment'}},
    {name:'Build',tier:'full',executable:'npm',args:['run','build']},
  ],setup:{declined:['remoteWriters']}}));
  mkdirSync(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject(loadProject(file));}finally{store.close();}
  const unconnected=await read('sample');
  assert.equal(unconnected.superagent.registration.status,'missing');
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  try{
    const credential=randomUUID();
    queue.installSuperagent({name:'listener',project:'sample',tool:'claude',credential,tokenHash:'fixture',...superagentDefaults});
    queue.connectSuperagentChat({name:'listener',credential},'opaque-session');
  }finally{queue.close();}
  const ready=await read('sample');
  assert.equal(ready.repository.status,'done');
  assert.equal(ready.repository.remote.status,'done');
  assert.equal(ready.repository.tracker.status,'declined');
  assert.equal(ready.checks.status,'done');
  assert.equal(ready.models.status,'done');
  assert.equal(ready.budgets.status,'done');
  assert.equal(ready.superagent.registration.status,'done');
  assert.equal(ready.superagent.chat.status,'done');
  assert.equal(ready.remoteWriters.status,'declined');
  assert.equal(ready.remoteWriters.available,false);
  assert.equal(ready.intakeWorkflow,'auto');
  assert.equal(ready.dashboard.projectPath,'/project?project=sample');
  assert.ok(ready.readiness.some(finding=>finding.kind==='architecture'&&finding.status==='done'));
  assert.doesNotMatch(JSON.stringify(ready),/opaque-/);
  const dashboard=await readDashboardProject(state,'sample',{localAppData});
  assert.deepEqual(ready.checks.configured,dashboard.setup?.checks);
  assert.deepEqual(ready.models.roles.slice(0,3),dashboard.setup?.roles);
  assert.deepEqual(ready.models.roles.slice(3).map(role=>role.role),['triage','rulingReview']);
  assert.deepEqual(ready.readiness.map(({kind,reason})=>({kind,line:reason})),dashboard.readiness);
  const projectConfig=JSON.parse(readFileSync(file,'utf8'));
  writeFileSync(file,JSON.stringify({...projectConfig,remoteWriters:{enabled:true,maxConcurrent:2},setup:{}}));
  const enabled=await read('sample');
  assert.equal(enabled.remoteWriters.status,'done');
  assert.equal(enabled.remoteWriters.available,true);
  writeFileSync(file,JSON.stringify({...projectConfig,remoteWriters:{enabled:true,maxConcurrent:0},setup:{}}));
  assert.throws(()=>loadProject(file),/remoteWriters/);
  const invalid=await read('sample');
  assert.equal(invalid.remoteWriters.available,false);
  assert.match(invalid.problem??'',/crucible\.json cannot be loaded/);
  assert.equal(invalid.checks.status,'done');
});

test('setup status keeps readable sections when individual settings are invalid',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-setup-sections-')),state=join(root,'state'),repo=join(root,'sample');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  mkdirSync(state);
  t.mock.method(process,'cwd',()=>repo);
  useGlobalConfig(t,join(root,'global.json'));
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'pipe'});
  writeFileSync(join(repo,'ARCHITECTURE.md'),'## Invariants\n\n1. Keep records ordered.\n');
  const file=join(repo,'crucible.json');
  const config={id:'sample',repo:'.',target:'main',checks:[{name:'Unit',executable:'node',args:['--test']}],
    backend:{default:{cli:'codex',model:testModel.modelId,reasoning:testModel.reasoningEffort}},
    costBudgets:{projectDay:{tokens:100}},tracker:{type:'github',repo:'example/records'}};
  writeFileSync(file,JSON.stringify(config));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject(loadProject(file));}finally{store.close();}
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  try{
    const credential=randomUUID();
    queue.installSuperagent({name:'listener',project:'sample',tool:'claude',credential,tokenHash:'fixture',...superagentDefaults});
    queue.connectSuperagentChat({name:'listener',credential},'fixture-session');
  }finally{queue.close();}
  const {readSetupStatus,formatSetupStatus}=await import('../src/setup-status.ts');
  const read=()=>readSetupStatus(state,'sample',{localAppData:root});
  const valid=await read();
  assert.equal(valid.permissions.status,'done');

  for(const [section,override] of Object.entries({permissions:{permissions:{yolo:'invalid'}},
    budgets:{costBudgets:{projectDay:{tokens:-1}}},tracker:{tracker:{type:'invalid'}},checks:{checks:'invalid'}})){
    writeFileSync(file,JSON.stringify({...config,...override}));
    const status=await read();
    assert.equal(status.repository.status,'done');
    if(section!=='checks')assert.deepEqual(status.checks,valid.checks);
    assert.deepEqual(status.models,valid.models);
    assert.deepEqual(status.superagent,valid.superagent);
    assert.deepEqual(status.remoteWriters,valid.remoteWriters);
    assert.deepEqual(status.readiness.find(finding=>finding.kind==='architecture'),valid.readiness[0]);
    const finding=section==='tracker'?status.repository.tracker:section==='budgets'?status.budgets:
      section==='checks'?status.checks:status.permissions;
    assert.equal(finding.status,'missing');
    assert.match(finding.reason,new RegExp(section,'i'));
    assert.equal(status.readiness.some(finding=>finding.kind==='configuration'),false);
    if(section!=='budgets')assert.deepEqual(status.budgets,valid.budgets);
    if(section!=='tracker')assert.deepEqual(status.repository.tracker,valid.repository.tracker);
    if(section!=='permissions')assert.deepEqual(status.permissions,valid.permissions);
  }

  writeFileSync(file,JSON.stringify({...config,backend:{...config.backend,roles:{developer:{cli:'invalid'}}}}));
  const invalidRole=await read();
  assert.equal(invalidRole.models.status,'missing');
  assert.deepEqual(invalidRole.models.roles,valid.models.roles.filter(role=>role.role!=='developer'));
  assert.match(formatSetupStatus(invalidRole),/developer.*could not be read/i);
  assert.deepEqual(invalidRole.budgets,valid.budgets);

  writeFileSync(file,JSON.stringify({...config,concurrency:-1}));
  const invalidConfiguration=await read();
  assert.equal(invalidConfiguration.readiness.filter(finding=>finding.kind==='configuration').length,1);
  assert.deepEqual(invalidConfiguration.models,valid.models);
  assert.deepEqual(invalidConfiguration.budgets,valid.budgets);
  assert.deepEqual(invalidConfiguration.checks,valid.checks);
  assert.deepEqual(invalidConfiguration.permissions,valid.permissions);

  writeFileSync(file,'{"id":}');
  const unloadable=await read();
  assert.deepEqual(unloadable.readiness.filter(finding=>finding.kind==='configuration'),[
    {kind:'configuration',status:'missing',reason:'crucible.json cannot be parsed (line 1, column 7)'},
  ]);
  assert.equal(unloadable.repository.status,'done');
  assert.deepEqual(unloadable.readiness.find(finding=>finding.kind==='architecture'),valid.readiness[0]);
  assert.deepEqual(unloadable.superagent,valid.superagent);
  assert.deepEqual(unloadable.remoteWriters,valid.remoteWriters);

  const watcher=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  try{watcher.exec('ALTER TABLE watch_superagent_chats RENAME COLUMN failure TO unreadable');}
  finally{watcher.close();}
  const unreadableChat=await read();
  assert.deepEqual(unreadableChat.superagent.registration,valid.superagent.registration);
  assert.match(unreadableChat.superagent.chat.reason,/could not be read/i);
});
