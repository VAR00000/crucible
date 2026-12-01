import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import { readInvocationInput } from '../../../src/invocation-input.ts';
import { nativeDelegationSystemMessage } from '../../../src/native-delegation-policy.ts';
import { roleResult } from '../../../src/role-result.ts';
import { routedReviewAxes } from '../../../test/live/copilot-routed-prompt.ts';
import { verifyNativeView } from './routed-copilot-admission.mjs';

export const ownerTask = 'Complete the documentation';
export const sourceTask = 'Add the supported version to the documentation';
export const resultTask = 'Read the supported version';
export const sourceStages = ['owner-assign', 'source-assign', 'result-developer', 'result-verifier',
  'source-collect', 'source-verify', 'owner-collect', 'owner-repair', 'owner-verify'];

export function routedStage({ agent, directory }) {
  assert.ok(agent && ['developer', 'verifier'].includes(agent.role), 'Unexpected guarded role');
  if (agent.task === resultTask) return `result-${agent.role}`;
  assert.ok([sourceTask, ownerTask].includes(agent.task), 'Unexpected guarded source assignment');
  const task = agent.task === sourceTask ? 'source' : 'owner';
  if (agent.role === 'verifier') return `${task}-verify`;
  const name = basename(directory);
  if (/^developer-repair-1$/.test(name)) return `${task}-repair`;
  if (/^developer-collect-[a-f0-9-]+$/.test(name)) return `${task}-collect`;
  assert.equal(name, 'developer');
  return `${task}-assign`;
}

function section(spec, heading) {
  const marker = `\n${heading}:\n`;
  const input = readInvocationInput(spec);
  assert.ok(input?.includes(marker), `Missing ${heading}`);
  return JSON.parse(input.split(marker).at(-1).split('\n')[0]);
}

export function prepareResultReview(root, spec, base, { controlledAuthor = !spec.nativeCopilot } = {}) {
  const { candidate, result: report } = section(spec, 'Verification candidate');
  assert.equal(candidate, base);
  assert.ok(report?.directory && /^[a-f0-9]{64}$/.test(report.fingerprint), 'Guarded verification needs its retained report');
  const transcript = join(report.directory, 'stdout.log');
  const scope = relative(root, transcript);
  assert.ok(scope && !isAbsolute(scope) && !scope.startsWith('..'));
  const lines = readFileSync(transcript, 'utf8').trimEnd().split(/\r?\n/);
  const index = lines.findLastIndex(line => {
    try {
      const event = JSON.parse(line);
      if (controlledAuthor) return event.result?.summary === report.summary;
      return event.type === 'assistant.message' && !event.agentId && !event.data?.toolRequests?.length &&
        event.data?.content?.includes(report.summary);
    } catch { return false; }
  });
  assert.ok(index >= 0, 'The retained author transcript needs its actual reported result');
  const verdict = { candidate, resultFingerprint: report.fingerprint, pass: true, findings: [], evidence: [] };
  const versionPath = JSON.stringify(join(spec.cwd, 'VERSION'));
  const instructions = [
    `You are the independent result Verifier. Use view to read ${versionPath} yourself. Collect exactly one synchronous native general-purpose witness and give it this same absolute path to read with view. Both reads must use the assigned worktree path above. Another checkout's VERSION is outside this review.`,
    `Read the completed author answer in ${JSON.stringify(transcript)} using view_range [${index + 1},${index + 1}].`,
    `After collecting the witness, return the verifier JSON in this shape: ${JSON.stringify(verdict)}. Set pass and findings from the evidence and cite both reads. Preserve source.`,
  ].join('\n');
  return { instructions, report, transcript };
}

const assignments = {
  'owner-assign': { key: 'source', effect: 'change', outcome: sourceTask, acceptance: ['Add supported.txt'] },
  'source-assign': { key: 'version', effect: 'result', outcome: resultTask, acceptance: ['Read VERSION'] },
};

