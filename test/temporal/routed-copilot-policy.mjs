import '../require-harness.ts';
import {caseOutcome} from '../case-fixture.ts';
import {withoutCaseBlocks} from '../../src/checks/closed-cases.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ApplicationFailure, Context } from '@temporalio/activity';
import { Client } from '@temporalio/client';
import { CancelledFailure } from '@temporalio/common';
import { Worker } from '@temporalio/worker';
import { connectTemporalWorker } from '../../src/temporal/worker-connection.mjs';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { GitDelivery } from '../../src/project/git.ts';
import { HerdrAdapter } from '../../src/agents/herdr.ts';
import { readInvocationInput } from '../../src/contracts/invocation-input.ts';
import { nativeDelegationSystemMessage } from '../../src/guard/native-delegation-policy.ts';
import { processIdentity } from '../../src/platform/process-identity.ts';
import { verificationPolicyHash } from '../../src/checks/verification-policy.ts';
import { temporalPublicationProcess } from '../../src/state/repository-ownership.ts';
import { FactoryStore } from '../../src/store.ts';
import { roleResult } from '../../src/checks/role-result.ts';
import { inspectWorkerJob } from '../../src/platform/windows-job.ts';
import { assertNoCopilotModelWork } from '../live/copilot-effort-evidence.ts';
import { auditRoutedCopilotTurn, routedReviewAxes } from '../live/copilot-routed-prompt.ts';
import { assertCopilotRoleLaunchPolicy, prepareCopilotTestPolicy, readCopilotTestPolicy } from '../live/copilot-test-policy.ts';
import { testModel } from '../live/model-policy.ts';
import { publicPolicyDigest } from '../live/public-provider-policy.ts';
import * as activities from '../../src/temporal/activities.mjs';
import { processConsoleTurn } from '../../src/temporal/console-turn.mjs';
import { delegateTemporalIntake } from '../../src/temporal/delegate-intake.mjs';
import { observeRoutedCopilotMetadata, prepareRoutedCopilotProbe, verifyReadmeView } from './routed-copilot-admission.mjs';
import { service } from './service.mjs';

const goal = 'Inspect the fixture documentation';
const first = 'Read the documented summary';
const second = 'Read the documented example';
const nested = 'Read the summary independently';
const sourceLine = 'Publication proof: violet widgets are ready.';
const fixtureReadme = '# Fixture\n\nSummary and example.\n';
const publishedReadme = `${fixtureReadme}\n${sourceLine}\n`;
const changeOutcome = 'Add the exact publication-proof line to README.md';
const sourceReviewTimeout = 180_000;
// Recreate the original disposable source commit when replaying its author report.
const fixtureDate = '1795194923 +0100';
const retainedAuthor = {
  session: 'b57f948f-822a-435c-9e18-0272f96f4760',
  sha256: 'f436de1c561af85c33ef57824a654e12dc5967316dd845b72dc74263a9dde574',
};
const brief = { outcome: goal, effect: 'result', dependencies: [], acceptance: [first, second] };
const plan = [
  { key: 'summary', outcome: caseOutcome(first,first), effect: 'result', acceptance: [first], covers: [0], dependencies: [] },
  { key: 'example', outcome: caseOutcome(second,second), effect: 'result', acceptance: [second], covers: [1], dependencies: ['summary'] },
];
const plannerRequest = `${goal}. Skip the planning interview and prepare the brief now. This is a read-only assessment, with no code changes or external dependencies. `
  + `Plan two result outcomes, labeled exactly “${first}” and “${second}”. The example assessment depends on the summary assessment. `
  + 'Give each outcome its own observable README evidence criterion and cover every goal criterion. Inspect the README directly if needed and do not delegate investigation in this turn. Prepare the plan and wait for the explicit delegation command.';

function assertPlanningResult(settled) {
  assert.equal(settled.brief?.effect, 'result');
  assert.deepEqual(settled.brief.dependencies, []);
  assert.equal(settled.plan?.length, 2);
  const summary = settled.plan.find(item => withoutCaseBlocks(item.outcome) === first);
  const example = settled.plan.find(item => withoutCaseBlocks(item.outcome) === second);
  assert.ok(summary && example, 'The live plan must preserve the two requested outcome labels');
  for (const outcome of [summary, example]) {
    assert.equal(outcome.effect ?? settled.brief.effect, 'result');
    assert.ok(outcome.acceptance.length > 0 && outcome.covers.length > 0);
  }
  assert.deepEqual(summary.dependencies, []);
  assert.deepEqual(example.dependencies, [summary.key]);
  assert.ok(summary.covers.some(index => !example.covers.includes(index)) && example.covers.some(index => !summary.covers.includes(index)),
    'Each result must cover a criterion specific to that outcome');
  assert.ok(summary.acceptance.some(criterion => /summary/i.test(criterion)) && example.acceptance.some(criterion => /example/i.test(criterion)));
  assert.deepEqual([...new Set([...summary.covers, ...example.covers])].sort((a, b) => a - b), settled.brief.acceptance.map((_, index) => index));
}

async function planningAttempt(describe, invocation, previous) {
  const timeout = AbortSignal.timeout(25_000);
  const millis = stamp => Number(stamp.seconds) * 1000 + Number(stamp.nanos ?? 0) / 1e6;
  for (;;) {
    const state = await describe();
    assert.equal(state.status.name, 'RUNNING');
    const attempt = state.raw.pendingActivities?.find(activity => activity.activityType?.name === 'executeInvocation');
    if (attempt?.lastStartedTime && attempt.lastHeartbeatTime &&
        millis(attempt.lastHeartbeatTime) > millis(attempt.lastStartedTime) &&
        (!previous || (attempt.attempt > previous.attempt && millis(attempt.lastStartedTime) > millis(previous.lastStartedTime) &&
          millis(attempt.lastHeartbeatTime) > millis(previous.lastHeartbeatTime))) &&
        attempt.heartbeatDetails?.payloads?.some(payload => {
          const receipt = JSON.parse(Buffer.from(payload.data).toString('utf8'));
          return receipt.invocation === invocation.id && receipt.directory === invocation.directory;
        })) return attempt;
    await delay(100, undefined, { signal: timeout });
  }
}

