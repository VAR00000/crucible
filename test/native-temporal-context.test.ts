import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import {caseOutcome,optionalCasePlanning} from './case-fixture.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Connection, WorkflowClient } from '@temporalio/client';
import { configureStartupBackend } from '../src/work/startup-backend.ts';
import { GitDelivery } from '../src/project/git.ts';
import { captureNativeInput } from '../src/agents/native-journal.ts';
import { openNativeFactory } from '../src/frontend/native-tools.ts';
import { processIdentity } from '../src/platform/process-identity.ts';
import { FactoryStore } from '../src/store.ts';
import { routedAssignmentStatus } from '../src/work/temporal-assignment-status.ts';

test('completed pending cancellation remains selectable and permits the next native intake',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-native-reduced-goal-'));
  const store=new FactoryStore(join(root,'factory.sqlite'));
  let factory:ReturnType<typeof openNativeFactory>|undefined;
  t.after(()=>{factory?.close();store.close();rmSync(root,{recursive:true,force:true});});
  await new GitDelivery().command(root,'init','-b','main');
  store.registerProject({id:'fixture',repo:root,target:'main',checks:[]});
  assert.deepEqual(store.fenceDrainedRepository(root,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(root,'fixture'),[]);
  const identity=processIdentity(process.pid)!;
  const session=randomUUID(),owner={pid:process.pid,identity,token:randomUUID()};
  const intake=store.createNativeIntake('fixture',{session,owner});
  const admission={workflowId:'goal',runId:'goal-run',namespace:'default',taskQueue:'fixture',fingerprint:'fixture',
    revision:intake.revision,workflowType:'goalWorkflow' as const};
  store.updateIntake(intake.id,intake.revision,{temporalAdmission:admission});
  const binding=join(root,'binding.json');
  writeFileSync(binding,JSON.stringify({state:root,project:'fixture',intake:intake.id,session,...owner}));
  factory=openNativeFactory(binding);
  const execution={...admission,type:admission.workflowType,memo:{assignmentFingerprint:admission.fingerprint},status:{name:'COMPLETED'}};
  const removed={key:'removed',status:'Cancelled',reason:'the human cancelled it'};
  const kept={key:'kept',status:'Delivered',workflowId:'goal/outcome/kept'};
  let result:unknown=[kept,removed];
  t.mock.method(Connection.prototype,'ensureConnected',async()=>{});
  t.mock.method(WorkflowClient.prototype,'getHandle',(id:string,runId:string)=>{
    assert.deepEqual([id,runId],[admission.workflowId,admission.runId],'The cancellation has no child');
    return {describe:async()=>execution,result:async()=>result};
  });
  const connection=Connection.lazy();
  t.after(()=>connection.close());
  const client=new WorkflowClient({connection,namespace:admission.namespace});
  const select=()=>routedAssignmentStatus(client,store,intake.id,'removed');
  await t.test('selected status reads both completed result forms',async()=>{
    for(result of [[kept,removed],{outcomes:[kept,removed],aggregate:{pass:true}}]){
      const status=await select();
      assert.equal(status.status,'CANCELLED');
      assert.equal(status.outcome,'removed');
      assert.equal(status.runId,admission.runId);
      assert.equal(status.control,undefined);
    }
  });
  const newGoal=factory.tools.find(tool=>tool.name==='factory-new_goal')!;
  captureNativeInput(store,intake.id,'Implement the follow-up.','follow-up',undefined,{human:true});
  for(result of [[kept,removed,{key:'blocked',status:'Blocked'}],[kept,removed,{key:'another',status:'Delivered'}]]){
    assert.match((await newGoal.handler({})).textResultForLlm,/Active assignments/);
  }
  result=[kept,removed];
  const started=await newGoal.handler({});
  assert.equal(started.resultType,'success',started.textResultForLlm);
  assert.notEqual(JSON.parse(started.textResultForLlm).intake,intake.id);
});

