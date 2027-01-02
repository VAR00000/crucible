import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {FactoryStore} from '../src/store.ts';
import {loadProject} from '../src/project/project.ts';
import {recordSetupCheckResults} from '../src/checks/setup-checks.ts';
import {invocationTimeouts} from '../src/platform/timeouts.ts';
import {grantProjectStart,type ProjectStartGrant} from '../src/superagent/superagent-start.ts';
import {superagentDefaults} from '../src/superagent/superagent-queue.ts';
import {readSuperagentUse,WatchQueue} from '../src/superagent/watch-queue.ts';
import {readDashboardProject} from '../src/dashboard/dashboard-project.ts';
import {testModel} from '../src/install/test-model.ts';
import {cliDouble,fixtureGit} from './superagent-fixture.ts';
import {fakeTrackerTools} from './fake-tracker.ts';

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
  const {readSetupStatus,formatSetupStatus}=await import('../src/install/setup-status.ts');
  const read=(project?:string)=>readSetupStatus(state,project,{localAppData});
  const empty=await read();
  assert.equal(empty.repository.state,'empty');
  assert.equal(empty.repository.status,'missing');
  assert.equal(empty.checks.status,'missing');
  assert.equal(empty.checks.recommendation,'bootstrap');
  assert.equal(existsSync(state),false);
  assert.equal(existsSync(join(repo,'.git')),false);
  assert.equal(JSON.parse(result.stdout).repository.state,'empty');
  assert.equal(JSON.parse(result.stdout).skills,fileURLToPath(new URL('../skills',import.meta.url)));
  assert.equal(empty.skills,fileURLToPath(new URL('../skills',import.meta.url)));
  assert.match(run().stdout,/^Skills .*skills$/m);
  assert.deepEqual(JSON.parse(result.stdout).dashboard,{projectPath:null,url:null,superagentPath:'/superagent',superagentUrl:null,
    reason:'Register the project to open its dashboard page.'});
  assert.match(run().stdout,/Repository.*missing/i);

  git('init','-b','main');
  assert.equal((await read(repo)).repository.state,'plain git');
  writeFileSync(join(repo,'package.json'),JSON.stringify({scripts:{test:'node --test'}}));
  assert.equal((await read(repo)).readyWithDefaults,false);
  writeFileSync(join(repo,'ARCHITECTURE.md'),'## Invariants\n\n1. Keep records ordered.\n');
  const inferred=await read(repo);
  assert.equal(inferred.readyWithDefaults,true);
  assert.equal(inferred.state,state);
  assert.ok(inferred.checks.candidates.some(check=>check.name==='npm run test'));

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
  assert.equal(existing.models.status,'missing');
  assert.deepEqual(existing.models.roles[0],{role:'orchestrator',backend:'codex',model:testModel.modelId,effort:testModel.reasoningEffort});
  assert.deepEqual(existing.budgets.limits,config.costBudgets);
  assert.equal(existing.repository.tracker.status,'missing');
  assert.equal(existing.repository.tracker.type,'none');
  assert.equal(existing.problem,'crucible.json cannot be loaded: Declare at least one command under `checks` in the project config (crucible.json).');
  assert.deepEqual(existing.readiness.filter(finding=>finding.kind==='configuration'),[
    {kind:'configuration',status:'missing',reason:existing.problem},
  ]);

  writeFileSync(join(repo,'ARCHITECTURE.md'),'## Invariants\n\n1. Keep records ordered.\n');
  mkdirSync(join(repo,'docs','adr'),{recursive:true});
  writeFileSync(join(repo,'docs','adr','001.md'),'# Keep records ordered\n');
  git('remote','add','origin','https://opaque-credential@example.test/repository?token=opaque-query');
  git('add','--','crucible.json','package.json','ARCHITECTURE.md','docs/adr/001.md');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Repository baseline');
  writeFileSync(file,JSON.stringify({...config,checks:[
    {name:'Unit',executable:'node',args:['--test','opaque-argument'],env:{PRIVATE:'opaque-environment'}},
    {name:'Build',tier:'full',executable:'npm',args:['run','build']},
  ],setup:{declined:['remoteWriters']}}));
  mkdirSync(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject(loadProject(file));}finally{store.close();}
  const unconnected=await read('sample');
  assert.equal(unconnected.superagent.registration.status,'missing');
  assert.equal(unconnected.repository.status,'done');
  assert.deepEqual(unconnected.repository.uncommitted,['crucible.json']);
  assert.equal(unconnected.checks.status,'missing');
  assert.match(unconnected.checks.reason,/Commit.*crucible\.json/);
  assert.match(run('sample').stdout,/Commit.*crucible\.json/);
  git('add','--','crucible.json');
  assert.equal((await read('sample')).checks.status,'missing');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Crucible setup: Checks');
  const committedConfig=readFileSync(file,'utf8');
  const checkChanges=[
    {mutation:{executable:'node',args:['mutation.cjs']}},
    {timeouts:{check:20_000}},
  ];
  for(const change of checkChanges){
    writeFileSync(file,JSON.stringify({...JSON.parse(committedConfig),...change}));
    assert.equal((await read('sample')).checks.status,'missing',JSON.stringify(change));
    git('add','--','crucible.json');
    assert.equal((await read('sample')).checks.status,'missing');
    git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Update check policy');
    // Committed checks that have not run are reported as such, not as a pending commit or as done.
    assert.match((await read('sample')).checks.reason,/^Unit, Build.* have no passing run with their current command/);
    writeFileSync(file,committedConfig);
    git('add','--','crucible.json');
    git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Restore fixture policy');
  }
  writeFileSync(file,JSON.stringify({...JSON.parse(committedConfig),cleanChecks:true,timeouts:{verifier:20_000}}));
  assert.match((await read('sample')).checks.reason,/^Unit, Build.* have no passing run with their current command/,'equivalent checks and role-only changes need no commit');
  writeFileSync(file,committedConfig);
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  try{
    // Owner authority is separate from the listening scope (public #84): an identity listening elsewhere that holds it for this project counts.
    queue.installSuperagent({name:'elsewhere',project:'other',tool:'claude',credential:randomUUID(),tokenHash:'fixture-elsewhere',...superagentDefaults});
    queue.superagents.permissions('elsewhere',['owner'],[],{project:'sample'});
    const elsewhere=await read('sample');
    assert.equal(elsewhere.superagent.owner.status,'done');
    assert.match(elsewhere.superagent.owner.reason,/elsewhere may act as owner for this project/);
    queue.superagents.permissions('elsewhere',[],['owner'],{project:'sample'});
    assert.equal((await read('sample')).superagent.owner.status,'missing');
    const credential=randomUUID();
    queue.installSuperagent({name:'listener',project:'sample',tool:'claude',credential,tokenHash:'fixture',...superagentDefaults});
    const actor={name:'listener',credential};
    // Owner authority is asked before the chat connects, because a connected chat cannot grant it to itself (#867).
    const beforeChat=await read('sample');
    assert.equal(beforeChat.superagent.owner.status,'missing');
    assert.match(beforeChat.superagent.owner.reason,/^Before connecting the chat, ask the owner whether listener should act as them.*superagent permissions listener --grant owner --project sample/);
    assert.match(beforeChat.superagent.chat.reason,/Settle owner authority first/);
    queue.connectSuperagentChat(actor,'opaque-session');
    assert.equal((await read('sample')).superagent.chat.status,'missing');
    queue.connectSuperagentChat(actor,'opaque-session',Date.parse('2026-12-08T12:00:00Z'));
    assert.equal((await read('sample')).superagent.chat.status,'missing','the chat needs a start grant');
    // Setup status reads only the granted project; the snapshot's other fields belong to start admission.
    queue.superagents.permissions('listener',['start'],[],{project:'sample',snapshot:{project:'sample'} as ProjectStartGrant});
    const connected=await read('sample');
    assert.equal(connected.superagent.owner.status,'missing');
    assert.match(connected.superagent.owner.reason,/listener is connected but cannot act as owner.*in their own terminal.*crucible setup decline owner/);
    queue.superagents.permissions('listener',['owner'],[],{project:'sample'});
    const owner=await read('sample');
    assert.equal(owner.superagent.owner.status,'done');
    assert.match(owner.superagent.owner.reason,/listener may act as owner for this project/);
    assert.equal(owner.superagent.agents[0]?.owner,'project');
    assert.match(formatSetupStatus(owner),/Superagent owner authority \[done\].*\n(?:.*\n)*  listener · claude · chat connected.* · owner for this project/);
  }finally{queue.close();}
  const {checks:loadedChecks}=loadProject(file);
  recordSetupCheckResults(state,repo,file,loadedChecks,invocationTimeouts(JSON.parse(committedConfig)).check,
    loadedChecks.map(({name})=>({name,exitCode:0})));
  const ready=await read('sample');
  assert.deepEqual(ready.repository.uncommitted,[]);
  assert.equal(ready.repository.status,'done');
  assert.equal(ready.repository.remote.status,'done');
  assert.equal(ready.repository.tracker.status,'declined');
  assert.equal(ready.checks.status,'done');
  assert.equal(ready.models.status,'done');
  assert.equal(ready.budgets.status,'done');
  assert.equal(ready.superagent.registration.status,'done');
  assert.equal(ready.superagent.chat.status,'done');
  assert.equal(ready.superagent.chat.lastDelivery,'2026-12-08T12:00:00.000Z');
  assert.equal(ready.remoteWriters.status,'declined');
  assert.equal(ready.remoteWriters.available,false);
  assert.equal(ready.intakeWorkflow,'auto');
  // What the project does not use, by the same rules as its Recommendations page: a no stays a no, and what is set up is left out.
  assert.deepEqual(ready.recommendations?.declined,['tracker','hosted-developers']);
  assert.ok(ready.recommendations?.possible.includes('mutation'));
  assert.ok(![...ready.recommendations.worth.map(({id})=>id),...ready.recommendations.possible].some(id=>['checks','invariants','budgets'].includes(id)));
  assert.match(formatSetupStatus(ready),/Not used yet · .*mutation/);
  assert.ok(ready.recommendations.possible.includes('council')&&ready.recommendations.possible.includes('phone'));
  assert.ok(![...ready.recommendations.worth.map(({id})=>id),...ready.recommendations.possible].some(id=>['superagent','own-superagent','owner-authority'].includes(id)),'what the queue records counts as used');
  assert.equal(ready.dashboard.projectPath,'/project?project=sample');
  const withDashboard=cliDouble(state,{'./dashboard-launch.ts':`
    export async function ensureDashboard(){return {started:true,url:'http://127.0.0.1:23456/'};}
  `},undefined)(['setup','status','sample','--json']);
  assert.equal(withDashboard.status,0,withDashboard.stderr);
  assert.equal(JSON.parse(withDashboard.stdout).dashboard.url,'http://127.0.0.1:23456/project?project=sample');
  assert.equal(JSON.parse(withDashboard.stdout).dashboard.reason,null);
  assert.ok(ready.readiness.some(finding=>finding.kind==='architecture'&&finding.status==='done'));
  assert.doesNotMatch(JSON.stringify(ready),/opaque-/);
  const dashboard=await readDashboardProject(state,'sample',{localAppData});
  assert.deepEqual(ready.checks.configured,dashboard.setup?.checks);
  assert.deepEqual(ready.models.roles.slice(0,3),dashboard.setup?.roles);
  assert.deepEqual(ready.recommendations.possible,dashboard.recommendations?.possible.map(({id})=>id),'the page and setup status agree');
  assert.deepEqual(ready.models.roles.slice(3).map(role=>role.role),['triage','rulingReview']);
  assert.deepEqual(ready.readiness.map(({kind,reason})=>({kind,line:reason})),dashboard.readiness);
  const projectConfig=JSON.parse(readFileSync(file,'utf8'));
  // Without checks the project can't run, and tests are the first thing to recommend.
  writeFileSync(file,JSON.stringify({...projectConfig,checks:[]}));
  for(const list of [(await read('sample')).recommendations?.worth,(await readDashboardProject(state,'sample',{localAppData})).recommendations?.worth])assert.equal(list?.[0]?.id,'checks');
  writeFileSync(file,JSON.stringify({...projectConfig,remoteWriters:{enabled:true,maxConcurrent:2},setup:{}}));
  const enabled=await read('sample');
  assert.equal(enabled.remoteWriters.available,false);
  assert.match(enabled.remoteWriters.reason,/cannot confirm.*visibility/i);
  writeFileSync(file,JSON.stringify({...projectConfig,remoteWriters:{enabled:true,maxConcurrent:0},setup:{}}));
  assert.throws(()=>loadProject(file),/remoteWriters/);
  const invalid=await read('sample');
  assert.equal(invalid.remoteWriters.available,false);
  assert.match(invalid.problem??'',/crucible\.json cannot be loaded/);
  assert.equal(invalid.checks.status,'done');
});

