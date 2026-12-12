import '../require-harness.ts';
import {testModel} from '../../src/test-model.ts';
import {caseOutcome} from '../case-fixture.ts';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { captureInstructions } from '../../src/engineering-skills.ts';
import { GitDelivery } from '../../src/git.ts';
import { HerdrAdapter } from '../../src/herdr.ts';
import { prepareProject } from '../../src/startup.ts';
import { assignmentFingerprint } from '../../src/temporal/assignment-client.ts';
import { FactoryStore } from '../../src/store.ts';
import { readInvocationInput } from '../../src/invocation-input.ts';
import { captureGoalManifest, prepareAggregateGoalReview, prepareGoalOutcome, readAggregateGoalReview, readGoalPlan } from '../../src/temporal/goal-preparation.ts';
import { delegateTemporalIntake } from '../../src/temporal/delegate-intake.mjs';
import { prepareRootAssignment } from '../../src/temporal/root-assignment.ts';
import { prepareAssignments } from '../../src/temporal/assignments.mjs';
import { evaluateMvpHook } from '../../src/mvp-hook.ts';
import { suppliedAssignment } from '../../src/invariant-verdict.ts';
import {defaultHerdrCorePath} from '../../src/herdr-core-path.ts';

process.env.CRUCIBLE_READ_GUARD='enforce';

test('an explicit submission captures its own checks and refuses a changed retained manifest', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'hf-first-submit-'));
  const git = new GitDelivery();
  const state = join(repo, 'state');
  mkdirSync(state);
  const store = new FactoryStore(join(state, 'factory.sqlite'));
  t.after(() => { store.close(); rmSync(repo, { recursive: true, force: true }); });
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: {
    check: 'node --version', build: 'node --version', test: 'node --test', 'test:delivery': 'node --test affected.test.ts',
  } }));
  await git.command(repo, 'add', 'package.json');
  await git.command(repo, 'commit', '-m', 'Declare the ordinary delivery plan');
  const automatic = await prepareProject(repo, store);
  assert.deepEqual(store.projects(), []);
  store.registerProject({ ...automatic, id: 'existing-route-project' });
  assert.deepEqual(store.fenceDrainedRepository(repo, 'first-submit'), []);
  assert.deepEqual(store.selectTemporalRoute(repo, 'first-submit'), []);
  assert.ok(!store.projects().some(project => project.id === automatic.id));
  const checks = [{ name: 'explicit check', kind: 'test', executable: process.execPath, args: ['--version'], runOnIntegration: true }];
  const brief = { outcome: caseOutcome('Exercise the project plan','The right checks are captured'), acceptance: ['The right checks are captured'], dependencies: [] };
  const config = join(state, 'explicit.json'), briefFile = join(state, 'brief.json');
  writeFileSync(config, JSON.stringify({ ...automatic, checks }));
  writeFileSync(briefFile, JSON.stringify(brief));
  const submitted = spawnSync(process.execPath, [fileURLToPath(new URL('../../src/cli.ts', import.meta.url)),
    'submit', config, briefFile, '--state', state], {
    cwd: repo, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, LOCALAPPDATA: join(state, 'private'), HERDR_TEMPORAL_ADDRESS: 'not-a-worker' },
  });
  assert.match(submitted.stderr, /Submission retained as intake/);
  const [explicit] = store.intakes();
  const captureChecks = async intake => {
    const ready = store.updateIntake(intake.id, intake.revision, { instructions: captureInstructions(repo) });
    const manifest = await captureGoalManifest(store, ready.id, ready.revision, join(state, 'capture-' + ready.id));
    return JSON.parse(readFileSync(manifest.path, 'utf8')).project.checks;
  };
  assert.deepEqual(await captureChecks(explicit), checks);
  const retainedIntake = store.intake(explicit.id);
  const retainedDirectory = join(state, 'capture-' + explicit.id);
  const retainedFile = join(retainedDirectory, 'goal.json');
  const retained = JSON.parse(readFileSync(retainedFile, 'utf8'));
  assert.equal(retainedIntake.temporalAdmission, undefined);
  writeFileSync(retainedFile, JSON.stringify({ ...retained, project: { ...retained.project, checks: automatic.checks } }));
  await assert.rejects(captureGoalManifest(store, explicit.id, retainedIntake.revision, retainedDirectory),
    /Retained goal manifest differs from the approved goal/);
});

