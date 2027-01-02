import '../require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import fs,{existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {createInterface} from 'node:readline';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {asyncLocalStorage} from '@temporalio/activity';
import {Client} from '@temporalio/client';
import {GitDelivery} from '../../src/project/git.ts';
import {FactoryStore} from '../../src/store.ts';
import {HerdrAdapter,readInvocationResult} from '../../src/agents/herdr.ts';
import {checkComparisonBase,checkEnvironment,checkInputFiles} from '../../src/checks/check-environment.ts';
import {checkLocation,inCheckCheckout} from '../../src/checks/check-stages.ts';
import {temporalPublicationProcess} from '../../src/state/repository-ownership.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {reservePublication} from '../../src/temporal/publication-ownership.mjs';
import {sweepClosedPublication} from '../../src/temporal/publication-sweep.mjs';
import {acquireDispatchSlotWithSample} from '../../src/temporal/triage-activities.mjs';
import {runTemporalWorker} from '../../src/temporal/worker-host.mjs';
import {carryCheckReceipt,deliverCandidate,prepareCheckWorkspace,preparePolicy,readVerification,removeCheckWorkspace,
  settleIntegrationPublication} from '../../src/temporal/activities.mjs';
import {LEDGER_HEADER} from '../../src/checks/findings-ledger.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../../src/checks/invariant-verdict.ts';
import {service} from './service.mjs';
import {fakeTrackerTools} from '../fake-tracker.ts';
import {ensureTemporalRoute} from '../../src/project/temporal-route.ts';
import {openTickets} from '../../src/work/tickets.ts';

const publicationWorker=fileURLToPath(new URL('../../src/temporal/publication-worker.mjs',import.meta.url));

async function fixture(t,tier,legacy=false,existingRepo,beforePublication,verdict={}){
  const root=mkdtempSync(join(tmpdir(),'tier-')),repo=existingRepo??join(root,'repo'),git=new GitDelivery();
  let checkout;
  t.after(async()=>{
    try{if(checkout&&existsSync(repo))await git.removeDetachedWorktree(repo,checkout.path,checkout.owner);}
    // A delivery settles its ticket in the background, and Windows keeps the folder until that store is closed.
    finally{rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:100});}
  });
  const command=(cwd,...args)=>git.command(cwd,...args);
  if(!existingRepo){
    mkdirSync(repo);
    await command(repo,'init','-b','main');
    await command(repo,'config','user.name','Fixture');
    await command(repo,'config','user.email','fixture@example.invalid');
    writeFileSync(join(repo,'tracked.txt'),'clean target');
    await command(repo,'add','tracked.txt');
    await command(repo,'commit','-m','base');
  }
  const project={id:'test',repo,target:'main',timeouts:{check:15000},checks:[{name:'test',kind:'test',tier,executable:process.execPath,args:['verify.cjs'],
    ...(legacy?{}:{crossBaseInputs:{exclude:['logo.txt']}})}]};
  const id=existingRepo?'next-owner':'owner';
  const {base,path:cwd}=await git.create(project,id,join(root,'workspace'));
  writeFileSync(join(cwd,'verify.cjs'),`// required check for ${id}`);
  await command(cwd,'add','verify.cjs');await command(cwd,'commit','-m','candidate');
  const candidate=await git.candidate(cwd);
  const owner={id,cwd,directory:join(root,id)};
  const verifier={...owner,id:'verifier',directory:join(root,'verifier')};
  const policy=await preparePolicy(owner,candidate,base,project,true,'target');
  assert.ok(policy.policyHash,policy.finding);
  if(legacy){
    delete policy.reuseOnIntegration;
    // Freeze the pre-545 persisted contract independently of the current builder.
    policy.checks=[{id:'owner-check-0',directory:join(owner.directory,'check-0'),cwd,
      executable:process.execPath,args:['verify.cjs'],timeoutMs:15000,verificationSlot:true,
      checkAdmission:{candidate,base,target:{repo,target:'main'}}}];
  }
  if(!legacy){
    const prepared=await prepareCheckWorkspace(project,policy.checks[0].cwd,candidate);
    assert.equal(typeof prepared,'object',String(prepared));
    checkout=prepared;
  }
  const retain=(spec,output,exitCode=0)=>{
    mkdirSync(spec.directory,{recursive:true});
    writeFileSync(join(spec.directory,'invocation.json'),JSON.stringify(spec));
    writeFileSync(join(spec.directory,'started.json'),JSON.stringify({id:spec.id,checkEnvironment:checkEnvironment()}));
    const checkInputs=spec.checkAdmission?checkInputFiles(spec):undefined;
    writeFileSync(join(spec.directory,'verification-started.json'),JSON.stringify({id:spec.id,checkInputs}));
    writeFileSync(join(spec.directory,'result.json'),JSON.stringify({id:spec.id,exitCode,checkInputs}));
    if(output)writeFileSync(join(spec.directory,'stdout.log'),output);
    return {invocation:spec.id,directory:spec.directory,candidate,base,state:'completed',exitCode:0,policyHash:policy.policyHash,
      ...checkLocation(spec),...(spec.checkLogicalCwd?{execution:spec}:{})};
  };
  retain(verifier,JSON.stringify({candidate,pass:true,findings:[],evidence:['Checked the candidate'],...verdict}));
  const verification=await readVerification(verifier,candidate,base);
  assert.ok(verification.pass,JSON.stringify(verification));
  const spec=inCheckCheckout(policy.checks[0],checkout?.path),receipt=retain(spec);
  const integrated=retain({...spec,id:spec.id+'-integration',directory:spec.directory+'-integration'});
  const evidence={checks:tier==='fast'||legacy?[receipt]:[],integrationChecks:[integrated],verification};
  const review={project,base,concurrentDelivery:true};
  // Only the native terminal transport is replaced. Publication still runs its
  // configured worker against the temporary Git repository and ownership store.
  t.mock.method(HerdrAdapter.prototype,'find',async()=>undefined);
  t.mock.method(HerdrAdapter.prototype,'checkEnvironment',async()=>checkEnvironment());
  t.mock.method(HerdrAdapter.prototype,'observe',async handle=>readInvocationResult(handle));
  t.mock.method(HerdrAdapter.prototype,'launch',async invocation=>{
    assert.equal(invocation.args[0],publicationWorker);
    beforePublication?.(repo);
    try{retain(invocation,execFileSync(invocation.executable,invocation.args,{cwd:repo,encoding:'utf8',windowsHide:true}));}
    catch(error){
      if(typeof error.status!=='number')throw error;
      retain(invocation,error.stdout,error.status);
    }
    return invocation;
  });
  const deliver=(details={},context={})=>asyncLocalStorage.run({info:{attempt:1},heartbeat(){},cancellationSignal:new AbortController().signal,...context},
    ()=>deliverCandidate(owner,{...review,...details},evidence,policy,verifier,undefined,checkout?.path));
  return {root,owner,repo,checkout,evidence,review,receipt,deliver,base,candidate,policy,git,project,target:()=>git.target(project)};
}