test('setup status explains an occupied dashboard port without linking to the other listener',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-setup-dashboard-')),state=join(root,'state');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const {repo}=fixtureGit(root),file=join(repo,'crucible.json');
  writeFileSync(file,JSON.stringify({id:'sample',repo,target:'main',checks:[],bootstrap:true,tracker:{type:'none'}}));
  mkdirSync(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject(loadProject(file));}finally{store.close();}
  const listener=createServer().listen(0,'127.0.0.1');
  t.after(()=>listener.close());
  await once(listener,'listening');
  const {port}=listener.address() as {port:number};
  const run=(dashboard:string)=>spawnSync(process.execPath,[cli,'setup','status','sample','--json','--state',state],{
    cwd:repo,encoding:'utf8',windowsHide:true,timeout:15_000,env:{...process.env,LOCALAPPDATA:root,
      CRUCIBLE_CONFIG:join(root,'global.json'),CRUCIBLE_DASHBOARD_PORT:String(port),CRUCIBLE_DASHBOARD_STATE:state,
      HERDR_FACTORY_DASHBOARD:dashboard,NODE_TEST_CONTEXT:undefined,HF_DASHBOARD_PREVIEW:'0'},
  });
  const occupied=run('on');
  assert.equal(occupied.status,0,occupied.stderr);
  const status=JSON.parse(occupied.stdout);
  assert.deepEqual(status.dashboard,{projectPath:'/project?project=sample',url:null,superagentPath:'/superagent',superagentUrl:null,
    reason:`Dashboard port ${port} is already occupied.`});
  const disabled=run('off');
  assert.equal(disabled.status,0,disabled.stderr);
  assert.match(JSON.parse(disabled.stdout).dashboard.reason,/startup is disabled/i);
});

