import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,unlinkSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {Context} from '@temporalio/activity';
import {backendIntakeCommand} from '../src/agents/backend-command.ts';
import {codexPermissionFingerprint} from '../src/agents/codex-permissions.ts';
import {dashboardCredentials,ownerKey} from '../src/platform/dashboard-auth.ts';
import {HerdrAdapter,type Invocation} from '../src/agents/herdr.ts';
import {loadProject} from '../src/project/project.ts';
import {FactoryStore,type Intake} from '../src/store.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {failedPlanningNotice,planningQuestionNotice,planningWatchHold} from '../src/superagent/watch-events.ts';
import {failedPlanningAnswers,ownerDecisionsReply,ownerRound,planningFailed} from '../src/work/intake-workflow.ts';
import {fakeTrackerTools} from './fake-tracker.ts';
import {cliDouble,fixture,fixtureGit,limits} from './superagent-fixture.ts';

function startFixture(t:TestContext,settings:Record<string,unknown>={}){
  let opened:FactoryStore|undefined;
  t.after(()=>opened?.close());
  const {state,queue}=fixture(t),{repo,git}=fixtureGit(state),file=join(state,'factory.sqlite');
  const config=join(repo,'crucible.json'),request=join(state,'request.txt'),brief=join(state,'brief.json'),dispatch=join(state,'dispatched.json');
  const turn=join(state,'planning-turn.json'),delegations=join(state,'delegations.log'),delegationFailure=join(state,'delegation-fails');
  const original={id:'sample',repo:'.',target:'main',checks:[{name:'check',executable:process.execPath,args:['-v']}],...settings};
  const configure=(changes:Record<string,unknown>={})=>writeFileSync(config,JSON.stringify({...original,...changes}));
  configure();
  const store=opened=new FactoryStore(file);
  store.registerProject(loadProject(config));
  writeFileSync(request,'Use JSON.');
  writeFileSync(brief,JSON.stringify({outcome:'Use JSON.',acceptance:['The response is JSON.']}));
  const token='sa_'+randomBytes(32).toString('base64url'),name='lookout';
  // No test here waits a claim out, and a loaded Windows runner spends more than the fixture's 5 s lease between a claim and its check (#968).
  queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits,leaseMs:120_000});
  const tracker=fakeTrackerTools(state);
  const run=cliDouble(state,{
    './backend-model-inspection.ts':`export async function inspectBackendModels(){ throw Error('Unexpected provider probe'); }`,
    './temporal-delegation.ts':`
      import {appendFileSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
      import {openTickets} from ${JSON.stringify(new URL('../src/work/tickets.ts',import.meta.url).href)};
      export function assertIntakeTarget(){}
      export async function processTemporalConsoleTurn(store,_state,id){
        const intake=store.intake(id);
        writeFileSync(${JSON.stringify(dispatch)},JSON.stringify(intake));
        // A test can script what the planning turn settles.
        const turn=existsSync(${JSON.stringify(turn)})?JSON.parse(readFileSync(${JSON.stringify(turn)},'utf8')):{};
        return store.updateIntake(id,intake.revision,{pending:false,...turn});
      }
      export async function delegateSelectedTemporalIntake(store,_state,id){
        appendFileSync(${JSON.stringify(delegations)},id+'\\n');
        if(existsSync(${JSON.stringify(delegationFailure)}))throw Error('The Temporal worker is unreachable.');
        const result=await openTickets(store,id);
        writeFileSync(${JSON.stringify(dispatch)},JSON.stringify(store.intake(id)));
        return result;
      }`,
  },token,state,tracker.env);
  const grant=()=>{
    const result=run(['superagent','permissions',name,'--grant','start','--project',original.id]);
    assert.equal(result.status,0,result.stderr);
    return queue.superagents.get(name).startGrants![0]!;
  };
  const intake=['intake',config,request,'--json'],submit=['submit',config,brief];
  const refuse=(args:string[],reason:RegExp)=>{
    const result=run(args,name);
    assert.equal(result.status,1,result.stderr||'The superagent start succeeded');
    assert.match(result.stderr,reason);
    return result;
  };
  return {state,queue,repo,git,store,original,configure,config,request,brief,dispatch,turn,delegations,delegationFailure,tracker,token,name,run,grant,intake,submit,refuse};
}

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
function commitProjectFile(f:ReturnType<typeof startFixture>,message:string){
  f.git('add','crucible.json');
  f.git('commit','--allow-empty','-m',message);
  return spawnSync('git',['rev-parse','HEAD'],{cwd:f.repo,encoding:'utf8'}).stdout.trim();
}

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
test('the start grant that admitted a request may answer its route question and start its settled plan',t=>{
  const f=startFixture(t);
  f.grant();
  const admitted=f.run(f.intake,f.name);
  assert.equal(admitted.status,0,admitted.stderr);
  const reply=(id:string,content:string,changes:Partial<Intake>={})=>{
    const intake=f.store.intake(id);
    return f.store.updateIntake(id,intake.revision,{pending:false,...changes,messages:[...intake.messages,{role:'assistant',content,ownerPending:true}]});
  };
  const observe=(intake:Intake,key:string)=>{
    const index=intake.messages.length-1;
    f.queue.observe({time:new Date().toISOString(),complete:true,active:[intake.id],uncertain:[],candidates:[{key,stable:true,holdType:'planning',
      hold:planningWatchHold(intake.id,index,intake.messages[index]!.content),
      event:{kind:'needs-owner',project:intake.project,goal:intake.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
    const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===intake.id)!.event.id;
    const claim=f.run(['superagent','claim',event],f.name);
    assert.equal(claim.status,0,claim.stderr);
    return event;
  };
  const decision=(value:Record<string,string>)=>{
    const file=join(f.state,randomUUID()+'.json');
    writeFileSync(file,JSON.stringify({reason:'The person asked for it.',...value}));
    return file;
  };
  const answer=(event:string,value:Record<string,string>)=>f.run(['superagent','answer',event,decision(value),'--json'],f.name);
  const request=f.store.intakes()[0]!;
  const route=reply(request.id,'Suggested route: none (direct ticket). Reply proceed, skip, or name another route.',
    {temporalAdmission:{...request.temporalAdmission,runId:'planning-run'} as Intake['temporalAdmission']});
  const proceeded=answer(observe(route,'route'),{decision:'proceed'});
  assert.equal(proceeded.status,0,proceeded.stderr);
  const continuation=f.store.intakes().find(item=>item.continuationOf===request.id)!;
  // The planner and the turn reader treat this reply like the owner's, so a settled plan starts at once.
  assert.deepEqual([continuation.messages.at(-1)!.content,continuation.messages.at(-1)!.superagentDecision,typeof continuation.messages.at(-1)!.superagentStart],
    ['proceed',undefined,'string']);
  // A planner that still asks for the go-ahead gets it from the same grant.
  const settled=reply(continuation.id,'Plan settled. Reply "start" to start it.',{ready:true,start:false,
    brief:{outcome:'Use JSON.',acceptance:['The response is JSON.'],dependencies:[]}});
  const event=observe(settled,'settled');
  const brief=JSON.parse(f.run(['superagent','brief',event,'--json'],f.name).stdout);
  assert.ok(brief.commands.some((command:string)=>command.startsWith('crucible superagent answer '+event)),JSON.stringify(brief.commands));
  assert.match(brief.ruling,/no answer ids.*"decision"/);
  const guessed=answer(event,{answer:'proceed'});
  assert.equal(guessed.status,1);
  assert.match(guessed.stderr,/planning question offers no answer ids.*\{"decision"/);
  // A refusal that changed nothing keeps the claim, so the right answer follows at once.
  assert.equal(f.queue.superagents.snapshot().events.find(item=>item.event.id===event)!.claim?.name,f.name);
  const started=answer(event,{decision:'start'});
  assert.equal(started.status,0,started.stderr);
  const go=f.store.intake(continuation.id).messages.at(-1)!;
  assert.deepEqual([go.content,go.superagentDecision,typeof go.superagentStart],['start',undefined,'string']);
  // Without the admitting grant, a settled plan still waits for the owner.
  const owner=f.store.createIntake(request.project,'Use YAML.',{project:loadProject(f.config),backend:request.temporalBackend??null});
  f.store.updateIntake(owner.id,owner.revision,{pending:false});
  const ownerPlan=reply(owner.id,'Plan settled. Reply "start" to start it.',{ready:true,start:false,
    brief:{outcome:'Use YAML.',acceptance:['The response is YAML.'],dependencies:[]}});
  const refused=answer(observe(ownerPlan,'owner-plan'),{decision:'start'});
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/needs the owner’s approval/);
  assert.equal(f.store.intake(owner.id).messages.length,ownerPlan.messages.length);
});

// Live run: a case-list hold the Orchestrator could not settle after the answer refused every answer with its own text.
test('a superagent can answer a planning hold again after the Orchestrator could not write a case list',t=>{
  const f=startFixture(t);
  f.grant();
  assert.equal(f.run(f.intake,f.name).status,0);
  const draft=f.store.createIntake(f.original.id,'Add divide(a, b).',{project:loadProject(f.config),backend:null});
  const question='The Orchestrator could not write a case list after your answer for “Add divide(a, b)”.';
  const held=f.store.updateIntake(draft.id,draft.revision,{pending:false,ready:false,start:false,
    brief:{outcome:'Add divide(a, b).',acceptance:['divide works.'],dependencies:[]},
    caseHold:{key:'goal-hold',question,exhausted:true},caseAnswers:[{identity:'goal-hold',answer:'It returns a quotient.'}],
    messages:[...draft.messages,{role:'assistant',content:question,ownerPending:true}]});
  const index=held.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[held.id],uncertain:[],candidates:[{key:'case-hold',stable:true,holdType:'planning',
    hold:planningWatchHold(held.id,index,question),
    event:{kind:'needs-owner',project:held.project,goal:held.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===held.id)!.event.id;
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const file=join(f.state,'again.json');
  writeFileSync(file,JSON.stringify({decision:'divide(6, 3) returns 2 and divide(1, 0) throws.',reason:'The owner approved.'}));
  const answered=f.run(['superagent','answer',event,file,'--json'],f.name);
  assert.equal(answered.status,0,answered.stderr);
  assert.doesNotMatch(answered.stderr,/could not write a case list/);
  // The answer reached the Orchestrator as a new planning turn (the fixture's turn reader has already consumed it).
  const sent=f.store.intakes().find(item=>item.id===held.id||item.continuationOf===held.id&&item.messages.some(message=>message.content===
    'divide(6, 3) returns 2 and divide(1, 0) throws.'));
  assert.ok(sent?.messages.some(message=>message.role==='user'&&message.content==='divide(6, 3) returns 2 and divide(1, 0) throws.'));
});

// #1196: `crucible submit` keeps no backend, so the answer to its acceptance question chooses the configured CLI before it stores the reply.
test('an acceptance answer to a submitted request chooses the configured CLI first, also for an answer stored without one',async t=>{
  const f=startFixture(t);
  f.grant();
  const {globalConfigFile}=await import('../src/platform/state-home.ts'),settings=globalConfigFile(f.state);
  mkdirSync(join(settings,'..'),{recursive:true});
  ensureTemporalRoute(f.store,loadProject(f.config));
  const question='What observable result should count as acceptance for “Use JSON.”?';
  const hold=(outcome:string)=>{
    const draft=f.store.createIntake(f.original.id,outcome,{project:loadProject(f.config),brief:{outcome,acceptance:['It works.'],dependencies:[]}});
    const held=f.store.updateIntake(draft.id,draft.revision,{ready:false,start:false,caseHold:{key:'goal-hold',question},
      messages:[...draft.messages,{role:'assistant',content:question,ownerPending:true}]});
    f.queue.observe({time:new Date().toISOString(),complete:true,active:[held.id],uncertain:[],candidates:[planningQuestionNotice(held.id,held.project,null,question,held.messages.length-1)]});
    const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===held.id)!.event.id;
    assert.equal(f.run(['superagent','claim',event],f.name).status,0);
    return {held:f.store.intake(held.id),event};
  };
  const file=join(f.state,'cases.json');
  writeFileSync(file,JSON.stringify({decision:'The response is JSON.',reason:'The owner said so.'}));
  const answer=(event:string)=>f.run(['superagent','answer',event,file,'--json'],f.name);

  // The configured CLI cannot be used: nothing is stored, and the question stays open for the next try.
  writeFileSync(settings,JSON.stringify({version:1,default:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'}}));
  const {held,event}=hold('Use JSON.');
  const refused=answer(event);
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/Unexpected provider probe/);
  assert.deepEqual(f.store.intake(held.id),held);
  unlinkSync(settings);
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const answered=answer(event);
  assert.equal(answered.status,0,answered.stderr);
  assert.ok(f.store.intake(held.id).temporalBackend?.commands.copilot,'without a configuration the built-in default is chosen by name');

  // An earlier version stored the answer without a CLI, and its turn never started. The same answer picks it up.
  const stored=hold('Use YAML.');
  const key=JSON.parse(answered.stdout).key.replace(event,stored.event);
  f.store.requestIntakeMessage(stored.held.id,'The response is JSON.',{revision:stored.held.revision,backend:undefined,superagent:{key,start:false}});
  const resumed=answer(stored.event);
  assert.equal(resumed.status,0,resumed.stderr);
  const after=f.store.intake(stored.held.id);
  assert.equal(after.pending,false);
  assert.ok(after.temporalBackend?.commands.copilot);
  assert.equal(after.messages.filter(message=>message.content==='The response is JSON.').length,1,'the answer is not stored twice');
});

// #1197: the house rules changed after the request was approved. Restored, the same request is planned again from its event.
test('a planning turn that the changed house rules stopped fails with an event that takes an answer',async t=>{
  const f=startFixture(t);
  ensureTemporalRoute(f.store,loadProject(f.config));
  const {processConsoleTurn}=await import('../src/temporal/console-turn.mjs' as string);
  const draft=f.store.createIntake(f.original.id,'Use JSON.',{project:loadProject(f.config),backend:null,planningArchitectureRules:[[join(f.repo,'gone.md'),'0']]});
  const stopped=await processConsoleTurn(f.store,f.state,draft.id,new AbortController().signal,()=>{throw Error('no worker is needed');});
  assert.match(stopped.lastError,/house rules differ/);
  assert.equal(planningFailed(stopped),true);
});

// #837: the start grant's go-ahead admits delivery itself; a failed admission is reported, and a retry admits it.
test('a start grant\'s go-ahead admits delivery, and a retry after a failed admission admits it',t=>{
  const f=startFixture(t);
  f.grant();
  const admitted=f.run(f.intake,f.name);
  assert.equal(admitted.status,0,admitted.stderr);
  const request=f.store.intakes()[0]!;
  const route=f.store.updateIntake(request.id,request.revision,{pending:false,
    temporalAdmission:{...request.temporalAdmission,runId:'planning-run'} as Intake['temporalAdmission'],
    messages:[...request.messages,{role:'assistant',content:'Suggested route: none (direct ticket). Reply proceed, skip, or name another route.',ownerPending:true}]});
  const index=route.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[route.id],uncertain:[],candidates:[{key:'route',stable:true,holdType:'planning',
    hold:planningWatchHold(route.id,index,route.messages[index]!.content),
    event:{kind:'needs-owner',project:route.project,goal:route.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===route.id)!.event.id;
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const file=join(f.state,'proceed.json');
  writeFileSync(file,JSON.stringify({decision:'proceed',reason:'The person asked for it.'}));
  const answer=()=>f.run(['superagent','answer',event,file,'--json'],f.name);
  const delegated=()=>existsSync(f.delegations)?readFileSync(f.delegations,'utf8').trim().split('\n').filter(Boolean):[];
  // The planning turn settles the plan with the go-ahead; admission then fails once.
  writeFileSync(f.turn,JSON.stringify({ready:true,start:true,deliveryStartAt:Date.now(),brief:{outcome:'Use JSON.',acceptance:['The response is JSON.'],dependencies:[]}}));
  writeFileSync(f.delegationFailure,'');
  const failed=answer();
  assert.equal(failed.status,1,failed.stdout);
  assert.match(failed.stderr,/worker is unreachable/);
  const plan=f.store.intakes().find(item=>item.continuationOf===request.id)!;
  assert.deepEqual(delegated(),[plan.id],'the answer admits the plan it started');
  // The failed answer leaves the plan queued and the event open, so the superagent can retry it.
  const after=f.store.intake(plan.id);
  assert.deepEqual([after.ready,after.start,after.temporalAdmission],[true,true,undefined]);
  assert.equal(f.queue.superagents.snapshot().events.find(item=>item.event.id===event)?.status,'pending');
  unlinkSync(f.delegationFailure);
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const retried=answer();
  assert.equal(retried.status,0,retried.stderr);
  assert.deepEqual(delegated(),[plan.id,plan.id]);
});

// #829 (public #38): the owner's start of a settled plan answers its planning hold for the superagent that claimed it.
test('the owner starting a settled plan resolves the planning event a superagent claimed',async t=>{
  const f=startFixture(t);
  const draft=f.store.createIntake(f.original.id,'Use YAML.',{project:loadProject(f.config),backend:null});
  const plan=f.store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,start:false,
    brief:{outcome:'Use YAML.',acceptance:['The response is YAML.'],dependencies:[]},
    messages:[...draft.messages,{role:'assistant',content:'Plan settled. Reply "start" to start it.',ownerPending:true}]});
  const index=plan.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[plan.id],uncertain:[],candidates:[{key:'settled',stable:true,
    holdType:'planning',hold:planningWatchHold(plan.id,index,plan.messages[index]!.content),
    event:{kind:'needs-owner',project:plan.project,goal:plan.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===plan.id)!.event.id;
  const claim=f.run(['superagent','claim',event],f.name);
  assert.equal(claim.status,0,claim.stderr);
  const brief=()=>JSON.parse(f.run(['superagent','brief',event,'--json'],f.name).stdout);
  assert.equal(brief().handled,false);
  // A start that is refused answers nothing, so the claim stays with the superagent.
  const {ownerStartsPlan}=await import('../src/superagent/superagent-actions.ts');
  await assert.rejects(ownerStartsPlan(f.state,f.store,plan.id,false,async()=>{throw Error('Temporal route changed during admission');}),/route changed/);
  assert.equal(brief().handled,false);
  assert.equal(f.queue.superagents.snapshot().events.find(item=>item.event.id===event)?.claim?.name,f.name);
  const started=f.run(['delegate',plan.id,String(plan.revision)]);
  assert.equal(started.status,0,started.stderr);
  const settled=brief();
  assert.equal(settled.handled,true);
  assert.equal(settled.resolution.actor,'owner');
  const resolved=f.queue.superagents.snapshot().events.find(item=>item.event.kind==='hold-resolved'&&item.event.relatedEvent===event);
  assert.ok(resolved,'the claimant is told the owner resolved the hold');
  const log=JSON.parse(f.run(['superagent','log','--json']).stdout) as {superagent:string;event?:string;action:string;result:string}[];
  assert.ok(log.some(entry=>entry.superagent==='owner'&&entry.event===event&&entry.action==='start'&&entry.result==='handled'),JSON.stringify(log));
});

// #828 item 6 (#824 review): only the admitting grant, unchanged, under its own credential and in scope, starts a plan.
test('planning start refuses a stale grant, another credential and a scoped watcher',async t=>{
  const f=startFixture(t);
  const grant=f.grant();
  const {holdsAdmittingStartGrant}=await import('../src/superagent/superagent-start.ts');
  const credential=f.queue.superagents.credential(f.name).credential;
  const actor={name:f.name,run:randomUUID(),credential};
  const root=f.store.createIntake(f.original.id,'Use JSON.',{project:loadProject(f.config),backend:null,
    superagent:{name:f.name,credential,checksHash:grant.checksHash,permissionsHash:grant.permissionsHash}});
  const asked=f.store.updateIntake(root.id,root.revision,{pending:false,
    temporalAdmission:{...root.temporalAdmission,runId:'planning-run'} as Intake['temporalAdmission'],
    messages:[...root.messages,{role:'assistant',content:'Suggested route: none. Reply proceed.',ownerPending:true}]});
  const plan=f.store.continueIntakePlanning(root.id,asked.revision,'proceed',loadProject(f.config),null);
  const starts=(grants=[grant],who:typeof actor=actor,scope?:{project?:string;goal?:string})=>
    holdsAdmittingStartGrant(f.store,grants,who,plan,scope);
  assert.equal(starts(),true,'the admitting grant starts its own continuation');
  assert.equal(starts([{...grant,permissionsHash:'0'.repeat(64)}]),false,'re-approved worker permissions');
  assert.equal(starts([{...grant,checksHash:'0'.repeat(64)}]),false,'re-approved checks');
  assert.equal(starts([]),false,'revoked grant');
  assert.equal(starts(undefined,{...actor,credential:randomUUID()}),false,'reinstalled identity');
  assert.equal(starts(undefined,{name:'other',run:actor.run,credential}),false,'another identity');
  assert.equal(starts(undefined,actor,{project:f.original.id}),true,'a watcher scoped to the project');
  assert.equal(starts(undefined,actor,{project:'elsewhere'}),false,'a watcher scoped to another project');
  assert.equal(starts(undefined,actor,{project:f.original.id,goal:plan.id}),false,'a watcher scoped to one goal');
  // The brief offers the start only when the answer would count, so it follows the listener's scope too.
  const settled=f.store.updateIntake(plan.id,f.store.intake(plan.id).revision,{pending:false,ready:true,start:false,
    brief:{outcome:'Use JSON.',acceptance:['The response is JSON.'],dependencies:[]},
    messages:[...f.store.intake(plan.id).messages,{role:'assistant',content:'Plan settled. Reply "start" to start it.',ownerPending:true}]});
  const index=settled.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[settled.id],uncertain:[],candidates:[{key:'settled',stable:true,
    holdType:'planning',hold:planningWatchHold(settled.id,index,settled.messages[index]!.content),
    event:{kind:'needs-owner',project:settled.project,goal:settled.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===settled.id)!.event.id;
  const {superagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const offers=async(scope?:{project?:string;goal?:string})=>(await superagentBrief(f.state,f.queue.superagents,event,actor,scope))
    .commands.some(command=>command.startsWith('crucible superagent answer '+event));
  assert.equal(await offers(),true);
  assert.equal(await offers({project:f.original.id}),true);
  assert.equal(await offers({project:f.original.id,goal:root.id}),false);
});

// #828 item 6: answering a planning event of a conversation the owner dismissed says so.
test('a superagent answer to a dismissed planning conversation says it was dismissed',t=>{
  const f=startFixture(t);
  f.grant();
  const admitted=f.run(f.intake,f.name);
  assert.equal(admitted.status,0,admitted.stderr);
  const request=f.store.intakes()[0]!;
  const route=f.store.updateIntake(request.id,request.revision,{pending:false,
    temporalAdmission:{...request.temporalAdmission,runId:'planning-run'} as Intake['temporalAdmission'],
    messages:[...request.messages,{role:'assistant',content:'Suggested route: none (direct ticket). Reply proceed, skip, or name another route.',ownerPending:true}]});
  const index=route.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[route.id],uncertain:[],candidates:[{key:'route',stable:true,holdType:'planning',
    hold:planningWatchHold(route.id,index,route.messages[index]!.content),
    event:{kind:'needs-owner',project:route.project,goal:route.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===route.id)!.event.id;
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  f.store.updateIntake(route.id,route.revision,{dashboardDismissedAt:new Date().toISOString()});
  const file=join(f.state,'proceed.json');
  writeFileSync(file,JSON.stringify({decision:'proceed',reason:'The person asked for it.'}));
  const answered=f.run(['superagent','answer',event,file,'--json'],f.name);
  assert.equal(answered.status,1,answered.stdout);
  assert.match(answered.stderr,/The owner dismissed this planning conversation/);
});

// #828 item 3: the owner's own `superagent answer`, without --as, starts a settled plan, as `crucible delegate` would.
test('the owner answering a settled plan\'s event without --as starts it',t=>{
  const f=startFixture(t);
  // The owner's first request opens the project's Temporal route.
  const opened=f.run(f.intake);
  assert.equal(opened.status,0,opened.stderr);
  const draft=f.store.createIntake(f.original.id,'Use YAML.',{project:loadProject(f.config),backend:null});
  const plan=f.store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,start:false,
    brief:{outcome:'Use YAML.',acceptance:['The response is YAML.'],dependencies:[]},
    messages:[...draft.messages,{role:'assistant',content:'Plan settled. Reply "start" to start it.',ownerPending:true}]});
  const index=plan.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[plan.id],uncertain:[],candidates:[{key:'settled',stable:true,
    holdType:'planning',hold:planningWatchHold(plan.id,index,plan.messages[index]!.content),
    event:{kind:'needs-owner',project:plan.project,goal:plan.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===plan.id)!.event.id;
  const file=join(f.state,'start.json');
  writeFileSync(file,JSON.stringify({decision:'start',reason:'Go.'}));
  writeFileSync(f.turn,JSON.stringify({ready:true,start:true,deliveryStartAt:Date.now(),brief:{outcome:'Use YAML.',acceptance:['The response is YAML.'],dependencies:[]}}));
  const answered=f.run(['superagent','answer',event,file,'--json']);
  assert.equal(answered.status,0,answered.stderr);
  const go=f.store.intake(plan.id).messages.at(-1)!;
  assert.deepEqual([go.content,go.superagentDecision,typeof go.superagentStart],['start',undefined,'string']);
  assert.deepEqual(readFileSync(f.delegations,'utf8').trim().split('\n').at(-1),plan.id,'the owner\'s answer admits the settled plan');
  const log=f.queue.superagents.log();
  assert.ok(log.some(row=>row.superagent==='owner'&&row.event===event&&row.result==='handled'),JSON.stringify(log.slice(0,5)));
});

// #828: an identity acting with delegated owner authority is named in the audit, not the owner.
test('a settled plan started with delegated owner authority is attributed to the identity',t=>{
  const f=startFixture(t);
  const granted=f.run(['superagent','permissions',f.name,'--grant','owner','--project','sample']);
  assert.equal(granted.status,0,granted.stderr);
  const draft=f.store.createIntake(f.original.id,'Use YAML.',{project:loadProject(f.config),backend:null});
  const plan=f.store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,start:false,
    brief:{outcome:'Use YAML.',acceptance:['The response is YAML.'],dependencies:[]},
    messages:[...draft.messages,{role:'assistant',content:'Plan settled. Reply "start" to start it.',ownerPending:true}]});
  const index=plan.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[plan.id],uncertain:[],candidates:[{key:'settled',stable:true,
    holdType:'planning',hold:planningWatchHold(plan.id,index,plan.messages[index]!.content),
    event:{kind:'needs-owner',project:plan.project,goal:plan.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===plan.id)!.event.id;
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const started=f.run(['delegate',plan.id,String(plan.revision)],f.name);
  assert.equal(started.status,0,started.stderr);
  const settled=JSON.parse(f.run(['superagent','brief',event,'--json'],f.name).stdout);
  assert.equal(settled.handled,true);
  assert.equal(settled.resolution.actor,f.name);
  const log=f.queue.superagents.log();
  assert.ok(log.some(row=>row.superagent===f.name&&row.authority==='owner'&&row.event===event&&row.action==='start'&&row.result==='handled'),
    JSON.stringify(log.slice(0,6)));
  assert.ok(log.some(row=>row.superagent===f.name&&row.authority==='owner'&&row.action==='delegate'&&row.result==='requested'));
  assert.ok(!log.some(row=>row.superagent==='owner'&&(row.action==='delegate'||row.event===event)),JSON.stringify(log.slice(0,6)));
  assert.match(f.run(['superagent','log']).stdout,new RegExp(`${f.name} as owner start \\(handled\\) ${event}`));
});

// Live run, day 6: "Only plan this, do not start it: I will start it myself" was started by the superagent once the plan had settled.
test('a plan the owner kept back is not started by a superagent\'s answer, only on the owner\'s word (#1125)',t=>{
  const f=startFixture(t);
  const granted=f.run(['superagent','permissions',f.name,'--grant','owner','--project','sample']);
  assert.equal(granted.status,0,granted.stderr);
  const draft=f.store.createIntake(f.original.id,'Use YAML. Only plan this, do not start it.',{project:loadProject(f.config),backend:null});
  const plan=f.store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,start:false,planOnly:true,
    brief:{outcome:'Use YAML.',acceptance:['The response is YAML.'],dependencies:[]},
    messages:[...draft.messages,{role:'assistant',content:'Plan ready, not started.',ownerPending:true}]});
  const index=plan.messages.length-1;
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[plan.id],uncertain:[],candidates:[{key:'kept',stable:true,
    holdType:'planning',hold:planningWatchHold(plan.id,index,plan.messages[index]!.content),
    event:{kind:'needs-owner',project:plan.project,goal:plan.id,ticket:null,reason:'An Orchestrator planning reply is needed.'}}]});
  const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===plan.id)!.event.id;
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const brief=JSON.parse(f.run(['superagent','brief',event,'--json'],f.name).stdout);
  assert.ok(!brief.commands.some((command:string)=>command.startsWith('crucible superagent answer ')),JSON.stringify(brief.commands));
  assert.match(brief.ruling,new RegExp(`kept its start.*crucible delegate ${plan.id} ${plan.revision} --as ${f.name}`));
  const file=join(f.state,'start.json');
  writeFileSync(file,JSON.stringify({decision:'start',reason:'The goal it waited for is delivered.'}));
  const refused=f.run(['superagent','answer',event,file,'--json'],f.name);
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/The owner asked for this plan only and kept its start/);
  assert.deepEqual([f.store.intake(plan.id).messages.length,f.store.intake(plan.id).start],[plan.messages.length,false]);
  // The same words sent as a reply under owner authority do not start it either.
  const words=join(f.state,'start.txt');
  writeFileSync(words,'start');
  const replied=f.run(['intake',f.config,words,plan.id],f.name);
  assert.equal(replied.status,1,replied.stdout);
  assert.match(replied.stderr,/The owner asked for this plan only and kept its start/);
  assert.equal(f.store.intake(plan.id).revision,plan.revision);
  // The person told the chat to start it.
  const started=f.run(['delegate',plan.id,String(plan.revision)],f.name);
  assert.equal(started.status,0,started.stderr);
});

// #826 (public #37 comment): the owner can delegate owner authority to a named identity, per project or for every project.
test('owner authority delegated to a superagent runs goal commands under --as, inside its projects only',t=>{
  const f=startFixture(t);
  const permissions=(...args:string[])=>{
    const result=f.run(['superagent','permissions',f.name,...args,'--json']);
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout) as string[];
  };
  f.refuse(['project','archive','sample'],/Missing permission 'owner'.*--grant owner \[--project <id>\]/s);
  const missing=f.run(['superagent','permissions',f.name,'--grant','owner','--project','missing']);
  assert.equal(missing.status,1);
  assert.match(missing.stderr,/No registered project has the ID missing/);
  assert.ok(permissions('--grant','owner','--project','sample').includes('owner'));
  assert.deepEqual(f.queue.superagents.get(f.name).ownerProjects,['sample']);
  // An id that also names a folder beside the command is still an id (#828).
  mkdirSync(join(f.state,'sample'),{recursive:true});
  const archived=f.run(['project','archive','sample'],f.name);
  assert.equal(archived.status,0,archived.stderr);
  assert.match(archived.stdout,/sample is archived/);
  f.refuse(['project','archive','elsewhere'],/Missing permission 'owner'/);
  // A project file that no longer names the registered project is outside the delegation.
  const edited=join(f.repo,'crucible.json'),approved=readFileSync(edited,'utf8');
  writeFileSync(edited,JSON.stringify({...JSON.parse(approved),id:'elsewhere'}));
  const moved=f.run(['submit',edited,f.brief],f.name);
  assert.equal(moved.status,1,moved.stdout);
  writeFileSync(edited,approved);
  assert.deepEqual(f.store.intakes(),[]);
  // Credentials are checked in the text the handlers read: an escaped token in a JSON brief and a retry report count too (#828).
  const escaped=join(f.state,'escaped-brief.json');
  writeFileSync(escaped,JSON.stringify({outcome:'Use JSON.',acceptance:['The response is JSON.']})
    .replace('Use JSON.','Use '+[...f.token].map(char=>'\\u'+char.charCodeAt(0).toString(16).padStart(4,'0')).join('')));
  f.refuse(['submit',edited,escaped],/Remove the credential/);
  const report=join(f.state,'retry-report.txt');
  writeFileSync(report,'Retry with '+f.token);
  f.refuse(['intake',edited,f.request,'--retry-report',report],/Remove the credential/);
  writeFileSync(report,Buffer.from('Retry with '+f.token,'utf16le'));
  f.refuse(['intake',edited,f.request,'--retry-report',report],/Remove the credential/);
  if(process.platform!=='win32'){
    const fifo=join(f.state,'brief.fifo');
    assert.equal(spawnSync('mkfifo',[fifo]).status,0);
    f.refuse(['submit',edited,fifo],/not a regular file/);
  }
  assert.deepEqual(f.store.intakes(),[]);
  permissions('--grant','owner');
  assert.deepEqual(f.queue.superagents.get(f.name).ownerProjects,['sample','*']);
  // Owner authority for every project acts as the owner for permissions too, its own owner authority included (#929).
  const own=f.run(['superagent','permissions',f.name,'--grant','cancel'],f.name);
  assert.equal(own.status,0,own.stderr);
  assert.ok(f.queue.superagents.get(f.name).permissions.includes('cancel'));
  const narrowed=f.run(['superagent','permissions',f.name,'--revoke','owner','--project','sample'],f.name);
  assert.equal(narrowed.status,0,narrowed.stderr);
  assert.deepEqual(f.queue.superagents.get(f.name).ownerProjects,['*']);
  const unarchived=f.run(['project','unarchive','sample'],f.name);
  assert.equal(unarchived.status,0,unarchived.stderr);
  const log=f.queue.superagents.log(f.name);
  assert.ok(log.some(row=>row.action==='project archive'&&row.decision==='As owner'&&row.reason==='Project sample'),JSON.stringify(log.slice(0,5)));
  assert.ok(log.some(row=>row.action==='project unarchive'&&row.reason==='Project (all projects)'));
  assert.ok(f.queue.superagents.log().some(row=>row.action==='grant owner'&&row.reason===`${f.name} · all projects`));
  assert.match(f.run(['superagent','list']).stdout,/owner for all projects/);
  assert.equal(permissions('--revoke','owner').includes('owner'),false);
  assert.equal(f.queue.superagents.get(f.name).ownerProjects,undefined);
  f.refuse(['project','archive','sample'],/Missing permission 'owner'/);
});

test('feature delivery follows an approved branch across intake, submit and publication without moving main',async t=>{
  const f=startFixture(t,{deliveryBranches:['feature/*','VR/*']});
  f.git('add','crucible.json');
  f.git('commit','-m','Approve delivery namespaces');
  const grant=f.grant();
  const {GitDelivery}=await import('../src/project/git.ts');
  const git=new GitDelivery(),main=f.store.project('sample'),base=await git.target(main);
  const admit=(command:string[],branch:string)=>{
    const result=f.run([...command,'--delivery-branch',branch],f.name);
    assert.equal(result.status,0,result.stderr);
    return f.store.intakes().at(-1)!.temporalProject!;
  };
  const first=admit(f.intake,'feature/json');
  const id=f.store.intakes()[0]!.id;
  const redirect=f.run([...f.intake,id,'--delivery-branch','feature/swap']);
  assert.equal(redirect.status,1);
  assert.match(redirect.stderr,/only on a fresh request/);
  const reply=f.run([...f.intake,id]);
  assert.equal(reply.status,0,reply.stderr);
  assert.deepEqual(f.store.intake(id).temporalProject,first);
  assert.equal(first.target,'feature/json');
  assert.equal(await git.target(first),base);
  assert.deepEqual(first.checks,main.checks);
  assert.equal(await git.command(f.repo,'branch','--show-current'),'main');
  f.git('switch','-c','candidate');
  writeFileSync(join(f.repo,'result.txt'),'JSON');
  f.git('add','result.txt');
  f.git('commit','-m','First implementation');
  const candidate=await git.command(f.repo,'rev-parse','HEAD');
  f.git('switch','main');
  f.git('symbolic-ref','refs/heads/main','refs/heads/feature/json');
  await assert.rejects(git.target(first),/direct branch|symbolic/i);
  f.git('update-ref','--no-deref','refs/heads/main',base);
  await git.publish(first,candidate,base);
  const second=admit(f.submit,'feature/json');
  assert.equal(await git.target(second),candidate);
  assert.equal(f.store.project('sample').target,'main');
  assert.equal(await git.target(main),base);
  assert.deepEqual(f.queue.superagents.get(f.name).startGrants,[grant]);
  const normal=f.run(f.submit,f.name);
  assert.equal(normal.status,0,normal.stderr);
  assert.equal(f.store.intakes().at(-1)!.temporalProject?.target,'main');
  f.git('branch','-f','feature/json','main');
  await assert.rejects(git.target(second),/rewritten|descend/);
});

test('feature delivery refuses unapproved, stale, redirected, divergent and policy-changing branches',t=>{
  const f=startFixture(t,{deliveryBranches:['feature/*']});
  f.git('branch','feature/old');
  f.git('add','crucible.json');
  f.git('commit','-m','Approval base');
  f.git('symbolic-ref','refs/heads/feature/alias','refs/heads/main');
  f.git('symbolic-ref','refs/heads/feature/dangling','refs/heads/missing');
  f.git('switch','-c','feature/policy');
  writeFileSync(join(f.repo,'ARCHITECTURE.md'),'Changed invariants');
  f.git('add','ARCHITECTURE.md');
  f.git('commit','-m','Different policy');
  f.git('switch','main');
  f.grant();
  const reject=(branch:string,reason:RegExp)=>f.refuse([...f.submit,'--delivery-branch',branch],reason);
  for(const branch of ['main','VR/x','feature/../main','feature/x.lock','feature/@{1}','feature/-x'])
    reject(branch,/delivery branch/i);
  reject('feature/alias',/symbolic|direct branch/i);
  reject('feature/dangling',/symbolic|direct branch/i);
  reject('feature/old',/main changed crucible\.json since feature\/old forked from it\. Merge main into feature\/old/);
  reject('feature/policy',/ARCHITECTURE.md/);
  // Without the setting the owner reads which line to add to which file, never a prefix that the setting refuses (day 6 live run).
  f.configure({deliveryBranches:undefined});
  f.grant();
  reject('feature/geometry',/delivers only to main\. To allow feature\/geometry, add "deliveryBranches": \["feature\/\*"\] to .*crucible\.json and commit it/);
  for(const branch of ['geometry','factory/geometry','feature/x.lock'])reject(branch,/^(?!.*"deliveryBranches").*Choose a delivery branch/s);
  f.configure({deliveryBranches:['feature/*','new/*']});
  reject('new/test',/worker permissions changed/i);
  assert.equal(existsSync(join(f.repo,'.git','refs','heads','new','test')),false);
  assert.deepEqual(f.store.intakes(),[]);
  for(const pattern of ['*','factory/*','refs/*','feature*','../*','feature/../*'])
    assert.throws(()=>loadProject(f.config,JSON.stringify({...f.original,deliveryBranches:[pattern]})),/deliveryBranches/);
});

// #843: a same-PR follow-up or Run again needs no merge of main when main changed no policy file since the fork.
test('feature delivery keeps a branch behind the integration tip at its fork point',async t=>{
  const f=startFixture(t,{deliveryBranches:['feature/*']});
  f.git('add','crucible.json');
  f.git('commit','-m','Approval base');
  f.git('branch','feature/behind');
  writeFileSync(join(f.repo,'other.txt'),'unrelated');
  f.git('add','other.txt');
  f.git('commit','-m','Main moves on');
  f.grant();
  const {GitDelivery}=await import('../src/project/git.ts');
  const git=new GitDelivery(),fork=(await git.command(f.repo,'rev-parse','feature/behind')).trim();
  const result=f.run([...f.submit,'--delivery-branch','feature/behind'],f.name);
  assert.equal(result.status,0,result.stderr);
  const admitted=f.store.intakes().at(-1)!.temporalProject!;
  assert.equal(admitted.target,'feature/behind');
  assert.equal(admitted.delivery?.base,fork,'the captured base is the fork point, not the moved integration tip');
  assert.equal(await git.target(admitted),fork);
  writeFileSync(join(f.repo,'ARCHITECTURE.md'),'New invariants');
  f.git('add','ARCHITECTURE.md');
  f.git('commit','-m','Main changes policy');
  f.refuse([...f.submit,'--delivery-branch','feature/behind'],/main changed ARCHITECTURE\.md since feature\/behind forked from it\. Merge main into feature\/behind/);
});

test('a refused request removes the delivery branch it created, and the store trusts only the registered prefixes',async t=>{
  const f=startFixture(t,{deliveryBranches:['feature/*']});
  f.git('add','crucible.json');
  f.git('commit','-m','Approval base');
  const {GitDelivery}=await import('../src/project/git.ts');
  const {deliveryProject,discardCreatedDelivery,retainCreatedDelivery}=await import('../src/project/delivery-branch.ts');
  const git=new GitDelivery(),project=loadProject(f.config);
  const created=await deliveryProject(f.store,project,'feature/refused');
  assert.ok(await git.featureHead(f.repo,'feature/refused'));
  await discardCreatedDelivery(f.store,created);
  assert.equal(await git.featureHead(f.repo,'feature/refused'),undefined,'an unused new branch is removed');
  const kept=await deliveryProject(f.store,project,'feature/kept');
  retainCreatedDelivery(kept);
  await discardCreatedDelivery(f.store,kept);
  assert.ok(await git.featureHead(f.repo,'feature/kept'),'a branch an intake retained stays');
  const moved=await deliveryProject(f.store,project,'feature/moved');
  f.git('switch','feature/moved');
  writeFileSync(join(f.repo,'work.txt'),'owner work');
  f.git('add','work.txt');
  f.git('commit','-m','Owner work');
  f.git('switch','main');
  await discardCreatedDelivery(f.store,moved);
  assert.ok(await git.featureHead(f.repo,'feature/moved'),'a branch that moved since it was created stays');
  const existing=await deliveryProject(f.store,project,'feature/kept');
  await discardCreatedDelivery(f.store,existing);
  assert.ok(await git.featureHead(f.repo,'feature/kept'),'an existing branch is never removed');
  const forged={...kept,target:'other/x',deliveryBranches:['feature/*','other/*'],delivery:{...kept.delivery!,branch:'other/x'}};
  assert.throws(()=>f.store.createIntake('sample','Use JSON.',{project:forged}),/does not match its registered repository and target/);
  assert.equal(f.store.createIntake('sample','Use JSON.',{project:kept}).temporalProject?.target,'feature/kept');
  const shared=await deliveryProject(f.store,project,'feature/shared');
  f.store.createIntake('sample','Use JSON.',{project:shared});
  await discardCreatedDelivery(f.store,shared);
  assert.ok(await git.featureHead(f.repo,'feature/shared'),'a branch an intake records stays even if this request fails');
});

// Public #52: a delivered goal edited the project's checks, so the start grant went stale with only the word "checks".
const lintCheck={name:'lint',executable:process.execPath,args:['--lint']};

function watchEvents(state:string){
  const db=new DatabaseSync(join(state,'watcher','queue.sqlite'),{readOnly:true});
  try{return db.prepare("SELECT recipient,kind,body FROM watch_events WHERE body LIKE '%start grant%'").all()
    .map(row=>({recipient:row.recipient,kind:row.kind,...JSON.parse(String(row.body))}));}
  finally{db.close();}
}

test('a stale start grant says which check changed, old against new, and keeps changes machine-readable (#52)',t=>{
  const f=startFixture(t,{checks:[{name:'test',executable:'npm',args:['test']},{name:'coverage',executable:'npm',args:['run','cov']}]});
  const approved=f.grant();
  assert.deepEqual(approved.checkPolicy?.checks.map(check=>check.name),['test','coverage']);
  f.configure({checks:[{name:'test',executable:'npm',args:['run','test:fast']},{name:'lint',executable:'npm',args:['run','lint']}],timeouts:{check:900_000}});
  const status=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout).superagent;
  const [grant]=status.agents[0].grants;
  assert.ok(grant.changes.includes('checks'));
  assert.deepEqual(grant.checkChanges?.slice(0,3),['test command npm test -> npm run test:fast','lint added (npm run lint)','coverage removed']);
  assert.match(grant.checkChanges.join(';'),/timeout \d+ -> 900000/);
  assert.match(status.registration.reason,/stale: checks \(test command npm test -> npm run test:fast; lint added \(npm run lint\); coverage removed/);
  f.refuse(f.intake,/checks changed \(test command npm test -> npm run test:fast.*lint added/);
  assert.match(f.run(['superagent','list']).stdout,/start for sample is stale: checks \(test command npm test -> npm run test:fast/);
});

test('a legacy start grant without a snapshot recovers the approved checks from project file history, else lists the current ones (#52)',t=>{
  const f=startFixture(t);
  f.git('add','crucible.json');
  f.git('commit','-m','Approved checks');
  const approved=f.grant();
  // An older grant stored only the hash.
  const legacy=()=>{
    const {checkPolicy:_policy,...rest}=f.queue.superagents.get(f.name).startGrants![0]!;
    return rest;
  };
  const db=new DatabaseSync(join(f.state,'watcher','queue.sqlite'));
  try{db.prepare('UPDATE watch_superagents SET start_grants=? WHERE name=?').run(JSON.stringify([legacy()]),f.name);}finally{db.close();}
  assert.equal(f.queue.superagents.get(f.name).startGrants![0]!.checkPolicy,undefined);
  f.configure({checks:[...f.original.checks,lintCheck]});
  f.git('add','crucible.json');
  f.git('commit','-m','Add lint');
  const reason=()=>JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout).superagent.registration.reason as string;
  assert.match(reason(),/stale: checks \(lint added \(.*--lint\)\)/);
  // When the approved version is not in the file's history, the status says the commands were not recorded.
  const unknown=JSON.stringify([{...legacy(),checksHash:approved.checksHash.replace(/^./,character=>character==='0'?'1':'0')}]);
  const other=new DatabaseSync(join(f.state,'watcher','queue.sqlite'));
  try{other.prepare('UPDATE watch_superagents SET start_grants=? WHERE name=?').run(unknown,f.name);}finally{other.close();}
  assert.match(reason(),/not recorded with this grant.*lint \(/);
});

test('a delivery that changes the checks queues a stale start grant notice and records its passing checks for setup status (#52)',async t=>{
  const f=startFixture(t);
  f.grant();
  const {settleTicket}=await import('../src/work/tickets.ts');
  const goal=f.store.createIntake(f.original.id,'Add lint.');
  f.store.claimTicket({intake:goal.id,outcome:'feature',title:'Add lint',reason:'local'});
  f.configure({checks:[...f.original.checks,lintCheck]});
  const commit=commitProjectFile(f,'Add lint');
  await settleTicket(f.store,goal.id,'feature',{outcome:'Delivered',commit});
  const [notice,...rest]=watchEvents(f.state);
  assert.equal(rest.length,0);
  assert.equal(notice.recipient,f.name);
  assert.equal(notice.kind,'escalation');
  assert.match(notice.reason,/start grant for lookout is now stale.*lint added.*re-approve with crucible superagent permissions lookout --grant start --project 'sample'/s);
  // Settling again, or delivering a goal that leaves the checks alone, adds nothing.
  await settleTicket(f.store,goal.id,'feature',{outcome:'Delivered',commit});
  assert.equal(watchEvents(f.state).length,1);
  // The goal that added lint ran under the old contract, so lint still has no passing run.
  const before=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout).checks;
  assert.deepEqual(before.unverified,['lint']);
  // The next goal captures the new contract; the Runner passes both checks at its delivery, so setup status stops asking for a run.
  f.store.registerProject(loadProject(f.config));
  const next=f.store.createIntake(f.original.id,'Use JSON.');
  f.store.claimTicket({intake:next.id,outcome:'feature',title:'Use JSON',reason:'local'});
  await settleTicket(f.store,next.id,'feature',{outcome:'Delivered',commit:commitProjectFile(f,'Use JSON')});
  assert.equal(watchEvents(f.state).length,1,'a delivery that leaves the checks alone adds no notice');
  const status=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout);
  assert.equal(status.checks.status,'done',JSON.stringify(status.checks));
  assert.deepEqual(status.checks.unverified,[]);
  assert.equal(status.readiness.find((row:{kind:string})=>row.kind==='checks').status,'done');
});

test('approving a stale start grant again settles every notice up to the approved checks, and so does a delivery that restores them (#1018)',async t=>{
  const f=startFixture(t);
  f.grant();
  const {settleTicket}=await import('../src/work/tickets.ts'),{WatchQueue}=await import('../src/superagent/watch-queue.ts');
  const deliver=async(name:string,checks:typeof f.original.checks)=>{
    const goal=f.store.createIntake(f.original.id,name);
    f.store.claimTicket({intake:goal.id,outcome:'feature',title:name,reason:'local'});
    f.configure({checks});
    await settleTicket(f.store,goal.id,'feature',{outcome:'Delivered',commit:commitProjectFile(f,name)});
  };
  const queue=new WatchQueue(f.state);
  try{
    const open=()=>queue.superagents.snapshot().events.filter(item=>item.event.grantHolder===f.name&&item.status!=='handled').map(item=>item.event.id);
    // Two deliveries change the checks before the owner acts: the approval covers the second state, which settles both notices.
    await deliver('Add lint',[...f.original.checks,lintCheck]);
    await deliver('Rename lint',[...f.original.checks,{...lintCheck,name:'style'}]);
    assert.equal(open().length,2);
    // A delivery the approved project file does not show yet keeps its own notice.
    queue.noticeStaleStartGrant({id:'later-checks',superagent:f.name,project:f.original.id,goal:'g',reason:'Stale.',checksHash:'later'});
    f.grant();
    assert.deepEqual(open(),['later-checks']);
    await deliver('Drop lint',f.original.checks);
    assert.equal(open().length,2);
    // Back to the approved checks: nothing is stale any more.
    await deliver('Restore lint',[...f.original.checks,{...lintCheck,name:'style'}]);
    assert.deepEqual(open(),[]);
  }finally{queue.close();}
});

test('checks that have not run say what verification is asked for and the readiness row agrees (#52)',t=>{
  const f=startFixture(t);
  f.grant();
  commitProjectFile(f,'Commit the project file');
  const status=JSON.parse(f.run(['setup','status',f.original.id,'--json']).stdout);
  assert.equal(status.checks.status,'missing');
  assert.match(status.checks.reason,/no passing run with its current command.*--verify-checks/s);
  const row=status.readiness.find((entry:{kind:string})=>entry.kind==='checks');
  assert.equal(row.status,'missing');
  assert.doesNotMatch(row.reason,/are configured/);
  assert.equal(row.reason,status.checks.reason);
});

test('the resume digest names which check changed for a stale start grant (#52, #55)',async t=>{
  const f=startFixture(t,{checks:[{name:'test',executable:'npm',args:['test']}]});
  f.grant();
  f.configure({checks:[{name:'test',executable:'npm',args:['run','test:fast']},{name:'lint',executable:'npm',args:['run','lint']}]});
  const {completeResumeDigest}=await import('../src/superagent/superagent-resume-sources.ts');
  const digest=await completeResumeDigest(f.state,f.queue.resumeDigest(f.name),f.queue.superagents.get(f.name).startGrants);
  assert.equal(digest.ownerBlockers.length,1);
  assert.match(digest.ownerBlockers[0]!.detail,/stale \(checks \(test command npm test -> npm run test:fast; lint added \(npm run lint\)\)\)/);
});

// Live run: goal "lint-check" delivered a change to the project's checks, and the superagent's next request was accepted on the old
// start grant. The rule (#42, #52): the grant covers the project's checks as the next intake reads them from the registered project file.
// A delivery that changes them makes the grant stale, unless the grant was approved while the project was a bootstrap repository and the
// change is the project's own delivered setup ticket (#42). These replay the delivery through the real Git publication.
async function deliverLint(f:ReturnType<typeof startFixture>,{checkedOut=true}={}){
  const {GitDelivery}=await import('../src/project/git.ts');
  commitProjectFile(f,'Configure');
  const project={repo:f.repo,target:'main'},delivery=new GitDelivery();
  const base=await delivery.target(project);
  if(!checkedOut)f.git('checkout','-b','elsewhere');
  else f.git('checkout','-b','candidate');
  f.configure({checks:[...f.original.checks,lintCheck]});
  const candidate=commitProjectFile(f,'Add lint');
  f.git('checkout',checkedOut?'main':'elsewhere');
  await delivery.publish(project,candidate,base);
  return candidate;
}

test('a request after a delivery that added a check to a project with checks is refused as stale, whether or not the target is checked out (live run)',async t=>{
  const f=startFixture(t);
  f.grant();
  await deliverLint(f);
  f.refuse(f.intake,/checks changed \(lint added \(.*--lint\)\)/);
});

test('a request after a delivery to a target that is not checked out is refused as stale (live run)',async t=>{
  const f=startFixture(t);
  f.grant();
  await deliverLint(f,{checkedOut:false});
  f.refuse(f.intake,/checks changed \(lint added/);
});

// Public #67: a superagent with owner authority re-approves its own stale start grant; the owner decided that needs nothing more.
const selfCheck=(name:string,extra:Record<string,unknown>={})=>({name,executable:process.execPath,args:['--'+name],...extra});
// The top-level coverage setting declares the `coverage` check.
const cov=(minLines?:number,baseline?:string)=>({executable:process.execPath,args:['--cov'],report:'lcov.info',...minLines===undefined?{}:{minLines},...baseline?{baseline}:{}});

function selfApprovalFixture(t:TestContext){
  const f=startFixture(t,{checks:[selfCheck('test')],coverage:cov(80)});
  const owner=(...args:string[])=>f.run(['superagent','permissions',f.name,...args]);
  const self=(...args:string[])=>f.run(['superagent','permissions',f.name,...args],f.name);
  const refused=(result:ReturnType<typeof f.run>,reason:RegExp)=>{
    assert.equal(result.status,1,result.stdout+result.stderr);
    assert.match(result.stderr,reason);
  };
  const enable=()=>{
    assert.equal(owner('--grant','owner','--project','sample').status,0);
    f.grant();
  };
  const reapprove=(reason:string|null='A delivered goal changed the checks.')=>self('--grant','start','--project','sample',...reason===null?[]:['--reason',reason]);
  return {...f,owner,self,refused,enable,reapprove};
}

test('there is no selfapprove permission: owner authority for the project is the whole route (#67)',t=>{
  const f=selfApprovalFixture(t);
  f.refused(f.owner('--grant','selfapprove','--project','sample'),/selfapprove/);
  assert.equal(f.owner('--grant','owner','--project','sample').status,0);
  const identity=f.queue.superagents.get(f.name);
  assert.deepEqual(identity.ownerProjects,['sample']);
  assert.ok(!identity.permissions.includes('selfapprove' as never));
  assert.ok(!(f.run(['superagent','list','--json']).stdout.includes('selfapprove')));
});

test('a superagent with owner authority re-approves its own stale start grant and changes its own permissions, logged and noticed (#67)',t=>{
  const f=selfApprovalFixture(t);
  f.enable();
  const before=f.queue.superagents.get(f.name).startGrants![0]!;
  // Adding a check and tightening coverage makes the grant stale.
  f.configure({checks:[selfCheck('test'),selfCheck('lint')],coverage:cov(90)});
  assert.match(f.run(['superagent','list']).stdout,/holds owner authority for sample.*can also approve it itself from its connected chat.*--reason.*--as lookout --state '/s);
  const done=f.reapprove();
  assert.equal(done.status,0,done.stderr);
  const after=f.queue.superagents.get(f.name).startGrants![0]!;
  assert.notEqual(after.checksHash,before.checksHash);
  assert.deepEqual(after.checkPolicy?.checks.map(check=>check.name),['test','lint','coverage']);
  const row=f.queue.superagents.log().find(item=>item.action==='self-approve start')!;
  assert.equal(row.superagent,f.name);
  assert.match(row.reason!,/delivered goal changed the checks/);
  assert.match(row.decision!,/Project sample\nChecks before: test: .*coverage: .*\nChecks after: test: .*lint: .*\nChanges: lint added/);
  assert.doesNotMatch(row.decision!,/Weakened/);
  assert.match(row.decision!,new RegExp(`${before.checksHash} -> ${after.checksHash}`));
  const notices=f.queue.superagents.selfApprovalNotices();
  assert.equal(notices.length,1);
  assert.match(notices[0]!,/lookout used owner authority: re-approved its own start grant for sample\./);
  // Permissions are global: a project-scoped owner authority on an unscoped identity cannot change them, and the refusal says how to widen it.
  f.refused(f.self('--grant','schedule','--project','sample','--reason','Needs a reminder.'),/covers its whole scope.*--grant owner/s);
  f.queue.changeSuperagentScope(f.name,{project:'sample'});
  // `manage` pauses any superagent, so owner authority for one project never lets an identity grant it to itself (#67).
  f.refused(f.self('--grant','manage','--project','sample','--reason','why'),/manage acts across identities and projects.*--grant owner/s);
  assert.ok(!f.queue.superagents.get(f.name).permissions.includes('manage'));
  // The reason is optional.
  const changed=f.self('--grant','recheck','--revoke','answer','--project','sample');
  assert.equal(changed.status,0,changed.stderr);
  const permission=f.queue.superagents.log().find(item=>item.action==='self-change permissions')!;
  assert.equal(permission.reason,'no reason given');
  assert.match(permission.decision!,/Was: .*answer.*\nNow: .*recheck/s);
  assert.ok(!f.queue.superagents.get(f.name).permissions.includes('answer'));
  assert.equal(f.queue.superagents.selfApprovalNotices().length,2);
  // Owner authority for every project covers any scope, `manage` included.
  f.queue.changeSuperagentScope(f.name,{project:null});
  assert.equal(f.owner('--grant','owner').status,0);
  assert.equal(f.self('--grant','manage','--project','sample').status,0);
  assert.ok(f.queue.superagents.get(f.name).permissions.includes('manage'));
  assert.equal(f.self('--grant','schedule','--project','sample').status,0);
  // The next request starts under the fresh grant.
  assert.doesNotMatch(f.run(['setup','status','sample','--json'],undefined).stdout,/stale/);
});

test('a self-approval still refuses without owner authority, outside its projects, for another identity, without --project, and without --as (#67, #929)',t=>{
  const f=selfApprovalFixture(t);
  f.grant();
  f.configure({checks:[selfCheck('test'),selfCheck('lint')]});
  // Without owner authority the notice says the owner can grant it, and the refusal names the grant.
  assert.match(f.run(['superagent','list']).stdout,/owner can grant lookout owner authority for sample.*--grant owner --project 'sample'/s);
  f.refused(f.reapprove(),/Missing permission 'owner'.*--grant owner/s);
  assert.equal(f.owner('--grant','owner','--project','sample').status,0);
  f.refused(f.self('--grant','start','--reason','why'),/Choose --project/);
  f.refused(f.self('--grant','start','--project','elsewhere','--reason','why'),/Missing permission 'owner' for project elsewhere/);
  f.refused(f.run(['superagent','permissions','other','--grant','recheck','--project','sample','--reason','why'],f.name),/another identity's settings need it/);
  assert.deepEqual(f.queue.superagents.get(f.name).ownerProjects,['sample']);
  assert.equal(f.queue.superagents.log().filter(row=>row.action==='self-approve start').length,0,'every attempt was refused');
});

test('a self-approval may remove or weaken checks, and the log names them; the owner is not needed (#67)',t=>{
  const cases:[string,Record<string,unknown>,RegExp][]=[
    ['a check removed',{checks:[]},/test removed/],
    ['a check command changed',{checks:[{...selfCheck('test'),args:['--true']}]},/test command changed/],
    ['a coverage threshold lowered',{coverage:cov(70)},/coverage minLines 80 -> 70/],
    ['a coverage threshold dropped',{coverage:cov()},/coverage minLines 80 -> none/],
    ['coverage measurement dropped',{coverage:undefined},/coverage removed/],
  ];
  for(const [label,change,reason] of cases){
    const f=selfApprovalFixture(t);
    f.enable();
    f.configure({checks:[selfCheck('test'),selfCheck('lint')],...change,...change.checks?{checks:[...change.checks as [],selfCheck('lint')]}:{}});
    const result=f.reapprove();
    assert.equal(result.status,0,label+result.stderr);
    const row=f.queue.superagents.log().find(item=>item.action==='self-approve start')!;
    assert.match(row.decision!,/Weakened: /,label);
    assert.match(row.decision!,reason,label);
    assert.match(f.queue.superagents.selfApprovalNotices()[0]!,/Checks weakened: /,label);
    assert.equal(f.run(['setup','status','sample','--json']).stdout.includes('stale'),false,label);
  }
  // Worker permissions changed too: still the identity's to approve, and the log names it.
  const f=selfApprovalFixture(t);
  f.enable();
  f.configure({checks:[selfCheck('test'),selfCheck('lint')],concurrency:1});
  assert.equal(f.reapprove().status,0);
  assert.match(f.queue.superagents.log().find(item=>item.action==='self-approve start')!.decision!,/worker permissions changed/);
});

test('a start grant with no recorded check commands is re-approved by the superagent, and the reason is optional (#67)',t=>{
  const f=selfApprovalFixture(t);
  f.enable();
  const grant=f.queue.superagents.get(f.name).startGrants![0]!;
  (f.queue as unknown as {db:{prepare:(sql:string)=>{run:(...args:unknown[])=>void}}}).db.prepare('UPDATE watch_superagents SET start_grants=? WHERE name=?').run(JSON.stringify([{...grant,checkPolicy:undefined,checksHash:'0'.repeat(64)}]),f.name);
  const done=f.reapprove(null);
  assert.equal(done.status,0,done.stderr);
  const row=f.queue.superagents.log().find(item=>item.action==='self-approve start')!;
  assert.equal(row.reason,'no reason given');
  assert.match(row.decision!,/Checks before: not recorded/);
});

test('a self-approval notice with a long weakened list can still be acknowledged (#67)',t=>{
  const f=selfApprovalFixture(t);
  const queue=f.queue;
  const long=Array.from({length:200},(_,index)=>`check-${index} removed`).join('; ');
  const row=queue.superagents.append({superagent:'lookout',action:'self-approve start',reason:'why',decision:`Project sample\nWeakened: ${long}`,result:'ok'},Date.now());
  const [notice]=queue.superagents.selfApprovalNotices();
  assert.ok(notice!.length>1000,'the notice is longer than the banner detail limit');
  // The warning detail is cut at 1000 characters, as the banner event carries it.
  const detail=Array.from(notice!.replace(/\s+/g,' ').trim()).slice(0,999).join('')+'…';
  const db=(queue as unknown as {db:{prepare:(sql:string)=>{run:(...args:unknown[])=>void}}}).db;
  db.prepare("INSERT INTO watch_events(seq,id,kind,body) VALUES ((SELECT COALESCE(MAX(seq),0)+1 FROM watch_events),'ev-long','banner',?)").run(JSON.stringify({detail}));
  assert.equal(queue.superagents.markWarningHandled('ev-long'),true);
  assert.equal(queue.superagents.selfApprovalNotices().length,0,'handling the truncated warning acknowledged log entry #'+row.id);
});

test('weakened checks are described by the self-approval comparison, and tightening or adding is not weakening (#67)',async()=>{
  const {selfApprovalWeakening}=await import('../src/checks/self-approval.ts');
  const base={cleanChecks:true,timeout:1,checks:[selfCheck('test',{mutation:{maxSurvivors:1},coverage:{report:'r',minLines:50,baseline:'b'}})] as never[]};
  const tighter={...base,checks:[selfCheck('test',{mutation:{maxSurvivors:0},coverage:{report:'r',minLines:60,minBranches:10,baseline:'b'}}),selfCheck('extra')] as never[],timeout:5};
  assert.deepEqual(selfApprovalWeakening(base as never,tighter as never),[]);
  const weak=selfApprovalWeakening(base as never,{...base,cleanChecks:false,checks:[selfCheck('test',{mutation:{maxSurvivors:3},coverage:{report:'r',minLines:50}})] as never[]} as never);
  assert.deepEqual(weak,['test coverage baseline removed','test mutation maxSurvivors 1 -> 3','clean checks turned off']);
  assert.deepEqual(selfApprovalWeakening(base as never,{...base,checks:[selfCheck('test',{coverage:{report:'r',minLines:50,baseline:'b'}})] as never[]} as never),['test mutation testing removed']);
});

// Public #77: a grilling round is the owner's. A superagent answers it only with the owner's own decision for each question,
// and owner authority does not let it answer alone; the owner's own answer is unaffected.
test('an owner-round planning hold takes a superagent answer only with the owner\'s decision for each question, even under owner authority',t=>{
  const f=startFixture(t);
  f.grant();
  assert.equal(f.run(f.intake,f.name).status,0);
  const questions='Route: grill-with-docs.\n\nRound 1.\n\n1. Should the export include archived rows? Recommended: no, they are hidden everywhere else.\n\n'+
    '2. CSV or JSON? Recommended: CSV, which the owner\'s spreadsheet reads.\n\n3. Where does the button go? Recommended: the list toolbar.';
  const asked=(request:string)=>{
    const draft=f.store.createIntake(f.original.id,request,{project:loadProject(f.config),backend:null});
    const held=f.store.updateIntake(draft.id,draft.revision,{pending:false,ready:false,start:false,
      messages:[...draft.messages,{role:'assistant',content:questions,ownerPending:true}]});
    const index=held.messages.length-1,round=ownerRound(held);
    assert.deepEqual(round,{route:'grill-with-docs',audience:'owner',questions:[1,2,3]});
    f.queue.observe({time:new Date().toISOString(),complete:true,active:[held.id],uncertain:[],
      candidates:[planningQuestionNotice(held.id,held.project,null,questions,index,undefined,round)]});
    const event=f.queue.superagents.snapshot().events.find(item=>item.event.goal===held.id)!.event;
    assert.deepEqual([event.route,event.audience],['grill-with-docs','owner']);
    return {held,event:event.id};
  };
  const {held,event}=asked('Design the export through the grill-with-docs route.');
  assert.equal(f.run(['superagent','claim',event],f.name).status,0);
  const brief=JSON.parse(f.run(['superagent','brief',event,'--json'],f.name).stdout);
  assert.deepEqual(brief.ownerRound,{route:'grill-with-docs',audience:'owner',questions:[1,2,3]});
  assert.match(brief.ruling,/owner[^\n]*in full[^\n]*ownerDecisions/);
  const answer=(value:unknown)=>{
    const file=join(f.state,randomUUID()+'.json');
    writeFileSync(file,JSON.stringify(value));
    f.run(['superagent','claim',event],f.name);
    return f.run(['superagent','answer',event,file,'--json'],f.name);
  };
  const refused=(value:unknown,reason:RegExp)=>{
    const result=answer(value);
    assert.equal(result.status,1,result.stdout);
    assert.match(result.stderr,reason);
    assert.equal(f.store.intakes().some(item=>item.continuationOf===held.id)||f.store.intake(held.id).messages.length!==held.messages.length,false,'nothing reached the Orchestrator');
  };
  // The reported condensation: one choice for all seven questions, answered by the superagent.
  refused({decision:'Accept all recommendations.',reason:'The owner picked option A.'},/owner's own decision for each question[^\n]*ownerDecisions/);
  // Owner authority over the project is no way around it.
  assert.equal(f.run(['superagent','permissions',f.name,'--grant','owner','--project','sample']).status,0);
  refused({decision:'Accept all recommendations.',reason:'I hold owner authority.'},/owner's own decision for each question/);
  // Nor is continuing the conversation directly as the owner.
  const continuation=join(f.state,'continue.txt');writeFileSync(continuation,'1. no 2. CSV 3. toolbar');
  const continued=f.run(['intake',f.config,continuation,held.id,'--json'],f.name);
  assert.equal(continued.status,1,continued.stdout);
  assert.match(continued.stderr,/owner's own decision for each question/);
  // Under owner authority the brief offers no way to ask the Orchestrator around the round, (#77 review).
  const commands:string[]=JSON.parse(f.run(['superagent','brief',event,'--json'],f.name).stdout).commands;
  assert.ok(commands.some(command=>command.startsWith('crucible superagent answer ')),commands.join('\n'));
  assert.equal(commands.some(command=>/^crucible intake /.test(command)),false,commands.join('\n'));
  assert.equal(f.store.intake(held.id).messages.length,held.messages.length,'nothing reached the Orchestrator');
  // Every question needs its own entry, and only the round's questions.
  refused({ownerDecisions:[{question:1,decision:'No.'},{question:2,decision:'CSV.'}],reason:'The owner answered in the chat.'},/question 3/);
  refused({ownerDecisions:[{question:1,decision:'No.'},{question:2,decision:'CSV.'},{question:3,decision:'Toolbar.'},{question:4,decision:'Extra.'}],
    reason:'The owner answered in the chat.'},/question 4/);
  refused({ownerDecisions:[{question:1,decision:'No.'},{question:2,decision:' '},{question:3,decision:'Toolbar.'}],reason:'The owner answered in the chat.'},/question 2/);
  refused({ownerDecisions:[{question:1,decision:'No.'}],decision:'CSV',reason:'Both.'},/either answer, decision or ownerDecisions/);
  const accepted=answer({ownerDecisions:[{question:1,decision:'No, leave archived rows out.'},{question:2,decision:'CSV.'},
    {question:3,decision:'Yes, the list toolbar.'}],reason:'The owner answered each question in the chat.'});
  assert.equal(accepted.status,0,accepted.stderr);
  const reply=f.store.intakes().filter(item=>item.id===held.id||item.continuationOf===held.id).flatMap(item=>item.messages)
    .findLast(message=>message.role==='user')!;
  assert.match(reply.content,/^The owner's own decisions[^\n]*relayed by superagent lookout/);
  for(const line of ['Q1: No, leave archived rows out.','Q2: CSV.','Q3: Yes, the list toolbar.'])assert.ok(reply.content.includes(line),reply.content);
  // A round that is also the acceptance question stays the owner's after the turn of its answer failed (#1196).
  const again=asked('Plan the report with grill-with-docs.');
  const failed=f.store.updateIntake(again.held.id,again.held.revision,{caseHold:{key:'goal-hold',question:questions},lastError:'The intake role did not complete successfully',
    messages:[...again.held.messages,{role:'user',content:'Q1: No.'}]});
  assert.deepEqual(ownerRound(failed),{route:'grill-with-docs',audience:'owner',questions:[1,2,3]});
  assert.equal(f.run(['superagent','claim',again.event],f.name).status,0);
  assert.deepEqual(JSON.parse(f.run(['superagent','brief',again.event,'--json'],f.name).stdout).ownerRound?.questions,[1,2,3]);
  const around=join(f.state,'around.json');
  writeFileSync(around,JSON.stringify({decision:'Accept all.',reason:'I hold owner authority.'}));
  for(const args of [['superagent','answer',again.event,around,'--json'],['intake',f.config,continuation,again.held.id,'--json']]){
    const result=f.run(args,f.name);
    assert.equal(result.status,1,result.stdout);
    assert.match(result.stderr,/owner's own decision for each question/);
  }
  assert.equal(f.store.intake(again.held.id).messages.length,failed.messages.length,'nothing reached the Orchestrator');
  // So does an ordinary round, whose failed turn has its own event (#1197).
  const plain=asked('Plan the archive with grill-with-docs.');
  // The same decisions failed three times during an outage. No Orchestrator read them, so they may be sent again (#1199).
  const ownerDecisions=[1,2,3].map(question=>({question,decision:'As recommended.'})),relayed={role:'user' as const,content:ownerDecisionsReply(ownerDecisions,f.name)};
  const broken=f.store.updateIntake(plain.held.id,plain.held.revision,{lastError:'The intake role did not complete successfully',planningReadbackFailureRevision:plain.held.revision+1,
    messages:[...plain.held.messages,relayed,relayed,relayed]});
  assert.equal(failedPlanningAnswers(broken),3);
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[broken.id],uncertain:[],candidates:[failedPlanningNotice(broken.id,broken.project,broken.revision,ownerRound(broken))]});
  const reopened=f.queue.superagents.snapshot().events.find(item=>item.event.goal===broken.id&&item.status!=='handled'&&item.event.id!==plain.event)!.event;
  assert.deepEqual([reopened.route,reopened.audience],['grill-with-docs','owner']);
  assert.equal(f.run(['superagent','claim',reopened.id],f.name).status,0);
  assert.match(JSON.parse(f.run(['superagent','brief',reopened.id,'--json'],f.name).stdout).ruling,/^Planning failed 3 times[^\n]*Tell the owner first[^\n]*only once the cause is fixed\. The planning turn that carried the owner's decisions failed/);
  for(const args of [['superagent','answer',reopened.id,around,'--json'],['intake',f.config,continuation,broken.id,'--json']]){
    const result=f.run(args,f.name);
    assert.equal(result.status,1,result.stdout);
    assert.match(result.stderr,/owner's own decision for each question/);
  }
  writeFileSync(around,JSON.stringify({ownerDecisions,reason:'The owner decided each question.'}));
  assert.equal(f.run(['superagent','claim',reopened.id],f.name).status,0);
  const resent=f.run(['superagent','answer',reopened.id,around,'--json'],f.name);
  assert.equal(resent.status,0,resent.stderr);
  // Any other request stops the same answer after three failures, and takes the owner's words in its place.
  const draft=f.store.createIntake(f.original.id,'Use JSON.',{project:loadProject(f.config),backend:null}),tries=Array.from({length:3},()=>({role:'user' as const,content:'Plan it again.'}));
  const stuck=f.store.updateIntake(draft.id,draft.revision,{pending:false,lastError:'The provider refused.',planningReadbackFailureRevision:draft.revision+1,messages:[...draft.messages,...tries]});
  f.queue.observe({time:new Date().toISOString(),complete:true,active:[stuck.id],uncertain:[],candidates:[failedPlanningNotice(stuck.id,stuck.project,stuck.revision)]});
  const failedEvent=f.queue.superagents.snapshot().events.find(item=>item.event.goal===stuck.id)!.event.id;
  const send=(decision:string)=>{
    writeFileSync(around,JSON.stringify({decision,reason:'The failure is over.'}));
    assert.equal(f.run(['superagent','claim',failedEvent],f.name).status,0);
    return f.run(['superagent','answer',failedEvent,around,'--json'],f.name);
  };
  const same=send('plan it again. ');
  assert.equal(same.status,1,same.stdout);
  assert.match(same.stderr,/Planning failed 3 times on this same answer/);
  const told=JSON.parse(f.run(['superagent','brief',failedEvent,'--json'],f.name).stdout);
  assert.match(told.ruling,/^Planning failed 3 times[^\n]*answer with what the owner says/);
  assert.ok(told.commands.some((command:string)=>command.startsWith('crucible superagent answer ')));
  const words=send('The owner says: the provider is back, plan it again.');
  assert.equal(words.status,0,words.stderr);
  // The owner's own answer needs no attestation.
  const owned=asked('Plan the import with grill-with-docs.');
  const file=join(f.state,'owner.json');
  writeFileSync(file,JSON.stringify({decision:'1. No. 2. CSV. 3. Toolbar.',reason:'My decisions.'}));
  const mine=f.run(['superagent','answer',owned.event,file,'--json']);
  assert.equal(mine.status,0,mine.stderr);
});