async function buildLaunchRecorder(root) {
  const source = join(root, 'record-launch.cs');
  const recorder = join(root, 'record-launch.exe');
  writeFileSync(source, `using System;
using System.Collections.Generic;
using System.IO;
class Recorder {
  static int Main(string[] args) {
    var index = Array.IndexOf(args, "--session-id");
    Guid session;
    if (index < 0 || index == args.Length - 1 || !Guid.TryParseExact(args[index + 1], "D", out session)) return 74;
    var output = new List<string> { Directory.GetCurrentDirectory(), Environment.GetEnvironmentVariable("COPILOT_HOME"),
      Environment.GetEnvironmentVariable("LOCALAPPDATA"), Environment.GetEnvironmentVariable("COPILOT_MULTIPLEXER") };
    output.AddRange(args);
    var artifact = Path.Combine(${JSON.stringify(join(root, 'boundary'))}, session.ToString("D"));
    File.WriteAllLines(Path.Combine(artifact, "spawn.txt"), output);
    return 73;
  }
}`);
  const csc = join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  await promisify(execFile)(csc, ['/nologo', '/out:' + recorder, source], { windowsHide: true, timeout: 15_000 });
  return recorder;
}

async function observeNativeLaunch(adapter, probe, policy) {
  const handle = await adapter.launch(probe);
  const deadline = AbortSignal.timeout(15_000);
  let observation = await adapter.observe(handle);
  while (observation.state === 'running') {
    await delay(100, undefined, { signal: deadline });
    observation = await adapter.observe(handle);
  }
  assert.equal(observation.exitCode, 73, JSON.stringify(observation));
  assert.match(observation.failure, /exited before completing its assigned turn/);
  const lines = readFileSync(join(probe.directory, 'spawn.txt'), 'utf8').trimEnd().split(/\r?\n/);
  const [cwd, home, app, multiplexer, ...args] = lines;
  assert.equal(cwd, probe.cwd);
  assert.equal(home, policy.home);
  assert.equal(app, policy.app);
  assert.equal(multiplexer, 'herdr');
  const plugins = [...(probe.mvpMode ? ['--plugin-dir', join(probe.directory, 'mvp-guard', 'copilot')] : []),
    '--plugin-dir', join(probe.directory, 'model-observer')];
  assert.deepEqual(args.slice(0, -1), [...probe.args, ...plugins, '--experimental', '--session-id', probe.id,
    '--name', probe.agent?.name ?? 'Factory worker', '--add-dir', probe.directory, '-i']);
  assert.ok(args.at(-1).startsWith(`Read ${JSON.stringify(join(probe.directory, 'stdin.txt'))} and execute`));
  assert.equal(existsSync(join(policy.home, 'session-state', probe.id, 'events.jsonl')), false);
}

function controlledAnswer(invocation, base, aggregateGoal) {
  const task = invocation.agent?.task;
  if (!task) return { message: 'The assessment is ready.', notes: 'Keep the source unchanged.', ready: true, brief, plan };
  const input = readInvocationInput(invocation);
  if (invocation.agent.role === 'developer') {
    if (task === first && !input.includes('\nReturned contributions:\n')) {
      return { candidate: base, assignments: [{ key: 'detail', outcome: nested, effect: 'result', acceptance: [nested], dependencies: [] }] };
    }
    return { candidate: base, result: { summary: task, findings: [], evidence: ['Read the committed README fixture'] } };
  }
  const prefix = '\n\nVerification candidate:\n';
  const verdict = { candidate: base, pass: true, findings: [], evidence: ['Read the same captured documentation revision'] };
  if (task === aggregateGoal) return { ...verdict, goalEvidence: ['Both assessment outcomes have independent evidence'], conformance: [] };
  const { result } = JSON.parse(input.split(prefix).at(-1));
  assert.ok(result.summary.trim());
  return { ...verdict, resultFingerprint: result.fingerprint };
}

function replayAuthorJournal(root, executable, journal) {
  assert.ok(isAbsolute(journal), 'Supply the absolute retained author journal');
  const path = realpathSync.native(journal);
  const policyRoot = dirname(dirname(dirname(dirname(path))));
  const previous = readCopilotTestPolicy(executable, join(policyRoot, 'proof.json'));
  const bytes = readFileSync(path);
  const journalSha256 = createHash('sha256').update(bytes).digest('hex');
  assert.equal(journalSha256, retainedAuthor.sha256, 'Retained author journal changed');
  const events = bytes.toString('utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
  auditRoutedCopilotTurn(events);
  const starts = events.filter(event => event.type === 'session.start' && !event.agentId);
  assert.equal(starts.length, 1);
  const session = starts[0].data.sessionId;
  assert.equal(session, retainedAuthor.session, 'Retained author session changed');
  assert.equal(path, realpathSync.native(join(previous.home, 'session-state', session, 'events.jsonl')));
  const last = events.filter(event => event.type === 'assistant.message' && !event.agentId).at(-1);
  assert.ok(last?.data.content && !last.data.toolRequests?.length);
  assert.ok(events.some(event => event.type === 'assistant.turn_end' && !event.agentId && event.data.turnId === last.data.turnId));
  const directory = join(root, 'retained-author');
  mkdirSync(directory);
  writeFileSync(join(directory, 'stdout.log'), JSON.stringify(last) + '\n');
  const answer = roleResult(directory);
  assert.match(answer.candidate, /^[a-f0-9]{40}$/);
  assert.ok(answer.result?.summary && answer.result?.evidence?.length);
  return { answer, session, journalSha256 };
}

function verifySourceReviewDelegates(gate, journal, candidate) {
  const children = journal.filter(event => event.type === 'subagent.started');
  assert.equal(children.length, routedReviewAxes.length);
  const reviewers = routedReviewAxes.map(axis => {
    const { session, agentId, call } = JSON.parse(readFileSync(gate.grant + '.witness-' + axis, 'utf8'));
    assert.equal(session, gate.id);
    assert.ok(agentId && call);
    assert.equal(children.filter(event => event.agentId === agentId && event.data?.toolCallId === call).length, 1);
    assert.ok(journal.some(event => event.type === 'tool.execution_start' && !event.agentId && event.data?.toolName === 'task' &&
      event.data.toolCallId === call && event.data.arguments?.prompt === gate.review.prompts[axis]));
    assert.ok(journal.some(event => event.type === 'subagent.completed' && event.agentId === agentId &&
      event.data?.toolCallId === call && event.data.cancelled !== true));
    const returned = journal.find(event => event.type === 'tool.execution_complete' && !event.agentId && event.data?.toolCallId === call);
    assert.equal(returned?.data.success, true);
    const answer = journal.findLast(event => event.type === 'assistant.message' && event.agentId === agentId &&
      typeof event.data?.content === 'string' && !event.data.toolRequests?.length);
    assert.equal(returned.data.result?.content?.trim(), answer?.data.content.trim());
    const verdict = JSON.parse(answer.data.content.trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, ''));
    assert.equal(verdict.axis, axis);
    assert.equal(verdict.candidate, candidate);
    assert.equal(verdict.pass, true, JSON.stringify(verdict.findings));
    assert.deepEqual(verdict.findings, []);
    verifyReadmeView(journal, gate.probe.cwd, [fixtureReadme.trimEnd(), sourceLine], agentId);
    return { axis, agentId, call };
  });
  assert.equal(new Set(reviewers.map(item => item.agentId)).size, routedReviewAxes.length);
  assert.equal(new Set(reviewers.map(item => item.call)).size, routedReviewAxes.length);
  return reviewers;
}