test('setup status requires a connected chat and a confirmed private origin for hosted Developers',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-setup-remote-')),state=join(root,'state'),repo=join(root,'repo');
  let queue:WatchQueue|undefined;
  t.after(()=>{queue?.close();rmSync(root,{recursive:true,force:true});});
  mkdirSync(repo);
  mkdirSync(state);
  useGlobalConfig(t,join(root,'global.json'));
  const {env,calls}=fakeTrackerTools(root);
  for(const [key,value] of Object.entries({GH_EXECUTABLE:env.GH_EXECUTABLE,FAKE_TRACKER_LOG:env.FAKE_TRACKER_LOG,
    FAKE_GH_VISIBILITY:'private',FAKE_TRACKER_FAIL:''})){
    const previous=process.env[key];
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
    process.env[key]=value;
  }
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,stdio:'pipe'});
  git('init','-b','main');
  git('remote','add','origin','https://example.test/acme/tickets.git');
  const file=join(repo,'crucible.json');
  writeFileSync(file,JSON.stringify({id:'remote-fixture',repo,target:'main',checks:[],bootstrap:true,
    tracker:{type:'github',repo:'acme/tickets'},remoteWriters:{enabled:true}}));
  git('add','--','crucible.json');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Repository baseline');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  let goal:string;
  try{
    store.registerProject(loadProject(file));
    goal=store.createIntake('remote-fixture','Write a fixture change.').id;
  }finally{store.close();}
  const {readSetupStatus,formatSetupStatus}=await import('../src/install/setup-status.ts');
  const status=()=>readSetupStatus(state,'remote-fixture',{localAppData:root});
  const read=async()=>(await status()).remoteWriters;
  assert.match((await read()).reason,/connected.*chat/i);
  assert.deepEqual(calls(),[]);
  queue=new WatchQueue(state,{autoOwnerWake:false});
  const unrelated={name:'unrelated-listener',credential:randomUUID()};
  queue.installSuperagent({...superagentDefaults,...unrelated,goal:randomUUID(),tool:'claude',tokenHash:'fixture-other'});
  queue.connectSuperagentChat(unrelated,'other-chat');
  assert.equal((await status()).superagent.chat.status,'missing');
  assert.match((await read()).reason,/connected.*chat/i);
  assert.deepEqual(calls(),[]);
  const actor={name:'remote-listener',credential:randomUUID()};
  queue.installSuperagent({...superagentDefaults,...actor,project:'remote-fixture',tool:'claude',tokenHash:'fixture'});
  assert.equal((await status()).superagent.agents[0]?.chat,'unused');
  queue.connectSuperagentChat(actor,'fixture-chat',Date.now());
  const ungranted=(await status()).superagent;
  assert.equal(ungranted.registration.status,'missing');
  assert.equal(ungranted.chat.status,'missing');
  assert.match(ungranted.chat.reason,/--grant start --project remote-fixture/);
  const localAppData=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=root;
  let approval;
  try{approval=await grantProjectStart(state,'remote-fixture','remote-listener');}
  finally{if(localAppData===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=localAppData;}
  queue.superagents.permissions(actor.name,['start'],[],{project:'remote-fixture',snapshot:approval.grant});
  assert.equal((await status()).superagent.registration.status,'done');
  assert.equal((await status()).superagent.chat.status,'done');
  // Holds go to the connected session only, so another chat must not see the chat stage as done.
  queue.connectSuperagentChat(actor,'fixture-chat',Date.now(),'session-a');
  const asking=(sessionId?:string)=>readSetupStatus(state,'remote-fixture',{localAppData:root,sessionIds:sessionId?[sessionId]:[]});
  const other=await asking('session-b');
  assert.equal(other.superagent.chat.status,'missing');
  assert.match(other.superagent.chat.reason,/remote-listener go to another Claude Code chat.*superagent connect --as remote-listener/);
  assert.equal(other.superagent.agents.find(agent=>agent.name===actor.name)?.chatHere,false);
  assert.match(formatSetupStatus(other),/remote-listener · claude · chat connected \(another chat\)/);
  assert.doesNotMatch(JSON.stringify(other),/fixture-chat|session-a/,'the connected session stays private');
  const here=await asking('session-a');
  assert.equal(here.superagent.chat.status,'done');
  assert.match(here.superagent.chat.reason,/to this chat/);
  // The asking chat's Claude Code user settings decide whether it holds Crucible's messages for approval.
  const claudeConfig=process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR=join(root,'claude-config');
  try{
    mkdirSync(process.env.CLAUDE_CONFIG_DIR,{recursive:true});
    writeFileSync(join(process.env.CLAUDE_CONFIG_DIR,'settings.json'),JSON.stringify({crossSessionInbound:'hold'}));
    const held=await asking('session-a');
    assert.equal(held.superagent.chat.status,'done');
    assert.match(held.superagent.chat.inboundWarning??'',/crossSessionInbound to "hold".*\/config/);
    assert.match(formatSetupStatus(held),/crossSessionInbound to "hold"/);
    assert.equal((await asking('session-b')).superagent.chat.inboundWarning,undefined,'another chat\'s settings say nothing');
    writeFileSync(join(process.env.CLAUDE_CONFIG_DIR,'settings.json'),JSON.stringify({crossSessionInbound:'accept'}));
    assert.equal((await asking('session-a')).superagent.chat.inboundWarning,undefined);
  }finally{
    if(claudeConfig===undefined)delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR=claudeConfig;
  }
  assert.equal((await asking()).superagent.chat.status,'done','a caller outside Claude Code cannot be told apart');
  // A marked chat shell without a session ID is refused by the owner-only guard (unidentified), so setup status counts it as this chat too (#42).
  const unidentified=await readSetupStatus(state,'remote-fixture',{localAppData:root,sessionIds:[],marked:true});
  const agent=unidentified.superagent.agents.find(item=>item.name===actor.name);
  assert.equal(agent?.chatHere,true);
  assert.equal(agent?.chatMatch,'unidentified');
  queue.connectSuperagentChat(actor,'fixture-chat',Date.now());
  assert.equal((await asking('session-b')).superagent.chat.status,'done','a chat connected without its ID cannot be ruled out');
  assert.equal((await read()).available,false);
  assert.match((await read()).reason,/not on GitHub/);
  git('remote','set-url','--push','origin','https://github.com/acme/widgets.git');
  for(const visibility of ['public','internal','unknown','private']){
    process.env.FAKE_GH_VISIBILITY=visibility;
    const result=await read();
    assert.equal(result.available,visibility==='private');
    assert.match(result.reason,new RegExp(visibility,'i'));
  }
  assert.deepEqual(calls().at(-1)?.args,['api','repos/acme/widgets','--hostname','github.com','--method','GET']);
  // Azure Repos and Azure Boards (#933): the work goes through a private GitHub repository that the project names.
  const settings=JSON.parse(readFileSync(file,'utf8'));
  git('remote','set-url','--push','origin','https://dev.azure.com/acme/shop/_git/web');
  writeFileSync(file,JSON.stringify({...settings,tracker:{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'shop'}}));
  assert.equal((await read()).available,false);
  assert.match((await read()).reason,/remoteWriters\.repository/);
  writeFileSync(file,JSON.stringify({...settings,tracker:{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'shop'},
    remoteWriters:{enabled:true,repository:'acme/widgets'}}));
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-am','Name the exchange repository');
  assert.match((await read()).reason,/through the private repository acme\/widgets/);
  writeFileSync(file,JSON.stringify({...settings,remoteWriters:{enabled:true,repository:'https://dev.azure.com/acme/shop/_git/web'}}));
  assert.throws(()=>loadProject(file),/repository on GitHub/);
  writeFileSync(file,JSON.stringify(settings));
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-am','Go back to origin');
  git('remote','set-url','--push','origin','https://github.com/acme/widgets.git');
  const request=queue.requestRemoteWriter({project:'remote-fixture',goal,ticket:'fixture/1',attempt:1,
    superagent:actor.name,runBranch:'crucible/run/1-1',repositoryUrl:'https://example.test/repo',brief:'Write the ticket'});
  const claim=queue.reserveChatSend(actor.name,Date.now(),15_000)!;
  assert.ok('event' in claim&&claim.event.id===request.id);
  queue.settleChatSend(claim,'Chat send timed out or stopped.',Date.now()+60_000);
  assert.doesNotMatch((await status()).superagent.chat.reason,/Chat send timed out/,'one message without a receipt says nothing yet');
  const again=queue.reserveChatSend(actor.name,Date.now()+61_000,15_000)!;
  queue.settleChatSend(again,'Chat send timed out or stopped.',Date.now()+120_000);
  const deliveryFailure=await status();
  assert.match(deliveryFailure.superagent.chat.reason,/Chat send timed out or stopped/);
  assert.match(formatSetupStatus(deliveryFailure),/Chat send timed out or stopped/);
  queue.reportRemoteWriter(request.id,{state:'failed',reason:'Fixture complete'},actor);
  queue.connectSuperagentChat(actor,'replacement-chat',Date.now());
  process.env.FAKE_TRACKER_FAIL='Fixture tracker unavailable';
  const unavailable=await read();
  assert.equal(unavailable.available,false);
  assert.match(unavailable.reason,/Fixture tracker unavailable/);
  git('remote','remove','origin');
  assert.match((await read()).reason,/origin push URL/i);
});