test('normal routed admission refreshes automatic plans and keeps legacy explicit broad checks', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'hf-delivery-default-'));
  const state = join(repo, '.git', 'factory.sqlite');
  const git = new GitDelivery();
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  const scripts = { check: 'node --version', build: 'node --version', test: 'node --test' };
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts }));
  await git.command(repo, 'add', 'package.json');
  await git.command(repo, 'commit', '-m', 'Original Node project');
  const store = new FactoryStore(state);
  t.after(() => { store.close(); rmSync(repo, { recursive: true, force: true }); });
  const automatic = await prepareProject(repo, store);
  store.registerProject(automatic);
  assert.deepEqual(store.fenceDrainedRepository(repo, 'ordinary'), []);
  assert.deepEqual(store.selectTemporalRoute(repo, 'ordinary'), []);
  const ready = (temporalProject) => {
    const intake = store.createIntake(automatic.id, 'Update behavior', {
      brief: { outcome: caseOutcome('Update behavior','Behavior is covered'), acceptance: ['Behavior is covered'], dependencies: [] },
      backend: null, ...(temporalProject ? { project: temporalProject } : {}),
    });
    return store.updateIntake(intake.id, intake.revision, { instructions: captureInstructions(repo) });
  };
  const capture = async (intake, directory = join(repo, '.git', intake.id)) => {
    const manifest = await captureGoalManifest(store, intake.id, intake.revision, directory);
    return { manifest, project: JSON.parse(readFileSync(manifest.path, 'utf8')).project };
  };
  const prior = ready(), retained = await capture(prior);
  assert.deepEqual(retained.project.checks, automatic.checks);
  const interrupted = ready(), beforeStart = await capture(interrupted);
  assert.equal(store.intake(interrupted.id).temporalAdmission, undefined);
  store.recordTemporalAdmission(prior.id, { revision: prior.revision, namespace: 'default', taskQueue: 'fixture',
    workflowType: 'goalWorkflow', fingerprint: assignmentFingerprint([retained.manifest]) });
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { ...scripts,
    'test:delivery': 'node --test affected.test.ts', 'test:quality': 'node --test quality.test.ts' } }));
  await git.command(repo, 'add', 'package.json');
  await git.command(repo, 'commit', '-m', 'Declare the ordinary delivery plan');
  const ordinary = await capture(ready());
  assert.deepEqual(ordinary.project.checks.map(check => check.name), ['npm run check', 'npm run build', 'npm run test:delivery']);
  assert.deepEqual(ordinary.project.checks[2].args.slice(1), ['run', 'test:delivery']);
  console.log('Ordinary captured checks:', JSON.stringify(ordinary.project.checks));
  assert.deepEqual(await capture(prior), retained);
  assert.deepEqual(await capture(interrupted), beforeStart);
  const original=readFileSync(beforeStart.manifest.path,'utf8');
  writeFileSync(beforeStart.manifest.path,JSON.stringify({...JSON.parse(original),project:{...beforeStart.project,checks:[]}}));
  await assert.rejects(()=>capture(interrupted),/Retained goal manifest differs from the approved goal/);
  const { targetSource: _checkout, ...legacyProject } = automatic;
  const submitted = { ...legacyProject, checks: legacyProject.checks.map(({ runOnContribution, ...check }) => check) };
  store.registerProject(submitted);
  assert.deepEqual((await capture(ready())).project.checks, submitted.checks);
  const broad = { ...submitted, checks: submitted.checks.map(check => ({ ...check, runOnIntegration: true })) };
  assert.deepEqual((await capture(ready(broad))).project.checks, broad.checks);
  // An admitted goal keeps delivering to its approved target after the project moves to a new target in place.
  const pinned = ready(submitted), pinnedCapture = await capture(pinned);
  store.recordTemporalAdmission(pinned.id, { revision: pinned.revision, namespace: 'default', taskQueue: 'fixture',
    workflowType: 'goalWorkflow', fingerprint: assignmentFingerprint([pinnedCapture.manifest]) });
  const unpinned = ready(), unpinnedCapture = await capture(unpinned);
  store.recordTemporalAdmission(unpinned.id, { revision: unpinned.revision, namespace: 'default', taskQueue: 'fixture',
    workflowType: 'goalWorkflow', fingerprint: assignmentFingerprint([unpinnedCapture.manifest]) });
  store.registerProject({ ...submitted, target: 'moved' });
  assert.deepEqual(await capture(pinned), pinnedCapture);
  assert.deepEqual(await capture(unpinned), unpinnedCapture);
  store.registerProject(submitted);
  const legacy = store.createIntake(automatic.id, 'Earlier unassigned planning', { backend: null });
  const settled = store.updateIntake(legacy.id, legacy.revision, { pending: false,
    sources: [{ status: 'read', url: 'https://github.com/fixture/repo/issues/1' }],
  });
  const config = join(repo, '.git', 'explicit-project.json'), message = join(repo, '.git', 'reply.txt');
  writeFileSync(config, JSON.stringify({ ...broad, repo }));
  writeFileSync(message, 'Keep the explicit checks');
  const continued = spawnSync(process.execPath, [fileURLToPath(new URL('../../src/cli.ts', import.meta.url)),
    'intake', config, message, settled.id, '--state', join(repo, '.git')], {
    cwd: repo, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, LOCALAPPDATA: join(repo, '.git', 'private'), HERDR_TEMPORAL_ADDRESS: 'not-a-worker' },
  });
  assert.match(continued.stderr, /Planning turn retained as intake/);
  assert.match(continued.stderr, /Retained Temporal issue source failed validation for planning/);
  const queued = store.intake(settled.id);
  assert.equal(queued.messages.at(-1).content, 'Keep the explicit checks');
  const approved = store.updateIntake(queued.id, queued.revision, {
    ready: true, pending: false, sources: [], brief: prior.brief, instructions: prior.instructions,
  });
  assert.deepEqual((await capture(approved)).project.checks, broad.checks);
  assert.deepEqual(store.project(automatic.id), submitted);
  store.registerProject({ ...submitted, checkSource: 'configured' });
  assert.deepEqual((await capture(ready())).project.checks, submitted.checks);
});