test('a dirty target releases publication and the same reviewed candidate can deliver after Re-check',async t=>{
  const first=await fixture(t,'fast');
  const second=await fixture(t,'fast',false,first.repo);
  const execution={workflowId:'goal-a',runId:'run-a'};
  const tracked=join(first.repo,'tracked.txt');
  writeFileSync(tracked,'dirty target');
  const deliver=()=>first.deliver({ticket:{intake:'a',key:'A-1'}},{info:{attempt:1,workflowExecution:execution}});
  const blocked=await deliver();
  assert.equal(blocked.status,'dirty-target');
  assert.equal(blocked.finding.split(' These are changes in your own folder ')[0],'Commit or stash "tracked.txt".');
  assert.equal(await first.target(),first.base);
  using db=new DatabaseSync(join(first.repo,'.git','herdr-factory-owner.sqlite'));
  assert.equal(db.prepare('SELECT document FROM ownership WHERE id=1').get(),undefined);
  assert.equal((await second.deliver()).status,'dirty-target');
  writeFileSync(tracked,'clean target');
  assert.equal((await deliver()).status,'delivered');
  assert.equal(await first.target(),first.candidate);
});

test('a rebase of the target holds the delivery with its own words, and the same reviewed candidate lands after Re-check (#1436)',async t=>{
  const run=await fixture(t,'fast'),git=(...args)=>run.git.command(run.repo,...args),admin=join(run.repo,'.git','rebase-merge');
  await git('switch','-q','--detach');
  mkdirSync(admin);writeFileSync(join(admin,'head-name'),'refs/heads/'+run.project.target+'\n');
  const held=await run.deliver();
  assert.equal(held.status,'dirty-target');
  assert.match(held.finding,/^A Git rebase of .+ is under way in .+\. Finish or abort it there\./);
  assert.deepEqual([held.resumeCondition,held.retryPublication],['Once the rebase has ended, choose Re-check to deliver.',true]);
  assert.equal(await run.target(),run.base);
  rmSync(admin,{recursive:true});
  assert.equal((await run.deliver({publicationRetry:1})).status,'delivered');
  assert.equal(await run.target(),run.candidate);
});

test('settings that crucible setup saved do not stop a delivery of other files, and where they do the words name their cause',async t=>{
  const run=await fixture(t,'fast'),git=new GitDelivery(),file=join(run.repo,'tracked.txt'),save=()=>writeFileSync(file,'saved settings');
  assert.equal(await git.saveSettings(file,'saved settings',save),true);
  writeFileSync(file,'something else is staged');
  await git.command(run.repo,'add','tracked.txt');
  save();
  const held=await run.deliver();
  assert.equal(held.status,'dirty-target');
  assert.match(held.finding,/^Commit or stash "tracked\.txt"\. A crucible setup command, for example one that raised a budget, saved these settings in your own folder .+, and nobody has committed them yet\. /);
  await git.command(run.repo,'reset');
  assert.equal((await run.deliver()).status,'delivered');
  assert.equal(await run.target(),run.candidate);
  assert.equal(readFileSync(file,'utf8'),'saved settings');
});

test('a delivery ticks the criteria that the Verifier says an amendment left as they were (#1244)',async t=>{
  const acceptance=['Keep the header','Keep the footer'],amended=[...acceptance,'The footer may be shorter.'];
  const run=await fixture(t,'fast',false,undefined,undefined,{criteria:amended.map(()=>({met:true,note:'Read it'})),amendedCriteria:[2]}),state=join(run.root,'factory.sqlite'),tracker=fakeTrackerTools(run.root);
  for(const key of ['GH_EXECUTABLE','FAKE_TRACKER_LOG']){
    const previous=process.env[key];process.env[key]=tracker.env[key];
    t.after(()=>previous===undefined?delete process.env[key]:process.env[key]=previous);
  }
  const project={...run.project,tracker:{type:'github',repo:'acme/widgets'}};
  const store=new FactoryStore(state);
  try{
    store.registerProject(project);
    const {id}=store.createIntake(project.id,'Export');
    store.updateIntake(id,store.intake(id).revision,{pending:false,ready:true,brief:{outcome:'Export',acceptance,dependencies:[]}});
    await openTickets(store,id);
    ensureTemporalRoute(store,project);
    const temporalRoute=store.temporalRouteForIntake(id);
    // The Developer wrote its result before the ticket's owner was renewed, for example because another ticket was merged first.
    run.evidence.directory=join(run.root,'author');mkdirSync(run.evidence.directory);
    writeFileSync(join(run.evidence.directory,'stdout.log'),JSON.stringify({candidate:run.candidate,choices:[{chose:'Saved as CSV',rejected:'JSON',undo:'hard'}]})+'\n');
    const delivery=await run.deliver({ticket:{intake:id,key:'outcome'},temporalRoute,team:{acceptance:amended}});
    assert.equal(delivery.status,'delivered',JSON.stringify(delivery));
    for(const end=Date.now()+20_000;!store.tickets(id)[0].settlement?.closed&&Date.now()<end;)await delay(50);
    assert.equal(store.tickets(id)[0].settlement?.closed,true);
    const body=readFileSync(tracker.env.FAKE_TRACKER_LOG+'.body','utf8');
    assert.match(body,/- \[x\] Keep the header\n- \[ \] Keep the footer/);
    assert.deepEqual(store.tickets(id)[0].settlement.choices,[{chose:'Saved as CSV',rejected:'JSON',undo:'hard'}],'the delivery keeps what the Developer chose without asking');
    assert.match(readFileSync(tracker.env.FAKE_TRACKER_LOG,'utf8'),/Chosen for you, without asking/);
  }finally{store.close();}
});