test('setup status verifies saved checks and recommends budgets for known models',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-setup-verify-')),repo=join(root,'repo'),state=join(root,'state');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'pipe'});
  useGlobalConfig(t,join(root,'global.json'));
  const run=(...options:string[])=>spawnSync(process.execPath,[cli,'setup','status',repo,'--state',state,'--json',...options],{
    cwd:repo,encoding:'utf8',env:{...process.env,LOCALAPPDATA:root},
  });
  const read=(...options:string[])=>{
    const result=run(...options);
    assert.equal(result.status,0,result.stderr||result.stdout);
    return JSON.parse(result.stdout);
  };
  const output=join(root,'proof.txt'),file=join(repo,'crucible.json');
  writeFileSync(file,JSON.stringify({id:'sample',repo:'.',target:'main',checks:[
    {name:'fails',executable:process.execPath,args:['-e','require("node:fs").appendFileSync(process.argv[1],"fail\\n");process.exit(7)',output]},
    {name:'passes',executable:process.execPath,args:['-e','require("node:fs").appendFileSync(process.argv[1],"pass\\n")',output]},
  ],backend:{default:{cli:'codex',model:testModel.modelId,reasoning:testModel.reasoningEffort}},costBudgets:{goal:{usd:3}}}));
  execFileSync('git',['add','--','crucible.json'],{cwd:repo,stdio:'pipe'});
  execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Crucible setup: Checks'],
    {cwd:repo,stdio:'pipe'});
  const unchecked=read();
  assert.equal(unchecked.checks.results,undefined);
  assert.equal(unchecked.checks.status,'missing');
  assert.deepEqual(unchecked.checks.unverified,['fails','passes']);
  assert.match(unchecked.checks.reason,/fails, passes have no passing run with their current command.*--verify-checks/);
  assert.equal(existsSync(output),false);
  const checked=read('--verify-checks');
  assert.equal(checked.checks.status,'failing');
  assert.deepEqual(checked.checks.results,[{name:'fails',exitCode:7},{name:'passes',exitCode:0}]);
  assert.equal(read().checks.status,'failing');
  // Verifying again reruns what failed, because the repair is usually in the project and not in the command. A pass is kept.
  read('--verify-checks');
  assert.equal(readFileSync(output,'utf8'),'fail\npass\nfail\n');
  // A newly saved check is not done before it runs, and verifying it reruns only that check.
  const config=JSON.parse(readFileSync(file,'utf8'));
  config.checks=[config.checks[1],{name:'added',executable:process.execPath,
    args:['-e','require("node:fs").appendFileSync(process.argv[1],"added\\n")',output]}];
  writeFileSync(file,JSON.stringify(config));
  const added=read();
  assert.equal(added.checks.status,'missing');
  assert.deepEqual(added.checks.unverified,['added']);
  const verified=read('--verify-checks').checks;
  assert.deepEqual([verified.unverified,verified.results],[[],[{name:'passes',exitCode:0},{name:'added',exitCode:0}]]);
  assert.equal(readFileSync(output,'utf8'),'fail\npass\nfail\nadded\n');
  assert.deepEqual(checked.budgets.limits,{goal:{usd:3}});
  assert.deepEqual(checked.budgets.recommendation,{goal:{usd:3},projectDay:{usd:10}});
});

