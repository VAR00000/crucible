import '../require-harness.ts';
import {testModel} from '../../src/install/test-model.ts';
import {caseOutcome} from '../case-fixture.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { Client, Connection } from '@temporalio/client';
import { connectTemporalWorker } from '../../src/temporal/worker-connection.mjs';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { GitDelivery } from '../../src/project/git.ts';
import { observeCodexFactory } from '../../src/frontend/codex-reports.ts';
import { openNativeFactory } from '../../src/frontend/native-tools.ts';
import { processIdentity } from '../../src/platform/process-identity.ts';
import { FactoryStore } from '../../src/store.ts';
import * as activities from '../../src/temporal/activities.mjs';
import { reconcileRoutedGoal } from '../../src/temporal/assignment-client.ts';
import { delegateTemporalIntake } from '../../src/temporal/delegate-intake.mjs';
import {acquireFixtureDispatchSlot,connectFixture,executeFixtureCommand,service,factoryWorkflows} from './service.mjs';
import { until } from './recovery-worker.mjs';

test('an idle native foreground sees the prior goal advance through verification, recovery and its dependent', { skip: herdrCoreSkip, timeout: 155_000 }, async t => {
  const started = performance.now(), milestones = {};
  const mark = name => { milestones[name] = Math.round(performance.now() - started); };
  const root = mkdtempSync(join(tmpdir(), 'hf-handoff-')), repo = join(root, 'repo');
  mkdirSync(repo);
  const git = new GitDelivery();
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'fixture');
  await git.command(repo, 'config', 'user.name', 'Fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  const project = { id: 'fixture', repo, target: 'main', concurrency: 2,
    checks: [{ name: 'Git sanity', kind: 'test', executable: process.execPath, args: ['-e',
      "require('node:child_process').execFileSync('git',['diff','--check'],{stdio:'inherit'})"], runOnIntegration: true }] };
  const base = await git.target(project);
  const database = join(root, 'factory.sqlite'), store = new FactoryStore(database);
  const address = process.env.HERDR_HANDOFF_TEMPORAL_ADDRESS;
  const external = address ? await connectFixture(address) : undefined;
  const server = external ? { address, namespace: 'default', connection: external, close: () => external.close() }
    : await service(root, { readinessTimeoutMs: 90_000 });
  const savedAddress = process.env.HERDR_TEMPORAL_ADDRESS, savedState = process.env.HERDR_TEMPORAL_FACTORY_STATE;
  const savedNamespace = process.env.HERDR_TEMPORAL_NAMESPACE;
  process.env.HERDR_TEMPORAL_ADDRESS = server.address;
  process.env.HERDR_TEMPORAL_NAMESPACE = server.namespace;
  // As run-worker.mjs does: clean check checkouts live under the Factory state, not beside deep artifact directories.
  process.env.HERDR_TEMPORAL_FACTORY_STATE = root;
  const connection = await connectTemporalWorker(server.address);
  const queue = randomUUID(), captured = Promise.withResolvers(), release = Promise.withResolvers();
  const verifying = Promise.withResolvers();
  const dependentStarted = Promise.withResolvers(), dependentInvocations = [], heldInvocations = [];
  const verifierGate = join(root, 'release-verifier'), dependentGate = join(root, 'release-dependent'), reports = [];
  const heldGate=join(root,'release-held-author'), heldStarted=join(root,'held-author-started');
  let handle, second, factory, reopened, worker, workerRun;
  const stopWorker=async()=>{
    if(worker?.getState()==='RUNNING')worker.shutdown();
    const failure=await workerRun;
    if(failure)throw failure;
  };
  try {
    store.registerProject(project);
    assert.deepEqual(store.fenceDrainedRepository(repo, 'handoff-fixture'), []);
    assert.deepEqual(store.selectTemporalRoute(repo, 'handoff-fixture'), []);
    const session = randomUUID(), owner = { pid: process.pid, identity: processIdentity(process.pid), token: randomUUID() };
    const backend = {cli:'codex',model:testModel.modelId,reasoning:'low'};
    const initial = store.createNativeIntake(project.id, { session, owner, backend, input: { id: 'human', prompt: 'Start a separate goal', kind: 'message', intentRevisions: {}, completed: true } });
    const intake = store.updateIntake(initial.id, initial.revision, { pending: false, ready: true, temporalBackend: null,
      brief: { outcome: 'Retain the checked source and its follow-up', acceptance: ['Verify the retained candidate', 'Deliver the dependent change'], dependencies: [] },
      plan: [
        { key: 'guide', outcome: caseOutcome('Write the guide','The guide is verified and delivered'), acceptance: ['The guide is verified and delivered'], dependencies: [], covers: [0] },
        { key: 'follow-up', outcome: caseOutcome('Extend the verified guide','The follow-up is verified and delivered'), acceptance: ['The follow-up is verified and delivered'], dependencies: ['guide'], covers: [1] },
      ] });
    const file=join(root,'binding.json');
    const bind=intake=>writeFileSync(file,JSON.stringify({state:root,project:project.id,intake:intake.id,session:intake.native.session,backend,...owner}));
    bind(intake);
    factory=openNativeFactory(file);
    const workerOptions = { connection, namespace: server.namespace, taskQueue: queue, shutdownForceTime: 10_000, ...await factoryWorkflows(),
      activities: { ...activities, acquireDispatchSlot: acquireFixtureDispatchSlot,
        async prepareGoalOutcome(...args) {
          const [{ backend, backendCommand, nativeCopilot, nativeResume, ...author }, children, review] = await activities.prepareGoalOutcome(...args);
          const script = "const fs=require('node:fs'), cp=require('node:child_process');const git=(...args)=>cp.execFileSync('git',args,{encoding:'utf8'}).trim();";
          if(author.agent.task.startsWith('Keep the separate scheduler goal open\n')){
            return [{...author,executable:process.execPath,args:['-e',script+`
              fs.writeFileSync(${JSON.stringify(heldStarted)},'started');
              const gate=${JSON.stringify(heldGate)}, timer=setInterval(()=>{
                if(!fs.existsSync(gate))return;
                clearInterval(timer);
                git('commit','--allow-empty','-m','Held author checkpoint');
                console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));
              },50);`]},children,review];
          }
          const followUp = args[1].key === 'follow-up';
          const document = followUp ? 'follow-up.md' : 'handoff.md';
          const { backend: _, backendCommand: __, nativeCopilot: ___, nativeResume: ____, ...verifier } = review.invocation;
          return [{ ...author, executable: process.execPath, args: ['-e', script+`
            const document=${JSON.stringify(document)}, gate=${JSON.stringify(followUp ? dependentGate : null)};
            const timer=setInterval(()=>{if(gate&&!fs.existsSync(gate))return;clearInterval(timer);
              fs.writeFileSync(document,'Verified handoff');git('add',document);git('commit','-m',document);
              console.log(JSON.stringify({candidate:git('rev-parse','HEAD')}));},50);`] }, children, { ...review,
            invocation: { ...verifier, executable: process.execPath, args: ['-e', script+`
              const gate=${JSON.stringify(verifierGate)};const timer=setInterval(()=>{if(!fs.existsSync(gate))return;clearInterval(timer);
              require('node:assert/strict').equal(fs.readFileSync(${JSON.stringify(document)},'utf8'),'Verified handoff');
              console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),pass:true,findings:[],evidence:['Read the document in the candidate worktree']}));},50);`] } }];
        },
        async prepareAggregateGoalReview(...args) {
          const prepared = await activities.prepareAggregateGoalReview(...args);
          const { backend, backendCommand, nativeCopilot, nativeResume, ...invocation } = prepared.invocation;
          return { ...prepared, invocation: { ...invocation, executable: process.execPath, args: ['-e', `
            const fs=require('node:fs'), assert=require('node:assert/strict');
            for(const path of ['handoff.md','follow-up.md'])assert.equal(fs.readFileSync(path,'utf8'),'Verified handoff');
            console.log(JSON.stringify({candidate:${JSON.stringify(prepared.candidate)},pass:true,findings:[],
              evidence:['Read both files'],goalEvidence:['Both approved documents are present in the assembled candidate'],conformance:[]}));`] } };
        },
        async executeInvocation(invocation){
          if(invocation.agent?.task?.startsWith('Keep the separate scheduler goal open\n')){
            heldInvocations.push(invocation.id);
          }
          if(invocation.agent?.role==='verifier')verifying.resolve();
          if(invocation.agent?.task?.startsWith('Extend the verified guide\n')&&invocation.agent.role==='developer'){
            dependentInvocations.push(invocation.id);
            if(dependentInvocations.length===1)mark('dependentActivity');
            dependentStarted.resolve(invocation.id);
          }
          return invocation.checkName === undefined ? activities.executeInvocation(invocation) : executeFixtureCommand(invocation);
        },
        async preparePolicy(invocation, candidate, base, project, _slot, admission) {
          captured.resolve(candidate);
          await release.promise;
          // This isolated repository runs only Git sanity. Machine-slot scheduling is tested separately.
          return activities.preparePolicy(invocation, candidate, base, project, undefined, admission);
        },
      } };
    const startWorker=async()=>{
      worker=await createFactoryWorker(workerOptions);
      workerRun=worker.run().catch(error=>error);
    };
    await startWorker();
    const pauseAtBoundary=async handle=>{
      const pause=await handle.executeUpdate('setAssignmentPaused',{args:[{paused:true,expectedRevision:0}]});
      assert.equal(pause.pausedByUser,true);
      return async()=>{
        const deadline=Date.now()+30_000;
        let control=await handle.query('controlState');
        while(control.phase==='Pausing'&&Date.now()<deadline){
          await delay(100, undefined, { signal: t.signal });
          control=await handle.query('controlState');
        }
        const {phase,pausedByUser,controlRevision}=control;
        assert.deepEqual({phase,pausedByUser,controlRevision},{phase:'Paused',pausedByUser:true,controlRevision:pause.controlRevision});
        return control;
      };
    };
    try {
      await server.connection.withAbortSignal(t.signal, async () => {
        const client = new Client({ connection: server.connection, namespace: server.namespace }).workflow;
        const start=item=>delegateTemporalIntake(store,root,item.id,item.revision,
          async()=>({address:server.address,namespace:server.namespace,taskQueue:queue}));
        const admitted = await start(intake);
        mark('admitted');
        handle = client.getHandle(admitted.workflowId, admitted.runId);
        const candidate = await Promise.race([captured.promise, handle.result().then(result => assert.fail(JSON.stringify(result)))]);
        mark('candidate');
        const previous = store.intake(intake.id);
        const changed = store.newNativeGoal(previous.id, previous.revision, {session:randomUUID()});
        const current = store.updateIntake(changed.id, changed.revision, {pending:false,ready:true,temporalBackend:null,
          native:{...changed.native,input:{...changed.native.input,completed:true}},
          brief:{outcome:caseOutcome('Keep the separate scheduler goal open','Keep its own execution'),acceptance:['Keep its own execution'],dependencies:[]}});
        bind(current);
        const admittedSecond=await start(current);
        second=client.getHandle(admittedSecond.workflowId,admittedSecond.runId);
        await Promise.race([until(() => existsSync(heldStarted)),second.result().then(result=>assert.fail(JSON.stringify(result)))]);
        const waitForHeld=await pauseAtBoundary(second);
        // The accepted goal pause takes effect at the held author's next Activity boundary.
        writeFileSync(heldGate,'release');
        const retainedPause=await waitForHeld();
        const before=store.intake(current.id);
        const relay = async (foreground = factory, observed = () => true) => {
          const controller=new AbortController();let cycles=0;
          const deadline=Date.now()+45000;
          await observeCodexFactory(foreground,{signal:AbortSignal.any([controller.signal,t.signal]),
            refreshInstructions:()=>{if(cycles++&&(observed()||Date.now()>=deadline))controller.abort();},
            reportReady:()=>false,
            report:async()=>assert.fail('Temporal lifecycle status must not start a model turn'),
            logTemporal:message=>reports.push(message),
            reportingFailed:error=>{throw error;}});
        };
        const previousReports=()=>reports.filter(line=>line.includes(previous.id));
        const stages=()=>previousReports().filter(line=>!line.includes('outcome follow-up')).flatMap(line=>line.match(/Submitted|Verifying|Verified|Delivered|COMPLETED/)?.[0]??[]);
        const reported=(stage,identity=candidate)=>previousReports().some(line=>line.includes(stage)&&line.includes(identity));
        await relay(factory,()=>reported('Submitted'));
        mark('submittedDisplayed');
        assert.ok(reported('Submitted'),
          `Expected a submitted candidate from the previous goal, received ${JSON.stringify(reports)}`);
        assert.deepEqual(stages(),['Submitted'],'Only the author submission is available during blocked policy preparation');
        factory.close();
        factory=undefined;
        reopened=openNativeFactory(file);
        await relay(reopened);
        assert.deepEqual(stages(),['Submitted'],'A reopened relay does not repeat displayed transitions');
        const waitForIndependentPause=await pauseAtBoundary(handle);
        release.resolve();
        const independentPause=await waitForIndependentPause();
        const heldBeforeRestart=heldInvocations.slice();
        assert.equal(heldBeforeRestart.length,1);
        await stopWorker();
        await startWorker();
        mark('workerRestarted');
        const afterRestart=new FactoryStore(database);
        try {
          for(const [id,expected] of [[previous.id,admitted],[current.id,admittedSecond]]){
            await reconcileRoutedGoal(client,afterRestart,id,afterRestart.intake(id).temporalAdmission);
            const retained=afterRestart.intake(id).temporalAdmission;
            assert.equal(retained.runId,expected.runId);
            assert.equal(retained.workflowId,expected.workflowId);
          }
        } finally {afterRestart.close();}
        assert.deepEqual(await second.query('controlState'),retainedPause);
        assert.deepEqual(await handle.query('controlState'),independentPause);
        assert.equal(await git.target(project),base);
        assert.deepEqual(dependentInvocations,[]);
        mark('workerReconciled');
        await handle.executeUpdate('setAssignmentPaused',{args:[{paused:false,expectedRevision:independentPause.controlRevision}]});
        mark('resumed');
        await Promise.race([verifying.promise,handle.result().then(result=>assert.fail(JSON.stringify(result)))]);
        await relay(reopened,()=>reported('Verifying'));
        assert.ok(reported('Verifying'),`Expected independent verification dispatch, received ${JSON.stringify(reports)}`);
        assert.equal(await git.target(project),base);
        assert.deepEqual(dependentInvocations,[],'The dependent waits for verified delivery');
        writeFileSync(verifierGate,'release');
        mark('verifierReleased');
        const next=await Promise.race([dependentStarted.promise,handle.result().then(result=>assert.fail(JSON.stringify(result)))]);
        const [delivered]=await handle.query('outcomeReceipts');
        assert.equal(delivered.key,'guide');
        assert.equal(delivered.status,'Delivered');
        assert.equal(await git.target(project),candidate);
        const connect=Connection.lazy;
        let failedQueries=0;
        const partial=t.mock.method(Connection,'lazy',options=>{
          const connection=connect.call(Connection,options);
          const query=connection.workflowService.queryWorkflow;
          connection.workflowService.queryWorkflow=request=>{
            if(request.execution.workflowId===delivered.workflowId&&request.query.queryType==='workflowReports'){
              failedQueries++;
              return Promise.reject(new Error('Fixture child progress unavailable'));
            }
            return query.call(connection.workflowService,request);
          };
          return connection;
        });
        try{
          const beforePartial=previousReports().length;
          await relay(reopened,()=>failedQueries>0);
          assert.equal(failedQueries,1,'Only the completed goal child progress query is unavailable');
          const recovered=previousReports().slice(beforePartial);
          assert.match(recovered[0],/status unavailable/);
          assert.ok(recovered.includes(`Temporal goal ${previous.id}: outcome guide Delivered.`),
            'The parent receipt remains visible during the child query outage');
          assert.equal(recovered.filter(line=>line.endsWith('outcome follow-up Working.')).length,1);
          mark('deliveryDisplayed');
          reopened.close();
          reopened=openNativeFactory(file);
          await relay(reopened,()=>failedQueries>1);
          assert.equal(failedQueries,2);
          assert.deepEqual(previousReports().slice(beforePartial),recovered,'Reopen retries progress without repeating displayed states');
        }finally{partial.mock.restore();}
        await relay(reopened,()=>reported('Verified'));
        mark('readbackRestored');
        assert.deepEqual(stages(),['Submitted','Verifying','Delivered','Verified']);
        assert.deepEqual(dependentInvocations,[next]);
        assert.deepEqual(await second.query('controlState'),retainedPause);
        writeFileSync(dependentGate,'release');
        const result=await handle.result();
        assert.deepEqual(result.outcomes.map(({key,status})=>[key,status]),[['guide','Delivered'],['follow-up','Delivered']]);
        assert.equal(result.aggregate.pass,true);
        mark('goalSettled');
        await relay(reopened,()=>reported('COMPLETED',previous.id));
        assert.deepEqual(stages(),['Submitted','Verifying','Delivered','Verified','COMPLETED']);
        const count=reports.length;
        await relay(reopened);
        assert.equal(reports.length,count);
        const target=await git.target(project);
        assert.notEqual(target,candidate);
        assert.deepEqual(dependentInvocations,[next],'The restarted Worker dispatched the eligible dependent once');
        assert.deepEqual(heldInvocations,heldBeforeRestart,'The restarted Worker never dispatched the held operation again');
        await git.command(repo,'merge-base','--is-ancestor',candidate,target);
        assert.equal(await git.command(repo,'show',`${target}:follow-up.md`),'Verified handoff');
        const currentContext=store.intake(current.id);
        assert.deepEqual(currentContext.messages,before.messages,'Reporting preserves the current human request');
        assert.deepEqual(currentContext.native.input,before.native.input,'Reporting preserves the exact captured input');
        assert.deepEqual(currentContext.native.temporalControl,before.native.temporalControl,'Reporting preserves controls');
        t.diagnostic(JSON.stringify({previous:previous.id,current:current.id,run:admitted.runId,currentRun:admittedSecond.runId,
          candidate,base,target,dependentInvocation:next,readbackFailures:failedQueries,retainedPause,milestones,reports}));
        t.diagnostic('Replacement Worker reconciled both exact runs, continued the independent goal once, and retained the other pause.');
      });
    } catch (error) {
      t.diagnostic(JSON.stringify({milestones,reports,dependentInvocations,heldInvocations}));
      throw error;
    } finally {
      release.resolve();
      writeFileSync(verifierGate,'release');
      writeFileSync(dependentGate,'release');
      writeFileSync(heldGate,'release');
      try {
        if (worker?.getState()==='RUNNING') {
          await server.connection.withDeadline(Date.now()+5_000, () =>
            Promise.allSettled([second,handle].filter(Boolean).map(async workflow => {
              await workflow.cancel();
              await workflow.result();
            })));
        }
      } finally { await stopWorker(); }
    }
  } finally {
    reopened?.close();
    factory?.close();
    if (savedAddress === undefined) delete process.env.HERDR_TEMPORAL_ADDRESS;
    else process.env.HERDR_TEMPORAL_ADDRESS = savedAddress;
    if (savedNamespace === undefined) delete process.env.HERDR_TEMPORAL_NAMESPACE;
    else process.env.HERDR_TEMPORAL_NAMESPACE = savedNamespace;
    if (savedState === undefined) delete process.env.HERDR_TEMPORAL_FACTORY_STATE;
    else process.env.HERDR_TEMPORAL_FACTORY_STATE = savedState;
    store.close();
    await connection.close();
    await server.close();
  }
});
