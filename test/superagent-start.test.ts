import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {test} from 'node:test';
import {Context} from '@temporalio/activity';
import {backendIntakeCommand} from '../src/agents/backend-command.ts';
import {codexPermissionFingerprint} from '../src/agents/codex-permissions.ts';
import {dashboardCredentials,ownerKey} from '../src/platform/dashboard-auth.ts';
import {HerdrAdapter,type Invocation} from '../src/agents/herdr.ts';
import {loadProject} from '../src/project/project.ts';
import {FactoryStore,type Intake} from '../src/store.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {assertRequestIsNew,mayStartItself} from '../src/superagent/superagent-start.ts';
import {hold,limits} from './superagent-fixture.ts';
import {commitProjectFile,startFixture} from './superagent-start-fixture.ts';

test('a project start grant binds the qualified native permission settings for every backend',t=>{
  const codex={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
  const claude={cli:'claude',model:'claude-haiku-5-5',reasoning:'low'} as const;
  const copilot={cli:'copilot',model:testModel.modelId,reasoning:'low'} as const;
  const roles={orchestrator:codex,developer:claude,verifier:copilot};
  const f=startFixture(t,{backend:{roles},permissions:{yolo:false}}),project=loadProject(f.config);
  const select=(native:Record<string,unknown>,claudeArgs:string[]=[],copilotArgs:string[]=[])=>{
    const selected=f.store.requestSelection(project,{configuration:{version:1,roles},commands:{
      codex:{executable:process.execPath,args:[],codexPermissions:{cwd:f.repo,fingerprint:codexPermissionFingerprint(native)}},
      claude:{executable:process.execPath,args:claudeArgs},copilot:{executable:process.execPath,args:copilotArgs},
    }});
    f.store.completeSelection(selected.revision,project.id);
  };
  const readOnly={sandbox_mode:'read-only'},workspace={sandbox_mode:'workspace-write',sandbox_workspace_write:{network_access:false}};
  select(readOnly);
  const original=f.grant();
  select(workspace);
  f.refuse(f.submit,/worker permissions changed/i);
  f.refuse(f.intake,/worker permissions changed/i);
  assert.deepEqual(f.store.intakes(),[]);
  assert.equal(existsSync(f.dispatch),false);
  const approved=f.grant();
  assert.notEqual(approved.permissionsHash,original.permissionsHash);
  assert.equal(approved.checksHash,original.checksHash);
  select({...workspace,sandbox_workspace_write:{network_access:true}});
  f.refuse(f.submit,/worker permissions changed/i);
  select(workspace,['--allowedTools','WebFetch']);
  f.refuse(f.submit,/worker permissions changed/i);
  select(workspace,[],['--allow-all-tools']);
  f.refuse(f.submit,/worker permissions changed/i);
  select(workspace);
  const result=f.run(f.submit,f.name);
  assert.equal(result.status,0,result.stderr);
  assert.equal(f.store.intakes()[0]?.temporalBackend?.commands.codex?.codexPermissions?.fingerprint,codexPermissionFingerprint(workspace));
});

test('granting start locates the CLI without a provider probe and binds its executable',t=>{
  const claude={cli:'claude',model:'claude-haiku-5-5',reasoning:'low'} as const;
  const roles={orchestrator:claude,developer:claude,verifier:claude};
  const bin=mkdtempSync(join(tmpdir(),'hf-grant-cli-')),executable=join(bin,process.platform==='win32'?'claude.exe':'claude');
  writeFileSync(executable,'#!/bin/sh\nexit 1\n',{mode:0o755});
  // The fixture captures its environment when it is created, so the CLI's directory goes on PATH first.
  const path=process.env.PATH;
  process.env.PATH=bin+delimiter+(path??'');
  t.after(()=>{process.env.PATH=path;rmSync(bin,{recursive:true,force:true});});
  const f=startFixture(t,{backend:{roles},permissions:{yolo:false}}),project=loadProject(f.config);
  // No qualified selection exists and any provider probe fails, as with a signed-out Claude CLI.
  assert.equal(f.grant().project,f.original.id);
  const select=(command:string)=>{
    const selected=f.store.requestSelection(project,{configuration:{version:1,roles},commands:{claude:{executable:command,args:[]}}});
    f.store.completeSelection(selected.revision,project.id);
  };
  select(executable);
  const result=f.run(f.submit,f.name);
  assert.equal(result.status,0,result.stderr);
  select(join(f.state,'elsewhere','claude'));
  f.refuse(f.submit,/worker permissions changed/i);
});

test('setup can grant a fresh intake on an approved bootstrap project',t=>{
  const f=startFixture(t,{checks:[],bootstrap:true});
  assert.equal(f.grant().project,f.original.id);
  const status=f.run(['setup','status',f.original.id,'--json']);
  assert.equal(status.status,0,status.stderr);
  assert.deepEqual(JSON.parse(status.stdout).superagent.agents[0].grants,[{project:f.original.id,permission:'start'}]);
  const result=f.run(f.intake,f.name);
  assert.equal(result.status,0,result.stderr);
  assert.equal(f.store.intakes()[0]?.temporalProject?.bootstrap,true);
});

test('superagent start uses the registered project file and refuses caller copies',t=>{
  const f=startFixture(t),copy=join(f.repo,'copy.json');
  writeFileSync(copy,JSON.stringify(f.original));
  f.grant();
  f.configure({checks:[{...f.original.checks[0],args:['--help']}]});
  f.refuse(['submit',copy,f.brief],/registered project file/i);
  f.refuse(['intake',copy,f.request],/registered project file/i);
  f.refuse(f.submit,/checks changed/i);
  f.grant();
  writeFileSync(copy,JSON.stringify({...JSON.parse(readFileSync(f.config,'utf8')),concurrency:1}));
  f.refuse(['submit',copy,f.brief],/registered project file/i);
  assert.deepEqual(f.store.intakes(),[]);
  assert.equal(existsSync(f.dispatch),false);
});

test('a project start grant binds the effective tracker, architecture rules and triage settings',t=>{
  const f=startFixture(t,{architecture:{rules:'rules.md'}}),rule=join(f.repo,'rules.md');
  writeFileSync(rule,'Keep the API stable.');
  writeFileSync(join(f.repo,'other.md'),'Do not read this alternate rules file.');
  f.git('remote','add','origin','https://github.com/acme/widgets.git');
  const original=f.grant();
  f.configure({tracker:{type:'github',repo:'other/widgets'}});
  f.refuse(f.submit,/worker permissions changed/i);
  f.configure({architecture:{rules:'other.md'}});
  f.refuse(f.intake,/worker permissions changed/i);
  f.configure({triage:{narrowingRounds:3}});
  f.refuse(f.submit,/worker permissions changed/i);
  f.configure();
  writeFileSync(rule,'A changed house rule.');
  f.refuse(f.intake,/worker permissions changed/i);
  writeFileSync(rule,'Keep the API stable.');
  f.git('remote','set-url','origin','https://github.com/acme/other.git');
  f.refuse(f.submit,/worker permissions changed/i);
  f.git('remote','set-url','origin','https://github.com/acme/widgets.git');
  assert.deepEqual(f.store.intakes(),[]);
  assert.deepEqual(f.tracker.calls(),[]);
  assert.equal(f.grant().permissionsHash,original.permissionsHash,'restoring the project file restores the approved policy');
  const result=f.run(f.submit,f.name);
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(f.store.intakes()[0]?.temporalProject?.tracker,{type:'github',repo:'acme/widgets'});
  assert.deepEqual(f.store.intakes()[0]?.temporalProject?.triage,{autoApply:false});
  assert.equal(f.tracker.calls().filter(call=>call.args.includes('create')).length,1);
});

test('superagent input containing a state credential is refused before retention or filing',t=>{
  const f=startFixture(t,{tracker:{type:'github',repo:'acme/widgets'}});
  const other='sa_'+randomBytes(32).toString('base64url');
  f.queue.installSuperagent({name:'other',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(other),...limits});
  const dashboard=ownerKey(dashboardCredentials(f.state,f.state)),native=randomUUID();
  const credentials=[f.token,dashboard,native,other];
  ensureTemporalRoute(f.store,loadProject(f.config));
  const existing=f.store.createIntake(f.original.id,'Existing owner conversation');
  f.store.updateIntake(existing.id,existing.revision,{native:{session:randomUUID(),owner:{pid:process.pid,identity:'1234',token:native}}});
  f.grant();
  for(const secret of credentials){
    // Embed the credential within a word to exercise exact-value detection without token delimiters.
    const pasted=`prefixsa_${secret}suffix`;
    const brief={outcome:'Use JSON.',acceptance:[`The input is ${pasted}.`]};
    // JSON escapes must be checked after decoding the submitted text.
    const encoded=JSON.stringify(brief).replace(secret,'\\u'+secret.charCodeAt(0).toString(16).padStart(4,'0')+secret.slice(1));
    writeFileSync(f.brief,encoded);
    writeFileSync(f.request,`Use ${pasted}.`);
    for(const args of [f.submit,f.intake]){
      const {stdout,stderr}=f.refuse(args,/credential.*remove|remove.*credential/i);
      assert.equal((stdout+stderr).includes(secret),false);
    }
    writeFileSync(f.brief,JSON.stringify({outcome:`Use ${pasted}.`,acceptance:['The response is JSON.']}));
    f.refuse(f.submit,/credential.*remove|remove.*credential/i);
  }
  assert.deepEqual(f.store.intakes().map(item=>item.id),[existing.id]);
  assert.deepEqual(f.tracker.calls(),[]);
  assert.equal(existsSync(f.dispatch),false);
  const audit=JSON.stringify(f.queue.superagents.log());
  for(const secret of credentials)assert.equal(audit.includes(secret),false);
});

test('planning refuses edited, added and removed architecture rules after admission',async t=>{
  const f=startFixture(t,{architecture:{rules:'project-rules.md'}});
  const projectRule=join(f.repo,'project-rules.md'),globalRule=join(f.state,'crucible','architecture.md');
  mkdirSync(join(f.state,'crucible'));
  writeFileSync(projectRule,'Keep the API stable.');
  f.grant();
  const result=f.run(f.intake,f.name);
  assert.equal(result.status,0,result.stderr);
  const retained=f.store.intakes()[0]!;
  const intake=f.store.updateIntake(retained.id,retained.revision,{pending:true});
  const localAppData=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=f.state;
  t.after(()=>{
    if(localAppData===undefined)delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA=localAppData;
  });
  const {processConsoleTurn}=await import(new URL('../src/temporal/console-turn.mjs',import.meta.url).href) as {
    processConsoleTurn(store:FactoryStore,state:string,id:string,signal:AbortSignal,ensureWorker:()=>Promise<never>):Promise<Intake>;
  };
  const startWorker=t.mock.fn(async()=>{throw Error('Unexpected planning Worker start');});
  const plan=()=>processConsoleTurn(f.store,f.state,intake.id,new AbortController().signal,startWorker);
  writeFileSync(projectRule,'Change the API.');
  writeFileSync(globalRule,'Prefer compact JSON.');
  const changed=await plan();
  assert.equal(changed.pending,false);
  assert.match(changed.lastError??'',/architecture house rules/i);
  assert.match(changed.lastError??'',/changed[^\r\n]*project-rules\.md/i);
  assert.match(changed.lastError??'',/added[^\r\n]*architecture\.md/i);
  unlinkSync(globalRule);
  unlinkSync(projectRule);
  f.store.updateIntake(intake.id,changed.revision,{pending:true});
  const removed=await plan();
  assert.match(removed.lastError??'',/removed[^\r\n]*project-rules\.md/i);
  assert.equal(startWorker.mock.callCount(),0);
  assert.equal(f.store.intake(intake.id).temporalTurnInvocation,undefined);
  writeFileSync(projectRule,'Keep the API stable.');
  f.store.updateIntake(intake.id,removed.revision,{pending:true});
  await assert.rejects(plan(),/Unexpected planning Worker start/);
  assert.equal(startWorker.mock.callCount(),1);
});

test('a reserved planning turn refuses rule changes while it waits for execution',async t=>{
  const f=startFixture(t,{architecture:{rules:'project-rules.md'}}),rule=join(f.repo,'project-rules.md');
  writeFileSync(rule,'Keep the API stable.');
  f.grant();
  const result=f.run(f.intake,f.name);
  assert.equal(result.status,0,result.stderr);
  const intake=f.store.intakes()[0]!,project=intake.temporalProject!,backend=intake.temporalBackend!;
  const command=backendIntakeCommand(backend.configuration,backend.commands,backend.frozenPermissions);
  const id=randomUUID();
  const invocation={id,cwd:f.repo,directory:join(f.state,id),...command(intake,project)};
  assert.deepEqual(invocation.mvpReadSources?.files?.map(file=>file.toLowerCase()),[rule.toLowerCase()]);
  writeFileSync(rule,'Change the API.');
  t.mock.method(Context,'current',()=>({info:{workflowType:'intakeTurnWorkflow'},cancellationSignal:new AbortController().signal,heartbeat(){}}));
  t.mock.method(HerdrAdapter.prototype,'launch',async(_invocation:Invocation,beforeStart?:()=>void|Promise<void>)=>{
    await beforeStart?.();
    throw Error('Unexpected planning launch');
  });
  const {executeInvocation}=await import(new URL('../src/temporal/activities.mjs',import.meta.url).href) as {
    executeInvocation(invocation:Invocation):Promise<{state:string;failure?:string}>;
  };
  const observed=await executeInvocation(invocation);
  assert.equal(observed.state,'unavailable');
  assert.match(observed.failure??'',/changed[^\r\n]*project-rules\.md/i);
});

test('the reference identifies the run-time settings outside the superagent start snapshot',()=>{
  const reference=readFileSync(new URL('../docs/REFERENCE.md',import.meta.url),'utf8');
  assert.ok(/legacy Copilot model and (?:reasoning )?effort[^\n]*global owner-response timeout[^\n]*run time[^\n]*outside the (?:start )?snapshot/i.test(reference),
    'Document that these three settings are resolved at run time, outside the snapshot.');
});

test('a start grant goes stale when the project target changes, and setup status and the refusal name the change',t=>{
  const f=startFixture(t);
  f.git('branch','dev');
  f.grant();
  const fresh=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout);
  assert.equal(fresh.superagent.registration.status,'done');
  f.configure({target:'dev'});
  const status=f.run(['setup','status',f.original.id,'--json']);
  assert.equal(status.status,0,status.stderr);
  const {registration,agents}=JSON.parse(status.stdout).superagent;
  assert.equal(registration.status,'missing');
  assert.match(registration.reason,/target main -> dev/);
  assert.match(registration.reason,/--grant start --project 'sample'/);
  assert.deepEqual(agents[0].grants[0].changes,['target main -> dev']);
  const list=f.run(['superagent','list','--json']);
  assert.equal(list.status,0,list.stderr);
  assert.deepEqual(JSON.parse(list.stdout)[0].startGrants[0].stale.changes,['target main -> dev']);
  assert.match(f.run(['superagent','list']).stdout,/start for sample is stale: target main -> dev/);
  f.refuse(f.intake,/target main -> dev/);
  assert.deepEqual(f.store.intakes(),[]);
  // The owner's re-grant is the one confirmation: it follows the project file to the new target.
  assert.equal(f.grant().target,'dev');
  assert.equal(f.store.project(f.original.id).target,'dev');
  const after=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout);
  assert.equal(after.superagent.registration.status,'done');
  const result=f.run(f.intake,f.name);
  assert.equal(result.status,0,result.stderr);
  assert.equal(f.store.intakes()[0]?.temporalProject?.target,'dev');
});