test('a check that failed at setup passes on the next --verify-checks once the project is repaired',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-setup-repaired-')),repo=join(root,'repo'),state=join(root,'state');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'pipe'});
  useGlobalConfig(t,join(root,'global.json'));
  writeFileSync(join(repo,'crucible.json'),JSON.stringify({id:'sample',repo:'.',target:'main',checks:[
    {name:'tests',executable:process.execPath,args:['-e','process.exit(require("node:fs").existsSync("repaired.txt")?0:1)']}]}));
  const verify=()=>{
    const result=spawnSync(process.execPath,[cli,'setup','status',repo,'--state',state,'--json','--verify-checks'],
      {cwd:repo,encoding:'utf8',env:{...process.env,LOCALAPPDATA:root}});
    assert.equal(result.status,0,result.stderr||result.stdout);
    return JSON.parse(result.stdout).checks.results;
  };
  assert.deepEqual(verify(),[{name:'tests',exitCode:1}]);
  writeFileSync(join(repo,'repaired.txt'),'');
  assert.deepEqual(verify(),[{name:'tests',exitCode:0}]);
});

test('setup recommends dollar limits for Claude roles and refuses a dollar limit it cannot price (#765)',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-setup-claude-budget-')),repo=join(root,'claude'),file=join(repo,'crucible.json');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'pipe'});
  useGlobalConfig(t,join(root,'global.json'));
  const project=(model:string)=>writeFileSync(file,JSON.stringify({id:'claude',repo:'.',target:'main',checks:[],bootstrap:true,
    backend:{default:{cli:'claude',model,reasoning:'low'},roles:{verifier:{cli:'claude',model:'claude-opus-5-5',reasoning:'medium'}}}}));
  const run=cliDouble(root,{},undefined);
  const status=()=>{
    const result=run(['setup','status',repo,'--json']);
    assert.equal(result.status,0,result.stderr||result.stdout);
    return JSON.parse(result.stdout).budgets;
  };
  project('claude-haiku-5-5');
  const priced=status();
  assert.equal(priced.status,'missing');
  // No token count: it would have to guess how many of the tokens are cache reads (#1094).
  assert.deepEqual(priced.recommendation,{goal:{usd:3},projectDay:{usd:10}});
  assert.deepEqual(priced.pricing,{estimated:true,unpriced:[],basis:['Anthropic API rates']});
  const saved=run(['setup','budget','--goal','usd:2','--day','usd:5','--project',repo]);
  assert.equal(saved.status,0,saved.stderr||saved.stdout);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).costBudgets,{goal:{usd:2},projectDay:{usd:5}});
  // The test wrote the file by hand before, so nothing in it is taken for Crucible's own.
  assert.doesNotMatch(saved.stdout,/stops no delivery/);
  execFileSync('git',['add','--','crucible.json'],{cwd:repo,stdio:'pipe'});
  execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Crucible setup: Budgets'],
    {cwd:repo,stdio:'pipe'});
  const configured=status();
  assert.equal(configured.status,'done');
  assert.match(configured.reason,/Dollar spend is estimated from token usage/);
  const raised=run(['setup','budget','--day','usd:6','--project',repo]);
  assert.match(raised.stdout,/The change is not committed; commit it once you approve it\. Until then it stops no delivery that leaves this file alone\./);

  project('claude-unreleased-9');
  const unpriced=status();
  assert.equal(unpriced.recommendation,undefined);
  assert.deepEqual(unpriced.pricing.unpriced,['claude claude-unreleased-9']);
  const before=readFileSync(file,'utf8');
  const refused=run(['setup','budget','--goal','usd:2','--project',repo]);
  assert.notEqual(refused.status,0);
  assert.match(refused.stderr,/no price for claude claude-unreleased-9, so a dollar limit could not count that spend\. Use a token limit/);
  assert.equal(readFileSync(file,'utf8'),before);
  const tokens=run(['setup','budget','--goal','400000','--project',repo]);
  assert.equal(tokens.status,0,tokens.stderr||tokens.stdout);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).costBudgets,{goal:{tokens:400_000}});
  const config=JSON.parse(readFileSync(file,'utf8'));
  writeFileSync(file,JSON.stringify({...config,costBudgets:{goal:{usd:2}}}));
  const unenforceable=status();
  assert.equal(unenforceable.status,'missing');
  assert.match(unenforceable.reason,/A dollar limit is set, but Crucible has no price for claude claude-unreleased-9/);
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
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,stdio:'pipe'});
  git('add','--','crucible.json','ARCHITECTURE.md');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Repository baseline');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject(loadProject(file));}finally{store.close();}
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  try{
    const credential=randomUUID();
    queue.installSuperagent({name:'listener',project:'sample',tool:'claude',credential,tokenHash:'fixture',...superagentDefaults});
    queue.connectSuperagentChat({name:'listener',credential},'fixture-session');
  }finally{queue.close();}
  const {readSetupStatus,formatSetupStatus}=await import('../src/install/setup-status.ts');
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