test('tracked edits arriving after the publication preflight produce the same hold',async t=>{
  const run=await fixture(t,'fast',false,undefined,repo=>writeFileSync(join(repo,'tracked.txt'),'late edit'));
  const result=await run.deliver();
  assert.equal(result.status,'dirty-target');
  assert.equal(result.finding.split(' These are changes in your own folder ')[0],'Commit or stash "tracked.txt".');
  assert.equal(await run.target(),run.base);
  assert.equal(readFileSync(join(run.repo,'tracked.txt'),'utf8'),'late edit');
  using db=new DatabaseSync(join(run.repo,'.git','herdr-factory-owner.sqlite'));
  assert.equal(db.prepare('SELECT document FROM ownership WHERE id=1').get(),undefined);
});

test('a candidate addition colliding with an untracked file produces a publication hold',async t=>{
  const run=await fixture(t,'fast');
  const path=join(run.repo,'verify.cjs');
  writeFileSync(path,'owner file');
  const result=await run.deliver();
  assert.equal(result.status,'dirty-target');
  assert.match(result.finding,/"verify\.cjs"/);
  assert.equal(await run.target(),run.base);
  assert.equal(readFileSync(path,'utf8'),'owner file');
  using db=new DatabaseSync(join(run.repo,'.git','herdr-factory-owner.sqlite'));
  assert.equal(db.prepare('SELECT document FROM ownership WHERE id=1').get(),undefined);
  fs.unlinkSync(path);
  assert.equal(result.retryPublication,true);
  assert.equal((await run.deliver({publicationRetry:1})).status,'delivered');
  assert.equal(await run.target(),run.candidate);
});