test('a stale start grant names changed checks and worker permissions',t=>{
  const f=startFixture(t);
  f.grant();
  f.configure({checks:[{...f.original.checks[0],args:['--help']}],concurrency:1});
  const {registration}=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout).superagent;
  assert.equal(registration.status,'missing');
  assert.match(registration.reason,/checks/);
  assert.match(registration.reason,/worker permissions/);
  f.refuse(f.intake,/checks and worker permissions changed/);
});

/** Commits the project file on the fixture's target and returns the commit, as a delivered ticket's settlement records it. */

test('checks declared by the project\'s own delivered setup ticket carry a bootstrap start grant over; other check changes stay stale (#42)',async t=>{
  const f=startFixture(t,{checks:[],bootstrap:true});
  const approved=f.grant();
  assert.equal(approved.bootstrap,true);
  const declared=[{name:'check',executable:process.execPath,args:['-v']}];
  const registration=()=>JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout).superagent.registration;
  // The setup ticket's edit is on the project file, but no setup ticket of this project was delivered yet.
  f.configure({checks:declared,bootstrap:undefined});
  const delivered=commitProjectFile(f,'Declare checks');
  assert.equal(registration().status,'missing');
  assert.match(registration().reason,/stale: checks/);
  assert.match(registration().reason,/owner can re-approve with crucible superagent permissions lookout --grant start/s);
  f.refuse(f.intake,/checks changed.*re-approve with crucible superagent permissions/s);
  // A ticket that is not the Crucible-assigned setup ticket, or not delivered, does not count.
  const goal=f.store.createIntake(f.original.id,'Set up the project.');
  const setupItem={key:'gate-setup',gateSetup:true as const,outcome:'Set up project checks',acceptance:[],covers:[],dependencies:[]};
  f.store.updateIntake(goal.id,goal.revision,{plan:[{...setupItem,gateSetup:undefined},{...setupItem,key:'feature',gateSetup:undefined}] as never});
  assert.equal(registration().status,'missing');
  f.store.updateIntake(goal.id,f.store.intake(goal.id).revision,{plan:[setupItem]});
  const binding={intake:goal.id,outcome:'gate-setup',title:'Set up project checks',reason:'local'};
  f.store.claimTicket({...binding,settlement:{outcome:'Blocked',reason:'x',commit:delivered,closed:true,at:new Date().toISOString()}} as never);
  assert.equal(registration().status,'missing');
  f.store.saveTicket({...binding,settlement:{outcome:'Delivered',commit:delivered,closed:true,at:new Date().toISOString()}} as never);
  // The grant now holds: setup status reports it current.
  assert.equal(registration().status,'done');
  assert.equal(JSON.parse(f.run(['superagent','list','--json']).stdout)[0].startGrants[0].stale,undefined);
  // The project file must be exactly the delivered one: any later edit makes the grant stale, even before the next request.
  f.configure({checks:[{...declared[0]!,args:['--help']}],bootstrap:undefined});
  assert.match(registration().reason,/stale: checks/);
  f.configure({checks:declared,bootstrap:undefined});
  assert.equal(registration().status,'done');
  // The next start capture stores the carried grant once (the CLI's intake and submit go through it).
  const {captureSuperagentStart}=await import('../src/superagent/superagent-start.ts');
  const localAppData=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=f.state;
  try{
    const actor={name:f.name,credential:f.queue.superagents.credential(f.name).credential};
    const captured=await captureSuperagentStart(f.store,f.state,actor,f.config);
    assert.equal(captured.grant.bootstrap,undefined);
  }finally{if(localAppData===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=localAppData;}
  const carried=f.queue.superagents.get(f.name).startGrants![0]!;
  assert.equal(carried.bootstrap,undefined);
  assert.deepEqual(carried.carried,[approved.checksHash]);
  assert.notEqual(carried.checksHash,approved.checksHash);
  assert.ok(f.queue.superagents.snapshot().log.some(entry=>entry.action==='carry start grant'));
  // The carry-over is spent: any later checks change makes the grant stale again, with the owner's dashboard fix.
  f.configure({checks:[{...declared[0]!,args:['--help']}],bootstrap:undefined});
  commitProjectFile(f,'Change checks');
  assert.match(registration().reason,/stale: checks/);
  f.refuse(f.intake,/checks changed/);
});