test('setup commands validate and write portable project settings',t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-setup-write-')),repo=join(root,'converted'),file=join(repo,'crucible.json');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'pipe'});
  writeFileSync(file,JSON.stringify({id:'converted',repo:'.',target:'main',checks:[],bootstrap:true,
    setup:{declined:['checks','tracker']}}));
  const run=cliDouble(root,{},undefined);
  const apply=(...args:string[])=>{
    const cut=args.indexOf('--'),end=cut<0?args.length:cut;
    const result=run(['setup',...args.slice(0,end),'--project',repo,...args.slice(end)]);
    assert.equal(result.status,0,result.stderr||result.stdout);
    return JSON.parse(readFileSync(file,'utf8'));
  };
  assert.deepEqual(apply('checks','add','Unit','--','npm','run','test','--','example with spaces').checks,
    [{name:'Unit',executable:'npm',args:['run','test','--','example with spaces']}]);
  assert.equal(apply('checks','add','Smoke','--','npm','test').bootstrap,undefined);
  assert.deepEqual(apply('budget','--goal','1000','--day','usd:2.5').costBudgets,{goal:{tokens:1000},projectDay:{usd:2.5}});
  assert.deepEqual(apply('decline','decisions').setup.declined,['tracker','decisions']);
  // A feature on the Recommendations page can be turned down too.
  assert.deepEqual(apply('decline','mutation').setup.declined,['tracker','decisions','mutation']);
  const local=apply('tracker','none');
  assert.deepEqual(local.tracker,{type:'none'});
  assert.deepEqual(local.setup.declined,['decisions','mutation']);
  // #864: intake.workflow has its own command, and every setup command says it left the edit uncommitted.
  assert.deepEqual(apply('intake','auto').intake,{workflow:'auto'});
  const reviewers=()=>JSON.parse(readFileSync(join(repo,'crucible.json'),'utf8')).reviewers;
  assert.match(run(['setup','reviewers','@nora','acme/web,tom','--project',repo]).stdout,/asks nora, acme\/web, tom for a review/);
  assert.deepEqual(reviewers(),['nora','acme/web','tom']);
  assert.match(run(['setup','reviewers','nora','%PATH%','--project',repo]).stderr,/reviewers must be a list of at most 10 names/);
  assert.deepEqual(reviewers(),['nora','acme/web','tom']);
  assert.equal(run(['setup','reviewers','none','--project',repo]).status,0);
  assert.equal(reviewers(),undefined);
  const saved=run(['setup','intake','skip','--project',repo]);
  assert.match(saved.stdout,/not committed; commit it once you approve it/);
  assert.notEqual(run(['setup','intake','sometimes','--project',repo]).status,0);
  assert.doesNotThrow(()=>loadProject(file));
  const before=readFileSync(file,'utf8');
  assert.notEqual(run(['setup','budget','--day','0','--project',repo]).status,0);
  assert.notEqual(run(['setup','decline','unrecognized','--project',repo]).status,0);
  assert.equal(readFileSync(file,'utf8'),before);
});