test('a prototype ticket reaches both roles with its artifact directory, and its team carries the flag', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-temporal-prototype-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const repo = join(directory, 'repo');
  mkdirSync(repo);
  const git = new GitDelivery();
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(repo, 'export.js'), 'module.exports=rows=>rows.join("\\n");\n');
  await git.command(repo, 'add', '--', 'export.js');
  await git.command(repo, 'commit', '-m', 'base');
  const project = { id: 'fixture', repo, target: 'main', checks: [{ name: 'contract', kind: 'test', executable: 'node', args: ['--test'] }] };
  const base = await git.target(project);
  const intake = { id: 'intake', project: project.id, ready: true, pending: false, notes: '', instructions: captureInstructions(directory),
    brief: { outcome: 'Decide whether CSV export streams', acceptance: ['Decision recorded', 'Export tested'], dependencies: [] },
    plan: [
      { key: 'spike', outcome: 'Try a streaming CSV export', acceptance: ['Decision recorded'], covers: [0], dependencies: [], prototype: true },
      { key: 'export', outcome: 'Test the export', acceptance: ['Export tested'], covers: [1], dependencies: [] },
    ] };
  const copilot = { cli: 'copilot', model: testModel.modelId, reasoning: 'low' };
  const backend = { configuration: { version: 1, roles: { orchestrator: copilot, developer: copilot, verifier: copilot } },
    commands: { copilot: { executable: 'fixture-copilot', args: [] } } };
  const root = { id: 'prototype-fixture', directory: join(directory, 'assignment'), base, backend, planKey: 'spike' };
  const [author,, review] = await prepareRootAssignment(intake, project, root);
  const artifacts = join(root.directory, 'artifacts');
  assert.equal(author.mvpArtifactDirectory, artifacts, 'the prototype Developer may write its code there');
  assert.ok(author.mvpReadSources?.directories?.includes(artifacts));
  assert.ok(review.invocation.mvpReadSources?.directories?.includes(artifacts), 'its Verifier can read the prototype');
  assert.equal(review.invocation.mvpArtifactDirectory, undefined);
  for (const stdin of [author.stdin, review.invocation.stdin]) {
    const assignment = suppliedAssignment(stdin);
    assert.equal(assignment?.prototype?.artifactDirectory, artifacts, 'the Runner gate reads this flag from the Verifier input');
    assert.match(assignment.prototype.rule, /Throwaway prototype/);
  }
  assert.equal(review.team.prototype, true, 'contributions to the prototype keep its rule');
  const [ordinary,, ordinaryReview] = await prepareRootAssignment(intake, project,
    { ...root, id: 'ordinary-fixture', directory: join(directory, 'ordinary'), planKey: 'export' });
  assert.equal(ordinary.mvpArtifactDirectory, undefined);
  assert.equal(suppliedAssignment(ordinary.stdin)?.prototype, undefined);
  assert.equal(ordinaryReview.team.prototype, undefined);
  await assert.rejects(prepareRootAssignment(intake, { ...project, checks: [], bootstrap: true },
    { ...root, id: 'bootstrap-fixture', directory: join(directory, 'bootstrap') }), error => error.nonRetryable === true &&
      error.type === 'PROTOTYPE_BOOTSTRAP_REFUSED' && /cannot set up project checks/.test(error.message),
    'Temporal must not retry the refusal');
});