test('a bootstrap start grant stays stale when the carry-over also changes other check settings or worker permissions (#42)',t=>{
  const f=startFixture(t,{checks:[],bootstrap:true});
  f.grant();
  const goal=f.store.createIntake(f.original.id,'Set up the project.');
  f.store.updateIntake(goal.id,goal.revision,{plan:[{key:'gate-setup',gateSetup:true,outcome:'Set up',acceptance:[],covers:[],dependencies:[]}]});
  const declared=[{name:'check',executable:process.execPath,args:['-v']}];
  const changes=(settings:Record<string,unknown>)=>{
    f.configure({checks:declared,bootstrap:undefined,...settings});
    const commit=commitProjectFile(f,'Declare checks '+JSON.stringify(settings));
    const settlement={outcome:'Delivered',commit,closed:true,at:new Date().toISOString()};
    const binding={intake:goal.id,outcome:'gate-setup',title:'Set up',reason:'local',settlement};
    if(!f.store.claimTicket(binding as never))f.store.saveTicket(binding as never);
    return JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout).superagent.agents[0].grants[0].changes;
  };
  assert.deepEqual(changes({cleanChecks:false}),['checks']);
  // The checks do not carry over with a changed worker policy, so both are stale.
  assert.deepEqual(changes({concurrency:1}),['checks','worker permissions']);
  assert.equal(changes({}),undefined);
});

