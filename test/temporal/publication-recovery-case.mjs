import {herdrCoreSkip, dockerCiSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,openSync,closeSync,renameSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout} from 'node:timers/promises';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {Context} from '@temporalio/activity';
import {Worker} from '@temporalio/worker';
import {defaultPayloadConverter} from '@temporalio/common';
import {GitDelivery} from '../../src/project/git.ts';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {claimInvocationStartup} from '../../src/agents/invocation-startup.ts';
import {temporalPublicationProcess} from '../../src/state/repository-ownership.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {deliverCandidate,preparePolicy,readVerification,stopPublication} from '../../src/temporal/activities.mjs';
import {factoryWorkflowBundleFile,factoryWorkflows,postgresService,privateTemporalService,sharedTemporalService} from './service.mjs';
import {ownWorker,stop} from './recovery-worker.mjs';

const startTemporal=sharedTemporalService();

// Publication runs in a separate Herdr-launched process; a loaded host can delay it well beyond normal latency.
// The deadline bounds only a genuine failure, so it is generous rather than tuned to an idle machine.
async function until(check){
  const deadline=Date.now()+90_000;
  while(Date.now()<deadline){if(await check())return;await setTimeout(100);}
  assert.fail('Expected publication effect was not observed');
}

export function publicationHeartbeatCase(){
test('delivery heartbeat reports the owned publication throughout native observation',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-publication-beat-')),repo=join(root,'repo'),git=new GitDelivery();
  const previousState=process.env.HERDR_TEMPORAL_FACTORY_STATE;
  process.env.HERDR_TEMPORAL_FACTORY_STATE=root;
  t.after(()=>{
    if(previousState===undefined)delete process.env.HERDR_TEMPORAL_FACTORY_STATE;
    else process.env.HERDR_TEMPORAL_FACTORY_STATE=previousState;
  });
  mkdirSync(repo);await git.command(repo,'init','-b','main');
  await git.command(repo,'-c','user.name=Proof','-c','user.email=proof@example.invalid','commit','--allow-empty','-m','baseline');
  const project={repo,target:'main',checks:[{name:'docs',kind:'test',executable:process.execPath,args:['--version']}]};
  const base=await git.target(project),owner={id:'author',directory:join(root,'author'),cwd:repo};
  const verifier={...owner,id:'review',directory:join(root,'review')},policy=await preparePolicy(owner,base,base,project);
  const [check]=policy.checks,integration={...check,id:check.id+'-integration',directory:check.directory+'-integration'};
  for(const spec of [check,integration,verifier]){
    mkdirSync(spec.directory,{recursive:true});
    writeFileSync(join(spec.directory,'invocation.json'),JSON.stringify(spec));
  }
  writeFileSync(join(verifier.directory,'stdout.log'),JSON.stringify({candidate:base,pass:true,findings:[],evidence:['Read baseline']}));
  const verification=await readVerification(verifier,base,base),passing={state:'completed',exitCode:0};
  const receipt=spec=>({...passing,invocation:spec.id,directory:spec.directory,base,candidate:base});
  const beats=[],phases={},publication=temporalPublicationProcess(owner);
  t.mock.timers.enable({apis:['setInterval']});
  const tick=()=>{const start=beats.length;t.mock.timers.tick(1000);return beats.slice(start);};
  t.mock.method(Context,'current',()=>({info:{attempt:1},heartbeat:value=>beats.push(value),cancellationSignal:new AbortController().signal}));
  t.mock.method(HerdrAdapter.prototype,'find',async spec=>spec);
  t.mock.method(HerdrAdapter.prototype,'launch',async spec=>{
    mkdirSync(spec.directory);writeFileSync(join(spec.directory,'stdout.log'),JSON.stringify({candidate:base,base,publication:spec.id}));
    return spec;
  });
  t.mock.method(HerdrAdapter.prototype,'observe',async spec=>{
    if(spec.id===publication.id)phases.native=[...tick(),...tick()];
    else phases.preflight=tick();
    return passing;
  });
  const target=GitDelivery.prototype.target;
  t.mock.method(GitDelivery.prototype,'target',function(...args){
    if(phases.native)phases.readback=tick();
    return target.apply(this,args);
  });
  const result=await deliverCandidate(owner,{project,base},{checks:[receipt(check)],integrationChecks:[receipt(integration)],verification},policy,verifier);
  assert.equal(result.status,'delivered',result.finding);
  assert.deepEqual(phases.preflight,[{delivery:owner.id}]);
  const expected={invocation:publication.id,directory:publication.directory,workerPid:process.pid};
  assert.deepEqual(phases.native,[expected,expected]);
  assert.deepEqual(phases.readback,[{delivery:owner.id}]);
  assert.deepEqual(tick(),[]);
});

}