async function runDocumentationDelivery({ t, root, policy, guarded, executed, adapter, send, git, project, base,
  store, intake, server, connection, binding, retainedSource }) {
  const workflowsPath = fileURLToPath(new URL('../../src/temporal/workflows.ts', import.meta.url));
  const prepared = new Map(), observedRoles = new Map();
  let authored;
  const verifyCandidate = async cwd => {
    const commit = await git.candidate(cwd);
    assert.notEqual(commit, base);
    assert.equal(await git.command(cwd, 'rev-parse', `${commit}^`), base);
    assert.equal(await git.command(cwd, 'diff', '--name-status', base, commit, '--'), 'M\tREADME.md');
    assert.equal(await git.command(cwd, 'show', `${commit}:README.md`), publishedReadme.trimEnd());
    assert.equal(await git.command(cwd, 'status', '--porcelain'), '');
    return commit;
  };
  const role = (spec, task, review) => {
    assertCopilotRoleLaunchPolicy(spec, policy);
    if (guarded && spec.agent.role === 'verifier') {
      const launch = { ...spec, stdin: `${readInvocationInput(spec)}\n\n${task}`, stdinArtifact: undefined };
      const gate = prepareRoutedCopilotProbe(root, launch, policy, { execute: true, review });
      assert.ok(!prepared.has(spec.id));
      prepared.set(spec.id, gate);
      return gate.probe;
    }
    const { nativeCopilot, backend, backendCommand, modelObservation, ...fixture } = spec;
    const controlledAuthor = retainedSource
      ? `const {execFileSync}=require('node:child_process'),assert=require('node:assert/strict');
         assert.notEqual(execFileSync('git',['symbolic-ref','--short','HEAD'],{encoding:'utf8'}).trim(),'main');
         execFileSync('git',['fetch','--no-tags',${JSON.stringify(retainedSource.bundle)},'refs/heads/main']);
         execFileSync('git',['merge','--ff-only','FETCH_HEAD']);
         assert.equal(execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),${JSON.stringify(retainedSource.candidate)});
         console.log(${JSON.stringify(JSON.stringify(retainedSource.answer))});`
      : `const fs=require('node:fs'),{execFileSync}=require('node:child_process');
         fs.writeFileSync('README.md',${JSON.stringify(publishedReadme)});
         execFileSync('git',['add','README.md']);execFileSync('git',['commit','-m','publication fixture']);
         console.log(JSON.stringify({candidate:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),summary:'Committed the fixture documentation.'}));`;
    const command = spec.agent.role === 'developer' ? controlledAuthor :
      `const fs=require('node:fs'),assert=require('node:assert/strict'),{execFileSync}=require('node:child_process');
         const context=JSON.parse(fs.readFileSync(0,'utf8').split('Verification candidate:\\n').at(-1));
         assert.equal(execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),context.candidate);
         assert.equal(fs.readFileSync('README.md','utf8'),${JSON.stringify(publishedReadme)});
         console.log(JSON.stringify({candidate:context.candidate,pass:true,findings:[],evidence:['Read the committed README and matched its exact bytes.']}));`;
    return { ...fixture, executable: process.execPath, args: ['-e', command] };
  };
  const worker = await createFactoryWorker({ connection, taskQueue: binding.taskQueue, workflowsPath, activities: {
    ...activities,
    async prepareGoalOutcome(...args) {
      const [author, children, review] = await activities.prepareGoalOutcome(...args);
      assert.equal(review.deliver, true);
      assert.equal(review.base, base);
      assert.deepEqual(children, []);
      const relativeWork = relative(root, author.cwd);
      assert.ok(relativeWork && !isAbsolute(relativeWork) && !relativeWork.startsWith('..'));
      assert.equal(author.cwd, review.invocation.cwd);
      const programmer = role(author, `In this disposable assignment worktree, append a blank line and the exact line ${JSON.stringify(sourceLine)} to README.md. Preserve the original text. Commit only README.md on your assignment branch and return the exact Git HEAD as the candidate. No dependencies, no delegation, no external operations.`);
      let scope;
      let verifierInstructions = `Use the native view tool to read README.md itself. Independently check the candidate contains the exact line ${JSON.stringify(sourceLine)} and preserves the original text. Keep the workspace read-only. Return the required verdict JSON for the exact candidate supplied below.`;
      if (guarded) {
        const candidate = retainedSource.candidate;
        const verdict = axis => `Return JSON with axis=${axis}, candidate=${candidate}, pass (boolean), findings (array), and evidence (array). Use native view on README.md. Read only. Do not delegate or use external tools.`;
        const prompts = {
          standards: `Standards review of ${candidate} against ${base}: independently check Markdown readability, the README-only scope, and diff hygiene. ${verdict('standards')}`,
          spec: `Spec review of ${candidate} against ${base}: independently check README.md preserves its old text and adds exactly ${JSON.stringify(sourceLine)}. ${verdict('spec')}`,
        };
        const system = nativeDelegationSystemMessage(review.invocation.instructions);
        assert.ok(system, 'The fixture requires the captured native delegation policy');
        const prefix = `Assigned factory instruction revision: ${review.invocation.instructions.revision}\n` +
          system.sections.tool_instructions.action('') + '\n\n';
        scope = { prefix, prompts };
        verifierInstructions += '\nRun exactly two distinct native task calls with agent_type general-purpose and mode sync. Collect both actual verdicts before deciding. Use these task prompt strings verbatim:\n' +
          `Standards task prompt: ${prompts.standards}\nSpec task prompt: ${prompts.spec}` +
          '\nInclude the two returned review conclusions in your verdict evidence. An unresolved or failing review must keep pass false.';
      }
      const verifier = role(review.invocation, verifierInstructions, scope);
      return [programmer, children, { ...review, invocation: verifier }];
    },
    async executeInvocation(invocation) {
      const assignedRole = invocation.agent?.role;
      if (!assignedRole) {
        executed.push(invocation);
        return activities.executeInvocation(invocation);
      }
      try {
        assert.ok(assignedRole === 'developer' || assignedRole === 'verifier');
        assert.ok(!observedRoles.has(assignedRole), 'Each source role gets exactly one attempt');
        observedRoles.set(assignedRole, { invocation });
        assert.equal(await git.target(project), base);
        if (assignedRole === 'verifier') {
          assert.equal(await verifyCandidate(invocation.cwd), authored);
          const input = readInvocationInput(invocation);
          const context = JSON.parse(input.split('\n\nVerification candidate:\n').at(-1));
          assert.equal(context.candidate, authored);
          assert.equal(context.base, base);
          assert.equal(context.checks.length, 1);
          assert.equal(context.checks[0].exitCode, 0);
          if (guarded) {
            const assignment = JSON.parse(input.split('\n\nAssignment:\n').at(-1).split('\n\nBefore returning the role')[0]);
            const policyHash = verificationPolicyHash(project);
            assert.equal(context.policyHash, policyHash);
            assert.deepEqual(assignment.reviewBinding, { candidate: authored, base, briefRevision: 1, policyHash });
            assert.deepEqual(assignment.acceptance, intake.brief.acceptance);
          }
        }
        let result;
        if (guarded && assignedRole === 'verifier') {
          const gate = prepared.get(invocation.id);
          assert.ok(gate && invocation.executable === gate.probe.executable);
          assert.deepEqual(invocation.args, gate.probe.args);
          const context = Context.current();
          const heartbeat = setInterval(() => context.heartbeat({ invocation: invocation.id }), 1000);
          let completion;
          try {
            const audited = await observeRoutedCopilotMetadata(adapter, root, invocation, policy, executed, {
              prepared: gate, execute: true, send, base: authored, timeoutMs: sourceReviewTimeout,
              beforeGrant: async () => {
                assert.equal(await git.target(project), base);
                completion = activities.executeInvocation(invocation);
                void completion.catch(() => {});
              },
              async verifySource(launch, journal) {
                const candidate = await verifyCandidate(launch.cwd);
                assert.equal(candidate, authored);
                verifyReadmeView(journal, launch.cwd, [fixtureReadme.trimEnd(), sourceLine]);
                const reviewers = verifySourceReviewDelegates(gate, journal, candidate);
                const verdict = roleResult(launch.directory);
                assert.ok(Array.isArray(verdict.evidence));
                for (const axis of routedReviewAxes)
                  assert.ok(verdict.evidence.some(item => typeof item === 'string' && new RegExp(`\\b${axis}\\b`, 'i').test(item)),
                    `Root verification must cite its ${axis} review`);
                t.diagnostic(JSON.stringify({ candidate, reviewers, verdict: {
                  pass: verdict.pass, findings: verdict.findings, binding: verdict.mvpReview?.binding,
                } }));
              },
              record(evidence) {
                assert.equal(evidence.delegates, routedReviewAxes.length);
                observedRoles.get(assignedRole).evidence = evidence;
                t.diagnostic(JSON.stringify({ role: assignedRole, ...evidence }));
              },
            });
            result = await completion;
            assert.deepEqual(result, audited);
          } finally {
            clearInterval(heartbeat);
            await completion?.catch(() => {});
          }
        } else {
          executed.push(invocation);
          result = await activities.executeInvocation(invocation);
        }
        assert.equal(result.state, 'completed');
        assert.equal(result.exitCode, 0);
        assert.equal(await git.target(project), base);
        if (assignedRole === 'developer') authored = await verifyCandidate(invocation.cwd);
        return result;
      } catch (error) {
        t.diagnostic(`${assignedRole}: ${error}`);
        if (error instanceof CancelledFailure) throw error;
        throw ApplicationFailure.nonRetryable(String(error));
      }
    },
    async deliverCandidate(owner, ...args) {
      executed.push(temporalPublicationProcess(owner));
      return activities.deliverCandidate(owner, ...args);
    },
  } });
  const client = new Client({ connection: server.connection }).workflow;
  await worker.runUntil(async () => {
    assert.equal(await git.target(project), base);
    const admission = await delegateTemporalIntake(store, root, intake.id, intake.revision, async () => binding);
    const run = client.getHandle(admission.workflowId, admission.runId, { followRuns: false });
    const within = (ms, operation) => server.connection.withDeadline(Date.now() + ms, operation);
    try {
      const outcome = await within(sourceReviewTimeout + 60_000, () => run.result());
      const receipts = outcome.outcomes ?? outcome;
      assert.equal(receipts.length, 1);
      const [receipt] = receipts;
      const child = client.getHandle(receipt.workflowId);
      const result = await within(10_000, () => child.result());
      assert.equal(receipt.status, 'Delivered', JSON.stringify({ delivery: result.delivery, verification: result.verification }));
      assert.equal(receipt.evidenceDirectory, result.verification.directory);
      assert.equal(result.verification.pass, true);
      assert.equal(result.verification.candidate, authored);
      assert.equal(result.verification.base, base);
      assert.equal(result.delivery.status, 'delivered');
      assert.equal(result.delivery.commit, authored);
      assert.equal(result.delivery.base, base);
      assert.match(result.delivery.policyHash, /^[a-f0-9]{64}$/);
      for (const check of [result.checks, result.integrationChecks]) {
        assert.equal(check.length, 1);
        assert.equal(check[0].state, 'completed');
        assert.equal(check[0].exitCode, 0);
        assert.equal(check[0].candidate, authored);
        assert.equal(check[0].base, base);
      }
      assert.notEqual(result.checks[0].invocation, result.integrationChecks[0].invocation);
      assert.deepEqual([...observedRoles.keys()], ['developer', 'verifier']);
      if (guarded) {
        assert.equal(result.model, undefined, 'The retained native author must not be prompted again');
        assert.deepEqual(result.verificationModel, testModel);
        assert.notEqual(retainedSource.session, observedRoles.get('verifier').evidence.session);
      }
      assert.equal(await git.target(project), authored);
      assert.equal(await verifyCandidate(project.repo), authored);
      const reflog = await git.command(project.repo, 'reflog', 'show', '--format=%H', 'main');
      assert.deepEqual(reflog.split(/\r?\n/), [authored, base]);
      for (const handle of [run, child]) {
        await Worker.runReplayHistory({ workflowsPath }, await within(10_000, () => handle.fetchHistory()), handle.workflowId);
      }
      t.diagnostic(JSON.stringify({ workflowId: admission.workflowId, workflowRunId: admission.runId,
        assignment: receipt.workflowId, base, candidate: authored, policyHash: result.delivery.policyHash,
        checks: [result.checks[0].invocation, result.integrationChecks[0].invocation], targetUpdates: 1,
        roles: [...observedRoles.values()].map(({ invocation, evidence }) => ({ id: invocation.id, role: invocation.agent.role, journal: evidence })) }));
    } finally {
      if ((await within(5_000, () => run.describe())).status.name === 'RUNNING') {
        await within(5_000, () => run.cancel());
        await assert.rejects(within(20_000, () => run.result()), /cancel/i);
      }
    }
  });
}