test('native Temporal context withholds changed retained issue files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-native-temporal-sources-'));
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  try {
    await new GitDelivery().command(root, 'init', '-b', 'main');
    store.registerProject({ id: 'fixture', repo: root, target: 'main', checks: [] });
    assert.deepEqual(store.fenceDrainedRepository(root, 'fixture'), []);
    assert.deepEqual(store.selectTemporalRoute(root, 'fixture'), []);
    const identity = processIdentity(process.pid);
    assert.ok(identity);
    const owner = { pid: process.pid, identity, token: randomUUID() };
    const session = randomUUID();
    const intake = store.createNativeIntake('fixture', { session, owner });
    const directory = join(root, 'source');
    mkdirSync(directory);
    const file = join(directory, 'issue.json');
    const bytes = JSON.stringify({ title: 'Original issue' });
    writeFileSync(file, bytes);
    const source = { url: 'https://github.com/fixture/source/issues/42', message: 0,
      invocation: 'source', directory, file, sha256: createHash('sha256').update(bytes).digest('hex'),
      status: 'read' as const, observedAt: '2026-11-20T00:00:00.000Z' };
    const before = store.updateIntake(intake.id, intake.revision, { sources: [source] });
    const binding = join(root, 'binding.json');
    writeFileSync(binding, JSON.stringify({ state: root, project: 'fixture', intake: intake.id, session, ...owner }));
    const factory = openNativeFactory(binding);
    try {
      const context = factory.tools.find(tool => tool.name === 'factory-context')!;
      const sources = async () => {
        const result = await context.handler({});
        assert.equal(result.resultType, 'success', result.textResultForLlm);
        return JSON.parse(result.textResultForLlm).intake.sources;
      };
      assert.deepEqual(await sources(), [source]);
      writeFileSync(file, 'Changed after acceptance');
      const unavailable = [{ url: source.url, message: source.message, invocation: source.invocation,
        status: 'unavailable', observedAt: source.observedAt, error: 'Retained issue artifact failed validation' }];
      assert.deepEqual(await sources(), unavailable);
      rmSync(file);
      assert.deepEqual(await sources(), unavailable);
      assert.deepEqual(store.intake(intake.id), before);
      writeFileSync(file, bytes);
      assert.deepEqual(await sources(), [source]);
    } finally { factory.close(); }
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('native context and delegate preserve an unacknowledged Temporal intake', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-native-temporal-context-'));
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  try {
    await new GitDelivery().command(root, 'init', '-b', 'main');
    store.registerProject({ id: 'fixture', repo: root, target: 'main', checks: [] });
    assert.deepEqual(store.fenceDrainedRepository(root, 'fixture'), []);
    const session = randomUUID();
    const identity = processIdentity(process.pid);
    assert.ok(identity);
    const owner = { pid: process.pid, token: randomUUID(), identity };
    const backend = { cli: 'codex', model: testModel.modelId, reasoning: 'low' } as const;
    const intake = store.createNativeIntake('fixture', { session, owner, backend });
    assert.deepEqual(store.selectTemporalRoute(root, 'fixture'), []);
    const ready = store.updateIntake(intake.id, intake.revision, {
      ready: true, deliveryStartAt: Date.now(), brief: { outcome: 'Retain the request', acceptance: ['Request retained'], dependencies: [] },
    });
    const admission = store.recordTemporalAdmission(intake.id, {
      revision: ready.revision, namespace: 'default', taskQueue: 'fixture', fingerprint: 'fixture', workflowType: 'goalWorkflow',
    });
    const before = store.intake(intake.id);
    const file = join(root, 'binding.json');
    writeFileSync(file, JSON.stringify({ state: root, project: 'fixture', intake: intake.id, session, backend, ...owner }));
    const factory = openNativeFactory(file);
    try {
      for (const name of ['context', 'delegate']) {
        const result = await factory.tools.find(tool => tool.name === 'factory-' + name)!.handler({});
        assert.equal(result.resultType, 'success', result.textResultForLlm);
        const value = JSON.parse(result.textResultForLlm);
        assert.equal(value.delegated, true);
        assert.deepEqual(value.status, { engine: 'temporal', workflowId: admission.workflowId, status: 'START_NOT_ISSUED',
          diagnostic: 'Delivery not started yet' });
      }
      assert.deepEqual(store.intake(intake.id), before);
      const context=factory.tools.find(tool=>tool.name==='factory-context')!;
      const prior=await context.handler({evidence_for:{intake:intake.id,outcome:'outcome'}});
      assert.equal(prior.resultType,'failure');
      assert.match(prior.textResultForLlm,/acknowledged Temporal goal/);
      assert.deepEqual(store.intake(intake.id),before);
      const answer = factory.tools.find(tool => tool.name === 'factory-answer')!;
      const answerCurrent = (action?: { kind: 'pause'|'amend'; outcome?: string; instruction?: string }, temporalRevision = 0) => {
        const current = store.intake(intake.id);
        return answer.handler({ turn: current.native!.input!.id, revision: current.revision, temporalRevision,
          result: { message: 'Retained the current status.', notes: 'No loss of human intent.', ready: false, action } });
      };
      captureNativeInput(store, intake.id, 'Report status.', 'status-input', undefined, { human: true });
      const informational = store.intake(intake.id);
      const forged = await answerCurrent({ kind: 'pause' });
      assert.match(forged.textResultForLlm, /matching captured human/);
      assert.deepEqual(store.intake(intake.id), informational);
      assert.equal((await answerCurrent()).resultType, 'success');
      assert.equal(store.intake(intake.id).native?.input?.completed, true);
      captureNativeInput(store, intake.id, 'Pause work.', 'pause-input', undefined, { human: true });
      assert.match((await answerCurrent({ kind: 'pause' })).textResultForLlm, /no acknowledged Temporal run/);
      const pending = store.intake(intake.id);
      assert.equal(pending.native?.input?.completed, false);
      assert.equal(pending.native?.temporalControl?.kind, 'pause');
      const pendingStatus = JSON.parse((await context.handler({})).textResultForLlm);
      assert.deepEqual(pendingStatus.pendingTemporalControl, {
        status: 'UNCONFIRMED', kind: 'pause', updateId: pending.native?.input?.id, expectedRevision: 0,
      });
      assert.match((await answerCurrent({ kind: 'pause' }, 1)).textResultForLlm, /same retained Temporal control/);
      assert.deepEqual(store.intake(intake.id), pending);
      captureNativeInput(store, intake.id, 'Pause outcome first', 'outcome-pause', undefined, { human: true });
      const scoped = store.intake(intake.id);
      const status = await factory.tools.find(tool => tool.name === 'factory-context')!.handler({});
      assert.equal(JSON.parse(status.textResultForLlm).outcomeControl.outcome, 'first');
      assert.match((await answerCurrent({ kind: 'pause', outcome: 'sibling' })).textResultForLlm, /matching captured human/);
      assert.deepEqual(store.intake(intake.id), scoped);
      assert.match((await answerCurrent({ kind: 'pause', outcome: 'first' })).textResultForLlm, /no acknowledged Temporal run/);
      const retained = store.intake(intake.id);
      assert.equal(retained.native?.temporalControl?.outcome, 'first');
      assert.equal(retained.native?.input?.completed, false);
      const correction = 'Keep the original scope.\nAdd the missing boundary check.';
      captureNativeInput(store, intake.id, 'Amend outcome first\n' + correction, 'outcome-amend', undefined, { human: true });
      const amended = store.intake(intake.id);
      assert.match((await answerCurrent({ kind: 'amend', outcome: 'first', instruction: 'Replace the scope' })).textResultForLlm,
        /matching captured human/);
      assert.deepEqual(store.intake(intake.id), amended);
      assert.match((await answerCurrent({ kind: 'amend', outcome: 'first' })).textResultForLlm, /no acknowledged Temporal run/);
      const retainedAmendment = store.intake(intake.id);
      assert.equal(retainedAmendment.native?.temporalControl?.kind, 'amend');
      assert.equal(retainedAmendment.native?.temporalControl?.instruction, correction);
      assert.equal(retainedAmendment.native?.input?.completed, false);
      captureNativeInput(store, intake.id, 'Clear current goal.', 'clear-temporal', undefined, { human: true });
      const clearing = store.intake(intake.id);
      assert.throws(() => store.clearNativeGoal(intake.id, clearing.revision), /verified quiescence/);
      const clear = factory.tools.find(tool => tool.name === 'factory-clear_goal')!;
      const held = await clear.handler({ turn: clearing.native!.input!.id, revision: clearing.revision });
      assert.equal(JSON.parse(held.textResultForLlm).cleared, false);
      assert.deepEqual(store.intake(intake.id), clearing);
      const newGoal = factory.tools.find(tool => tool.name === 'factory-new_goal')!;
      captureNativeInput(store, intake.id, 'Report status.', 'no-new-goal', undefined, { human: true });
      assert.match((await newGoal.handler({})).textResultForLlm, /explicit separate-goal request/);
      captureNativeInput(store, intake.id, 'The message said “Start a separate goal.”', 'quoted-reference', undefined, { human: true });
      assert.match((await newGoal.handler({})).textResultForLlm, /explicit separate-goal request/);
      const request = 'Start a separate goal to implement parallel\n  issue development as the highest priority.';
      for (const [open, close] of [['"', '"'], ['‘', '’'], ["'", "'"], ['“', '”']]) {
        captureNativeInput(store, intake.id, open + request + close, `quoted-goal:${open}`, undefined, { human: true });
        assert.equal(store.intake(intake.id).native?.input?.newGoal, true);
      }
      const captured = store.intake(intake.id);
      // Older Factory versions retained the exact request but classified it as ordinary text.
      store.updateIntake(intake.id, captured.revision, { native: { ...captured.native!, input: { ...captured.native!.input!, newGoal: false } } });
      const started = await newGoal.handler({});
      assert.equal(started.resultType, 'success', started.textResultForLlm);
      const next = JSON.parse(started.textResultForLlm).intake;
      assert.notEqual(next, intake.id);
      assert.equal(store.intake(next).messages[0]?.content, `“${request}”`);
      assert.match((await newGoal.handler({})).textResultForLlm, /already started a separate intake/);
      assert.equal(store.intake(next).temporalAdmission, undefined);
      assert.deepEqual(store.intake(intake.id).temporalAdmission, admission);
      assert.deepEqual(store.list(), []);
    } finally { factory.close(); }
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the orchestrator routes a captured free-form request or confirmation into a separate goal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-native-additive-goal-'));
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  try {
    await new GitDelivery().command(root, 'init', '-b', 'main');
    store.registerProject({ id: 'fixture', repo: root, target: 'main', checks: [] });
    assert.deepEqual(store.fenceDrainedRepository(root, 'fixture'), []);
    assert.deepEqual(store.selectTemporalRoute(root, 'fixture'), []);
    const identity = processIdentity(process.pid);
    assert.ok(identity);
    const session = randomUUID();
    const owner = { pid: process.pid, identity, token: randomUUID() };
    const intake = store.createNativeIntake('fixture', { session, owner });
    const ready = store.updateIntake(intake.id, intake.revision, {
      ready: true, brief: { outcome: 'Existing assignment', acceptance: ['Complete existing work'], dependencies: [] },
    });
    const admission = store.recordTemporalAdmission(intake.id, {
      revision: ready.revision, namespace: 'default', taskQueue: 'fixture', fingerprint: 'fixture', workflowType: 'goalWorkflow',
    });
    const binding = join(root, 'binding.json');
    writeFileSync(binding, JSON.stringify({ state: root, project: 'fixture', intake: intake.id, session, ...owner }));
    const factory = openNativeFactory(binding);
    try {
      const newGoal = factory.tools.find(tool => tool.name === 'factory-new_goal')!;
      const argsFor = (id: string) => {
        const current = store.intake(id);
        return { intake: id, turn: current.native!.input!.id, revision: current.revision };
      };
      captureNativeInput(store, intake.id, 'Pause outcome first', 'control', undefined, { human: true });
      assert.equal((await newGoal.handler(argsFor(intake.id))).resultType, 'failure');
      const request = 'implement that one as well. make it as the highest peio';
      captureNativeInput(store, intake.id, request, 'additive-goal', undefined, { human: true });
      const captured = store.intake(intake.id);
      const requestArgs = argsFor(intake.id);
      assert.equal((await newGoal.handler({ ...requestArgs, revision: requestArgs.revision - 1 })).resultType, 'failure');
      assert.deepEqual(store.intake(intake.id), captured);
      const result = await newGoal.handler(requestArgs);
      assert.equal(result.resultType, 'success', result.textResultForLlm);
      const next = store.intake(JSON.parse(result.textResultForLlm).intake);
      assert.equal(next.messages[0]?.content, request);
      assert.equal(next.temporalAdmission, undefined);
      assert.deepEqual(store.intake(intake.id).temporalAdmission, admission);
      assert.equal((await newGoal.handler(requestArgs)).resultType, 'failure');
      assert.equal((await newGoal.handler(argsFor(next.id))).resultType, 'failure');

      const ambiguous = 'Take care of the queue report too.';
      captureNativeInput(store, next.id, ambiguous, 'ambiguous-goal', undefined, { human: true });
      const answer = factory.tools.find(tool => tool.name === 'factory-answer')!;
      const question = 'Should I track the queue report as a separate goal?';
      assert.equal((await answer.handler({ ...argsFor(next.id), result: { message: question, notes: question, ready: false } })).resultType, 'success');
      captureNativeInput(store, next.id, 'Yes, separately.', 'confirmation', undefined, { human: true });
      const confirmation = argsFor(next.id);
      assert.equal((await newGoal.handler({ ...confirmation, requestMessage: 2 })).resultType, 'failure');
      const confirmed = await newGoal.handler({ ...confirmation, requestMessage: 1 });
      assert.equal(confirmed.resultType, 'success', confirmed.textResultForLlm);
      assert.deepEqual(store.intake(JSON.parse(confirmed.textResultForLlm).intake).messages, [
        { role: 'user', content: ambiguous }, { role: 'assistant', content: question }, { role: 'user', content: 'Yes, separately.' },
      ]);
    } finally { factory.close(); }
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a routed native answer retains discussion and a retryable settled goal when startup is blocked', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-native-temporal-answer-'));
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  try {
    await new GitDelivery().command(root, 'init', '-b', 'main');
    store.registerProject({ ...optionalCasePlanning, id: 'fixture', repo: root, target: 'main', checks: [] });
    assert.deepEqual(store.fenceDrainedRepository(root, 'fixture'), []);
    assert.deepEqual(store.selectTemporalRoute(root, 'fixture'), []);
    const identity = processIdentity(process.pid);
    assert.ok(identity);
    const owner = { pid: process.pid, token: randomUUID(), identity };
    const session = randomUUID();
    const intake = store.createNativeIntake('fixture', { session, owner });
    const file = join(root, 'binding.json');
    writeFileSync(file, JSON.stringify({ state: root, project: 'fixture', intake: intake.id, session, ...owner }));
    const factory = openNativeFactory(file);
    const release = store.claimRunner();
    try {
      const answer = factory.tools.find(tool => tool.name === 'factory-answer')!;
      const submit = (discussionOnly: boolean) => {
        const current = store.intake(intake.id);
        return answer.handler({ turn: current.native!.input!.id, revision: current.revision, result: {
          message: 'The brief is settled.', notes: 'Keep the reviewed brief.', ready: true, discussionOnly,
          brief: { outcome: 'Document behavior', acceptance: ['Behavior is documented'], dependencies: [] },
        } });
      };
      captureNativeInput(store, intake.id, 'Discuss the documentation only.', 'discussion', undefined, { human: true });
      assert.equal((await submit(true)).resultType, 'success');
      assert.equal(store.intake(intake.id).native?.discussionOnly, true);
      captureNativeInput(store, intake.id, 'Proceed with the documentation.', 'proceed', undefined, { human: true });
      assert.match((await submit(false)).textResultForLlm, /legacy Runner still owns/);
      const retained = store.intake(intake.id);
      assert.equal(retained.ready, true);
      assert.equal(retained.pending, false);
      assert.equal(retained.native?.response, undefined);
      assert.equal(retained.native?.input?.completed, true);
      assert.ok(retained.instructions);
      assert.equal(retained.temporalAdmission, undefined);
      captureNativeInput(store, intake.id, 'Read https://github.com/fixture/source/issues/42.', 'source', undefined, { human: true });
      const sourceTurn = store.intake(intake.id);
      assert.match((await submit(false)).textResultForLlm, /Read the retained issue sources/);
      assert.deepEqual(store.intake(intake.id), sourceTurn);
      const context = factory.tools.find(tool => tool.name === 'factory-context')!;
      assert.equal(JSON.parse((await context.handler({})).textResultForLlm).sourceReadsPending, true);
      const sources = factory.tools.find(tool => tool.name === 'factory-read_sources')!;
      assert.match((await sources.handler({ turn: 'foreign', revision: sourceTurn.revision })).textResultForLlm, /Refresh context/);
      assert.match((await sources.handler({ turn: sourceTurn.native!.input!.id, revision: sourceTurn.revision })).textResultForLlm,
        /legacy Runner still owns/);
      assert.deepEqual(store.intake(intake.id), sourceTurn);
      assert.deepEqual(store.list(), []);
    } finally {
      release();
      factory.close();
    }
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('configured native startup selects a drained Temporal route without launching a legacy Runner', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-native-temporal-startup-'));
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  const originalTerminal = process.env.HC_TERMINAL_ID;
  for (const stream of [process.stdin, process.stdout]) {
    const previous = Object.getOwnPropertyDescriptor(stream, 'isTTY');
    Object.defineProperty(stream, 'isTTY', { configurable: true, value: true });
    t.after(() => {
      if (previous) Object.defineProperty(stream, 'isTTY', previous);
      else Reflect.deleteProperty(stream, 'isTTY');
    });
  }
  process.env.HC_TERMINAL_ID = 'fixture';
  t.after(() => {
    if (originalTerminal === undefined) delete process.env.HC_TERMINAL_ID;
    else process.env.HC_TERMINAL_ID = originalTerminal;
  });
  try {
    await new GitDelivery().command(root, 'init', '-b', 'main');
    const project = { id: 'fixture', repo: root, target: 'main', checks: [] };
    store.registerProject(project);
    assert.deepEqual(store.fenceDrainedRepository(root, 'fixture'), []);
    assert.deepEqual(store.selectTemporalRoute(root, 'fixture'), []);
    const backend = { cli: 'codex', model: testModel.modelId, reasoning: 'low' } as const;
    const configuration = { version: 1, roles: { orchestrator: backend, developer: backend, verifier: backend } } as const;
    const inspect = async () => ({ catalogs: [], executables: { codex: 'unused-codex.exe' } });
    const before = store.selection();
    await assert.rejects(configureStartupBackend(store, project, root, 'unused', configuration, { inspect }),
      /open its native foreground/);
    assert.deepEqual(store.selection(), before);
    const release = store.claimRunner();
    try {
      await assert.rejects(configureStartupBackend(store, project, root, 'unused', configuration, { inspect, native: true }),
        /legacy Runner still owns/);
      assert.deepEqual(store.selection(), before);
    } finally { release(); }
    const startup = await configureStartupBackend(store, project, root, 'unused', configuration, { inspect, native: true });
    assert.ok(startup);
    assert.equal(store.selection().active, project.id);
    assert.equal(store.selection().requested, undefined);
    assert.deepEqual(store.selection().backend, startup.selection);
    assert.equal(store.selection().revision, startup.revision);
    const consoleStartup = await configureStartupBackend(store, project, root, 'unused', configuration, { inspect, native: false });
    assert.ok(consoleStartup);
    assert.deepEqual(consoleStartup.selection, startup.selection);
    assert.equal(store.selection().revision, consoleStartup.revision);
    assert.equal(store.runnerIsAlive(), false);
    assert.deepEqual(store.intakes(), []);
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('CLI reads a retained Temporal start and fences legacy worker startup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-cli-recovery-'));
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  const cli = (...args: string[]) => promisify(execFile)(process.execPath,
    ['src/cli.ts', ...args, '--state', root], { env: { ...process.env, LOCALAPPDATA: root }, timeout: 10_000 });
  const failure = (pattern: RegExp) => (error: unknown) => {
    assert.match(String((error as { stderr?: string }).stderr), pattern);
    return true;
  };
  try {
    await new GitDelivery().command(root, 'init', '-b', 'main');
    const project = { id: 'fixture', repo: root, target: 'main', checks: [] };
    const selection = store.requestSelection(project);
    store.completeSelection(selection.revision, project.id);
    assert.deepEqual(store.fenceDrainedRepository(root, 'fixture'), []);
    assert.deepEqual(store.selectTemporalRoute(root, 'fixture'), []);
    const created = store.createIntake(project.id, 'Retain a pending start');
    await assert.rejects(cli('run', '--intake', created.id), failure(/Worker recovery needs a retained intake admission/));
    const ready = store.updateIntake(created.id, created.revision, {
      pending: false, ready: true, brief: { outcome: 'Retain a start', acceptance: ['Start is retained'], dependencies: [] },
    });
    const admission = store.recordTemporalAdmission(ready.id, {
      revision: ready.revision, namespace: 'default', taskQueue: 'fixture', fingerprint: 'fixture',
    });
    const before = store.intake(ready.id);
    const { stdout } = await cli('conversation', ready.id);
    assert.deepEqual(JSON.parse(stdout).status, {
      engine: 'temporal', workflowId: admission.workflowId, status: 'START_UNACKNOWLEDGED',
    });
    await assert.rejects(cli('run', '--internal-runner', '--once'), failure(/Usage: crucible\b/));
    await assert.rejects(cli('run', '--once'), failure(/Usage: crucible\b/));
    assert.equal(store.runnerOwner(), undefined);
    assert.deepEqual(store.intake(ready.id), before);
    const git = new GitDelivery();
    await git.command(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '--allow-empty', '-m', 'Create submission target');
    const config = join(root, 'project.json');
    const brief = join(root, 'brief.json');
    writeFileSync(config, JSON.stringify({ ...project, checks: [{ name: 'fixture', kind: 'test', executable: 'unused', args: [] }] }));
    writeFileSync(brief, JSON.stringify({ outcome: caseOutcome('Read the fixture','Record the finding'), acceptance: ['Record the finding'], effect: 'result' }));
    const originalAppData = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = root;
    const release = store.claimRunner();
    try {
      await assert.rejects(cli('submit', config, brief), failure(/Submission retained as intake .*legacy Runner still owns/s));
      const submitted = store.intakes(project.id).find(item => item.id !== ready.id);
      assert.ok(submitted?.instructions);
      assert.equal(submitted.ready, true);
      assert.equal(submitted.pending, false);
      // A submission captures no backend: admission resolves it from the project's current configuration.
      assert.equal(submitted.temporalBackend, undefined);
      assert.equal(submitted.brief?.effect, 'result');
      assert.equal(submitted.temporalAdmission, undefined);
      const prompt = join(root, 'prompt.txt');
      writeFileSync(prompt, 'Review the fixture');
      const workerBlocked = failure(/Planning turn retained as intake .*legacy Runner still owns/s);
      await assert.rejects(cli('intake', config, prompt), workerBlocked);
      const planning = store.intakes(project.id).find(item => item.pending);
      assert.ok(planning);
      assert.equal(planning.temporalBackend, null);
      await assert.rejects(cli('intake', config, prompt, planning.id), workerBlocked);
      assert.deepEqual(store.intake(planning.id), planning);
      writeFileSync(prompt, 'A different follow-up');
      await assert.rejects(cli('intake', config, prompt, planning.id), failure(/Wait for the current intake turn/));
      assert.deepEqual(store.intake(planning.id), planning);
      assert.deepEqual(store.list(), []);
    } finally {
      release();
      if (originalAppData === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = originalAppData;
    }
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the native context offers the route suggestion only on the first turn of a new request', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-native-route-suggestion-'));
  const store = new FactoryStore(join(root, 'factory.sqlite'));
  try {
    await new GitDelivery().command(root, 'init', '-b', 'main');
    store.registerProject({ id: 'fixture', repo: root, target: 'main', checks: [], environments: [{ name: 'test', purpose: 'Shared test tenant',
      level: 'unattended', tools: [{ name: 'azure-mcp', kind: 'mcp', access: 'read' }], probe: { executable: 'az', args: ['account', 'show'] } }] });
    assert.deepEqual(store.fenceDrainedRepository(root, 'fixture'), []);
    assert.deepEqual(store.selectTemporalRoute(root, 'fixture'), []);
    const identity = processIdentity(process.pid);
    assert.ok(identity);
    const owner = { pid: process.pid, token: randomUUID(), identity };
    const session = randomUUID();
    const intake = store.createNativeIntake('fixture', { session, owner });
    const file = join(root, 'binding.json');
    writeFileSync(file, JSON.stringify({ state: root, project: 'fixture', intake: intake.id, session, ...owner, environmentMcp: { attached: ['azure-mcp'], unavailable: [] } }));
    const factory = openNativeFactory(file);
    try {
      const answer = factory.tools.find(tool => tool.name === 'factory-answer')!;
      const context = factory.tools.find(tool => tool.name === 'factory-context')!;
      const submit = (ready: boolean, message: string) => {
        const current = store.intake(intake.id);
        return answer.handler({ turn: current.native!.input!.id, revision: current.revision, result: {
          message, notes: 'Totals bug.', ready,
          ...(ready ? { brief: { outcome: 'Fix totals', acceptance: ['Totals per year and month'], dependencies: [] } } : {}),
        } });
      };
      captureNativeInput(store, intake.id, 'The month totals look wrong across years.', 'request', undefined, { human: true });
      const firstContext = JSON.parse((await context.handler({})).textResultForLlm);
      // Native Orchestrators (Claude, Codex, Copilot) get the same investigation line as the file-based planning turn (#615).
      assert.match(firstContext.environments, /^environments: test \[unattended\] read tools: azure-mcp \(mcp\)\. Investigation route: /);
      const first = firstContext.intakeWorkflow;
      assert.match(first, /intakeWorkflow: suggest; if this is new work/);
      assert.match(first, /first reply.*ARCHITECTURE\.md.*CONTEXT\.md.*GLOSSARY\.md.*docs\/adr\/.*\.factory\/lessons\.md/);
      assert.match(first, /Architecture intake/);
      assert.equal((await submit(false, 'Suggested route: diagnosing-bugs - reproduce first. Reply proceed, skip, or name another route.')).resultType, 'success');
      captureNativeInput(store, intake.id, 'skip', 'answer', undefined, { human: true });
      const next = JSON.parse((await context.handler({})).textResultForLlm).intakeWorkflow;
      assert.match(next, /no route suggestion on this turn/);
      assert.doesNotMatch(next, /Missing steering documents/);
      // #619: with a goal budget the native Orchestrator sees it, as the planning turn does.
      assert.equal(JSON.parse((await context.handler({})).textResultForLlm).costBudget, undefined);
      writeFileSync(join(root, 'crucible.json'), JSON.stringify({ costBudgets: { goal: { tokens: 50_000 } } }));
      assert.match(JSON.parse((await context.handler({})).textResultForLlm).costBudget, /^Cost budget: this goal may spend 50,000 tokens; it has used 0 tokens so far\./);
    } finally { factory.close(); }
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