export function lostPublicationCase(){
for(const lost of [1,3])test(`a publication whose worker is lost ${lost===1?'once':'three times'} before it claimed its start ${lost===1?'is published by a new one':'asks, and the next try goes on with a new one'} (#1171)`,async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-publication-lost-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);await git.command(repo,'init','-b','main');
  await git.command(repo,'-c','user.name=Proof','-c','user.email=proof@example.invalid','commit','--allow-empty','-m','baseline');
  const project={repo,target:'main',checks:[{name:'docs',kind:'test',executable:process.execPath,args:['--version']}]},base=await git.target(project),owner={id:'author',directory:join(root,'author'),cwd:repo};
  const verifier={...owner,id:'review',directory:join(root,'review')},policy=await preparePolicy(owner,base,base,project);
  const [check]=policy.checks,integration={...check,id:check.id+'-integration',directory:check.directory+'-integration'};
  for(const spec of [check,integration,verifier]){
    mkdirSync(spec.directory,{recursive:true});writeFileSync(join(spec.directory,'invocation.json'),JSON.stringify(spec));
  }
  writeFileSync(join(verifier.directory,'stdout.log'),JSON.stringify({candidate:base,pass:true,findings:[],evidence:['Read baseline']}));
  const verification=await readVerification(verifier,base,base),passing={state:'completed',exitCode:0};
  const receipt=spec=>({...passing,invocation:spec.id,directory:spec.directory,base,candidate:base});
  const outcome={checks:[receipt(check)],integrationChecks:[receipt(integration)],verification};
  const launched=[];
  t.mock.method(Context,'current',()=>({info:{attempt:1},heartbeat:()=>{},cancellationSignal:new AbortController().signal}));
  t.mock.method(HerdrAdapter.prototype,'find',async spec=>spec);
  t.mock.method(HerdrAdapter.prototype,'launch',async spec=>{
    launched.push(spec.id);
    mkdirSync(spec.directory,{recursive:true});writeFileSync(join(spec.directory,'invocation.json'),JSON.stringify(spec));
    if(launched.length<=lost)claimInvocationStartup(spec,'cancel');
    else writeFileSync(join(spec.directory,'stdout.log'),JSON.stringify({candidate:base,base,publication:spec.id}));
    return spec;
  });
  t.mock.method(HerdrAdapter.prototype,'observe',async spec=>spec.id.includes('-publication')&&!existsSync(join(spec.directory,'stdout.log'))
    ?{state:'interrupted',failure:'The worker was lost'}:passing);
  const deliver=()=>deliverCandidate(owner,{project,base},outcome,policy,verifier);
  const delivered=await deliver();
  if(lost===1){
    assert.equal(delivered.status,'delivered',delivered.finding);
    assert.deepEqual(launched,['author-publication','author-publication-1']);
    // The one after a dirty target is counted from those that ran.
    const next=await deliverCandidate(owner,{project,base,publicationRetry:1},outcome,policy,verifier);
    assert.equal(next.status,'delivered',next.finding);
    assert.equal(launched.at(-1),'author-publication-2');
    return;
  }
  assert.deepEqual([delivered.status,delivered.retainedPublication,launched.length],['unavailable',true,3],delivered.finding);
  for(const stop of ['a stop','a repeated stop'])
    assert.equal((await stopPublication(owner,{project,base},base))?.invocation.id,'author-publication-2',stop+' settles the reserved one');
  assert.equal((await deliver()).status,'delivered');
  assert.equal(launched.at(-1),'author-publication-3');
});
}