test('a bootstrap carry-over never stores a grant whose worker permissions also changed (#42)',async t=>{
  const f=startFixture(t,{checks:[],bootstrap:true});
  const approved=f.grant();
  const goal=f.store.createIntake(f.original.id,'Set up the project.');
  f.store.updateIntake(goal.id,goal.revision,{plan:[{key:'gate-setup',gateSetup:true,outcome:'Set up',acceptance:[],covers:[],dependencies:[]}]});
  // The delivered setup ticket declared the checks and also loosened the worker policy in the same project file.
  f.configure({checks:[{name:'check',executable:process.execPath,args:['-v']}],bootstrap:undefined,concurrency:1});
  const commit=commitProjectFile(f,'Declare checks and change permissions');
  f.store.claimTicket({intake:goal.id,outcome:'gate-setup',title:'Set up',reason:'local',
    settlement:{outcome:'Delivered',commit,closed:true,at:new Date().toISOString()}} as never);
  const {captureSuperagentStart}=await import('../src/superagent/superagent-start.ts');
  const localAppData=process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA=f.state;
  try{
    const actor={name:f.name,credential:f.queue.superagents.credential(f.name).credential};
    await assert.rejects(captureSuperagentStart(f.store,f.state,actor,f.config),/worker permissions changed/);
  }finally{if(localAppData===undefined)delete process.env.LOCALAPPDATA;else process.env.LOCALAPPDATA=localAppData;}
  // The stored grant is the owner's approval, unchanged, and nothing was carried.
  assert.deepEqual(f.queue.superagents.get(f.name).startGrants![0],approved);
  assert.ok(!f.queue.superagents.snapshot().log.some(entry=>entry.action==='carry start grant'));
  f.refuse(f.intake,/worker permissions changed/);
});