test('root preparation captures both qualified roles and preserves the reserved Git draft', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'hf-temporal-root-'));
  let factory;
  t.after(() => { factory?.close(); rmSync(directory, { recursive: true, force: true }); });
  const repo = join(directory, 'repo');
  mkdirSync(repo);
  const git = new GitDelivery();
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(repo,'crucible.json'),JSON.stringify({id:'fixture',repo:'.',target:'main',checks:[],bootstrap:true}));
  await git.command(repo,'add','--','crucible.json');
  await git.command(repo, 'commit', '-m', 'bootstrap base');
  const project = { id: 'fixture', repo, target: 'main',
    checks: [{ name: 'contract', kind: 'test', executable: 'node', args: ['--test'] }] };
  const base = await git.target(project);
  const sourceDirectory = join(directory, 'issue-source');
  mkdirSync(sourceDirectory);
  const sourcePath = join(sourceDirectory, 'issue.json');
  const sourceBytes = JSON.stringify({ title: 'Retained goal source' });
  writeFileSync(sourcePath, sourceBytes);
  const sources = [{ url: 'https://github.com/fixture/source/issues/42', message: 0, invocation: 'issue-source',
    directory: sourceDirectory, file: sourcePath, sha256: createHash('sha256').update(sourceBytes).digest('hex'),
    status: 'read', observedAt: '2026-11-20T00:00:00.000Z' }];
  const intake = { id: 'intake', project: project.id, ready: true, pending: false, notes: 'Keep the API stable.',
    instructions: captureInstructions(directory), sources,
    brief: { outcome: 'Document usage and behavior', acceptance: ['Usage', 'Behavior'], dependencies: [] },
    plan: [
      { key: 'usage', outcome: 'Document usage', acceptance: ['Usage documented'], covers: [0], dependencies: [] },
      { key: 'behavior', outcome: 'Report current behavior', acceptance: ['Behavior evidenced'], covers: [1],
        dependencies: ['usage'], effect: 'result' }, // A legacy effect is ignored.
    ],
  };
  const copilot = { cli: 'copilot', model: testModel.modelId, reasoning: 'low' };
  const codex = { ...copilot, cli: 'codex' };
  const backend = {
    configuration: { version: 1, roles: { orchestrator: copilot, developer: codex, verifier: copilot } },
    commands: { codex: { executable: 'fixture-codex', args: [] }, copilot: { executable: 'fixture-copilot', args: [] } },
  };
  const root = { id: 'root-fixture', directory: join(directory, 'assignment'), base, backend, planKey: 'behavior' };
  await assert.rejects(prepareRootAssignment({ ...intake, pending: true }, project, root), /settled intake/);
  await assert.rejects(prepareRootAssignment(intake, project, { ...root, planKey: 'unknown' }), /retained plan key/);
  const prepared = await prepareRootAssignment(intake, project, root);
  assert.deepEqual(await prepareRootAssignment(intake, project, root), prepared);
  const [author, children, review] = prepared;
  assert.deepEqual(children, []);
  assert.deepEqual(author.backend, codex);
  assert.equal(author.remoteWriter, undefined);
  assert.deepEqual(review.invocation.backend, copilot);
  assert.notEqual(author.id, review.invocation.id);
  assert.equal(author.agent.task, 'Report current behavior');
  assert.match(author.stdin, /Preserve crucible\.json/);
  const [bootstrap,, bootstrapReview] = await prepareRootAssignment(intake, {...project, checks:[], bootstrap:true},
    {...root,id:'bootstrap-fixture',directory:join(directory,'bootstrap-assignment')});
  assert.match(bootstrap.stdin, /This is the bootstrap ticket/);
  assert.match(bootstrapReview.team.acceptance.at(-1), /each as .*"executable"/);
  assert.equal(author.mvpMode, 'change');
  assert.equal(review.invocation.mvpMode, 'review');
  assert.deepEqual(review.team.acceptance, ['Behavior evidenced']);
  assert.equal(review.deliver, true, 'A report-only outcome is an ordinary change assignment that may end with an empty diff');
  assert.equal(review.team.rolePolicy, 1);
  assert.equal(review.base, base);
  assert.equal(await git.target(project), base);
  writeFileSync(join(author.cwd, 'retained.txt'), 'retain me');
  await assert.rejects(prepareRootAssignment(intake, project, root), /not clean/);
  const state = join(directory, 'factory.sqlite');
  factory = new FactoryStore(state);
  factory.registerProject(project);
  const attempt = 'goal-fixture';
  assert.deepEqual(factory.fenceDrainedRepository(repo, attempt), []);
  assert.deepEqual(factory.selectTemporalRoute(repo, attempt), []);
  const fresh = factory.createIntake(project.id, 'Retain the source', { brief: intake.brief });
  const ready = factory.updateIntake(fresh.id, fresh.revision, { sources, instructions: intake.instructions });
  const blocked = /Retained Temporal issue source failed validation for goal/;
  writeFileSync(sourcePath, 'Changed before goal admission');
  await assert.rejects(delegateTemporalIntake(factory, directory, ready.id, ready.revision, async () => {
    throw new Error('Fixture reached goal worker startup');
  }), blocked);
  const unopenedGoal = join(directory, 'unopened-goal');
  await assert.rejects(captureGoalManifest(factory, ready.id, ready.revision, unopenedGoal), blocked);
  assert.equal(existsSync(unopenedGoal), false);
  assert.deepEqual(factory.intake(ready.id), ready);
  writeFileSync(sourcePath, sourceBytes);
  const path = join(directory, 'goal.json');
  const retained = JSON.stringify({ intake, project: {...project,remoteWriters:{enabled:true,maxConcurrent:2}}, backend, directory: join(directory, 'goal'),
    route: { state: process.platform === 'win32' ? realpathSync.native(state).toLowerCase() : realpathSync.native(state), admission: 'temporal', attempt } });
  writeFileSync(path, retained);
  const manifest = { path, sha256: createHash('sha256').update(retained).digest('hex') };
  const plan = await readGoalPlan(manifest);
  assert.deepEqual(plan[1], { key: 'behavior', effect: 'change', dependencies: ['usage'] });
  writeFileSync(sourcePath, 'Changed before outcome preparation');
  await assert.rejects(prepareGoalOutcome(manifest, plan[1], 'invalid-source'), blocked);
  assert.equal(existsSync(join(directory, 'goal', 'invalid-source')), false);
  writeFileSync(sourcePath, sourceBytes);
  const physicalRoot = join(repo, 'factory-worktrees');
  if (process.platform === 'win32') {
    mkdirSync(physicalRoot);
    symlinkSync(physicalRoot, join(directory, 'worktrees'), 'junction');
  }
  const first = await prepareGoalOutcome(manifest, plan[1], 'goal-work');
  const [goalAuthor, , goalReview] = first;
  // The remote Developer gets the captured tracker policy and portable project checks.
  assert.deepEqual(goalAuthor.remoteWriter,{project:project.id,goal:intake.id,ticket:JSON.stringify([project.id,intake.id,'behavior']),
    ticketLabel:'behavior',maxConcurrent:2,protectedPaths:undefined,tracker:{type:'none'},checks:['node --test'],
    // The hosted runner follows the Developer's CLI (#782).
    runner:'codex'});
  assert.equal(goalReview.invocation.remoteWriter,undefined);
  if (process.platform === 'win32') {
    assert.equal(realpathSync.native(goalAuthor.cwd), join(physicalRoot, 'goal-work', 'work'));
    assert.equal(goalReview.invocation.cwd, goalAuthor.cwd);
    assert.equal(await git.command(goalAuthor.cwd, 'rev-parse', 'HEAD'), base);
    await t.test('Herdr launches the role in the physical worktree', {skip: herdrCoreSkip}, async () => {
      const environment = { ...process.env, HC_SESSION: `workspace-proof-${randomUUID()}`, HC_SETTLE_MS: '0',
        XDG_STATE_HOME: join(directory, 'core-state'), XDG_CONFIG_HOME: join(directory, 'core-config') };
      for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) delete environment[key];
      const core = process.env.HERDR_CORE_PATH ?? defaultHerdrCorePath();
      const adapter = new HerdrAdapter(core, environment);
      const invocation = { id: randomUUID(), cwd: goalAuthor.cwd, directory: join(directory, 'native-cwd'),
        executable: process.execPath, args: ['-e', "console.log(require('node:fs').realpathSync.native(process.cwd()))"], timeoutMs: 60_000 };
      let handle;
      try {
        handle = await adapter.launch(invocation);
        const deadline = Date.now() + 60_000;
        let observed = await adapter.observe(handle);
        while (observed.state === 'running' && Date.now() < deadline) {
          await delay(100);
          observed = await adapter.observe(handle);
        }
        assert.equal(observed.state, 'completed');
        assert.equal(observed.exitCode, 0);
        assert.equal(readFileSync(join(invocation.directory, 'stdout.log'), 'utf8').trim(), realpathSync.native(goalAuthor.cwd));
      } finally {
        try {
          if (handle && adapter.inspectInvocationProcesses(invocation) === 'LIVE') await adapter.stop(handle);
        } finally { execFileSync(core, ['server', 'stop'], { env: environment, windowsHide: true, timeout: 15_000 }); }
      }
    });
    const legacy = join(directory, 'goal', 'legacy-work', 'work');
    await git.create(project, 'legacy-work', legacy, base);
    const [legacyAuthor] = await prepareGoalOutcome(manifest, plan[1], 'legacy-work');
    assert.equal(realpathSync.native(legacyAuthor.cwd), realpathSync.native(legacy));
  }
  assert.equal(goalAuthor.id, 'goal-work-developer');
  assert.equal(goalReview.invocation.id, 'goal-work-verifier');
  const roleIds = { developer: randomUUID(), verifier: randomUUID() };
  await assert.rejects(prepareGoalOutcome(manifest, plan[1], 'invalid-roles', { ...roleIds, verifier: roleIds.developer }), /distinct native role invocation UUIDs/);
  assert.equal(existsSync(join(directory, 'goal', 'invalid-roles')), false);
  const preparedSessions = await prepareGoalOutcome(manifest, plan[1], 'goal-work', roleIds);
  assert.equal(preparedSessions[0].id, roleIds.developer);
  assert.equal(preparedSessions[2].invocation.id, roleIds.verifier);
  assert.deepEqual(await prepareGoalOutcome(manifest, plan[1], 'goal-work', roleIds), preparedSessions);
  assert.deepEqual(goalAuthor.temporalIssueSources, sources);
  assert.deepEqual(goalReview.invocation.temporalIssueSources, sources);
  const binding = goalAuthor.mvpEvidenceReader;
  assert.equal(binding.kind, 'temporal');
  assert.deepEqual(goalReview.invocation.mvpEvidenceReader, binding);
  assert.match(goalAuthor.stdin, /previous result cannot waive a current check/);
  const query = { intake: 'cebf59c9-926c-480d-a5ae-0a563ab47728', outcome: 'an earlier result' };
  const command = (value) => binding.commandPrefix + " '" + Buffer.from(JSON.stringify(value)).toString('base64') + "'";
  const allows = (invocation, provider, script) => evaluateMvpHook({
    version: 1, invocation: invocation.id, cwd: invocation.cwd, snapshot: invocation.instructions, mode: 'review',
    allowedPaths: null, evidenceReader: invocation.mvpEvidenceReader,
  }, provider, provider === 'copilot' ? { toolName: 'powershell', toolArgs: { command: script } }
    : { hook_event_name: 'PreToolUse', tool_name: 'exec_command', tool_input: { cmd: script } }).allowed;
  assert.equal(allows(goalAuthor, 'codex', command(query)), true);
  assert.equal(allows(goalReview.invocation, 'copilot', command(query)), true);
  assert.equal(allows(goalReview.invocation, 'copilot', command({ ...query, path: 'src/current.ts' })), true);
  assert.equal(allows(goalReview.invocation, 'copilot', command({ ...query, path: '../unbound' })), false);
  assert.equal(allows(goalAuthor, 'codex', command(query) + '; echo other-command'), false);
  const [contribution] = await prepareAssignments(goalAuthor, goalReview.team, { base, assignments: [{
    key: 'detail', outcome: 'Use retained evidence', acceptance: ['Return observed details'], dependencies: [],
  }] }, [{ job: 'detail-work', author: 'detail-author', verifier: 'detail-verifier' }]);
  assert.deepEqual(contribution.invocation.mvpEvidenceReader, binding);
  assert.deepEqual(contribution.review.invocation.mvpEvidenceReader, binding);
  assert.deepEqual(contribution.review.team.evidenceReader, binding);
  await git.command(repo, 'commit', '--allow-empty', '-m', 'later target');
  assert.deepEqual(await prepareGoalOutcome(manifest, plan[1], 'goal-work'), first, 'Retry keeps the reserved base');
  const receipts = [
    { key: 'usage', status: 'Delivered', workflowId: 'usage', evidenceDirectory: 'usage-evidence', candidate: base, briefRevision: 1 },
    { key: 'behavior', status: 'Delivered', workflowId: 'behavior', evidenceDirectory: 'behavior-evidence',
      candidate: base, briefRevision: 1 }, // A report-only outcome is delivered with an empty diff.
  ];
  await assert.rejects(prepareAggregateGoalReview(manifest, receipts.slice(0,1), 'aggregate'), /every planned outcome/);
  await assert.rejects(prepareAggregateGoalReview(manifest, [receipts[0], { ...receipts[1], status: 'Blocked' }], 'aggregate'),
    /verified evidence for behavior/);
  writeFileSync(sourcePath, 'Changed before aggregate preparation');
  await assert.rejects(prepareAggregateGoalReview(manifest, receipts, 'invalid-aggregate'), blocked);
  assert.equal(existsSync(join(directory, 'goal', 'invalid-aggregate')), false);
  writeFileSync(sourcePath, sourceBytes);
  const aggregate = await prepareAggregateGoalReview(manifest, receipts, 'aggregate');
  assert.deepEqual(aggregate.invocation.temporalIssueSources, sources);
  assert.deepEqual(await prepareAggregateGoalReview(manifest, receipts, 'aggregate'), aggregate);
  assert.deepEqual(aggregate.invocation.backend, copilot);
  assert.match(aggregate.invocation.stdin, /usage-evidence/);
  assert.match(aggregate.invocation.stdin, /behavior-evidence/);
  const compact = await prepareAggregateGoalReview(manifest, receipts, 'aggregate', undefined, true);
  assert.equal(compact.invocation.id, 'aggregate-verifier');
  const aggregateSession = randomUUID();
  await assert.rejects(prepareAggregateGoalReview(manifest, receipts, 'invalid-session', undefined, true, 'invalid-verifier'), /native invocation UUID/);
  assert.equal(existsSync(join(directory, 'goal', 'invalid-session')), false);
  const nativeAggregate = await prepareAggregateGoalReview(manifest, receipts, 'aggregate', undefined, true, aggregateSession);
  assert.equal(nativeAggregate.invocation.id, aggregateSession);
  assert.deepEqual(await prepareAggregateGoalReview(manifest, receipts, 'aggregate', undefined, true, aggregateSession), nativeAggregate);
  assert.equal(compact.invocation.stdin, undefined);
  assert.equal(readInvocationInput(compact.invocation), aggregate.invocation.stdin);
  assert.equal(compact.fingerprint, aggregate.fingerprint);
  assert.deepEqual(await prepareAggregateGoalReview(manifest, receipts, 'aggregate', undefined, true), compact);
  assert.notEqual(aggregate.candidate, base);
  mkdirSync(aggregate.invocation.directory, { recursive: true });
  const verdictPath = join(aggregate.invocation.directory, 'stdout.log');
  const verdict = { candidate: aggregate.candidate, pass: true, findings: [], evidence: ['Observed structure'] };
  writeFileSync(verdictPath, JSON.stringify(verdict));
  assert.equal((await readAggregateGoalReview(manifest, aggregate, aggregate.invocation.directory)).status, 'invalid');
  writeFileSync(verdictPath, JSON.stringify({ ...verdict, goalEvidence: ['Both criteria are independently checked'], conformance: [] }));
  assert.equal((await readAggregateGoalReview(manifest, aggregate, aggregate.invocation.directory)).pass, true);
  await git.command(repo, 'commit', '--allow-empty', '-m', 'new target');
  assert.equal((await readAggregateGoalReview(manifest, aggregate, aggregate.invocation.directory)).status, 'invalid');
  const targetBeforePublication = await git.target(project);
  const finalWork = await git.create(project, 'final-source', join(directory, 'unpublished-source'), targetBeforePublication);
  await git.command(finalWork.path, 'commit', '--allow-empty', '-m', 'unpublished candidate');
  const candidate = await git.candidate(finalWork.path);
  const unpublished = { key: 'usage', base: targetBeforePublication, candidate };
  const bound = await prepareAggregateGoalReview(manifest, [{ ...receipts[0], status: 'Verified', candidate }, receipts[1]],
    'prepublication-review', unpublished, true);
  assert.equal(bound.invocation.stdin, undefined);
  assert.match(readInvocationInput(bound.invocation), /include repairOutcome equal to "usage"/);
  assert.equal(bound.candidate, candidate);
  assert.equal(bound.target, targetBeforePublication);
  assert.equal(await git.target(project), targetBeforePublication);
  mkdirSync(bound.invocation.directory, { recursive: true });
  writeFileSync(join(bound.invocation.directory, 'stdout.log'), JSON.stringify({ ...verdict, candidate, goalEvidence: ['Verified final draft'], conformance: [] }));
  assert.equal((await readAggregateGoalReview(manifest, bound, bound.invocation.directory)).pass, true);
  const rejected = { ...verdict, candidate, pass: false, findings: ['Missing cross-outcome check'], goalEvidence: ['Observed failure'] };
  const aggregateOutput = join(bound.invocation.directory, 'stdout.log');
  writeFileSync(aggregateOutput, JSON.stringify({ ...rejected, repairOutcome: 'behavior' }));
  assert.equal((await readAggregateGoalReview(manifest, bound, bound.invocation.directory)).repairable, false);
  writeFileSync(aggregateOutput, JSON.stringify({ ...rejected, repairOutcome: 'usage' }));
  assert.equal((await readAggregateGoalReview(manifest, bound, bound.invocation.directory)).repairable, true);
  await git.command(repo, 'commit', '--allow-empty', '-m', 'concurrent target movement');
  assert.equal((await readAggregateGoalReview(manifest, bound, bound.invocation.directory)).status, 'invalid');
  writeFileSync(path, retained + ' ');
  await assert.rejects(prepareGoalOutcome(manifest, plan[1], 'goal-work'), /manifest changed/);

});