export function publicationRecoveryCase(mode){
test(`an unfinished Git publication handles ${mode} without replaying an effect`,{
  skip:herdrCoreSkip||mode==='postgres-replacement'&&dockerCiSkip
    ||mode==='postgres-replacement'&&process.env.HERDR_TEMPORAL_NATIVE_POSTGRES!=='1'&&'opt-in: replaces a private PostgreSQL service; set HERDR_TEMPORAL_NATIVE_POSTGRES=1',
},async t=>{
  const resume=mode.startsWith('pause-resume'),retryAmendment=mode.startsWith('amend-retry');
  const lostPublicationAck=mode.startsWith('amend-ack');
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-publication-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Proof');
  await git.command(repo,'config','user.email','proof@example.invalid');writeFileSync(join(repo,'README.md'),'Baseline');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
  const project={id:'publication',repo,target:'main',checks:[{name:'documentation',kind:'test',executable:process.execPath,
    args:['-e',`if(require('node:fs').existsSync(${JSON.stringify(join(root,'fail-check'))}))process.exit(1);
      require('node:assert/strict').match(require('node:fs').readFileSync('README.md','utf8'),${mode.startsWith('amend-')?'/^(Updated|Revised)$/':"/^Updated$/"})`]}]};
  const base=await git.target(project),workspace=await git.create(project,randomUUID(),join(root,'owner'));
  const hooks=join(root,'hooks'),ready=join(root,'git-running'),release=join(root,'release'),hookPid=join(root,'hook-pid');mkdirSync(hooks);
  const hook=join(root,'hook.cjs');writeFileSync(hook,`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(ready)},'effect');
    fs.writeFileSync(${JSON.stringify(hookPid)},String(process.pid));
    const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))clearInterval(timer);},100);`);
  const quote=value=>"'"+value.replaceAll('\\','/').replaceAll("'","'\\''")+"'";
  writeFileSync(join(hooks,'post-merge'),`#!/bin/sh\n${quote(process.execPath)} ${quote(hook)}\n`,{mode:0o755});
  await git.command(repo,'config','core.hooksPath',hooks);
  const id=randomUUID(),workflowsPath=fileURLToPath(new URL('../../src/temporal/workflows.ts',import.meta.url));
  const postgres=mode==='postgres-replacement'?postgresService(root,`herdr-temporal-publication-${id}`):undefined;
  const serviceReplacement=mode==='service-replacement'||Boolean(postgres);
  const bundle=await factoryWorkflowBundleFile();
  const adapter=new HerdrAdapter();
  const owner={id,directory:join(root,'author'),cwd:workspace.path,executable:process.execPath,timeoutMs:15000,
    args:['-e',`const fs=require('node:fs'),cp=require('node:child_process'),input=fs.readFileSync(0,'utf8');
      const revised=input.includes('Use revised wording');
      fs.writeFileSync('README.md',revised?'Revised':'Updated');
      cp.execFileSync('git',['add','.']);cp.execFileSync('git',['commit','-m','candidate']);`]};
  const verifier={...owner,id:randomUUID(),directory:join(root,'verifier'),args:['-e',
    "const cp=require('node:child_process'),fs=require('node:fs'),input=fs.readFileSync(0,'utf8');require('node:assert/strict').equal(fs.readFileSync('README.md','utf8'),input.includes('Use revised wording')?'Revised':'Updated');console.log(JSON.stringify({candidate:cp.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),pass:true,findings:[],evidence:['Checked requested documentation wording']}));"]};
  const worker=(name,workflowOnly=false)=>{
    const log=openSync(join(root,name+'.log'),'a');
    const configured=workflowOnly?'workflow-only':retryAmendment?'retry-amend-reconciliation':lostPublicationAck?'delay-publication-ack':
      ({'slow-cleanup':'slow-cleanup','amend-second-pause':'pause-after-reconciliation'}[mode]);
    try{
      return ownWorker(t,spawn(process.execPath,[fileURLToPath(new URL('./worker.mjs',import.meta.url)),server.address,id,
        workflowsPath,configured??'',bundle,'fixture-commands',server.namespace],{windowsHide:true,stdio:['ignore',log,log,'ipc']}));
    }finally{closeSync(log);}
  };
  const publicationLocation=temporalPublicationProcess(owner);
  let first,second,third,workflow,server;
  // Cancellation cleanup restarts workers; a busy hosted Windows runner needs more than a minute (#818).
  const resultWithin=()=>server.connection.withDeadline(Date.now()+(process.env.GITHUB_ACTIONS==='true'&&process.platform==='win32'?150_000:60_000),()=>workflow.result());
  try{
    server=await (postgres?.start()??(serviceReplacement?privateTemporalService(root):startTemporal()));
    first=worker('first');
    const client=new Client({connection:server.connection, namespace: server.namespace}).workflow;
    const args=[owner,[],{invocation:verifier,base,project,deliver:true}];
    workflow=await client.start('invocationProof',{workflowId:id,taskQueue:id,args});
    await until(()=>existsSync(ready)&&existsSync(hookPid));const candidate=await git.candidate(workspace.path);
    assert.equal(await git.target(project),candidate,'Git must have applied its effect while its hook is still running');
    const publication=JSON.parse(readFileSync(join(publicationLocation.directory,'invocation.json'),'utf8'));
    assert.equal(publication.id,publicationLocation.id);
    assert.equal(publication.directory,publicationLocation.directory);
    const nativeIdentity=readFileSync(join(publication.directory,'child.json'),'utf8');
    const handle=await adapter.find(publication),pid=Number(readFileSync(hookPid,'utf8')),identity=processIdentity(pid);
    assert.ok(identity);assert.equal((await adapter.observe(handle)).state,'running');
    if(mode.startsWith('amend-')){
      if(['amend-moved-target','amend-missing-manifest','amend-other-owner'].includes(mode)){
        await workflow.signal('pause');await until(async()=>(await workflow.query('controlState')).phase==='Paused');
        const database=new DatabaseSync(join(repo,'.git','herdr-factory-owner.sqlite'));
        try{
          if(mode==='amend-moved-target'){
            writeFileSync(join(repo,'unrelated.txt'),'Preserve concurrent target work');await git.command(repo,'add','unrelated.txt');await git.command(repo,'commit','-m','concurrent change');
          }
          if(mode==='amend-missing-manifest')renameSync(join(publication.directory,'invocation.json'),join(publication.directory,'retained-invocation.json'));
          if(mode==='amend-other-owner'){
            const retained=JSON.parse(database.prepare('SELECT document FROM ownership WHERE id=1').get().document);
            retained.effect.invocation='unrelated';database.prepare('UPDATE ownership SET document=? WHERE id=1').run(JSON.stringify(retained));
          }
          const retained=database.prepare('SELECT document FROM ownership WHERE id=1').get().document,target=await git.target(project);
          await workflow.signal('amend','Use revised wording in README.md.');await workflow.signal('resume');
          const result=await resultWithin();assert.equal(result.delivery.status,'unavailable');
          assert.equal(database.prepare('SELECT document FROM ownership WHERE id=1').get().document,retained);
          assert.equal(await git.target(project),target);assert.equal(await git.candidate(workspace.path),candidate);
          assert.equal(readFileSync(join(workspace.path,'README.md'),'utf8'),'Updated');assert.equal(readFileSync(ready,'utf8'),'effect');
        }finally{database.close();}
        return;
      }
      if(lostPublicationAck){
        writeFileSync(release,'finish first publication');await until(()=>existsSync(join(owner.directory,'publication-returned')));
        const database=new DatabaseSync(join(repo,'.git','herdr-factory-owner.sqlite'));
        try{
          const retained=database.prepare('SELECT document FROM ownership WHERE id=1').get()?.document;
          assert.equal(JSON.parse(retained??'null')?.effect,undefined);
        }finally{database.close();}
      }
      await workflow.signal('amend','Use revised wording in README.md.');
      if(mode==='amend-second-pause'){
        await until(()=>existsSync(join(owner.directory,'resume-blocked')));
        const resume=(await workflow.fetchHistory()).events.find(event=>event.activityTaskScheduledEventAttributes?.activityType?.name==='prepareResume');
        assert.ok(Number(resume?.activityTaskScheduledEventAttributes.heartbeatTimeout?.seconds)>0,'Resume reconciliation must have a heartbeat deadline');
        await workflow.signal('pause');await until(async()=>(await workflow.query('controlState')).phase==='Paused');
        assert.equal((await workflow.query('controlState')).pendingAmendments,1);await workflow.signal('resume');
      }else await until(async()=>{
        if((await workflow.describe()).status.name!=='RUNNING')await resultWithin();
        return (await workflow.query('controlState')).revision===1;
      });
      assert.notEqual(processIdentity(pid),identity,'The old publication must be fenced before correction');
      writeFileSync(release,'release subsequent hooks');const result=await resultWithin();
      assert.equal(result.delivery?.status,'delivered',result.delivery?.finding);
      const amended=await git.candidate(workspace.path);assert.notEqual(amended,candidate);
      assert.equal(await git.target(project),amended);assert.equal(readFileSync(join(repo,'README.md'),'utf8'),'Revised');
      assert.equal(result.verification.base,candidate);assert.equal(result.delivery.base,candidate);
      assert.ok(result.checks.every(check=>check.base===candidate&&check.candidate===amended));
      assert.notEqual(result.verification.directory,verifier.directory);
      assert.equal(readFileSync(ready,'utf8'),'effecteffect');
      if(retryAmendment){
        const history=await workflow.fetchHistory();
        const published=history.events.find(event=>event.activityTaskScheduledEventAttributes?.activityType?.name==='deliverCandidate');
        assert.ok(history.events.some(event=>String(event.activityTaskTimedOutEventAttributes?.scheduledEventId)===String(published.eventId)),
          'The interrupted publication must lose its cancellation acknowledgement to a heartbeat timeout');
        const scheduled=history.events.find(event=>event.activityTaskScheduledEventAttributes?.activityType?.name==='reconcileAmendedPublication');
        assert.ok(history.events.some(event=>String(event.activityTaskStartedEventAttributes?.scheduledEventId)===String(scheduled.eventId)&&event.activityTaskStartedEventAttributes.attempt>=2));
      }
      assert.equal((await git.command(repo,'reflog','show','--format=%H','refs/heads/main')).split('\n').filter(value=>value===candidate).length,1);
      return;
    }
    if(mode.startsWith('pause-')){
      const runId=(await workflow.describe()).runId;
      await workflow.signal('pause');await until(async()=>(await workflow.query('controlState')).phase==='Paused');
      assert.notEqual(processIdentity(pid),identity,'Pause must stop the Git hook before it is acknowledged');
      assert.notEqual((await adapter.observe(handle)).state,'running');
      const database=join(repo,'.git','herdr-factory-owner.sqlite');
      const reservation=()=>{const db=new DatabaseSync(database);try{return db.prepare('SELECT document FROM ownership WHERE id=1').get()?.document;}finally{db.close();}};
      if(mode==='pause-moved-target'){
        writeFileSync(join(repo,'unrelated.txt'),'Preserve concurrent target work');
        await git.command(repo,'add','unrelated.txt');await git.command(repo,'commit','-m','concurrent target work');
      }
      if(mode==='pause-missing-manifest')renameSync(join(publication.directory,'invocation.json'),join(publication.directory,'retained-invocation.json'));
      if(mode==='pause-check-failure')writeFileSync(join(root,'fail-check'),'required check must fail');
      if(mode==='pause-other-owner'){
        const retained=JSON.parse(reservation());retained.effect.invocation='unrelated-assignment';
        const db=new DatabaseSync(database);try{db.prepare('UPDATE ownership SET document=? WHERE id=1').run(JSON.stringify(retained));}finally{db.close();}
      }
      const expectedTarget=await git.target(project),retainedReservation=reservation();
      await stop(first);second=worker('paused-replacement');
      assert.equal((await workflow.query('controlState')).phase,'Paused');
      writeFileSync(release,'release future hooks');await workflow.signal('resume');
      const result=await resultWithin();
      if(mode==='pause-check-failure'){
        assert.equal(result.verification.status,'rejected');assert.equal(result.delivery,undefined);
        assert.equal(reservation(),retainedReservation);assert.equal(await git.target(project),expectedTarget);
        assert.equal(readFileSync(ready,'utf8'),'effect');return;
      }
      assert.equal(result.delivery.status,resume?'delivered':'unavailable',result.delivery.finding);
      assert.equal((await workflow.describe()).runId,runId);
      assert.equal(await git.target(project),expectedTarget);
      assert.equal(readFileSync(ready,'utf8'),'effect','Resume must reconcile the existing target update');
      assert.notEqual(result.verification.directory,verifier.directory,'Resume needs fresh review evidence');
      assert.equal((await git.command(repo,'reflog','show','--format=%H','refs/heads/main')).split('\n').filter(value=>value===candidate).length,1);
      if(resume){
        assert.equal(JSON.parse(reservation()??'null')?.effect,undefined);
        const evidence=JSON.parse(readFileSync(result.delivery.reconciliation,'utf8'));
        assert.equal(evidence.publication.id,publication.id);assert.equal(evidence.candidate,candidate);
        assert.notEqual(evidence.observation.state,'running');assert.equal(evidence.verification.directory,result.verification.directory);
      }else{
        assert.equal(reservation(),retainedReservation,'Uncertain or unrelated ownership must remain intact');
        assert.equal(result.delivery.reconciliation,undefined);
      }
      return;
    }
    if(mode==='cancellation'||mode==='crash-cancel'||mode==='slow-cleanup'){
      if(mode==='crash-cancel')await stop(first);
      await workflow.cancel();
      if(mode==='crash-cancel'){
        second=worker('workflow-only',true);
        await until(async()=>(await workflow.describe()).raw.pendingActivities?.some(activity=>activity.activityType?.name.startsWith('stop')));
        assert.equal((await adapter.observe(handle)).state,'running');
        assert.equal((await workflow.describe()).status.name,'RUNNING','Cancellation must await durable native cleanup');
        third=worker('cleanup');
      }
      await assert.rejects(resultWithin(),/cancel/i);
      assert.notEqual((await adapter.observe(handle)).state,'running');
      assert.notEqual(processIdentity(pid),identity,'Cancellation must stop the native Git hook, not merely its Activity');
      if(mode==='slow-cleanup'){
        const history=await workflow.fetchHistory();
        const scheduled=history.events.find(event=>event.activityTaskScheduledEventAttributes?.activityType?.name==='stopPublication');
        const started=history.events.find(event=>String(event.activityTaskStartedEventAttributes?.scheduledEventId)===String(scheduled.eventId));
        assert.equal(started.activityTaskStartedEventAttributes.attempt,1,'Valid slow cleanup must heartbeat instead of timing out and retrying');
      }
      return;
    }
    const runId=(await workflow.describe()).runId;
    const publicationActivity=state=>state.raw.pendingActivities?.find(activity=>activity.activityType?.name==='deliverCandidate'&&
      activity.heartbeatDetails?.payloads?.some(payload=>{
        const value=defaultPayloadConverter.fromPayload(payload);
        return value?.invocation===publication.id&&value?.directory===publication.directory;
      }));
    const milliseconds=stamp=>Number(stamp.seconds)*1000+(stamp.nanos??0)/1e6;
    let initialActivity;
    if(serviceReplacement){
      await until(async()=>{
        initialActivity=publicationActivity(await workflow.describe());
        return initialActivity?.activityId&&initialActivity.lastStartedTime&&initialActivity.lastHeartbeatTime;
      });
    }
    if(mode==='graceful'){
      const done=new Promise(resolve=>first.once('exit',resolve));first.send('shutdown');await done;
      assert.equal((await adapter.observe(handle)).state,'running','Worker shutdown must preserve the authorized Git writer');
    }else await stop(first);
    if(serviceReplacement){
      const predecessor=server;
      const container=postgres?.temporalContainer();
      postgres?.stopPostgres();
      server=undefined;
      await predecessor.close();
      if(!postgres)assert.ok(predecessor.child.exitCode!==null||predecessor.child.signalCode!==null);
      else await postgres.removeContainers();
      assert.equal(processIdentity(pid),identity,'Stopping Temporal must preserve the in-flight publication hook');
      assert.equal(await git.target(project),candidate);
      server=await (postgres?.start()??privateTemporalService(root,{port:predecessor.port}));
      if(postgres)assert.notEqual(postgres.temporalContainer(),container);
      else assert.equal(server.address,predecessor.address);
      workflow=new Client({connection:server.connection, namespace: server.namespace}).workflow.getHandle(id,runId,{followRuns:false});
      const unfinished=await workflow.describe();
      assert.equal(unfinished.runId,runId);
      assert.equal(unfinished.status.name,'RUNNING');
      assert.ok(unfinished.raw.pendingActivities?.some(activity=>activity.activityType?.name==='deliverCandidate'));
      const history=await workflow.fetchHistory();
      await Worker.runReplayHistory(await factoryWorkflows(),history,id);
      assert.equal(processIdentity(pid),identity);
      assert.equal(readFileSync(join(publication.directory,'child.json'),'utf8'),nativeIdentity);
      assert.equal(readFileSync(ready,'utf8'),'effect');
    }
    second=worker('replacement');
    const replacementIsActive=activity=>activity?.attempt>(initialActivity?.attempt??1)&&
      (!initialActivity||activity.activityId===initialActivity.activityId)&&activity.lastStartedTime&&activity.lastHeartbeatTime&&
      milliseconds(activity.lastHeartbeatTime)>milliseconds(activity.lastStartedTime);
    await until(async()=>replacementIsActive(publicationActivity(await workflow.describe())));
    assert.equal((await adapter.observe(handle)).state,'running');
    assert.equal(readFileSync(join(publication.directory,'child.json'),'utf8'),nativeIdentity);
    if(serviceReplacement){
      const state=await workflow.describe();
      assert.equal(state.runId,runId);
      assert.equal(state.status.name,'RUNNING');
      assert.ok(replacementIsActive(publicationActivity(state)));
      assert.equal(processIdentity(pid),identity);
      assert.equal(existsSync(join(publication.directory,'result.json')),false);
      const database=new DatabaseSync(join(repo,'.git','herdr-factory-owner.sqlite'),{readOnly:true});
      try{
        const reservation=JSON.parse(database.prepare('SELECT document FROM ownership WHERE id=1').get().document);
        assert.deepEqual(reservation.effect.publication,publication);
      }finally{database.close();}
    }
    writeFileSync(release,'finish hook');
    const result=await resultWithin();
    assert.equal(result.delivery.status,'delivered',result.delivery.finding);
    assert.equal((await workflow.describe()).runId,runId);
    assert.equal(await git.target(project),candidate);
    assert.equal(readFileSync(ready,'utf8'),'effect','Recovery must not repeat Git publication');
    assert.equal((await git.command(repo,'reflog','show','--format=%H','refs/heads/main')).split('\n').filter(value=>value===candidate).length,1);
    if(serviceReplacement){
      await until(()=>processIdentity(pid)!==identity);
      assert.equal(adapter.inspectInvocationProcesses(publication),'NO_LIVE_PROCESSES');
      const history=await workflow.fetchHistory();
      const schedules=history.events.filter(event=>event.activityTaskScheduledEventAttributes?.activityType?.name==='deliverCandidate');
      assert.equal(schedules.length,1);
      assert.equal(schedules[0].activityTaskScheduledEventAttributes.activityId,initialActivity.activityId);
      assert.equal(history.events.filter(event=>String(event.activityTaskCompletedEventAttributes?.scheduledEventId)===String(schedules[0].eventId)).length,1);
      await Worker.runReplayHistory(await factoryWorkflows(),history,id);
      t.diagnostic(JSON.stringify({runId,base,candidate,publication:publication.id,storage:postgres?'postgresql':'sqlite',replayed:['unfinished','completed'],targetUpdates:1}));
    }
  }finally{
    try{
      writeFileSync(release,'finish hook');
      if(workflow&&server)await server.connection.withDeadline(Date.now()+5_000,()=>workflow.cancel()).catch(()=>{});
    }finally{
      try{
        await Promise.all([stop(first),stop(second),stop(third)]);
        if(serviceReplacement&&existsSync(join(publicationLocation.directory,'containment-required.json'))&&
           adapter.inspectInvocationProcesses(publicationLocation)!=='NO_LIVE_PROCESSES'){
          const retained=await adapter.find(publicationLocation)??{...publicationLocation,address:`retained:${publicationLocation.id}`};
          await adapter.stop(retained);
          assert.equal(adapter.inspectInvocationProcesses(publicationLocation),'NO_LIVE_PROCESSES');
        }
      }finally{
        try{if(serviceReplacement)await server?.close();}
        // biome-ignore lint/nursery/noFloatingPromises: postgresService().close() is synchronous.
        finally{postgres?.close();}
      }
    }
  }
});
}