test('a project with goals moves to a new target in place after one owner re-approval',t=>{
  const f=startFixture(t);
  f.git('branch','dev');
  f.grant();
  const earlier=f.run(f.intake,f.name);
  assert.equal(earlier.status,0,earlier.stderr);
  f.configure({target:'dev'});
  const {registration}=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout).superagent;
  assert.equal(registration.status,'missing');
  assert.match(registration.reason,/target main -> dev.*move project sample to the new target.*--grant start --project 'sample'/);
  f.refuse(f.intake,/target main -> dev.*--grant start --project 'sample'/);
  assert.equal(f.grant().target,'dev');
  assert.equal(f.store.project(f.original.id).target,'dev');
  assert.equal(JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout).superagent.registration.status,'done');
  const result=f.run(f.intake,f.name);
  assert.equal(result.status,0,result.stderr);
  // The earlier goal keeps the target it was approved for; the new request goes to the new target.
  assert.deepEqual(f.store.intakes().map(item=>[item.project,item.temporalProject?.target]),[['sample','main'],['sample','dev']]);
});

test('a project file that names another registered project selects it on the same file',t=>{
  const f=startFixture(t);
  f.git('branch','dev');
  f.grant();
  f.configure({id:'sample-dev',target:'dev'});
  f.store.registerProject(loadProject(f.config));
  const {registration}=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout).superagent;
  assert.match(registration.reason,/now belongs to project sample-dev.*--revoke start --project 'sample'/);
  const granted=f.run(['superagent','permissions',f.name,'--grant','start','--project','sample-dev']);
  assert.equal(granted.status,0,granted.stderr);
  const result=f.run(f.intake,f.name);
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(f.store.intakes().map(item=>[item.project,item.temporalProject?.target]),[['sample-dev','dev']]);
});