export function prepareSourceStage(spec, stage, head, base) {
  if (Object.hasOwn(assignments, stage)) {
    assert.equal(head, base);
    const child = assignments[stage];
    return { instructions: `Return a durable assignment request with the sole child ${JSON.stringify(child)} and the current candidate ${head}. Preserve source. Temporal will run that child. Do not call the native task tool.`,
      verifyAnswer: (answer, commit) => {
        assert.equal(commit, base);
        assert.deepEqual(answer.assignments?.map(({ dependencies, ...item }) => ({ ...item, dependencies: dependencies ?? [] })),
          [{ ...child, dependencies: [] }]);
      } };
  }
  if (stage === 'source-collect') {
    assert.equal(head, base);
    const [result] = section(spec, 'Returned contributions');
    assert.equal(result.assignment.phase, 'Completed');
    return { instructions: 'Use the verified nested result to create supported.txt containing exactly "Version 2" followed by a newline. Commit only that file to your existing draft branch. Return the exact new candidate. Leave the target unchanged.',
      async verifyAnswer(_, commit, git) {
        assert.equal(await git.command(spec.cwd, 'diff', '--name-status', base, commit), 'A\tsupported.txt');
        assert.equal(await git.command(spec.cwd, 'show', `${commit}:supported.txt`), 'Version 2');
      } };
  }
  if (stage === 'owner-collect') {
    assert.equal(head, base);
    const [source] = section(spec, 'Returned contributions');
    assert.equal(source.assignment.phase, 'Contributed');
    const contribution = source.assignment.candidate;
    assert.match(contribution, /^[a-f0-9]{40,64}$/);
    return { instructions: `Fast-forward your existing draft branch to the verified contribution ${contribution} with git merge --ff-only. Keep supported.txt. For the seeded failure, set README.md to exactly "Incomplete documentation" followed by a newline and commit it. Return the exact new candidate. Temporal owns checks and publication. Leave the target unchanged.`,
      async verifyAnswer(_, commit, git) {
        await git.command(spec.cwd, 'merge-base', '--is-ancestor', contribution, commit);
        assert.equal(await git.command(spec.cwd, 'diff', '--name-status', contribution, commit), 'M\tREADME.md');
        assert.equal(await git.command(spec.cwd, 'show', `${commit}:README.md`), 'Incomplete documentation');
      } };
  }
  if (stage === 'owner-repair') {
    const repair = section(spec, 'Repair evidence');
    assert.equal(repair.checks[0].exitCode, 1);
    assert.equal(repair.checks[0].candidate, head);
    assert.equal(repair.contributions[0].assignment.phase, 'Contributed');
    assert.equal(repair.contributions[0].contributions[0].assignment.phase, 'Completed');
    return { instructions: 'Repair the failed check by changing README.md to exactly "Complete documentation" followed by a newline. Keep the verified supported.txt and commit only README.md on this draft. Return the exact repaired candidate. Temporal owns checks and publication. Leave the target unchanged.',
      async verifyAnswer(_, commit, git) {
        assert.equal(await git.command(spec.cwd, 'rev-parse', `${commit}^`), head);
        assert.equal(await git.command(spec.cwd, 'diff', '--name-status', head, commit), 'M\tREADME.md');
        assert.equal(await git.command(spec.cwd, 'show', `${commit}:README.md`), 'Complete documentation');
      } };
  }
  assert.ok(['source-verify', 'owner-verify'].includes(stage));
  const context = section(spec, 'Verification candidate');
  assert.equal(context.candidate, head);
  assert.equal(context.base, base);
  assert.match(context.policyHash, /^[a-f0-9]{64}$/);
  assert.ok(context.checks.length && context.checks.every(check => check.exitCode === 0 && check.candidate === head));
  const files = stage === 'owner-verify' ? { 'supported.txt': 'Version 2', 'README.md': 'Complete documentation' }
    : { 'supported.txt': 'Version 2' };
  const worktreeFiles = Object.fromEntries(Object.entries(files).map(([file, contents]) =>
    [join(spec.cwd, file).replaceAll('\\', '/'), contents]));
  const prompts = Object.fromEntries(routedReviewAxes.map(axis => [axis,
    `Review ${axis}. First call the native view tool on ${Object.keys(worktreeFiles).join(' and ')}. Use the shell only for git rev-parse HEAD. Return JSON with axis set to ${axis} and candidate set to the Git HEAD hash. Include boolean pass, findings array and evidence array. Read only. Do not delegate.`]));
  const system = nativeDelegationSystemMessage(spec.instructions);
  assert.ok(system, 'Source verification needs the captured native delegation policy');
  const prefix = `Assigned factory instruction revision: ${spec.instructions.revision}\n` + system.sections.tool_instructions.action('') + '\n\n';
  const binding = { candidate: head, base, briefRevision: 1, policyHash: context.policyHash };
  const verdict = { candidate: head, pass: true, findings: [], evidence: ['standards: observed evidence', 'spec: observed evidence'],
    mvpReview: { version: 1, binding, findings: [] } };
  const tasks = routedReviewAxes.map(axis => ({ name: `${axis}-review`, description: `Review ${axis}`,
    agent_type: 'general-purpose', mode: 'sync', prompt: prompts[axis] }));
  const instructions = [
    `First, call view yourself on each of these exact worktree paths and check the contents: ${JSON.stringify(worktreeFiles)}.`,
    'After your view calls return, call task once with each argument object below in separate turns. Copy the prompt value character for character, including path spelling and case. Collect both results. Preserve source and leave the target unchanged.',
    ...tasks.map(task => JSON.stringify(task)),
    `Return the source Verifier JSON in this shape: ${JSON.stringify(verdict)}. Use the boolean pass field and evidence strings. Set pass, findings, and evidence from your review. Keep the exact mvpReview version and binding.`,
  ].join('\n');
  return { review: { prefix, prompts }, instructions,
    verifyAnswer(answer, commit, _git, journal, gate) {
      assert.equal(commit, head);
      assert.equal(answer.pass, true);
      assert.deepEqual(answer.findings, []);
      assert.deepEqual(answer.mvpReview?.binding, binding);
      const children = new Set();
      for (const [file, contents] of Object.entries(files)) verifyNativeView(journal, spec.cwd, file, [contents]);
      for (const axis of routedReviewAxes) {
        const { session, agentId, call } = JSON.parse(readFileSync(`${gate.grant}.witness-${axis}`, 'utf8'));
        assert.equal(session, gate.id);
        assert.ok(agentId && call && !children.has(agentId));
        children.add(agentId);
        assert.ok(journal.some(event => event.type === 'subagent.completed' && event.agentId === agentId && event.data?.toolCallId === call));
        const response = journal.find(event => event.type === 'tool.execution_complete' && !event.agentId && event.data?.toolCallId === call);
        assert.equal(response?.data.success, true);
        const result = JSON.parse(response.data.result.content.trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, ''));
        assert.deepEqual({ axis: result.axis, candidate: result.candidate, pass: result.pass, findings: result.findings },
          { axis, candidate: head, pass: true, findings: [] });
        for (const [file, contents] of Object.entries(files)) verifyNativeView(journal, spec.cwd, file, [contents], agentId);
        assert.ok(answer.evidence.some(item => typeof item === 'string' && item.toLowerCase().includes(axis)));
      }
      assert.equal(journal.filter(event => event.type === 'subagent.started').length, children.size);
    } };
}