test('setup offers lint and coverage, saves coverage with setup coverage and verifies its report (#758)',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-setup-quality-')),repo=join(root,'repo'),state=join(root,'state'),file=join(repo,'crucible.json');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'pipe'});
  useGlobalConfig(t,join(root,'global.json'));
  writeFileSync(join(repo,'package.json'),JSON.stringify({scripts:{test:'node --test'}}));
  writeFileSync(file,JSON.stringify({id:'quality',repo:'.',target:'main',
    checks:[{name:'unit',executable:process.execPath,args:['--version']}]}));
  execFileSync('git',['add','-A'],{cwd:repo,stdio:'pipe'});
  execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','init'],{cwd:repo,stdio:'pipe'});
  const status=(...options:string[])=>{
    const result=spawnSync(process.execPath,[cli,'setup','status',repo,'--state',state,'--json',...options],{
      cwd:repo,encoding:'utf8',env:{...process.env,LOCALAPPDATA:root}});
    assert.equal(result.status,0,result.stderr||result.stdout);
    return JSON.parse(result.stdout);
  };
  const offered=status().checks.suggestions;
  assert.deepEqual(offered.map((item:{kind:string;tool:string;installed:boolean})=>[item.kind,item.tool,item.installed]),
    [['lint','Biome',false],['coverage','c8',false],['property tests','fast-check',false]]);
  assert.match(offered[0].install,/@biomejs\/biome/);
  // A linter inside the script of a check is there already.
  const [manifest,settings]=[join(repo,'package.json'),file].map(path=>readFileSync(path,'utf8'));
  writeFileSync(join(repo,'package.json'),JSON.stringify({scripts:{check:'node --test && biome lint'}}));
  writeFileSync(file,JSON.stringify({id:'quality',repo:'.',target:'main',checks:[{name:'check',executable:'npm',args:['run','check']}]}));
  assert.ok(!status().checks.suggestions.some((item:{kind:string})=>item.kind==='lint'));
  writeFileSync(join(repo,'package.json'),manifest!);writeFileSync(file,settings!);
  const text=spawnSync(process.execPath,[cli,'setup','status',repo,'--state',state],{cwd:repo,encoding:'utf8',env:{...process.env,LOCALAPPDATA:root}});
  assert.match(text.stdout,/Suggested coverage · c8 · npx c8 --reporter=lcovonly npm test · report coverage\/lcov\.info · not installed: Add c8/);
  assert.match(text.stdout,/Suggested property tests · fast-check · not set up: Ask for one in a request/);
  const run=cliDouble(root,{},undefined);
  const save=(...args:string[])=>{
    const result=run(['setup','coverage',...args.slice(0,args.indexOf('--')),'--project',repo,...args.slice(args.indexOf('--'))]);
    assert.equal(result.status,0,result.stderr||result.stdout);
    return JSON.parse(readFileSync(file,'utf8')).coverage;
  };
  const writer='require("node:fs").writeFileSync("lcov.info","SF:a.js\\nDA:1,1\\nDA:2,0\\nend_of_record\\n")';
  assert.deepEqual(save('--report','lcov.info','--min-lines','80','--',process.execPath,'-e',writer),
    {executable:process.execPath,args:['-e',writer],report:'lcov.info',minLines:80});
  assert.notEqual(run(['setup','coverage','--report','../x.info','--project',repo,'--','node']).status,0);
  assert.notEqual(run(['setup','coverage','--report','x.info','--min-lines','150','--project',repo,'--','node']).status,0);
  const configured=status();
  assert.deepEqual(configured.checks.suggestions.map((item:{kind:string})=>item.kind),['lint','property tests']);
  // A property test is saved as a check of its own kind, and then no longer suggested.
  const beforeProperty=readFileSync(file,'utf8');
  const added=run(['setup','checks','add','REFUND-001 property test','--property','--project',repo,'--',process.execPath,'--version']);
  assert.equal(added.status,0,added.stderr||added.stdout);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).checks.at(-1),{name:'REFUND-001 property test',kind:'property',executable:process.execPath,args:['--version']});
  assert.deepEqual(status().checks.suggestions.map((item:{kind:string})=>item.kind),['lint']);
  assert.notEqual(run(['setup','coverage','--report','x.info','--property','--project',repo,'--','node']).status,0,'Only checks add takes it');
  writeFileSync(file,beforeProperty);
  const failing=status('--verify-checks').checks;
  assert.equal(failing.status,'failing');
  assert.match(failing.reason,/coverage failed: lines coverage 50% is below the minimum 80%/);
  save('--report','lcov.info','--min-lines','50','--',process.execPath,'-e',writer);
  const passing=status('--verify-checks').checks;
  assert.deepEqual(passing.results.find((result:{name:string})=>result.name==='coverage'),{name:'coverage',exitCode:0});
  assert.match(passing.reason,/Commit "crucible.json"/);

  // The running-app check is offered once the project shows users something, until the owner sets it or turns it off.
  writeFileSync(join(repo,'index.html'),'<h1>Sample</h1>');
  execFileSync('git',['add','index.html'],{cwd:repo,stdio:'pipe'});
  const kinds=()=>status().checks.suggestions.map((item:{kind:string})=>item.kind);
  assert.deepEqual(kinds(),['lint','property tests','app evidence']);
  const listed=spawnSync(process.execPath,[cli,'setup','status',repo,'--state',state],{cwd:repo,encoding:'utf8',env:{...process.env,LOCALAPPDATA:root}});
  assert.match(listed.stdout,/Suggested app evidence · capture script · not set up: Write a script/);
  const saved=JSON.parse(readFileSync(file,'utf8'));
  for(const appEvidence of [{when:'off'},{executable:'node',args:['scripts/evidence.mjs'],paths:['index.html']}]){
    writeFileSync(file,JSON.stringify({...saved,appEvidence}));
    assert.deepEqual(kinds(),['lint','property tests']);
  }
});

test('setup status says a request is not linked when the remote has a tracker but the project keeps tickets local (public #47)',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-setup-tracker-hint-')),state=join(root,'state'),repo=join(root,'sample');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  const git=(...args:string[])=>execFileSync('git',['-C',repo,...args],{stdio:'pipe'});
  git('init','-b','main');
  git('remote','add','origin','https://dev.azure.com/acme/Shop/_git/sample');
  writeFileSync(join(repo,'crucible.json'),JSON.stringify({id:'sample',repo:'.',target:'main',tracker:{type:'none'},checks:[]}));
  git('add','crucible.json');
  git('-c','user.name=t','-c','user.email=t@example.com','commit','-m','Configure Crucible');
  t.mock.method(process,'cwd',()=>repo);
  useGlobalConfig(t,join(root,'global.json'));
  const {readSetupStatus,formatSetupStatus}=await import('../src/install/setup-status.ts');
  const status=await readSetupStatus(state,undefined,{localAppData:root});
  assert.equal(status.repository.tracker.status,'declined');
  assert.match(status.repository.tracker.reason,/remote supports azure-devops.*not linked.*"tracker".*--issue/s);
  assert.match(formatSetupStatus(status),/Tracker \(none\) \[declined\].*not linked/);
  assert.ok(status.readiness.some(finding=>finding.kind==='tracker'&&/not linked/.test(finding.reason)),JSON.stringify(status.readiness));
});