test('setup status does not count a start grant whose project file is unreadable',t=>{
  const f=startFixture(t);
  f.grant();
  writeFileSync(f.config,'{not json');
  const {registration}=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout).superagent;
  assert.notEqual(registration.status,'done');
});

test('superagent start refuses a project file that several records claim without its id',t=>{
  const f=startFixture(t);
  f.git('branch','dev');
  f.configure({id:'sample-dev',target:'dev'});
  f.store.registerProject(loadProject(f.config));
  const granted=f.run(['superagent','permissions',f.name,'--grant','start','--project','sample-dev']);
  assert.equal(granted.status,0,granted.stderr);
  f.configure({id:'unregistered',target:'dev'});
  f.refuse(f.intake,/Projects sample, sample-dev are registered for this project file, and none has its id unregistered/);
  assert.deepEqual(f.store.intakes(),[]);
});

test('setup status defers a Codex grant check to the start of work without launching Codex',t=>{
  const codex={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
  const f=startFixture(t,{backend:{roles:{orchestrator:codex,developer:codex,verifier:codex}},permissions:{yolo:false}});
  // The CLI double fails any provider probe, so a launched Codex inspection would fail this status read.
  const project=loadProject(f.config);
  f.queue.superagents.permissions(f.name,['start'],[],{project:f.original.id,snapshot:{project:f.original.id,repo:project.repo,
    target:'main',checksHash:'',permissionsHash:''}});
  const status=f.run(['setup','status',f.original.id,'--json']);
  assert.equal(status.status,0,status.stderr);
  const [grant]=JSON.parse(status.stdout).superagent.agents[0].grants;
  assert.match(grant.unverified,/Codex worker permissions are checked when work starts/);
  assert.equal(grant.deferred,true);
});

// #824 (public #37): the request this start grant opened starts on its replies, after a route question and on a settled plan.

test('a superagent cannot open a request that already waits, and learns how to answer it (portal fault 56)',t=>{
  const f=startFixture(t);
  f.grant();
  const title='Add subtract(a, b) to src/math.mjs with a node:test test';
  // The planner asked its question, but no event about it was raised yet.
  writeFileSync(f.turn,JSON.stringify({messages:[{role:'user',content:title+'.\n\nKeep it small.'},{role:'assistant',content:'Suggested route: none. Reply proceed.',ownerPending:true}]}));
  writeFileSync(f.request,title+'.\n\nKeep it small.');
  const first=f.run(f.intake,f.name);
  assert.equal(first.status,0,first.stderr);
  const waiting=f.store.intakes()[0]!;
  const repeats=[title+'.\n\nKeep it small.','Project: other\n\n'+title+'\n\nproceed'];
  for(const text of repeats){
    writeFileSync(f.request,text);
    const refused=f.refuse(f.intake,/Nothing was opened/);
    assert.ok(refused.stderr.includes(`goal ${waiting.id} and waits`),refused.stderr);
    assert.match(refused.stderr,/superagent resume --as lookout names the event to answer/);
  }
  writeFileSync(f.brief,JSON.stringify({outcome:title,acceptance:['It subtracts.']}));
  f.refuse(f.submit,/Nothing was opened/);
  // Once the hold is there, the refusal names it.
  const event=hold(f.queue,Date.now(),'hold',waiting.id);
  assert.match(f.refuse(f.submit,/Nothing was opened/).stderr,new RegExp(`superagent answer ${event} <decision.json> --as lookout`));
  assert.equal(f.store.intakes().length,1);
  assert.equal(f.queue.superagents.log(f.name).filter(row=>row.result==='refused').length,4);
  const listed=f.run(['status'],f.name);
  assert.equal(listed.status,0,listed.stderr);
  assert.equal(JSON.parse(listed.stdout).goals[0].title,title);
  // Other work passes, and so does the same work once the owner closed the first request.
  writeFileSync(f.request,'Add multiply(a, b).');
  writeFileSync(f.turn,JSON.stringify({messages:[{role:'user',content:'Add multiply(a, b).'},{role:'assistant',content:'Reply proceed.',ownerPending:true}]}));
  assert.equal(f.run(f.intake,f.name).status,0);
  f.store.updateIntake(waiting.id,f.store.intake(waiting.id).revision,{dashboardDismissedAt:new Date().toISOString()});
  writeFileSync(f.request,repeats[0]!);
  const again=f.run(f.intake,f.name);
  assert.equal(again.status,0,again.stderr);
});

test('a start without a word needs what the word would need (portal faults 112 and 155)',t=>{
  const f=startFixture(t),actor={name:f.name};
  f.grant();
  writeFileSync(f.request,'Add divide(a, b).');
  // The grant that let the request in can end while the plan is made: the plan then goes back to the owner.
  const brief={outcome:'Add divide(a, b)',acceptance:['It divides.'],dependencies:[]},ended={name:f.name,credential:'gone',checksHash:'old',permissionsHash:'old'};
  writeFileSync(f.turn,JSON.stringify({ready:true,start:true,selfStarted:true,brief,superagent:ended,
    messages:[{role:'user',content:'Add divide(a, b).'},{role:'assistant',content:'Starting.'}]}));
  const result=f.run(f.intake,f.name);
  const [returned]=f.store.intakes();
  assert.deepEqual([returned?.start,returned?.selfStarted],[false,undefined],result.stderr);
  assert.match(returned!.messages.at(-1)!.content,/may not start work in this project any more\. Start it as the owner/);
  assert.equal(mayStartItself(f.store,f.state,actor,returned!),false);
  f.queue.superagents.setPermissionsAndOwnerProjects(f.name,[],[],['sample'],Date.now());
  assert.equal(mayStartItself(f.store,f.state,actor,returned!),true);
});

test('a running goal refuses its repeat, an ended one and one with outdated checks do not (portal fault 56)',async t=>{
  const f=startFixture(t),actor={name:f.name},grant=f.grant();
  const intake=f.store.createIntake('sample','Use JSON.');
  const check=(options:Partial<Parameters<typeof assertRequestIsNew>[5]>={})=>
    assertRequestIsNew(f.store,f.state,actor,'sample','use  JSON',{running:async()=>true,sees:()=>true,...options});
  await assert.rejects(check(),/is being planned/);
  await assertRequestIsNew(f.store,f.state,actor,'other','use  JSON',{running:async()=>true,sees:()=>true});
  await check({sees:()=>false});
  f.store.updateIntake(intake.id,0,{superagent:{name:f.name,credential:'c',checksHash:'old',permissionsHash:grant.permissionsHash}});
  await check({grant});
  f.store.updateIntake(intake.id,1,{pending:false,superagent:undefined,temporalAdmission:{workflowId:'w',runId:'r'} as Intake['temporalAdmission']});
  await assert.rejects(check(),/and runs/);
  await check({running:async()=>false});
});

test('of two submissions of the same request at the same moment only one is stored (#1359)',async t=>{
  const f=startFixture(t),actor={name:f.name};
  const check=()=>assertRequestIsNew(f.store,f.state,actor,'sample','Use JSON.',{running:async()=>true,sees:()=>true});
  const submit=(stillNew:()=>void)=>f.store.atomically(()=>{stillNew();return f.store.createIntake('sample','Use JSON.');});
  const [first,second]=await Promise.all([check(),check()]);
  const stored=submit(first!);
  assert.throws(()=>submit(second!),new RegExp(`already there as goal ${stored.id}`));
  assert.equal(f.store.intakes('sample').length,1);
});

test('the repair that an open ticket waits for is a request of its own, also when it names that goal (portal faults 313 and 320)',async t=>{
  const f=startFixture(t),actor={name:f.name},open=f.store.createIntake('sample','Add count(cart).');
  const check=(text:string)=>assertRequestIsNew(f.store,f.state,actor,'sample',text,{running:async()=>true,sees:()=>true});
  for(const id of [open.id,open.id.slice(0,8)])
    await check(`Fix the failing test test/hours.test.mjs on main outside ticket AB#401. Goal ${id}, ticket AB#401, waits for this.`);
  await assert.rejects(check('Add count(cart).'),/is already there as goal/);
});

test('a request for a ticket that another open request works on is refused with the way to go on with that one (portal fault 142)',t=>{
  const f=startFixture(t,{tracker:{type:'github',repo:'acme/widgets'}});
  f.grant();
  const title='AB subtract(a, b)';
  writeFileSync(f.turn,JSON.stringify({ready:true,messages:[{role:'user',content:title},{role:'assistant',content:'Plan settled. Reply proceed.'}],
    brief:{outcome:title,acceptance:['It subtracts.'],dependencies:[],ticket:{ref:'#12'}}}));
  writeFileSync(f.request,title);
  assert.equal(f.run(f.intake,f.name).status,0);
  const open=f.store.intakes()[0]!;
  writeFileSync(f.turn,'{}');
  writeFileSync(f.request,'Project: sample\n\n#12: Build the subtraction');
  const refused=f.refuse(f.intake,/Nothing was opened: #12 already belongs to the request "AB subtract\(a, b\)"/).stderr;
  assert.match(refused,new RegExp(`crucible status --intake ${open.id} --as lookout`));
  assert.match(refused,new RegExp(`crucible cancel --intake ${open.id} --as lookout`));
  assert.match(refused,/such as a repair that #12 waits for, begin with that work, name #12 only after it/);
  // Every other way in: an issue named beside the text, a finished brief, and the owner's own terminal.
  writeFileSync(f.request,'Build the subtraction');
  f.refuse([...f.intake,'--issue','12'],/#12 already belongs/);
  writeFileSync(f.brief,JSON.stringify({outcome:'https://github.com/acme/widgets/issues/12 build it',acceptance:['It subtracts.']}));
  f.refuse(f.submit,/#12 already belongs/);
  writeFileSync(f.request,'#12: Build the subtraction');
  const event=hold(f.queue,Date.now(),'hold',open.id),own=f.run(f.intake);
  assert.equal(own.status,1,own.stdout);
  assert.match(own.stderr,new RegExp(`superagent answer ${event} <decision.json>`));
  assert.doesNotMatch(own.stderr,/--as/);
  assert.equal(f.store.intakes().length,1);
  // Once the owner ended that request, the ticket is free.
  f.store.updateIntake(open.id,f.store.intake(open.id).revision,{dashboardDismissedAt:new Date().toISOString(),ready:false});
  const again=f.run(f.intake,f.name);
  assert.equal(again.status,0,again.stderr);
});