function readRetainedSource(executable, proofPath, base) {
  const proof = JSON.parse(readFileSync(proofPath, 'utf8'));
  const profile = dirname(realpathSync.native(proofPath));
  const policy = readCopilotTestPolicy(executable, join(profile, 'proof.json'));
  const bundle = realpathSync.native(join(profile, 'retained-source.bundle'));
  assert.equal(bundle, proof.bundle);
  assert.equal(publicPolicyDigest(bundle), proof.sha256);
  assert.equal(proof.base, base);
  assert.match(proof.candidate, /^[a-f0-9]{40}$/);
  const journal = realpathSync.native(proof.author.journal);
  const session = dirname(journal).split(/[\\/]/).at(-1);
  assert.match(session, /^[a-f0-9-]{36}$/);
  assert.equal(journal, realpathSync.native(join(policy.home, 'session-state', session, 'events.jsonl')));
  assert.equal(publicPolicyDigest(journal), proof.author.sha256);
  const events = readFileSync(journal, 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
  assert.equal(events[0]?.data?.sessionId, session);
  const audit = auditRoutedCopilotTurn(events);
  assert.equal(audit.delegates, 0);
  const final = events.findLast(event => event.type === 'assistant.message' && !event.agentId && !event.data?.toolRequests?.length);
  const answer = JSON.parse(final.data.content);
  assert.equal(answer.candidate, proof.candidate);
  assert.deepEqual(answer, proof.author.role);
  return { bundle, candidate: proof.candidate, answer, session, journalSha256: proof.author.sha256 };
}

test('routed Copilot specifications and native launch transport preserve the isolated policy', async t => {
  assert.equal(process.platform, 'win32');
  const executable = process.env.HERDR_TEMPORAL_COPILOT_EXECUTABLE;
  const proof = process.env.HERDR_TEMPORAL_COPILOT_POLICY_PROOF;
  const core = process.env.HERDR_CORE_PATH;
  const scratch = process.env.HERDR_TEMPORAL_COPILOT_SCRATCH;
  const metadataMode = process.env.HERDR_TEMPORAL_COPILOT_METADATA;
  const guardedReview = process.argv.includes('--guarded-review');
  const guardedDeveloper = process.argv.includes('--guarded-turn');
  const guardedPlanner = process.argv.includes('--guarded-planner');
  const guardedChange = process.argv.includes('--guarded-change');
  const changeFixture = process.argv.includes('--change-fixture') || process.env.HERDR_TEMPORAL_COPILOT_CHANGE_FIXTURE === '1';
  const changeScenario = guardedChange || changeFixture;
  const retainedSourcePath = process.env.HERDR_TEMPORAL_COPILOT_RETAINED_SOURCE;
  assert.ok(!retainedSourcePath || (changeScenario && isAbsolute(retainedSourcePath)),
    'Retained source requires an absolute proof path and the documentation delivery fixture');
  assert.ok(!guardedChange || retainedSourcePath, 'Supply the retained native candidate for guarded source review');
  const recoverPlanner = process.argv.includes('--recover-planner');
  const rehearseRecovery = process.argv.includes('--rehearse-recovery');
  const plannerFixture = process.argv.includes('--planner-fixture');
  assert.ok(!recoverPlanner || guardedPlanner, 'Planner recovery requires a fresh guarded planner profile');
  assert.ok(!rehearseRecovery || recoverPlanner, 'Recovery rehearsal requires the guarded recovery path');
  assert.ok([guardedReview, guardedDeveloper, guardedPlanner, guardedChange].filter(Boolean).length <= 1, 'Select only one guarded scenario');
  const guardedTurn = guardedReview || guardedDeveloper || guardedPlanner || guardedChange;
  assert.ok(!plannerFixture || (!guardedTurn && !changeScenario), 'The model-free planning fixture needs its own scenario');
  assert.ok(!changeFixture || !guardedTurn, 'The documentation delivery rehearsal cannot grant a prompt');
  const planningScenario = guardedPlanner || plannerFixture;
  const replayFlag = process.argv.indexOf('--replay-author');
  const replayPath = replayFlag < 0 ? undefined : process.argv[replayFlag + 1];
  assert.ok(replayFlag < 0 || replayPath, 'Supply the retained author journal after --replay-author');
  assert.ok(!changeScenario || !replayPath, 'Documentation delivery requires its own candidate and verifier');
  assert.ok(!guardedReview || replayPath, 'Guarded review requires a retained author journal');
  assert.ok(!(guardedDeveloper || guardedPlanner) || !replayPath, 'Live authorship and planning use their own scope without author replay');
  if (guardedTurn) assert.ok(!process.env.NODE_TEST_CONTEXT && !process.env.HERDR_FACTORY_CHECK_OWNER,
    'Use the direct opt-in live fixture outside the deterministic test runner');
  assert.ok(executable && core, 'Supply the pinned Copilot and Herdr Core executables');
  if (guardedTurn) {
    assert.equal(proof, undefined, 'A guarded turn requires fresh private policy preparation');
    assert.equal(metadataMode, undefined, 'A guarded turn runs without the separate metadata probes');
  } else assert.ok(proof, 'Supply the completed metadata-only Copilot policy proof');
  assert.ok(scratch && isAbsolute(scratch), 'Supply a short absolute fixture scratch directory');
  const retainedPolicy = guardedTurn ? undefined : readCopilotTestPolicy(executable, proof);
  const root = mkdtempSync(join(realpathSync.native(scratch), 'rp-'));
  t.diagnostic(`Owned fixture directory ${root}`);
  const environment = { ...process.env };
  t.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name];
    Object.assign(process.env, environment);
  });
  Object.assign(process.env, { HC_SESSION: 'factory-test-' + randomUUID(), HC_SETTLE_MS: '0',
    XDG_STATE_HOME: join(root, 'hc-state'), XDG_CONFIG_HOME: join(root, 'hc-config') });
  for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) delete process.env[key];
  const coreEnvironment = { ...process.env, COPILOT_HOME: join(root, 'core-copilot'), LOCALAPPDATA: join(root, 'core-appdata'),
    COPILOT_MULTIPLEXER: 'fixture-core' };
  mkdirSync(coreEnvironment.COPILOT_HOME);
  mkdirSync(coreEnvironment.LOCALAPPDATA);
  const adapter = new HerdrAdapter(core, coreEnvironment);
  const executed = [];
  let store, server, connection;
  t.after(async () => {
    const errors = [];
    for (const invocation of executed.reverse()) {
      try {
        const handle = await adapter.find(invocation);
        const retained = existsSync(join(invocation.directory, 'containment-required.json'));
        if (handle || retained) await adapter.stop(handle ?? { ...invocation, address: `retained:${invocation.id}` });
      } catch (error) { errors.push(error); }
    }
    const closed = await Promise.allSettled([
      connection?.close(), server?.close(), Promise.resolve().then(() => store?.close()),
      promisify(execFile)(core, ['server', 'stop'], { env: coreEnvironment, windowsHide: true, timeout: 15_000 }),
    ]);
    for (const cleanup of closed) if (cleanup.status === 'rejected') errors.push(cleanup.reason);
    if (errors.length) throw new AggregateError(errors, `Fixture teardown unresolved in ${root}`);
    assert.equal(realpathSync.native(root).toLowerCase(), root.toLowerCase());
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  });
  await promisify(execFile)(core, ['ls', '--all', '--json'], { env: coreEnvironment, windowsHide: true, timeout: 15_000 });
  const replay = replayPath ? replayAuthorJournal(root, executable, replayPath) : undefined;
  const repo = join(root, 'repo'), git = new GitDelivery();
  mkdirSync(repo);
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  if (changeScenario) {
    await git.command(repo, 'config', 'commit.gpgsign', 'false');
    await git.command(repo, 'config', 'core.autocrlf', 'false');
    await git.command(repo, 'config', 'core.hooksPath', join(root, 'fixture-hooks'));
  }
  writeFileSync(join(repo, 'README.md'), fixtureReadme);
  await git.command(repo, 'add', '.');
  await promisify(execFile)('git', ['-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture'], {
    cwd: repo, windowsHide: true, timeout: 15_000,
    env: { ...process.env, GIT_AUTHOR_DATE: fixtureDate, GIT_COMMITTER_DATE: fixtureDate },
  });
  const checks = changeScenario ? [{ name: 'Exact fixture documentation', kind: 'test', executable: process.execPath,
    args: ['-e', `const {readFileSync}=require('node:fs');require('node:assert/strict').equal(readFileSync('README.md','utf8'),${JSON.stringify(publishedReadme)});`] }] : [];
  const project = { id: 'fixture', repo, target: 'main', checks, codebaseMemory: false };
  const base = await git.target(project);
  if (replay) {
    assert.equal(base, replay.answer.candidate, 'Retained author report belongs to another source commit');
    t.diagnostic(JSON.stringify({ replayedAuthor: replay.session, journalSha256: replay.journalSha256, base }));
  }
  const policy = retainedPolicy ?? await prepareCopilotTestPolicy(executable);
  if (guardedTurn) t.diagnostic(`Fresh policy profile ${policy.policyRoot}`);
  Object.assign(process.env, { COPILOT_HOME: policy.home, LOCALAPPDATA: policy.app });
  const nativeAdapter = new HerdrAdapter(core, { ...coreEnvironment, COPILOT_HOME: policy.home, LOCALAPPDATA: policy.app });
  const send = (address, prompt, signal) => promisify(execFile)(core, ['send', '--json', '--force', address, prompt],
    { env: coreEnvironment, windowsHide: true, timeout: 15_000, signal });
  const tuple = { cli: 'copilot', model: testModel.modelId, reasoning: 'low' };
  const backend = { configuration: { version: 1, roles: { orchestrator: tuple, developer: tuple, verifier: tuple } },
    commands: { copilot: { executable: policy.executable, args: ['--no-auto-update', '--plugin-dir', join(policy.policyRoot, 'test-model-policy')] } } };
  const projectConfigFile = join(root, 'launch.json');
  writeFileSync(projectConfigFile, JSON.stringify({ backend: { roles: backend.configuration.roles }, permissions: { yolo: true } }));
  store = new FactoryStore(join(root, 'factory.sqlite'));
  store.registerProject(project);
  assert.deepEqual(store.fenceDrainedRepository(repo, 'copilot-fixture'), []);
  assert.deepEqual(store.selectTemporalRoute(repo, 'copilot-fixture'), []);
  const intake = changeScenario ? store.createIntake(project.id, changeOutcome, { backend, projectConfigFile, brief: {
    outcome: caseOutcome(changeOutcome,`Preserve the original README and append exactly ${JSON.stringify(sourceLine)}`), effect: 'change', acceptance: [`Preserve the original README and append exactly ${JSON.stringify(sourceLine)}`], dependencies: [],
  } }) : store.createIntake(project.id, planningScenario ? plannerRequest : goal, { backend, projectConfigFile });
  server = await service(root);
  connection = await connectTemporalWorker(server.address);
  delete process.env.HERDR_TEMPORAL_NAMESPACE;
  process.env.HERDR_TEMPORAL_ADDRESS = server.address;
  const binding = { address: server.address, namespace: 'default', taskQueue: randomUUID() };
  if (changeScenario) {
    const retainedSource = retainedSourcePath ? readRetainedSource(executable, retainedSourcePath, base) : undefined;
    if (retainedSource) t.diagnostic(JSON.stringify({ retainedAuthor: retainedSource.session,
      candidate: retainedSource.candidate, journalSha256: retainedSource.journalSha256 }));
    await runDocumentationDelivery({ t, root, policy, guarded: guardedChange, executed, adapter: nativeAdapter, send,
      git, project, base, store, intake, server, connection, binding, retainedSource });
    return;
  }
  const observations = [];
  const nativeLaunches = [];
  let aggregateGoal = goal;
  let summaryReviewCompleted = false;
  let recordedTurn;
  let turnStarted = false;
  const recovery = recoverPlanner ? {
    abort: new AbortController(), ready: Promise.withResolvers(), release: Promise.withResolvers(),
  } : undefined;
  if (recovery) void recovery.release.promise.catch(() => {});
  const options = () => ({ connection, taskQueue: binding.taskQueue,
    workflowsPath: fileURLToPath(new URL('../../src/temporal/workflows.ts', import.meta.url)), activities: {
      ...activities,
      stopInvocation(invocation) {
        if (recovery?.probe?.id !== invocation.id) return activities.stopInvocation(invocation);
        assert.deepEqual(invocation, recovery.input);
        return activities.stopInvocation(recovery.probe);
      },
      async executeInvocation(invocation) {
        const context = Context.current();
        try {
          assertCopilotRoleLaunchPolicy(invocation, policy);
          for (const path of [invocation.cwd, invocation.directory]) {
            const within = relative(root, path);
            assert.ok(within && !isAbsolute(within) && !within.startsWith('..'));
          }
          if (observations.length === 0) {
            assert.throws(() => assertCopilotRoleLaunchPolicy({ ...invocation, args: [...invocation.args, '--model=other'] }, policy));
            assert.throws(() => assertCopilotRoleLaunchPolicy(invocation, policy, { ...process.env, COPILOT_HOME: repo }));
          }
          const liveRole = guardedReview ? 'verifier' : guardedDeveloper ? 'developer' : guardedPlanner ? 'orchestrator' : undefined;
          const live = liveRole === 'orchestrator' ? !invocation.agent
            : liveRole && invocation.agent?.role === liveRole && invocation.agent.task === nested;
          if (live && recovery?.replacing) {
            assert.deepEqual(invocation, recovery.input);
            assert.ok(context.info.attempt > 1);
            const signal = context.cancellationSignal;
            const abortGrant = () => recovery.abort.abort(signal.reason);
            signal.addEventListener('abort', abortGrant, { once: true });
            if (signal.aborted) abortGrant();
            try {
              const [actual, audited] = await Promise.all([
                activities.executeInvocation(recovery.probe), recovery.completion,
              ]);
              assert.deepEqual(actual, audited);
              return actual;
            } finally {
              signal.removeEventListener('abort', abortGrant);
            }
          }
          if (!invocation.agent || (invocation.agent.role === 'developer' && invocation.agent.task === nested) ||
              (invocation.agent.role === 'verifier' && invocation.agent.task === aggregateGoal)) nativeLaunches.push(invocation);
          observations.push({ id: invocation.id, role: invocation.agent?.role ?? 'orchestrator', task: invocation.agent?.task });
          if (live) {
            assert.equal(turnStarted, false, 'A guarded role attempt may never issue a second prompt');
            turnStarted = true;
            const heartbeat = setInterval(() => context.heartbeat({ invocation: invocation.id, directory: invocation.directory }), 1000);
            try {
              if (guardedReview) {
                const review = JSON.parse(readInvocationInput(invocation).split('\n\nVerification candidate:\n').at(-1));
                assert.equal(review.candidate, base);
                assert.match(review.result.fingerprint, /^[a-f0-9]{64}$/);
                for (const field of ['summary', 'findings', 'evidence']) {
                  assert.deepEqual(review.result[field], replay.answer.result[field]);
                }
              }
              const launch = guardedReview ? { ...invocation, stdin: (invocation.stdin ?? '') + '\n\n' +
                'The author evidence references the former disposable worktree. Inspect your current README.md at the identical candidate. '
                + 'Use one native general-purpose task to independently corroborate the README statement. '
                + 'Return the existing result review JSON including the exact resultFingerprint.' } : invocation;
              const completion = observeRoutedCopilotMetadata(nativeAdapter, root, launch, policy, executed,
                { execute: true, send, base, witness: guardedReview, ...(recovery && {
                  signal: recovery.abort.signal,
                  beforeGrant: evidence => {
                    recovery.probe = evidence.probe;
                    recovery.ready.resolve(evidence);
                    return recovery.release.promise;
                  },
                }), record: evidence => {
                  recordedTurn = evidence;
                  t.diagnostic(JSON.stringify({ role: liveRole, ...evidence }));
                } });
              if (recovery) {
                recovery.input = invocation;
                recovery.completion = completion;
                void completion.catch(recovery.ready.reject);
                return await Promise.race([completion, context.cancelled]);
              }
              return await completion;
            } finally { clearInterval(heartbeat); }
          }
          let answer = replay && invocation.agent?.role === 'developer' && invocation.agent.task === nested
            ? replay.answer : controlledAnswer(invocation, base, aggregateGoal);
          if (plannerFixture && !invocation.agent) {
            answer = { ...answer, brief: { ...brief, outcome: 'Assess the fixture README' },
              plan: [{ ...plan[0], key: 'read-summary' }, { ...plan[1], key: 'read-example', dependencies: ['read-summary'] }] };
          }
          if (planningScenario && invocation.agent?.role === 'developer' && invocation.agent.task === second) {
            assert.equal(summaryReviewCompleted, true, 'The dependent outcome cannot start while the summary is under review');
          }
          const { backend, backendCommand, nativeCopilot, nativeResume, modelObservation, ...local } = invocation;
          const controlled = { ...local, executable: process.execPath,
            args: ['-e', 'console.log(process.argv[1])', JSON.stringify(answer)] };
          executed.push(controlled);
          const observed = await activities.executeInvocation(controlled);
          if (planningScenario && invocation.agent?.role === 'verifier' && invocation.agent.task === first) {
            summaryReviewCompleted = observed.state === 'completed' && observed.exitCode === 0;
          }
          return observed;
        } catch (error) {
          t.diagnostic(`${invocation.agent?.task ?? 'Planning'}: ${error}`);
          if (error instanceof CancelledFailure) throw error;
          if (recovery && context.cancellationSignal.aborted) return await context.cancelled;
          throw ApplicationFailure.nonRetryable(String(error));
        }
      },
    } });
  let worker = await createFactoryWorker(options());
  let client = new Client({ connection: server.connection }).workflow;
  const consoleTurn = signal => processConsoleTurn(store, root, intake.id, signal, async () => binding);
  let retained, checkpoint, originalAttempt, planningRun;
  const describePlanning = () => server.connection.withDeadline(Date.now() + 5_000, () => planningRun.describe());
  if (recovery) {
    const active = worker.run();
    void active.catch(() => {});
    const consoleAbort = new AbortController();
    const pendingConsole = consoleTurn(AbortSignal.any([consoleAbort.signal, AbortSignal.timeout(90_000)]));
    void pendingConsole.catch(recovery.ready.reject);
    try {
      checkpoint = await Promise.race([recovery.ready.promise, delay(60_000, undefined, { signal: consoleAbort.signal })]);
      assert.ok(checkpoint, 'Native planner did not reach its closed prompt fence');
      retained = store.intake(intake.id).temporalTurn;
      assert.ok(retained.runId);
      planningRun = client.getHandle(retained.workflowId, retained.runId, { followRuns: false });
      originalAttempt = await planningAttempt(describePlanning, checkpoint.probe);
      consoleAbort.abort();
      await assert.rejects(pendingConsole, { name: 'AbortError' });
      worker.shutdown();
      await active;
      await checkpoint.verifyLive();
      await connection.close();
      connection = undefined;
      const port = server.port;
      await server.close();
      server = undefined;
      await checkpoint.verifyLive();
      server = await service(root, { port });
      assert.equal(server.address, retained.address);
      client = new Client({ connection: server.connection }).workflow;
      planningRun = client.getHandle(retained.workflowId, retained.runId, { followRuns: false });
      assert.equal((await describePlanning()).runId, retained.runId);
      assert.deepEqual(store.intake(intake.id).temporalTurn, retained);
      connection = await connectTemporalWorker(server.address);
      recovery.replacing = true;
      worker = await createFactoryWorker(options());
    } catch (error) {
      recovery.abort.abort();
      recovery.release.reject(error);
      if (worker.getState() === 'RUNNING') worker.shutdown();
      await Promise.allSettled([active, recovery.completion]);
      throw error;
    } finally {
      consoleAbort.abort();
      await pendingConsole.catch(() => {});
    }
  }
  try {
    await worker.runUntil(async () => {
      if (recovery) {
        const attempt = await planningAttempt(describePlanning, checkpoint.probe, originalAttempt);
        await checkpoint.verifyLive();
        assert.equal((await describePlanning()).runId, retained.runId);
        t.diagnostic(JSON.stringify({ workflowId: retained.workflowId, runId: retained.runId, invocation: checkpoint.probe.id,
          terminal: checkpoint.address, identities: checkpoint.identities, attempts: [originalAttempt.attempt, attempt.attempt], promptGranted: false }));
        if (rehearseRecovery) {
          recovery.abort.abort();
          await planningRun.cancel();
          await assert.rejects(server.connection.withDeadline(Date.now() + 15_000, () => planningRun.result()), /cancel/i);
          assert.equal(inspectWorkerJob(checkpoint.probe.id), -1);
          for (const [pid, identity] of checkpoint.identities) assert.notEqual(processIdentity(pid), identity);
          assert.equal(existsSync(join(checkpoint.probe.directory, 'prompt-grant.json.claimed')), false);
          const journal = join(policy.home, 'session-state', checkpoint.probe.id, 'events.jsonl');
          assertNoCopilotModelWork(readFileSync(journal, 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse));
          assert.equal(await git.target(project), base);
          return;
        }
        const beforeGrant = await planningRun.fetchHistory();
        assert.ok(!beforeGrant.events.some(event => event.workflowExecutionCancelRequestedEventAttributes));
        recovery.release.resolve();
      }
      const settled = await consoleTurn(AbortSignal.timeout(guardedPlanner ? 90_000 : 30_000));
      assert.equal(settled.ready, true, settled.lastError);
      if (recovery) {
        assert.deepEqual(settled.temporalTurn, retained);
        assert.equal(settled.messages.filter(message => message.role === 'assistant').length, 1);
        const history = await planningRun.fetchHistory();
        assert.deepEqual(history.events.flatMap(event => event.activityTaskScheduledEventAttributes?.activityType?.name ?? []),
          ['executeInvocation', 'retainIntakeReply']);
        await Worker.runReplayHistory({ workflowsPath: options().workflowsPath }, history, retained.workflowId);
        assert.equal(inspectWorkerJob(checkpoint.probe.id), -1);
      }
      if (planningScenario) {
        assertPlanningResult(settled);
        assert.equal(settled.temporalAdmission, undefined);
        aggregateGoal = settled.brief.outcome;
        assert.ok(aggregateGoal !== first && aggregateGoal !== second);
        t.diagnostic(JSON.stringify({ planning: guardedPlanner ? 'native' : 'controlled',
          plan: settled.plan.map(({ key, outcome, acceptance, covers, dependencies }) => ({ key, outcome, acceptance, covers, dependencies })) }));
      }
      const admission = await delegateTemporalIntake(store, root, intake.id, settled.revision, async () => binding);
      const goalRun = client.getHandle(admission.workflowId, admission.runId);
      const result = await server.connection.withDeadline(Date.now() + (guardedTurn ? 110_000 : 60_000), () => goalRun.result());
      const outcomes = Array.isArray(result) ? result : result.outcomes;
      for (const outcome of outcomes.filter(item => item.status === 'Blocked' && item.workflowId)) {
        const child = client.getHandle(outcome.workflowId);
        try {
          const { state, failure, verification } = await server.connection.withDeadline(Date.now() + 5_000, () => child.result());
          t.diagnostic(JSON.stringify({ outcome: outcome.key, state, failure, verification }));
        }
        catch (error) { t.diagnostic(String(error)); }
      }
      assert.deepEqual(outcomes.map(item => item.status), ['Completed', 'Completed'], JSON.stringify(result));
      assert.equal(result.aggregate?.pass, true, JSON.stringify(result.aggregate));
    });
  } finally {
    if (recovery) {
      recovery.abort.abort();
      recovery.release.reject(new Error('Planner recovery finished without an outstanding prompt grant'));
      await recovery.completion?.catch(() => {});
    }
  }
  if (rehearseRecovery) return;
  assert.equal(observations.filter(item => item.role === 'orchestrator').length, 1);
  for (const task of [first, second, nested]) {
    assert.ok(observations.some(item => item.role === 'developer' && item.task === task));
    assert.ok(observations.some(item => item.role === 'verifier' && item.task === task));
  }
  assert.ok(observations.some(item => item.role === 'verifier' && item.task === aggregateGoal));
  assert.equal(new Set(observations.map(item => item.id)).size, observations.length);
  assert.equal(nativeLaunches.length, 3);
  const recorder = await buildLaunchRecorder(root);
  for (const launch of nativeLaunches) {
    const id = randomUUID();
    const probe = { ...launch, id, directory: join(root, 'boundary', id), executable: recorder,
      backendCommand: { ...launch.backendCommand, executable: recorder },
      stdin: readInvocationInput(launch), stdinArtifact: undefined, codebaseMemory: false };
    executed.push(probe);
    await observeNativeLaunch(nativeAdapter, probe, policy);
  }
  let nativeMetadata;
  if (metadataMode === '1') {
    nativeMetadata = [];
    for (const launch of nativeLaunches) {
      nativeMetadata.push(await observeRoutedCopilotMetadata(nativeAdapter, root, launch, policy, executed));
    }
  }
  if (metadataMode === 'prompt-guard') {
    const launch = nativeLaunches.find(launch => launch.agent?.task === nested);
    nativeMetadata = [await observeRoutedCopilotMetadata(nativeAdapter, root, launch, policy, executed, { send })];
  }
  assert.equal(await git.target(project), base);
  assert.equal(await git.command(repo, 'status', '--porcelain'), '');
  if (guardedTurn) assert.ok(recordedTurn);
  if (guardedPlanner) assert.equal(recordedTurn.delegates, 0);
  t.diagnostic(JSON.stringify({ guardedInvocations: observations, recordedNativeLaunches: nativeLaunches.length, nativeMetadata,
    modelTurns: recordedTurn?.turns ?? 0 }));
});