test('setup status checks an Azure DevOps binding at bind time: the work item type, the permission, and a working binding (public #80)',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-setup-tracker-az-')),state=join(root,'state'),repo=join(root,'sample');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  const git=(...args:string[])=>execFileSync('git',['-C',repo,...args],{stdio:'pipe'});
  git('init','-b','main');
  const tracker={type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'};
  writeFileSync(join(repo,'crucible.json'),JSON.stringify({id:'sample',repo:'.',target:'main',tracker,checks:[]}));
  git('add','crucible.json');
  git('-c','user.name=t','-c','user.email=t@example.com','commit','-m','Configure Crucible');
  t.mock.method(process,'cwd',()=>repo);
  useGlobalConfig(t,join(root,'global.json'));
  const {env}=fakeTrackerTools(root);
  for(const key of ['AZ_EXECUTABLE','FAKE_TRACKER_LOG','FAKE_AZ_TYPES','FAKE_AZ_DENY_CREATE']){
    const previous=process.env[key];
    t.after(()=>previous===undefined?delete process.env[key]:process.env[key]=previous);
  }
  process.env.AZ_EXECUTABLE=env.AZ_EXECUTABLE;process.env.FAKE_TRACKER_LOG=env.FAKE_TRACKER_LOG;
  const {readSetupStatus}=await import('../src/install/setup-status.ts');
  process.env.FAKE_AZ_TYPES='Epic,Feature,Product Backlog Item,Task,Bug';
  const scrum=await readSetupStatus(state,undefined,{localAppData:root});
  assert.match(scrum.repository.tracker.reason,/creates Product Backlog Item work items/);
  process.env.FAKE_AZ_TYPES='Epic,Task';
  const unknown=await readSetupStatus(state,undefined,{localAppData:root});
  assert.equal(unknown.repository.tracker.status,'missing');
  assert.match(unknown.repository.tracker.reason,/cannot create tickets.*tracker\.workItemType/s);
  process.env.FAKE_AZ_TYPES='Epic,Issue,Task';process.env.FAKE_AZ_DENY_CREATE='1';
  const denied=await readSetupStatus(state,undefined,{localAppData:root});
  assert.match(denied.repository.tracker.reason,/cannot create Issue work items.*Create work item/s);
});

test('setup status --verify-checks runs the mutation check with HERDR_MUTATION_FILES, as a delivery does (#74)',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-setup-mutation-')),repo=join(root,'repo'),state=join(root,'state'),file=join(repo,'crucible.json');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'pipe'});
  useGlobalConfig(t,join(root,'global.json'));
  // The documented contract: changed paths come from HERDR_MUTATION_FILES, and the command exits non-zero without it.
  const contract='const raw=process.env.HERDR_MUTATION_FILES;if(raw===undefined)process.exit(1);'+
    'if(JSON.parse(raw).length!==0)process.exit(2);console.log(process.argv[1]==="survive"?JSON.stringify(["a.js:3 flipped"]):"[]")';
  const configure=(argument:string)=>{
    writeFileSync(file,JSON.stringify({id:'sample',repo:'.',target:'main',checks:[{name:'unit',executable:process.execPath,args:['--version']}],
      mutation:{executable:process.execPath,args:['-e',contract,argument]}}));
    execFileSync('git',['add','-A'],{cwd:repo,stdio:'pipe'});
    execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Configure mutation'],{cwd:repo,stdio:'pipe'});
  };
  const verify=()=>{
    const result=spawnSync(process.execPath,[cli,'setup','status',repo,'--state',state,'--json','--verify-checks'],
      {cwd:repo,encoding:'utf8',env:{...process.env,LOCALAPPDATA:root}});
    assert.equal(result.status,0,result.stderr||result.stdout);
    return JSON.parse(result.stdout).checks;
  };
  configure('clean');
  const passing=verify();
  assert.notEqual(passing.status,'failing',passing.reason);
  assert.deepEqual(passing.results.find((item:{name:string})=>item.name==='mutation'),
    {name:'mutation',exitCode:0,note:'Verified with no changed files, not as a full mutation run.'});
  assert.match(passing.reason,/mutation: Verified with no changed files/);
  configure('survive');
  const surviving=verify();
  assert.equal(surviving.status,'failing');
  assert.match(surviving.reason,/mutation failed: Mutation check found 1 surviving mutants \(maximum 0\)/);
});

test('what a superagent does counts only for the projects it listens to',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-superagent-use-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  assert.equal(readSuperagentUse(state,'shop').superagent,false,'nothing was set up yet');
  assert.deepEqual(readSuperagentUse(state,'shop',{copiedState:true}),{unread:true},'a copy may just lack the queue');
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  try{
    const install=(name:string,project:string|undefined,extra:object={})=>queue.installSuperagent({...superagentDefaults,name,project,tool:'claude',credential:randomUUID(),tokenHash:'fixture-'+name,...extra});
    install('lookout','shop',{events:['scheduled']});
    queue.superagents.addSchedule({name:'once',registration:'lookout',at:'2099-01-01T00:00:00Z'});
    assert.deepEqual(readSuperagentUse(state,'shop'),{superagent:false,ownSuperagent:false,owner:false,waking:false,schedules:false,council:false,reopen:undefined},
      'a listener for reminders alone answers no questions, and one reminder is no regular work');
    queue.superagents.addSchedule({name:'weekly',registration:'lookout',cron:'0 9 * * 1'});
    assert.equal(readSuperagentUse(state,'shop').schedules,true);
    assert.equal(readSuperagentUse(state,'other').schedules,false);
    install('shopkeeper','shop');
    assert.deepEqual([readSuperagentUse(state,'shop').ownSuperagent,readSuperagentUse(state,'other').superagent],[true,false]);
    install('everything',undefined);
    queue.setCouncil('on');
    const other=readSuperagentUse(state,'other');
    assert.deepEqual([other.superagent,other.ownSuperagent,other.council],[true,false,true]);
  }finally{queue.close();}
});