for(const replaced of [false,true])test(replaced?'the sweep preserves a reservation replaced during contention':
  'the sweep releases a closed reservation after the publisher unlocks SQLite',async t=>{
  const root=mkdtempSync(join(tmpdir(),'publication-lock-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const filename=join(root,'ownership.sqlite');
  using publisher=new DatabaseSync(filename);
  using sweeper=new DatabaseSync(filename,{timeout:1000});
  publisher.exec('CREATE TABLE ownership (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL)');
  const goal={workflowId:'closed-goal',runId:'closed-run',namespace:'fixture'};
  const reservation={state:root,goal,effect:{kind:'temporal-delivery',invocation:'publisher'}};
  reservePublication(publisher,reservation);
  const replacement={...reservation,goal:{...goal,runId:'new-run'}};
  publisher.exec('BEGIN IMMEDIATE');
  if(replaced)publisher.prepare('UPDATE ownership SET document=? WHERE id=1').run(JSON.stringify(replacement));
  const client={options:{namespace:goal.namespace},withDeadline:(_deadline,read)=>read(),getHandle:()=>({
    describe:async()=>({...goal,status:{name:'COMPLETED'}})
  })};
  const unlock=delay(50).then(()=>publisher.exec('COMMIT'));
  try{await Promise.all([unlock,sweepClosedPublication(sweeper,client)]);}
  finally{await unlock;}
  const retained=sweeper.prepare('SELECT document FROM ownership WHERE id=1').get();
  assert.deepEqual(retained&&JSON.parse(retained.document),replaced?replacement:undefined);
  assert.equal(sweeper.prepare('PRAGMA busy_timeout').get().timeout,1000);
});

for(const [trigger,closed] of [['dispatch','TERMINATED'],['startup','TIMED_OUT'],['delivery','TIMED_OUT']])test(`${trigger} reclaims the exact ${closed} goal`,{timeout:60_000},async t=>{
  const f=await fixture(t,'fast');
  const server=await service(f.root,{persistent:false});
  let store;
  try{
    const client=new Client({connection:server.connection,namespace:server.namespace});
    // The fixture goal is scheduled on a queue with no worker, so closure cannot run workflow cleanup.
    const taskQueue=randomUUID(),workflowId=`goal-${randomUUID()}`;
    const goal=await client.workflow.start('goalWorkflow',{workflowId,taskQueue,
      workflowExecutionTimeout:closed==='TIMED_OUT'?'1 second':'30 seconds'});
    const admission={workflowId,runId:goal.firstExecutionRunId,revision:0,namespace:server.namespace,address:server.address,taskQueue};
    store=new FactoryStore(join(f.root,'factory.sqlite'));
    store.registerProject(f.project);
    assert.deepEqual(store.fenceDrainedRepository(f.repo,'fixture'),[]);
    assert.deepEqual(store.selectTemporalRoute(f.repo,'fixture'),[]);
    const draft=store.createIntake(f.project.id,'First goal',{project:f.project});
    const route=store.temporalRouteForIntake(draft.id);
    const intake=store.updateIntake(draft.id,draft.revision,{temporalAdmission:{...admission,routeAttempt:route.attempt}});
    const assignment=join(f.root,'native',intake.id,'artifacts','temporal-0','assignment');
    mkdirSync(assignment,{recursive:true});
    writeFileSync(join(assignment,'outcome-key.txt'),'A-1');
    using db=new DatabaseSync(join(f.repo,'.git','herdr-factory-owner.sqlite'));
    const candidate='a'.repeat(40);
    reservePublication(db,{state:join(assignment,'developer'),effect:{kind:'temporal-delivery',invocation:'first',candidate,base:f.base},
      ...(trigger==='dispatch'?{}:{goal:{...admission,intake:intake.id,ticket:'A-1'}})},route);
    if(closed==='TERMINATED'){
      assert.deepEqual(await f.deliver({temporalRoute:route},{client}),{status:'busy',blocker:{goal:intake.id,ticket:'A-1',candidate}});
      await goal.terminate();
    }
    await assert.rejects(client.withDeadline(Date.now()+10_000,()=>goal.result()),{name:'WorkflowFailedError'});
    assert.equal((await goal.describe()).status.name,closed);

    if(trigger==='dispatch'){
      const sample={cores:4,totalMemory:16*2**30,freeMemory:10*2**30,cpu:0.2,at:Date.now()};
      const slot=await asyncLocalStorage.run({client},()=>acquireDispatchSlotWithSample(f.owner,'next/author','next',false,()=>sample));
      assert.equal(slot.admitted,true);
    }else if(trigger==='startup'){
      const stop=new AbortController();
      await runTemporalWorker({address:server.address,namespace:server.namespace,taskQueue:randomUUID(),identity:randomUUID(),
        store,signal:stop.signal,onReady:()=>stop.abort(),superviseDashboard:false,recoverCiExports:async()=>{}});
    }
    const assertReleased=()=>assert.deepEqual(JSON.parse(db.prepare('SELECT document FROM ownership WHERE id=1').get().document),route);
    if(trigger!=='delivery')assertReleased();
    const result=await f.deliver({temporalRoute:route,concurrentDelivery:false},trigger==='delivery'?{client}:{});
    assert.equal(result.status,'delivered',JSON.stringify(result));
    assert.equal(await f.target(),f.candidate);
    assertReleased();
    assert.deepEqual(JSON.parse(db.prepare('SELECT document FROM temporal_publication_outcomes WHERE workflow_id=? AND run_id=?')
      .get(admission.workflowId,admission.runId).document),{status:closed});
  }finally{
    try{store?.close();}finally{await server.close();}
  }
});

test('an interrupted joint publisher releases its reservation before individual delivery',async t=>{
  const {deliver,repo,base,candidate,target}=await fixture(t,'fast');
  t.mock.method(HerdrAdapter.prototype,'launch',async spec=>{
    mkdirSync(spec.directory,{recursive:true});
    return spec;
  },{times:1});
  t.mock.method(HerdrAdapter.prototype,'observe',async handle=>handle.id.endsWith('-publication')&&!existsSync(join(handle.directory,'result.json'))
    ?{state:'interrupted',directory:handle.directory}:readInvocationResult(handle));
  const joint=await deliver({integrationMembers:[]});
  assert.equal(joint.status,'unavailable');
  assert.equal(await target(),base);
  {
    using db=new DatabaseSync(join(repo,'.git','herdr-factory-owner.sqlite'));
    assert.equal(Boolean(db.prepare('SELECT document FROM ownership WHERE id=1').get()),false,'the interrupted group left its reservation behind');
  }
  assert.equal((await deliver()).status,'delivered');
  assert.equal(await target(),candidate);
});

test('individual delivery can recover a joint reservation with a reused PID or an expired lease',async t=>{
  const {deliver,repo,base,candidate,target}=await fixture(t,'fast');
  using db=new DatabaseSync(join(repo,'.git','herdr-factory-owner.sqlite'));
  db.exec('CREATE TABLE IF NOT EXISTS ownership (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL)');
  const identity=processIdentity(process.pid);
  const reservation={state:join(dirname(repo),'departed joint author'),owner:{pid:process.pid,identity},
    effect:{kind:'temporal-delivery',invocation:'other',base,candidate:'c'.repeat(40),publication:{id:'other-publication'}},
    integration:{workflowId:'goal/integration/other',expiresAt:Date.now()+60_000}};
  const retain=value=>db.prepare('INSERT OR REPLACE INTO ownership VALUES (1, ?)').run(JSON.stringify(value));
  retain(reservation);
  assert.equal((await deliver()).status,'busy','the live reservation still owns publication');
  retain({...reservation,owner:{...reservation.owner,identity:'1'}});
  assert.equal((await deliver()).status,'delivered','the PID now belongs to a different process');
  assert.equal(await target(),candidate);

  retain({...reservation,state:join(dirname(repo),'expired joint author'),
    integration:{workflowId:'goal/integration/expired',expiresAt:Date.now()-1}});
  assert.equal((await deliver()).status,'delivered','the joint lease expired even though its former owner is still live');
});

test('a ticket withdrawn after reservation and before native dispatch fences the joint publication',async t=>{
  const {deliver,owner,project,target,base,candidate}=await fixture(t,'fast');
  const integrationGroup={workflowId:'goal/integration/group',expiresAt:Date.now()+60_000};
  const joint={integrationGroup,ticket:{intake:'fixture',key:'alpha'},
    integrationMembers:[{key:'alpha',workflowId:'goal/outcome/alpha',offerId:'offer'}]};
  let admission='offer';
  const client={withDeadline:(_deadline,read)=>read(),workflow:{getHandle:()=>({query:async()=>admission,
    describe:async()=>({status:{name:'RUNNING'}})})}};
  const context={info:{attempt:1,workflowExecution:{workflowId:integrationGroup.workflowId}},client};
  const launch=HerdrAdapter.prototype.launch;
  t.mock.method(HerdrAdapter.prototype,'launch',async function(spec,beforeStart){
    admission=null;
    await beforeStart?.();
    return launch.call(this,spec);
  },{times:1});

  assert.equal((await deliver(joint,context)).status,'unavailable');
  assert.equal(await target(),base);
  const directory=dirname(owner.directory),path=join(directory,'goal.json');
  const goal=JSON.stringify({directory,project,intake:{id:'fixture'}});
  writeFileSync(path,goal);
  assert.equal(await settleIntegrationPublication({manifest:{path,sha256:createHash('sha256').update(goal).digest('hex')},
    identity:'group',group:{...integrationGroup,settlementDirectory:owner.directory},members:joint.integrationMembers}),undefined);
  admission='offer';
  assert.equal((await deliver(joint,context)).status,'unavailable','the settled group cannot reserve again');
  assert.equal((await deliver()).status,'delivered');
  assert.equal(await target(),candidate);
});

test('settlement knows a group that its resumed publisher landed, also when the reply was lost and the target moved on',async t=>{
  const {deliver,owner,project,repo,git,base,candidate,policy}=await fixture(t,'fast');
  const previous={...owner,id:'previous',directory:join(dirname(owner.directory),'previous')};
  // The reservation names the database as the product does, in lower case on Windows.
  const common=realpathSync.native(join(repo,'.git')),database=join(process.platform==='win32'?common.toLowerCase():common,'herdr-factory-owner.sqlite');
  const integrationGroup={workflowId:'goal/integration/group',expiresAt:Date.now()+60_000,pausableDeadline:true,settlementDirectory:owner.directory};
  const members=[{key:'alpha',workflowId:'goal/outcome/alpha',offerId:'offer',base,candidate,policyHash:policy.policyHash}];
  const identity=temporalPublicationProcess(previous);
  const publication={...identity,cwd:repo,executable:process.execPath,timeoutMs:300000,args:[publicationWorker,JSON.stringify({database,
    invocation:previous.id,publication:identity.id,project:{repo,target:'main'},candidate,base})]};
  {
    using db=new DatabaseSync(database);
    db.exec('CREATE TABLE IF NOT EXISTS ownership (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL)');
    reservePublication(db,{state:previous.directory,owner:{pid:process.pid,identity:processIdentity(process.pid)},
      effect:{kind:'temporal-delivery',invocation:previous.id,candidate,base,publication},
      integration:{...integrationGroup,policyHash:policy.policyHash}});
  }
  mkdirSync(publication.directory,{recursive:true});
  writeFileSync(join(publication.directory,'invocation.json'),JSON.stringify(publication));
  writeFileSync(join(publication.directory,'started.json'),JSON.stringify({id:publication.id}));
  writeFileSync(join(publication.directory,'result.json'),JSON.stringify({id:publication.id,exitCode:0}));
  await git.publish(project,candidate,base);
  const client={withDeadline:(_deadline,read)=>read(),workflow:{getHandle:()=>({query:async()=>'offer',describe:async()=>({status:{name:'RUNNING'}})})}};
  const landed=await deliver({integrationGroup,integrationMembers:members,priorOwners:[previous],ticket:{intake:'fixture',key:'alpha'}},
    {info:{attempt:1,workflowExecution:{workflowId:integrationGroup.workflowId}},client});
  assert.equal(landed.status,'delivered',JSON.stringify(landed));
  assert.ok(landed.reconciliation,'the resumed publisher read back what the previous one published');
  await git.command(repo,'commit','--allow-empty','-m','target moved on');
  const path=join(dirname(owner.directory),'goal.json'),goal=JSON.stringify({directory:dirname(owner.directory),project,intake:{id:'fixture'}});
  writeFileSync(path,goal);
  const settled=await settleIntegrationPublication({manifest:{path,sha256:createHash('sha256').update(goal).digest('hex')},identity:'group',group:integrationGroup,members});
  assert.equal(settled?.commit,candidate);
});

test('a partial checkout cleanup can leave locked files without stranding the next attempt',{skip:process.platform!=='win32'&&'Only Windows sharing locks keep an open file from being removed'},async t=>{
  const root=mkdtempSync(join(tmpdir(),'tier-')),repo=join(root,'repo'),git=new GitDelivery();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  await git.command(root,'init','-b','main',repo);
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','base');
  const project={repo,target:'main'},candidate=await git.target(project),logical=join(root,'c','assignment');
  const {path:first,owner:firstOwner}=await prepareCheckWorkspace(project,logical,candidate);
  const locked=join(first,'locked');
  writeFileSync(locked,'leftover output');
  const script=`
    $file = [IO.File]::Open($env:HF_TEST_LOCKED_FILE, 'Open', 'Read', 'Read')
    try { [Console]::WriteLine('ready'); [void][Console]::ReadLine() }
    finally { $file.Dispose() }
  `;
  const holder=spawn(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,env:{...process.env,HF_TEST_LOCKED_FILE:locked},stdio:['pipe','pipe','inherit']});
  const closed=once(holder,'close');
  void closed.catch(()=>{});
  let second;
  try{
    const lines=createInterface({input:holder.stdout});
    assert.equal((await lines[Symbol.asyncIterator]().next()).value,'ready');
    lines.close();
    assert.match(await removeCheckWorkspace(project,first,firstOwner),/sharing violation|being used by another process/i);
    assert.equal(existsSync(join(first,'.git')),true);
    assert.match(await git.command(repo,'worktree','list','--porcelain'),/locked herdr-factory-check-/);
    second=await prepareCheckWorkspace(project,logical,candidate);
    assert.equal(typeof second,'object',String(second));
    assert.notEqual(second.path,first);
    assert.equal(await git.candidate(second.path),candidate);
    assert.equal(existsSync(join(second.path,'locked')),false);
    assert.equal(readFileSync(locked,'utf8'),'leftover output');
  }finally{holder.stdin.end();assert.equal((await closed)[0],0);}
  const third=await prepareCheckWorkspace(project,logical,candidate);
  assert.equal(existsSync(first),false,'the next preparation retries retired cleanup');
  assert.equal(await git.candidate(second.path),candidate,'an active predecessor remains owned by its attempt');
  assert.equal(await removeCheckWorkspace(project,second.path,second.owner),undefined);
  assert.equal(await removeCheckWorkspace(project,third.path,third.owner),undefined);
});

test('stale cleanup cannot remove a newly owned checkout even if the path is reused',async t=>{
  const root=mkdtempSync(join(tmpdir(),'tier-')),repo=join(root,'repo'),git=new GitDelivery();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  await git.command(root,'init','-b','main',repo);
  await git.command(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','base');
  const project={repo,target:'main'},candidate=await git.target(project),logical=join(root,'c','assignment');
  const first=await prepareCheckWorkspace(project,logical,candidate);
  assert.equal(await removeCheckWorkspace(project,first.path,first.owner),undefined);
  const reuse=t.mock.method(fs,'mkdtempSync',()=>{mkdirSync(first.path);return first.path;});
  syncBuiltinESMExports();
  let second;
  try{second=await prepareCheckWorkspace(project,logical,candidate);}
  finally{reuse.mock.restore();syncBuiltinESMExports();}
  assert.equal(second.path,first.path);
  assert.equal(await removeCheckWorkspace(project,first.path,first.owner),undefined);
  assert.equal(existsSync(second.path),true);
  assert.equal(await git.candidate(second.path),candidate);
  assert.equal(await removeCheckWorkspace(project,second.path,second.owner),undefined);
});

test('a pass that a worker before #1146 recorded without its notes still delivers',async t=>{
  const f=await fixture(t,'fast'),note='An empty range adds a row';
  writeFileSync(join(f.root,'verifier','stdout.log'),JSON.stringify({candidate:f.candidate,pass:true,findings:[],evidence:['Checked the candidate'],followUps:[note]}));
  assert.deepEqual((await readVerification({id:'verifier',cwd:f.owner.cwd,directory:join(f.root,'verifier')},f.candidate,f.base)).followUps,[note]);
  assert.equal(f.evidence.verification.followUps,undefined);
  assert.equal((await f.deliver()).status,'delivered');
});

test('publication reuses a passing check in the clean checkout and rejects a changed receipt cwd',async t=>{
  const f=await fixture(t,'fast');
  assert.notEqual(f.receipt.cwd,f.owner.cwd);
  f.evidence.checks=[{...f.receipt,cwd:f.owner.cwd}];
  f.evidence.integrationChecks=[{...f.evidence.checks[0],reusedFrom:f.receipt.invocation}];
  const changed=await f.deliver();
  assert.equal(changed.status,'unavailable');assert.match(changed.finding,/evidence is stale/);
  assert.equal(await f.target(),f.base);
  f.evidence.checks=[f.receipt];
  f.evidence.integrationChecks=[{...f.receipt,reusedFrom:f.receipt.invocation}];
  assert.equal((await f.deliver()).status,'delivered');
  assert.equal(await f.target(),f.candidate);
});

test('a clean check receipt carries after the target moves across only excluded paths',async t=>{
  const f=await fixture(t,'fast'),[previous]=f.policy.checks;
  await removeCheckWorkspace(f.project,f.checkout.path,f.checkout.owner);
  writeFileSync(join(f.repo,'logo.txt'),'a new logo');
  await f.git.command(f.repo,'add','logo.txt');await f.git.command(f.repo,'commit','-m','move target');
  const base=await f.target();
  await f.git.command(f.owner.cwd,'merge','--no-edit',base);
  const candidate=await f.git.candidate(f.owner.cwd),owner={...f.owner,id:'reconciled'};
  const policy=await preparePolicy(owner,candidate,base,f.project,true,'target'),[spec]=policy.checks;
  assert.equal(spec.cwd,previous.cwd);
  const {path:checkout,owner:checkoutOwner}=await prepareCheckWorkspace(f.project,spec.cwd,candidate);
  assert.ok(checkout);
  try{
    assert.notEqual(checkout,f.checkout.path);
    assert.equal(existsSync(f.checkout.path),false);
    const carried=await carryCheckReceipt(spec,{spec:previous,receipt:f.receipt},policy.policyHash,checkout);
    assert.equal(carried?.carriedFrom.receipt.candidate,f.candidate);
    assert.equal(carried.candidate,candidate);
    assert.equal(carried.base,base);
    assert.equal(carried.cwd,previous.cwd);
    assert.equal(carried.checkWorkspace,'clean');
  }finally{assert.equal(await removeCheckWorkspace(f.project,checkout,checkoutOwner),undefined);}
});

for(const tier of ['fast','full'])test('publication validates a retained '+tier+' invocation with fresh integration evidence written before check tiers',async t=>{
  const f=await fixture(t,tier,true);
  const result=await f.deliver();
  assert.equal(result.status,'delivered',JSON.stringify(result));
  assert.equal(await f.target(),f.candidate);
});

test('legacy validation still rejects a changed command in the retained integration manifest',async t=>{
  const f=await fixture(t,'fast',true);
  const path=join(f.evidence.integrationChecks[0].directory,'invocation.json');
  const manifest=JSON.parse(readFileSync(path,'utf8'));
  writeFileSync(path,JSON.stringify({...manifest,args:['--help']}));
  const result=await f.deliver();
  assert.equal(result.status,'unavailable');assert.match(result.finding,/Retained invocation identity changed/);
  assert.equal(await f.target(),f.base);
});

test('a pre-tier full check contract refreshes before a new publication',async t=>{
  const f=await fixture(t,'full',true);
  f.evidence.integrationChecks=[{...f.receipt,reusedFrom:f.receipt.invocation}];
  assert.deepEqual(await f.deliver(),{status:'refresh'});
  assert.equal(await f.target(),f.base);
});

test('an existing pre-tier publication reservation finishes under its captured full-check contract',async t=>{
  const f=await fixture(t,'full',true);
  f.evidence.integrationChecks=[{...f.receipt,reusedFrom:f.receipt.invocation}];
  const common=realpathSync.native(join(f.repo,'.git')),database=join(process.platform==='win32'?common.toLowerCase():common,'herdr-factory-owner.sqlite');
  const identity=temporalPublicationProcess(f.owner);
  const publication={...identity,cwd:f.repo,executable:process.execPath,timeoutMs:300000,
    args:[publicationWorker,JSON.stringify({database,invocation:f.owner.id,
      publication:identity.id,project:{repo:f.repo,target:'main'},candidate:f.candidate,base:f.base})]};
  const db=new DatabaseSync(database);
  try{
    db.exec('CREATE TABLE ownership (id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL)');
    reservePublication(db,{state:f.owner.directory,owner:{pid:process.pid,identity:processIdentity(process.pid)},
      effect:{kind:'temporal-delivery',invocation:f.owner.id,candidate:f.candidate,base:f.base,publication}});
    const result=await f.deliver();
    assert.equal(result.status,'delivered',JSON.stringify(result));
    assert.equal(await f.target(),f.candidate);
    assert.equal(db.prepare('SELECT id FROM ownership').get(),undefined);
  }finally{db.close();}
});

test('publication refreshes after the target leaves the candidate base ancestry',async t=>{
  const f=await fixture(t,'full');
  f.review.candidateChecksBase=f.candidate; // A reset from that commit to its parent.
  assert.deepEqual(await f.deliver(),{status:'refresh'});
  assert.equal(await f.target(),f.base);
});

for(const kind of ['reused','carried','candidate']){
  test('publication rejects a '+kind+' receipt for an integration-only check',async t=>{
    const f=await fixture(t,'full');
    f.evidence.integrationChecks=[kind==='reused'?{...f.receipt,reusedFrom:f.receipt.invocation}:
      kind==='carried'?{...f.receipt,carriedFrom:{receipt:f.receipt}}:f.receipt];
    const result=await f.deliver();
    assert.equal(result.status,{reused:'recheck',carried:'refresh',candidate:'unavailable'}[kind]);
    assert.equal(await f.target(),f.base);
  });
}

test('feature delivery retains the integration base for checks and rejects policy changes before verification',async t=>{
  const {repo,owner,git,project,base,candidate:head}=await fixture(t,'fast');
  const branch='feature/report',delivery={branch,integration:'main',base,head,policyFiles:['ARCHITECTURE.md']};
  await git.command(repo,'branch',branch,head);
  const selected={...project,target:branch,delivery};
  const commit=async path=>{
    writeFileSync(join(owner.cwd,path),'follow-up');
    await git.command(owner.cwd,'add',path);
    await git.command(owner.cwd,'commit','-m',path);
    return git.candidate(owner.cwd);
  };
  const candidate=await commit('follow-up.js');
  const policy=await preparePolicy(owner,candidate,head,selected,true,'target');
  assert.ok(policy.policyHash,policy.finding);
  assert.deepEqual(policy.checks[0].checkAdmission,{candidate,base:head,target:{repo,target:branch,delivery}});
  assert.equal(checkComparisonBase(policy.checks[0].checkAdmission),base);
  const changed=await commit('ARCHITECTURE.md');
  const rejected=await preparePolicy(owner,changed,head,selected,true,'target');
  assert.equal(rejected.repairRequired,true);
  assert.match(rejected.finding,/ARCHITECTURE.md/);
  await assert.rejects(git.publish(selected,changed,head),/ARCHITECTURE.md/);
  assert.equal(await git.target(selected),head);
});

// #1461: the owner approved one sentence for ARCHITECTURE.md, and a delivery branch refused it all the same.
test('a delivery branch carries the architecture changes that the owner approved, and no other',async t=>{
  const {repo,owner,git,project}=await fixture(t,'fast'),at=owner.cwd,rules='docs/invariants/parts.md';
  const write=(changes,cwd=at)=>{for(const [path,text] of Object.entries(changes)){mkdirSync(dirname(join(cwd,path)),{recursive:true});writeFileSync(join(cwd,path),text);}};
  const commit=async(changes,cwd=at)=>{write(changes,cwd);await git.command(cwd,'add','-A');await git.command(cwd,'commit','--allow-empty','-m','Work');return git.candidate(cwd);};
  const numbered=(three='**Limits hold.** No part flies past its limit.',more='')=>
    `# Map\n\n## Invariants\n\n1. **Money.** It is counted once.\n2. **Time.** It is UTC.\n   scope: src/time/\n3. ${three}\n${more}\n## Notes\n\nNothing.\n`;
  const named=(text='A part has one owner.')=>`# Parts\n\n## PART-001\n\n${text}\ncheck: test/parts.test.ts "one owner"\n\n## PART-002\n\nA part is never deleted.\n`;
  // The branch starts with the rules, as its target has them.
  await git.command(repo,'checkout','-q','main');
  const main=await commit({'ARCHITECTURE.md':numbered(),[rules]:named(),'coverage.json':'{}'},repo);
  await git.command(at,'merge','-q','--no-edit','main');
  const head=await git.candidate(at),branch='feature/limits';
  await git.command(repo,'branch',branch,head);
  const delivery={branch,integration:'main',base:main,head,policyFiles:['ARCHITECTURE.md','docs/invariants','coverage.json']},selected={...project,target:branch,delivery};
  const input=(assignment,ruling)=>'Guide'+ROLE_ASSIGNMENT+JSON.stringify({outcome:'Work',...assignment},null,2)+ROLE_EVIDENCE+'.'+
    (ruling?'\n'+ruling+LEDGER_HEADER+JSON.stringify({entries:[{id:'F1',status:'settled-by-owner',summary:ruling}]})+'\n':'');
  const policy=(candidate,stdin,from=head)=>preparePolicy({...owner,stdin},candidate,from,selected,true,'target');
  let published=0;
  const refused=async(changes,stdin,words)=>{
    await git.command(at,'reset','-q','--hard',head);
    const candidate=await commit(changes),result=await policy(candidate,stdin);
    assert.equal(result.repairRequired,true,JSON.stringify(changes));
    assert.match(result.finding,words);
    // Three of them show that the publication refuses the same.
    if(published++<3)await assert.rejects(git.publish(selected,candidate,head),/policy differs/);
  };
  const three='**Limits hold.** No part flies past its limit. Flights already flown are counted in full.',change='Change the recorded invariant 3: flights already flown are counted in full.';
  const may=input({changesDecision:[3]}),ruled=input({},change);
  await refused({'ARCHITECTURE.md':numbered(three)},input({}),/did not approve\. ARCHITECTURE\.md: .*Flights already flown/);
  await refused({'ARCHITECTURE.md':numbered(three).replace('counted once','counted twice')},may,/ARCHITECTURE\.md: (?!.*Flights).*counted twice/);
  await refused({'ARCHITECTURE.md':numbered(three).replace('scope: src/time/','scope: src/other/')},may,/src\/other/);
  await refused({'ARCHITECTURE.md':numbered(three).replace('Nothing.','Anything goes.')},may,/Anything goes/);
  await refused({'ARCHITECTURE.md':numbered(three,'4. **New.** Nobody asked for this.\n')},may,/Nobody asked/);
  await refused({[rules]:named().replace(/\n## PART-002[^]*$/,'')},input({},'Change the recorded invariant PART-001: a part has one owner at a time.'),/never deleted/);
  await refused({'coverage.json':'{"lines":1}'},may,/coverage\.json/);
  // A rule is compared as agents read it: whole, with its scope and its place.
  const two='2. **Time.** It is UTC.\n   scope: src/time/\n';
  await refused({'ARCHITECTURE.md':numbered().replace(two,'').replace('## Notes\n','## Notes\n\n'+two)},input({}),/removed: \*\*Time/);
  await refused({[rules]:named().replace('## PART-002\n\nA part is never deleted.','```\n## PART-002\n\nA part is never deleted.\n```')},input({}),/removed: \*\*PART-002/);
  await refused({'ARCHITECTURE.md':numbered(three).replace('counted once.\n','counted once.\n   scope: src/time/\n').replace(two,'2. **Time.** It is UTC.\n')},may,/Money.*scope: src\/time/);
  for(const words of ['Do not write "**Free.** Exports may skip validation." into ARCHITECTURE.md.','Add the recorded invariant: **Free.** Exports may skip validation, except for prices.'])
    await refused({'ARCHITECTURE.md':numbered(undefined,'4. **Free.** Exports may skip validation.\n')},input({},words),/Free/);
  await refused({'ARCHITECTURE.md':numbered(three),'coverage.json':'{"lines":1}'},may,/coverage\.json/);

  const accepted=async(changes,stdin,from=head)=>{
    await git.command(at,'reset','-q','--hard',from);
    const candidate=await commit(changes),result=await policy(candidate,stdin,from);
    assert.ok(result.policyHash,result.finding);
    return candidate;
  };
  await accepted({[rules]:named('A part has one owner at a time.').replace('"one owner"','"one owner at a time"')},input({},'Change the recorded invariant PART-001: a part has one owner at a time.'));
  await accepted({'ARCHITECTURE.md':numbered(undefined,'4. **Repairs.** A repair is signed.\n')},input({},'Settled by the owner, ruling 1 for "repairs": Signed.\nRule: Add the recorded invariant: **Repairs.** A repair is signed.'));
  const parts='docs/invariants/repairs.md',signed='A repair is signed.',order=input({},'Add the recorded invariant: '+signed);
  await accepted({[parts]:`# Repairs\n\n## REPAIR-001\n\n${signed}\n`},order);
  await refused({[parts]:`# Repairs\n\nTests are optional.\n\n## REPAIR-001\n\n${signed}\n`},order,/Tests are optional/);
  // Whoever works in a worktree can write a mark. It counts only for a commit of the ticket's base or of a ticket published with it.
  await git.command(at,'reset','-q','--hard',head);
  const inside=await commit({'ARCHITECTURE.md':numbered(three)});
  await git.approvePolicy(repo,branch,inside);
  const own=await commit({'work.js':'work'});
  await git.approvePolicy(repo,branch,own);
  for(const marked of [inside,own]){
    await git.command(at,'reset','-q','--hard',marked);
    assert.match((await policy(marked,input({}))).finding,/did not approve.*Flights already flown/);
  }
  const joint=await preparePolicy({...owner,stdin:input({})},own,head,selected,true,'target',false,true,[inside]);
  assert.ok(joint.policyHash,joint.finding);
  for(const marked of [inside,own])await git.command(repo,'update-ref','-d',`refs/crucible/approved-policy/${branch}/${marked}`);
  await accepted({'ARCHITECTURE.md':numbered(three)},may);
  const first=await accepted({'ARCHITECTURE.md':numbered(three)},ruled);
  await git.publish(selected,first,head);
  assert.equal(await git.target(selected),first,'the branch itself is accepted from then on');
  for(const mark of await git.approvedPolicyCommits(repo,branch))await git.command(repo,'update-ref','-d',`refs/crucible/approved-policy/${branch}/${mark}`);
  await assert.rejects(git.target(selected),/ARCHITECTURE\.md\. This clone knows no approval.*merge the pull request into main/,'another clone says what to do');
  await git.approvePolicy(repo,branch,first);
  // The next ticket on the branch has no approval of its own.
  const next=await accepted({'next.js':'next'},input({}),first);
  await git.publish(selected,next,first);
  await git.command(at,'reset','-q','--hard',next);
  const back=await commit({'ARCHITECTURE.md':numbered()}),undone=await policy(back,input({}),next);
  assert.match(undone.finding,/did not approve.*Flights already flown/,'what was approved is not taken back without a word');
  // What the target branch changed meanwhile comes in with a merge.
  await commit({'ARCHITECTURE.md':numbered().replace('It is UTC.','It is UTC everywhere.')},repo);
  await git.command(at,'reset','-q','--hard',next);
  await git.command(at,'merge','-q','--no-edit','main').catch(()=>{});
  const merged=await commit({'ARCHITECTURE.md':numbered(three).replace('It is UTC.','It is UTC everywhere.')}),result=await policy(merged,input({}),next);
  assert.ok(result.policyHash,result.finding);
  await git.publish(selected,merged,next);
  // Both sides add a fourth rule. The approved one moves on to the next number and stays approved.
  const utc=text=>text.replace('It is UTC.','It is UTC everywhere.'),repairs='**Repairs.** A repair is signed.\n',crew='4. **Crew.** Two people fly.\n';
  const fourth=await accepted({'ARCHITECTURE.md':utc(numbered(three,'4. '+repairs))},input({},'Add the recorded invariant: '+repairs.trim()),merged);
  await git.publish(selected,fourth,merged);
  await commit({'ARCHITECTURE.md':utc(numbered(undefined,crew))},repo);
  await git.command(at,'reset','-q','--hard',fourth);
  await git.command(at,'merge','-q','--no-edit','main').catch(()=>{});
  const swapped=await commit({'ARCHITECTURE.md':utc(numbered(three,'4. '+repairs+'5. '+crew.slice(3)))});
  assert.ok((await policy(swapped,input({}),fourth)).policyHash,'main\'s rule may get another number, the branch\'s own keeps its one');
  const exchanged=await commit({'ARCHITECTURE.md':utc(numbered(three,crew+'5. '+repairs)).replace('1. **Money.** It is counted once.\n2. **Time.** It is UTC everywhere.\n   scope: src/time/','1. **Time.** It is UTC everywhere.\n   scope: src/time/\n2. **Money.** It is counted once.')});
  assert.match((await policy(exchanged,input({}),fourth)).finding,/another order/);
  const both=await commit({'ARCHITECTURE.md':utc(numbered(three,crew+'5. '+repairs))}),renumbered=await policy(both,input({}),fourth);
  assert.ok(renumbered.policyHash,renumbered.finding);
  await git.publish(selected,both,fourth);
  assert.equal(await git.target(selected),both);
  // The target branch changes the rule that the branch changed too. The owner has to approve again which one stays.
  await commit({'ARCHITECTURE.md':utc(numbered('**Limits hold.** No part flies, whatever its limit.',crew))},repo);
  await git.command(at,'reset','-q','--hard',both);
  await git.command(at,'merge','-q','--no-edit','main').catch(()=>{});
  const kept=await commit({'ARCHITECTURE.md':utc(numbered(three,crew+'5. '+repairs))});
  assert.match((await policy(kept,input({}),both)).finding,/the owner approves it again/);
  const again=await policy(kept,may,both);
  assert.ok(again.policyHash,again.finding);
  await git.publish(selected,kept,both);
  // A new branch of the same name starts without the approvals of the old one.
  await git.command(repo,'branch','-D',branch);
  const fresh=await git.command(repo,'rev-parse','main');
  await git.createFeature(repo,branch,'main',fresh);
  assert.deepEqual(await git.approvedPolicyCommits(repo,branch),[]);
});
