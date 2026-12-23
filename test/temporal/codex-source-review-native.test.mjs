import '../require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip, signedInAgentCiSkip} from '../fixture-prerequisites.ts';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { ApplicationFailure, Context } from '@temporalio/activity';
import { Client } from '@temporalio/client';
import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';
import {createFactoryWorker} from '../../src/temporal/create-worker.mjs';
import { assertQualifiedBackendVersion } from '../../src/agents/backend-preflight.ts';
import { codebaseMemoryGuidance } from '../../src/memory/codebase-memory.ts';
import { codexRoleCommand } from '../../src/agents/codex-worker.ts';
import { captureInstructions } from '../../src/contracts/engineering-skills.ts';
import { GitDelivery } from '../../src/project/git.ts';
import { HerdrAdapter } from '../../src/agents/herdr.ts';
import { publishInvocationArtifact, readInvocationInput } from '../../src/contracts/invocation-input.ts';
import { evaluateMvpHook } from '../../src/guard/mvp-hook.ts';
import { roleResult } from '../../src/checks/role-result.ts';
import { temporalPublicationProcess } from '../../src/state/repository-ownership.ts';
import { verificationPolicyHash } from '../../src/checks/verification-policy.ts';
import { prepareRootAssignment } from '../../src/temporal/root-assignment.ts';
import { assertNoCopilotModelWork } from '../live/copilot-effort-evidence.ts';
import { assertRoutedCopilotModelProgress } from '../live/copilot-routed-prompt.ts';
import { assertCopilotRoleLaunchPolicy, prepareCopilotTestPolicy } from '../live/copilot-test-policy.ts';
import { testModel } from '../live/model-policy.ts';
import { probeNativeTestPolicy, writeNativeTestPolicy } from '../live/codex-test-policy.ts';
import { assertGuardedPublicCodex, writeGuardedPublicCodexAdmission } from '../live/codex-public-policy.ts';
import { assertCodexModelTree } from '../live/codex-python-delivery-session-audit.ts';
import { publicPolicyDigest } from '../live/public-provider-policy.ts';
import * as activities from '../../src/temporal/activities.mjs';
import { protectPrivateHome } from './codex-private-home.mjs';
import { observeRoutedCopilotMetadata, prepareRoutedCopilotProbe, verifyReadmeView } from './routed-copilot-admission.mjs';
import { service } from './service.mjs';

process.env.CRUCIBLE_READ_GUARD='enforce';

const executable = process.env.HERDR_TEMPORAL_NATIVE_CODEX;
const liveReview = process.argv.includes('--live');
const attendedRepair = process.argv.includes('--attended-repair');
const liveRepair = attendedRepair || process.argv.includes('--live-repair');
const liveMixedRepair = process.argv.includes('--live-mixed-repair');
const mixedRepair = liveMixedRepair || process.env.HERDR_TEMPORAL_MIXED_CHECK_REPAIR === '1';
const live = liveReview || liveRepair || liveMixedRepair;
const completesRepair = liveRepair || liveMixedRepair;
const prepare = liveReview || process.argv.includes('--prepare');
const repair = completesRepair || mixedRepair || process.env.HERDR_TEMPORAL_NATIVE_CODEX_CHECK_REPAIR === '1';
const retained = {
  base: '36a9fe7ea0263cc4d462efe3cecc1606fd8b7f3e',
  candidate: 'b86e3a3206ce6954c0eca09903fc35821e1092da',
  sha256: '1597ed963a4ec64a98c77f58f8337878a21a7671d431eab14ec58a1e9cde5525',
  baseline: '# Fixture\n\nSummary and example.\n',
};
const workflowsPath = fileURLToPath(new URL('../../src/temporal/workflows.ts', import.meta.url));
const sourceTool = fileURLToPath(new URL('./codex-source-tool.mjs', import.meta.url));
const repairTool = fileURLToPath(new URL('./codex-repair-tool.mjs', import.meta.url));
const exec = promisify(execFile);
const read = file => JSON.parse(readFileSync(file, 'utf8'));
Runtime.install({ logger: new DefaultLogger('WARN') });

function invocationEvents(directory) {
  const file = join(directory, 'codex-events.jsonl');
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.pop();
  return lines.filter(Boolean).map(JSON.parse);
}

function isApproval(event) {
  return event.method?.endsWith('/requestApproval') ||
    (event.method === 'thread/status/changed' && event.params.status?.activeFlags?.includes('waitingOnApproval'));
}

function repairApprovals(released, attendedAuthor) {
  let authorWaiting = false;
  for (const { id, events } of released) {
    if (id === attendedAuthor) {
      const status = events.findLast(event => event.method === 'thread/status/changed');
      authorWaiting = Boolean(status && isApproval(status));
      continue;
    }
    const approval = events.find(isApproval);
    if (approval) return { approval, authorWaiting };
  }
  return { authorWaiting };
}

function repairConsole(core, environment, terminal) {
  const quote = value => "'" + value.replaceAll("'", "''") + "'";
  return [
    ...['HC_SESSION', 'XDG_STATE_HOME', 'XDG_CONFIG_HOME'].map(name => `$env:${name} = ${quote(environment[name])}`),
    'Remove-Item Env:HC_SOCKET,Env:HC_TERMINAL_ID,Env:SSH_CONNECTION,Env:SSH_CLIENT,Env:SSH_TTY -ErrorAction SilentlyContinue',
    `& ${quote(core)} attach ${quote(terminal)}`,
  ].join('\n');
}

test('attending the exact repair Developer leaves other approval waits subject to cancellation', () => {
  const waiting = { method: 'thread/status/changed', params: { status: { activeFlags: ['waitingOnApproval'] } } };
  const settled = { method: 'thread/status/changed', params: { status: { activeFlags: [] } } };
  const reviewerApproval = { method: 'item/commandExecution/requestApproval', params: {} };
  const author = { id: 'repair-author', events: [waiting] };
  const reviewer = { id: 'reviewer', events: [reviewerApproval] };
  assert.equal(repairApprovals([author]).approval, waiting);
  assert.deepEqual(repairApprovals([author], author.id), { authorWaiting: true });
  assert.equal(repairApprovals([author, reviewer], author.id).approval, reviewerApproval);
  assert.deepEqual(repairApprovals([{ ...author, events: [waiting, settled] }], author.id), { authorWaiting: false });
});

function auditAttemptedTurns(home) {
  const sessions = join(home, 'sessions');
  if (!existsSync(sessions)) return [];
  const observed = [];
  for (const file of readdirSync(sessions, { recursive: true }).filter(file => file.endsWith('.jsonl'))) {
    const rows = readFileSync(join(sessions, file), 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
    const owner = rows[0]?.payload;
    const contexts = rows.filter(row => row.type === 'turn_context').map(row => row.payload);
    for (const context of contexts) assert.deepEqual({ modelId: context.model, reasoningEffort: context.effort }, testModel);
    if (contexts.length) observed.push({ session: owner?.id, parent: owner?.parent_thread_id, turns: contexts.length });
  }
  return observed;
}

async function holdOwnedCodexFooter(root, core, session) {
  const directory = join(root, 'core-gate'), output = join(directory, 'bin'), receipt = join(directory, 'held.txt');
  const grants = join(directory, 'grants');
  mkdirSync(grants, { recursive: true });
  const project = join(directory, 'core-gate.csproj');
  writeFileSync(project, '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>');
  const literal = value => JSON.stringify(value);
  writeFileSync(join(directory, 'Program.cs'), `
    using System;
    using System.Diagnostics;
    using System.IO;
    using System.Security.Cryptography;
    using System.Threading.Tasks;
    using System.Text;
    if(Environment.GetEnvironmentVariable("HC_SESSION") != ${literal(session)}) return 78;
    var core=${literal(core)};
    using(var input=File.OpenRead(core)) if(Convert.ToHexString(SHA256.HashData(input)).ToLowerInvariant() != ${literal(publicPolicyDigest(core))}) return 78;
    if(args.Length > 0 && args[0] == "read"){
      if(args.Length != 3 || args[1] != "--json" || args[2] != Environment.GetEnvironmentVariable("HC_TERMINAL_ID")) return 78;
      var grant=Path.Combine(${literal(grants)},Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(args[2]))).ToLowerInvariant());
      if(!${literal(live)} || !File.Exists(grant) || File.ReadAllText(grant) != args[2]){
        File.WriteAllText(${literal(receipt)},args[2]);
        Console.WriteLine("{\\\"text\\\":\\\"\\\"}");return 0;
      }
    }
    var start=new ProcessStartInfo(core){UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
    foreach(var argument in args)start.ArgumentList.Add(argument);
    using var child=Process.Start(start) ?? throw new Exception("Pinned Core unavailable");
    var output=child.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput());
    var diagnostics=child.StandardError.BaseStream.CopyToAsync(Console.OpenStandardError());
    await child.WaitForExitAsync();await Task.WhenAll(output,diagnostics);return child.ExitCode;
  `);
  await exec('dotnet', ['build', project, '--nologo', '--verbosity', 'quiet', '--disable-build-servers', '-o', output],
    { windowsHide: true, timeout: 30_000 });
  const grantPath = terminal => join(grants, createHash('sha256').update(terminal).digest('hex'));
  return { command: join(output, 'core-gate.exe'), receipt,
    release: terminal => publishInvocationArtifact(grantPath(terminal), terminal),
    revoke: terminal => rmSync(grantPath(terminal), { force: true }) };
}

test(liveMixedRepair ? 'native Copilot repairs a failed check and native Codex verifies one publication'
  : mixedRepair ? 'the accountable Copilot Developer receives the real failed-check handoff with zero turns'
  : liveRepair ? 'native Codex repairs a failed required check and independently verifies one publication'
  : repair ? 'the accountable Codex Developer receives the real failed-check handoff with zero turns'
  : live ? 'native Codex reviews and publishes an archived candidate through Temporal'
  : 'the bound source review reaches the real Codex verifier admission boundary with zero turns',
  { skip: herdrCoreSkip || (live && signedInAgentCiSkip) || (process.platform !== 'win32' ? 'needs native Windows' : !executable && 'opt-in: set HERDR_TEMPORAL_NATIVE_CODEX to a native Codex executable'), timeout: live ? 480_000 : mixedRepair ? 200_000 : 120_000 }, async t => {
    assert.ok(process.env.HERDR_CORE_PATH, 'Set HERDR_CORE_PATH to the pinned Core executable');
    assert.ok(!mixedRepair || !liveRepair, 'Select one repair provider');
    assert.ok(!repair || !prepare, 'Use the repair preflight independently of source review');
    if (live) assert.ok(!process.env.NODE_TEST_CONTEXT && !process.env.HERDR_FACTORY_CHECK_OWNER,
      'Run the guarded publication directly, outside the deterministic test runner');
    const core = realpathSync.native(process.env.HERDR_CORE_PATH);
    const scratch = mixedRepair && process.env.HERDR_TEMPORAL_COPILOT_SCRATCH;
    const root = realpathSync.native(mkdtempSync(join(scratch ? realpathSync.native(scratch) : tmpdir(),
      mixedRepair ? 'mx-' : 'hf-codex-verifier-')));
    const home = join(root, 'codex'), repo = join(root, 'repo'), assignment = join(root, 'assignment');
    const id = randomUUID(), git = new GitDelivery();
    const policy = writeNativeTestPolicy(root), instructions = captureInstructions(root);
    const auth = join(home, 'auth.json');
    let safeToClean = true;
    t.after(() => {
      rmSync(auth, { force: true });
      if (safeToClean) {
        assert.equal(realpathSync.native(root), root);
        rmSync(root, { recursive: true, force: true });
      }
    });
    mkdirSync(home);
    if (prepare) {
      const bundlePath = process.env.HERDR_TEMPORAL_CODEX_REVIEW_BUNDLE;
      assert.ok(bundlePath, 'Set HERDR_TEMPORAL_CODEX_REVIEW_BUNDLE to the retained source bundle');
      const bundle = realpathSync.native(bundlePath);
      assert.equal(publicPolicyDigest(bundle), retained.sha256);
      await git.command(root, 'clone', '-c', 'core.autocrlf=false', '--branch', 'main', bundle, repo);
      assert.equal(await git.candidate(repo), retained.candidate);
      assert.equal(await git.command(repo, 'rev-parse', 'HEAD^'), retained.base);
      assert.equal(await git.command(repo, 'diff', '--name-only', retained.base, retained.candidate), 'README.md');
      await git.command(repo, 'switch', '-c', 'fixture-target', retained.base);
      assert.equal(await git.command(repo, 'show', 'HEAD:README.md'), retained.baseline.trim());
    } else {
      mkdirSync(repo);
      await git.command(repo, 'init', '-b', 'fixture-target');
    }
    await git.command(repo, 'config', 'user.name', 'Fixture');
    await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
    await git.command(repo, 'config', 'core.autocrlf', 'false');
    if (repair) {
      const hooks = join(root, 'empty-git-hooks');
      mkdirSync(hooks);
      await git.command(repo, 'config', 'core.hooksPath', hooks);
    }
    if (!prepare) {
      writeFileSync(join(repo, 'README.md'), 'Baseline\n');
      await git.command(repo, 'add', 'README.md');
      await git.command(repo, 'commit', '-m', 'fixture baseline');
    }
    const base = await git.candidate(repo);
    const docs = prepare ? retained.baseline + '\nPublication proof: violet widgets are ready.\n'
      : 'Baseline\n\nDocument the fixture command.\n';
    const acceptance = [prepare
      ? 'Preserve the original README and append exactly "Publication proof: violet widgets are ready." in its own paragraph'
      : repair ? 'Preserve the line Baseline and add exactly "Document the fixture command." on its own line after one blank line. End the README with a newline.'
      : 'Keep the original line and document the fixture command'];
    const project = { id: 'fixture', repo, target: 'fixture-target', codebaseMemory: false, checks: [{ name: 'docs', kind: 'test',
      executable: process.execPath, args: ['-e', `require('node:assert/strict').equal(require('node:fs').readFileSync('README.md','utf8'),${JSON.stringify(docs)})`] }] };
    const backend = { cli: 'codex', model: testModel.modelId, reasoning: testModel.reasoningEffort };
    const pinned = realpathSync.native(executable);
    const version = await exec(pinned, ['--version'], { windowsHide: true, timeout: 15_000 });
    assertQualifiedBackendVersion('codex', version.stdout.trim().replace(/^codex-cli /, ''));
    const axisInstructions = prepare || repair ? [
      'Apply the captured code-review method. Spawn exactly two independent default agents with task_name standards_review and spec_review, fork_turns none, and no model or reasoning override.',
      'In each spawn message convey the fixed candidate, base, README acceptance, and distinct Standards or Spec assignment.',
      'The assignment is documentation-only. You and both delegates use no shell commands. Use the fixture_source MCP read_diff tool for direct base-to-candidate Git evidence and have both delegates call its read_readme tool for the fixed candidate bytes.',
      'The required serialized docs check has already run in the owning Workflow. Independently assess its supplied candidate-bound check receipt and judge its result against your actual source reads. Do not rerun the check with a shell. The Workflow separately runs the integration check after your verdict.',
      'Use the embedded captured code-review instructions or the herdr_factory instruction MCP. No file reads outside the supplied sources are needed.',
      'Have each reviewer return a plain JSON object with axis ("standards" or "spec"), candidate, base, pass, findings (array), and evidence (array). Wait for both final answers before your bound verdict.',
    ].join(' ') : '';
    const repairInstructions = (mixedRepair ? [
      'This handoff includes the failed candidate and required-check receipt. Read README.md in the disposable assignment worktree with the native view tool.',
      'Correct only that README to satisfy the brief. Use a native editor and commit only README.md on your current assignment branch.',
      'Use separate simple Git commands. Do not delegate, install dependencies, switch branches, touch the target, or use external tools.',
      'Return the full Git HEAD as your candidate. Temporal reruns the supplied check before independent verification.',
    ] : [
      'After the failed check is handed back, use fixture_repair read_draft and inspect that exact document.',
      'Choose the corrected complete README content yourself to satisfy the brief. Submit it with fixture_repair write_readme to create your commit.',
      'Use the returned Git commit as your candidate. Use neither a shell nor delegates during repair.',
      'The Workflow runs the required check again on your commit, obtains separate independent review and owns publication.',
    ]).join(' ');
    const copilotExecutable = process.env.HERDR_TEMPORAL_COPILOT_EXECUTABLE;
    let copilotPolicy;
    if (mixedRepair) {
      assert.ok(copilotExecutable, 'Supply the pinned Copilot executable for mixed repair');
      const policyEnvironment = { ...process.env, HERDR_CORE_PATH: core,
        HC_SESSION: 'factory-policy-' + id, XDG_STATE_HOME: join(root, 'policy-state'), XDG_CONFIG_HOME: join(root, 'policy-config') };
      for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY']) delete policyEnvironment[key];
      try {
        copilotPolicy = await prepareCopilotTestPolicy(copilotExecutable, policyEnvironment);
      } finally {
        await exec(core, ['server', 'stop'], { env: policyEnvironment, windowsHide: true, timeout: 15_000 });
      }
      t.diagnostic(`Retained native policy profile ${copilotPolicy.policyRoot}`);
    }
    const copilotBackend = { ...backend, cli: 'copilot' };
    const [developer, children, review] = await prepareRootAssignment({ id, project: project.id, instructions, ready: true, pending: false,
      brief: { outcome: acceptance[0], acceptance, dependencies: [], effect: 'change' },
      notes: axisInstructions || undefined }, project,
    { id, base, directory: assignment, roleIds: { developer: randomUUID(), verifier: randomUUID() },
      backend: { configuration: { version: 1, roles: { developer: mixedRepair ? copilotBackend : backend, verifier: backend, orchestrator: backend } },
        commands: { codex: { executable: pinned, args: [] }, ...(copilotPolicy ? { copilot: { executable: copilotPolicy.executable,
          args: ['--no-auto-update', '--plugin-dir', join(copilotPolicy.policyRoot, 'test-model-policy')] } } : {}) } } });
    assert.equal(developer.cwd, review.invocation.cwd);
    assert.equal(review.invocation.mvpMode, 'review');
    if (repair) developer.stdin += '\n\nScoped developer tools:\n' + repairInstructions;
    const repairGrant = join(root, 'repair-grant.json');
    const reviewGrant = join(root, 'review-candidate.json');
    if (prepare || repair) await protectPrivateHome(home);
    if (live) copyFileSync(join(process.env.CODEX_HOME ?? join(homedir(), '.codex'), 'auth.json'), auth, constants.COPYFILE_EXCL);
    const config = join(home, 'config.toml');
    const toolHashes = new Map([
      ...(prepare || repair ? [[sourceTool, publicPolicyDigest(sourceTool)]] : []),
      ...(repair && !mixedRepair ? [[repairTool, publicPolicyDigest(repairTool)]] : []),
    ]);
    const mcp = (name, args, tools) => `\n[mcp_servers.${name}]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ${JSON.stringify(args)}\ncwd = ${JSON.stringify(developer.cwd)}\nenabled_tools = ${JSON.stringify(tools)}\n`;
    const reviewTools = prepare || repair
      ? mcp('fixture_source', [sourceTool, developer.cwd, repair ? reviewGrant : retained.candidate, base], ['read_readme', 'read_diff']) : '';
    const repairTools = repair && !mixedRepair ? mcp('fixture_repair', [repairTool, developer.cwd, base, repairGrant], ['read_draft', 'write_readme']) : '';
    writeFileSync(config, `cli_auth_credentials_store = 'file'\n[projects.${JSON.stringify(developer.cwd)}]\ntrust_level = 'trusted'\n${reviewTools}${repairTools}\n[tui]\nscreen_reader_detection_done = true\n`);
    const checkHook = (spec, mode, tool, expected) => {
      const hook = evaluateMvpHook({ version: 1, invocation: spec.id, mode,
        cwd: developer.cwd, snapshot: instructions, allowedPaths: null }, 'codex',
      { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: {} });
      assert.equal(hook.allowed, expected, hook.reason);
    };
    if (prepare || repair) {
      for (const tool of ['read_readme', 'read_diff']) checkHook(review.invocation, 'review', 'mcp__fixture_source__' + tool, true);
    }
    if (repair && !mixedRepair) {
      for (const tool of ['read_draft', 'write_readme']) checkHook(developer, 'change', 'mcp__fixture_repair__' + tool, true);
      checkHook(review.invocation, 'review', 'mcp__fixture_repair__write_readme', false);
    }
    const initialConfig = readFileSync(config, 'utf8');
    const configHash = publicPolicyDigest(config);
    const session = 'factory-test-' + id, held = await holdOwnedCodexFooter(root, core, session);
    const gateHash = publicPolicyDigest(held.command);
    const environment = { CODEX_HOME: home, HC_SESSION: session, HC_SETTLE_MS: '0', HERDR_CORE_PATH: held.command,
      XDG_STATE_HOME: join(root, 'hc-state'), XDG_CONFIG_HOME: join(root, 'hc-config') };
    Object.assign(process.env, environment);
    if (copilotPolicy) Object.assign(process.env, { COPILOT_HOME: copilotPolicy.home, LOCALAPPDATA: copilotPolicy.app });
    for (const key of ['HC_SOCKET', 'HC_TERMINAL_ID', 'SSH_CONNECTION', 'SSH_CLIENT', 'SSH_TTY', 'OPENAI_API_KEY', 'CODEX_API_KEY',
      'CODEX_BEARER_TOKEN', 'OPENAI_BASE_URL']) delete process.env[key];
    const guarded = await writeGuardedPublicCodexAdmission(root, policy, { executable: pinned, args: [] });
    const guardedInvocation = repair && !mixedRepair ? developer : review.invocation;
    Object.assign(guardedInvocation, guarded.command, { backendCommand: guarded.command, codexViewerRequired:true });
    if (liveRepair) Object.assign(review.invocation, guarded.command, { backendCommand: guarded.command, codexViewerRequired:true });
    const nativeOwner = repair ? { id: developer.id + '-repair-1', directory: developer.directory + '-repair-1' } : guardedInvocation;
    const repairVerifier = completesRepair && { id: review.invocation.id + '-repair-1', directory: review.invocation.directory + '-repair-1' };
    const execution = { version: version.stdout.trim(), executable: pinned, sha256: guarded.native.sha256, args: guarded.command.args };
    if (prepare || repair) await probeNativeTestPolicy(guardedInvocation.cwd, { executable: pinned, args: policy.args }, policy.catalog);

    const authorDocs = repair ? 'Baseline\n\nIncomplete fixture command.\n' : docs;
    const prepareSource = prepare
      ? `git.execFileSync('git',['merge','--ff-only',${JSON.stringify(retained.candidate)}]);`
      : `fs.writeFileSync('README.md',${JSON.stringify(authorDocs)});
        git.execFileSync('git',['add','README.md']);git.execFileSync('git',['commit','-m','documentation']);`;
    const author = { id: developer.id, directory: developer.directory, cwd: developer.cwd, executable: process.execPath,
      args: ['-e', `const fs=require('node:fs'),git=require('node:child_process');${prepareSource}
      require('node:assert/strict').equal(fs.readFileSync('README.md','utf8'),${JSON.stringify(authorDocs)});
      console.log(JSON.stringify({candidate:git.execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim()}));`] };
    const fixtureInvocation = spec => repair && spec.id === developer.id && spec.directory === developer.directory ? author : spec;
    safeToClean = false;
    const server = await service(root);
    const adapter = new HerdrAdapter(core);
    const client = new Client({ connection: server.connection, namespace: server.namespace });
    const deadline = (callback, ms = 10_000) => server.connection.withDeadline(Date.now() + ms, callback);
    let connection, assignmentOwner, reviewed, context, rejected, workflow, nativeReview, nativeRepair, copilotReady;
    const released = new Set(), activeStages = new Map();
    let repairGrantBytes;
    let successful = false;
    const launched = new Map();
    try {
      const listing = await exec(held.command, ['ls', '--all', '--json'], { windowsHide: true, timeout: 10_000 });
      assert.deepEqual(JSON.parse(listing.stdout).terminals, []);
      connection = await NativeConnection.connect({ address: server.address });
      const worker = await createFactoryWorker({ connection, namespace: server.namespace, taskQueue: id, workflowsPath, activities: { ...activities,
        async deliverCandidate(owner, reviewSpec, outcome, policySpec, actualVerifier, sourceMvp) {
          assert.ok(live, 'Publication cannot proceed without the live admission');
          assert.equal(actualVerifier.id, reviewed.id);
          if (completesRepair) {
            assert.equal(owner.id, assignmentOwner.id);
            assert.ok(nativeRepair);
          }
          assert.equal(await git.target(project), base);
          assert.deepEqual(sourceMvp.binding, { candidate: context.candidate, base, briefRevision: 1, policyHash: context.policyHash });
          const { receipts, outstanding } = read(join(reviewed.directory, 'native-receipts.json'));
          assert.deepEqual(outstanding, []);
          const modelTree = assertCodexModelTree(reviewed.directory, execution, { model: backend.model, reasoning: backend.reasoning });
          assert.deepEqual(modelTree, { invocations: 1, threads: 3 });
          assert.deepEqual(receipts.map(receipt => receipt.actor).sort(), ['/root/spec_review', '/root/standards_review']);
          const events = invocationEvents(reviewed.directory);
          const root = read(join(reviewed.directory, 'native-session.json')).session;
          const turns = events.filter(event => event.method === 'turn/started' && event.params.threadId === root).length;
          assert.ok(turns > 0, 'A native Verifier turn must precede publication');
          const diff = events.find(event => event.method === 'item/completed' && event.params.threadId === root &&
            event.params.item?.type === 'mcpToolCall' && event.params.item.server === 'fixture_source' && event.params.item.tool === 'read_diff');
          assert.equal(diff?.params.item.status, 'completed', 'The Verifier must inspect the actual Git diff');
          const expectedDiff = await git.command(repo, 'diff', '--no-ext-diff', '--no-textconv', '--no-color', base, context.candidate, '--', 'README.md');
          assert.equal(diff.params.item.result?.content?.[0]?.text?.trimEnd(), expectedDiff);
          for (const receipt of receipts) {
            assert.equal(receipt.parent, root);
            assert.equal(receipt.state, 'collected');
            const axis = receipt.actor === '/root/spec_review' ? 'spec' : 'standards';
            const verdict = JSON.parse(receipt.content.trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, ''));
            assert.deepEqual({ axis: verdict.axis, candidate: verdict.candidate, base: verdict.base, pass: verdict.pass },
              { axis, candidate: context.candidate, base, pass: true });
            assert.deepEqual(verdict.findings, []);
            assert.ok(Array.isArray(verdict.evidence) && verdict.evidence.some(item => typeof item === 'string' && item.trim()));
            const source = events.find(event => event.method === 'item/completed' && event.params.threadId === receipt.child
              && event.params.turnId === receipt.turn && event.params.item?.type === 'mcpToolCall'
              && event.params.item.server === 'fixture_source' && event.params.item.tool === 'read_readme');
            assert.equal(source?.params.item.status, 'completed', `Native source read missing from ${receipt.actor}`);
            assert.deepEqual(source.params.item.arguments, {});
            assert.deepEqual(source.params.item.result.content, [{ type: 'text', text: docs }]);
          }
          nativeReview = { modelTree, turns, reviewers: receipts.map(receipt => receipt.actor) };
          const publication = temporalPublicationProcess(owner);
          launched.set(publication.id, publication);
          return activities.deliverCandidate(owner, reviewSpec, outcome, policySpec, actualVerifier, sourceMvp);
        },
        stopInvocation(spec) {
          return activities.stopInvocation(launched.get(spec.id) ?? fixtureInvocation(spec));
        },
        async executeInvocation(invocation) {
          const spec = fixtureInvocation(invocation);
          const isRepair = repair && spec.directory === nativeOwner.directory && (mixedRepair || spec.id === nativeOwner.id);
          const isVerifier = spec.id === (repairVerifier || (!repair && nativeOwner))?.id;
          if (spec.backend || spec.nativeCopilot || spec.agent) {
            assert.ok(isRepair || isVerifier, 'Only the bound repair and verification assignments may launch native roles');
          }
          const activity = Context.current();
          const heartbeat = isRepair || isVerifier ? setInterval(() => activity.heartbeat({ invocation: spec.id, directory: spec.directory }), 1000) : undefined;
          try {
            if (isRepair || isVerifier) {
              assert.equal(activity.info.attempt, 1, 'The fixture admits a native role only once');
              if (isRepair) {
                assert.equal(assignmentOwner, undefined, 'The repair must use a single native owner');
                assignmentOwner = spec;
              } else {
                assert.equal(reviewed, undefined, 'The review must use a single native owner');
                reviewed = spec;
                if (!repair) assignmentOwner = spec;
              }
              assert.equal(spec.directory, (isVerifier && repairVerifier ? repairVerifier : nativeOwner).directory);
              assert.equal(spec.cwd, guardedInvocation.cwd);
              assert.equal(spec.mvpMode, isRepair ? 'change' : 'review');
              if (isRepair && mixedRepair) {
                assertCopilotRoleLaunchPolicy(spec, copilotPolicy);
                assert.notEqual(spec.id, developer.id);
              } else {
                assertGuardedPublicCodex(guarded);
                assert.deepEqual(spec.backend, backend);
                assert.equal(spec.executable, guarded.command.executable);
                await exec(guarded.validator.executable, ['__validate_only', ...codexRoleCommand(spec).args],
                  { cwd: spec.cwd, windowsHide: true, timeout: 10_000 });
              }
              const input = readInvocationInput(spec);
              const task = JSON.parse(input.split('\n\nAssignment:\n').at(-1).split('\n\nBefore returning the role')[0]);
              const candidate = await git.candidate(spec.cwd), policyHash = verificationPolicyHash(project);
              assert.notEqual(candidate, base);
              assert.deepEqual(task.acceptance, acceptance);
              if (isRepair) {
                const evidence = JSON.parse(input.split('\nRepair evidence:\n').at(-1));
                const { verification, checks } = evidence;
                assert.deepEqual({ candidate: verification.candidate, base: verification.base, status: verification.status, pass: verification.pass },
                  { candidate, base, status: 'rejected', pass: false });
                assert.deepEqual(verification.evidence, ['Observed completed, exit code 1']);
                assert.equal(evidence.directory, author.directory);
                assert.equal(task.role, 'developer');
                assert.equal(await git.command(spec.cwd, 'rev-parse', 'HEAD^'), base);
                assert.equal(readFileSync(join(spec.cwd, 'README.md'), 'utf8'), authorDocs);
                assert.equal(checks.length, 1);
                const [check] = checks;
                assert.deepEqual({ candidate: check.candidate, base: check.base, state: check.state, exitCode: check.exitCode },
                  { candidate, base, state: 'completed', exitCode: 1 });
                assert.equal(verification.directory, check.directory);
                const checkSpec = launched.get(check.invocation);
                assert.equal(checkSpec?.directory, check.directory);
                assert.deepEqual([...launched.keys()], [author.id, check.invocation]);
                const result = read(join(checkSpec.directory, 'result.json'));
                assert.equal(result.id, check.invocation);
                assert.equal(result.exitCode, 1);
                assert.equal(result.failure, undefined);
                const stopDeadline = Date.now() + 5_000;
                let stopped = adapter.inspectInvocationProcesses(checkSpec);
                while (stopped === 'LIVE' && Date.now() < stopDeadline) {
                  await setTimeout(100);
                  stopped = adapter.inspectInvocationProcesses(checkSpec);
                }
                assert.equal(stopped, 'NO_LIVE_PROCESSES');
                assert.equal(adapter.inspectInvocationProcesses(author), 'NO_LIVE_PROCESSES');
                rejected = { candidate, policyHash, failedCheck: check.invocation };
                assert.ok(input.includes(repairInstructions));
                const branch = await git.command(spec.cwd, 'symbolic-ref', 'HEAD');
                repairGrantBytes = JSON.stringify({ candidate, original: authorDocs, branch });
              } else {
                context = JSON.parse(input.split('\n\nVerification candidate:\n').at(-1).split('\n')[0]);
                if (prepare) assert.equal(candidate, retained.candidate);
                assert.deepEqual(task.reviewBinding, { candidate, base, briefRevision: 1, policyHash });
                assert.deepEqual({ candidate: context.candidate, base: context.base, policyHash: context.policyHash }, { candidate, base, policyHash });
                if (prepare || completesRepair) assert.equal(task.context, axisInstructions);
                if (completesRepair) {
                  assert.equal(await git.command(spec.cwd, 'rev-parse', 'HEAD^'), rejected.candidate);
                  assert.equal(await git.command(spec.cwd, 'diff', '--name-only', base, candidate), 'README.md');
                  assert.equal(readFileSync(join(spec.cwd, 'README.md'), 'utf8'), docs);
                  assert.equal(adapter.inspectInvocationProcesses(assignmentOwner), 'NO_LIVE_PROCESSES');
                  assert.equal(existsSync(repairGrant), false);
                  if (mixedRepair) {
                    assert.equal(nativeRepair?.session, assignmentOwner.id);
                    assert.equal(nativeRepair.candidate, candidate);
                  } else {
                    const modelTree = assertCodexModelTree(assignmentOwner.directory, execution, { model: backend.model, reasoning: backend.reasoning });
                    assert.deepEqual(modelTree, { invocations: 1, threads: 1 });
                    const events = invocationEvents(assignmentOwner.directory);
                    const tool = name => events.find(event => event.method === 'item/completed' && event.params.item?.type === 'mcpToolCall'
                      && event.params.item.server === 'fixture_repair' && event.params.item.tool === name);
                    const readDraft = tool('read_draft'), writeDraft = tool('write_readme');
                    assert.equal(readDraft?.params.item.status, 'completed');
                    assert.equal(readDraft.params.item.result?.content?.[0]?.text, authorDocs);
                    assert.equal(writeDraft?.params.item.status, 'completed');
                    assert.equal(writeDraft.params.item.arguments.text, docs);
                    assert.equal(writeDraft.params.item.result?.content?.[0]?.text, candidate);
                    const authorSession = read(join(assignmentOwner.directory, 'native-session.json')).session;
                    assert.equal(readDraft.params.threadId, authorSession);
                    assert.equal(writeDraft.params.threadId, authorSession);
                    assert.equal(readDraft.params.turnId, writeDraft.params.turnId);
                    assert.ok(events.indexOf(readDraft) < events.indexOf(writeDraft));
                    assert.equal(roleResult(assignmentOwner.directory).candidate, candidate);
                    nativeRepair = { session: authorSession, modelTree, usage: events.findLast(event => event.method === 'thread/tokenUsage/updated'
                      && event.params.threadId === authorSession)?.params.tokenUsage?.total };
                  }
                  assert.ok(publishInvocationArtifact(reviewGrant, JSON.stringify({ candidate })));
                }
                assert.equal(context.checks.length, 1);
                const [check] = context.checks;
                assert.deepEqual({ candidate: check.candidate, base: check.base, state: check.state, exitCode: check.exitCode },
                  { candidate, base, state: 'completed', exitCode: 0 });
              }
              assert.equal(await git.target(project), base);
            }
            if (isRepair && mixedRepair) {
              const gate = prepareRoutedCopilotProbe(root, spec, copilotPolicy, { execute: true });
              const probe = gate.probe;
              assignmentOwner = probe;
              launched.set(probe.id, probe);
              const signal = Context.current().cancellationSignal;
              let completion;
              try {
                const observed = await observeRoutedCopilotMetadata(adapter, root, probe, copilotPolicy, [], {
                  prepared: gate, execute: true, signal, base: rejected.candidate, timeoutMs: 150_000,
                  send: (address, text, signal) => exec(core, ['send', '--json', '--force', address, text],
                    { windowsHide: true, timeout: 15_000, signal }),
                  async beforeGrant() {
                    signal.throwIfAborted();
                    activity.heartbeat({ invocation: probe.id, directory: probe.directory });
                    assert.equal(await git.target(project), base);
                    completion = activities.executeInvocation(probe);
                    void completion.catch(() => {});
                    copilotReady = { id: probe.id, provider: 'copilot', version: '1.0.105',
                      model: testModel.modelId, reasoning: testModel.reasoningEffort, session: probe.id };
                    if (!liveMixedRepair) {
                      signal.throwIfAborted();
                      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
                      signal.throwIfAborted();
                    }
                  },
                  async verifySource(launch, journal) {
                    const candidate = await git.candidate(launch.cwd);
                    assert.equal(await git.command(launch.cwd, 'rev-parse', 'HEAD^'), rejected.candidate);
                    assert.equal(await git.command(launch.cwd, 'diff', '--name-only', base, candidate), 'README.md');
                    assert.equal(readFileSync(join(launch.cwd, 'README.md'), 'utf8'), docs);
                    assert.equal(roleResult(launch.directory).candidate, candidate);
                    verifyReadmeView(journal, launch.cwd, ['Baseline', 'Incomplete fixture command.']);
                    nativeRepair = { candidate };
                  },
                  record(evidence) {
                    assert.equal(evidence.delegates, 0);
                    nativeRepair = { ...nativeRepair, ...evidence };
                  },
                });
                assert.deepEqual(await completion, observed);
                return observed;
              } finally {
                await completion?.catch(() => {});
              }
            }
            launched.set(spec.id, spec);
            if (!isRepair && !isVerifier) return activities.executeInvocation(spec);
            const signal = Context.current().cancellationSignal;
            const stage = { signal };
            activeStages.set(spec.id, stage);
            const revoke = () => {
              if (stage.terminal) held.revoke(stage.terminal);
              if (isRepair) rmSync(repairGrant, { force: true });
            };
            signal.addEventListener('abort', revoke, { once: true });
            try {
              return await activities.executeInvocation(spec);
            } finally {
              signal.removeEventListener('abort', revoke);
              revoke();
              activeStages.delete(spec.id);
            }
          } catch (error) {
            if (activity.cancellationSignal.aborted) throw error;
            throw ApplicationFailure.create({ message: error instanceof Error ? error.message : String(error),
              cause: error instanceof Error ? error : undefined, nonRetryable: true });
          } finally {
            if (heartbeat) clearInterval(heartbeat);
          }
        },
      } });
      await worker.runUntil(async () => {
        workflow = await deadline(() => client.workflow.start('invocationProof', { workflowId: id, taskQueue: id, args: [repair ? developer : author, children, review] }));
        const cancelAndVerify = async () => {
          await deadline(() => workflow.cancel());
          await assert.rejects(deadline(() => workflow.result(), 15_000), /cancel/i);
          assert.equal(await git.target(project), base);
          await Worker.runReplayHistory({ workflowsPath }, await deadline(() => workflow.fetchHistory()), id);
        };
        let announcedApproval = false;
        const observeApprovals = async () => {
          const { approval, authorWaiting } = repairApprovals([...released].map(spec => ({ id: spec.id, events: invocationEvents(spec.directory) })),
            attendedRepair ? assignmentOwner?.id : undefined);
          if (approval) {
            await cancelAndVerify();
            assert.fail(`The native assignment reached an unresolved approval: ${approval.method}`);
          }
          if (authorWaiting && !announcedApproval) {
            process.stderr.write('The isolated Codex Developer is waiting for a native approval decision. Review the prompt in the attached terminal.\n');
            announcedApproval = true;
          }
        };
        const admit = async (scope, launchedRole, servers, wait) => {
          const file = name => join(scope.directory, name + '.json');
          const until = Date.now() + wait;
          while (Date.now() < until && !existsSync(file('native-ui')) && !existsSync(file('result'))) {
            await observeApprovals();
            await setTimeout(100);
          }
          assert.ok(existsSync(file('native-ui')), existsSync(file('result')) ? JSON.stringify(read(file('result'))) : 'The native assignment did not reach its held TUI');
          const spec = launchedRole();
          const native = read(file('native-session')), hooks = read(file('native-mvp-hook-readiness'));
          assert.deepEqual({ modelId: native.model, reasoningEffort: native.reasoning }, testModel);
          assertQualifiedBackendVersion('codex', native.version);
          assert.equal(native.id, spec.id);
          assert.equal(hooks.thread, native.session);
          const guidance = read(file('native-guidance'));
          assert.equal(guidance.session, native.session);
          const expectedInput = codebaseMemoryGuidance({ status: 'disabled', reason: 'disabled-by-project' }) + '\n\n' + readInvocationInput(spec);
          assert.equal(readFileSync(join(spec.directory, 'stdin.txt'), 'utf8'), expectedInput);
          assert.equal(guidance.sha256, createHash('sha256').update(expectedInput).digest('hex'));
          assert.equal(existsSync(file('native-ui-ready')), false);
          const readEvents = () => invocationEvents(spec.directory);
          for (const serverName of ['herdr_factory', ...servers]) {
            const resourceStatus = () => readEvents().findLast(event => event.method === 'mcpServer/startupStatus/updated' &&
              (event.params.name ?? event.params.serverName) === serverName && event.params.threadId === native.session);
            const resourceDeadline = Date.now() + 10_000;
            let serverReady = resourceStatus();
            while (Date.now() < resourceDeadline && (!serverReady || serverReady.params.status === 'starting')) {
              await setTimeout(100);
              serverReady = resourceStatus();
            }
            assert.equal(serverReady?.params.status, 'ready', JSON.stringify(serverReady?.params));
          }
          const terminal = (await adapter.find(spec))?.address;
          const holdDeadline = Date.now() + 5_000;
          const heldTerminal = () => existsSync(held.receipt) && readFileSync(held.receipt, 'utf8') === terminal;
          while (!heldTerminal() && Date.now() < holdDeadline) await setTimeout(100);
          assert.ok(heldTerminal(), 'The exact native TUI footer was held');
          const authorTerminal = repair && !mixedRepair && scope === nativeOwner;
          if (authorTerminal) {
            const { stdout } = await exec(core, ['get', '--json', terminal], { env: process.env, windowsHide: true, timeout: 10_000 });
            const attached = JSON.parse(stdout);
            assert.equal(attached.address, terminal);
            assert.equal(attached.labels?.['factory-invocation'], spec.id);
            assert.equal(attached.state, 'live');
          }
          assert.equal(readEvents().some(event => event.method === 'turn/started'), false);
          assert.equal(existsSync(auth), live);
          if ((prepare || repair) && publicPolicyDigest(config) !== configHash) {
            const finalConfig = readFileSync(config, 'utf8');
            const keys = value => value.split(/\r?\n/).map(line => line.replace(/=.*/, '=')).filter(Boolean);
            assert.fail(`Native config changed before assignment admission: ${JSON.stringify({ before: keys(initialConfig), after: keys(finalConfig) })}`);
          }
          if (live) {
            assertGuardedPublicCodex(guarded);
            assert.equal(publicPolicyDigest(config), configHash);
            for (const [path, digest] of toolHashes) assert.equal(publicPolicyDigest(path), digest);
            assert.equal(publicPolicyDigest(held.command), gateHash);
            assert.equal(await git.target(project), base);
            const stage = activeStages.get(spec.id);
            assert.ok(stage, 'The exact native role must still own its Activity');
            stage.signal.throwIfAborted();
            if (liveRepair && scope === nativeOwner) {
              assert.ok(repairGrantBytes);
              assert.ok(publishInvocationArtifact(repairGrant, repairGrantBytes));
            }
            stage.terminal = terminal;
            assert.ok(held.release(terminal));
            released.add(spec);
            if (attendedRepair && authorTerminal) {
              process.stderr.write(`Attach to the isolated Codex Developer from a separate PowerShell window:\n${repairConsole(core, environment, terminal)}\n`);
            }
          }
          return native;
        };
        const native = mixedRepair ? await (async () => {
          const until = Date.now() + 55_000;
          while (!copilotReady && Date.now() < until) await setTimeout(100);
          assert.ok(copilotReady, 'The native Copilot repair must reach its exact held prompt');
          return copilotReady;
        })() : await admit(nativeOwner, () => assignmentOwner, repair ? ['fixture_repair'] : prepare ? ['fixture_source'] : [], 35_000);
        let turns = 0, usage;
        const verificationSession = completesRepair ? await admit(repairVerifier, () => reviewed, ['fixture_source'], 150_000).catch(async error => {
          if (attendedRepair && (await deadline(() => workflow.describe())).status.name === 'RUNNING') await cancelAndVerify();
          throw error;
        }) : native;
        if (live) {
          let settled = false;
          const result = deadline(() => workflow.result(), 310_000).finally(() => { settled = true; });
          void result.catch(() => {});
          while (!settled) {
            await observeApprovals();
            await setTimeout(250);
          }
          const outcome = await result;
          const commits = (await git.command(repo, 'rev-list', `${base}..${context.candidate}`)).split(/\s+/);
          assert.deepEqual(outcome.delivery,
            { status: 'delivered', commit: context.candidate, base, commits, policyHash: context.policyHash }, JSON.stringify(outcome.verification));
          assert.equal(outcome.verification.pass, true);
          assert.deepEqual(outcome.checks.map(({ state, exitCode }) => ({ state, exitCode })), [{ state: 'completed', exitCode: 0 }]);
          assert.deepEqual(outcome.integrationChecks.map(({ state, exitCode }) => ({ state, exitCode })), [{ state: 'completed', exitCode: 0 }]);
          assert.equal(await git.target(project), context.candidate);
          assert.equal(await git.command(repo, 'reflog', 'show', '--format=%H', 'fixture-target'), context.candidate + '\n' + base);
          assert.equal(await git.command(repo, 'status', '--porcelain'), '');
          assert.ok(nativeReview);
          if (completesRepair) {
            assert.equal(outcome.repairs, 1);
            assert.equal(released.size, mixedRepair ? 1 : 2);
            assert.equal(adapter.inspectInvocationProcesses(reviewed), 'NO_LIVE_PROCESSES');
          }
          const events = invocationEvents(reviewed.directory);
          turns = nativeReview.turns;
          usage = events.findLast(event => event.method === 'thread/tokenUsage/updated' && event.params.threadId === verificationSession.session)?.params.tokenUsage?.total;
        } else {
          await deadline(() => workflow.cancel());
          await assert.rejects(deadline(() => workflow.result(), 15_000), /cancel/i);
          const events = invocationEvents(assignmentOwner.directory);
          assert.equal(events.some(event => event.method === 'turn/started' || event.method === 'thread/tokenUsage/updated'), false);
          assert.equal(await git.target(project), base);
          if (repair) {
            assert.equal(await git.candidate(assignmentOwner.cwd), rejected.candidate);
            assert.deepEqual([...launched.keys()], [author.id, rejected.failedCheck, assignmentOwner.id]);
          }
        }
        assert.equal(adapter.inspectInvocationProcesses(assignmentOwner), 'NO_LIVE_PROCESSES');
        await Worker.runReplayHistory({ workflowsPath }, await deadline(() => workflow.fetchHistory()), id);
        successful = true;
        t.diagnostic(JSON.stringify({ runId: workflow.firstExecutionRunId, assignmentOwner: assignmentOwner.id, session: native.session,
          candidate: (context ?? rejected).candidate, base, policyHash: (context ?? rejected).policyHash, rejected,
          nativeVersion: native.version, turns, verificationSession: live ? verificationSession.session : undefined, nativeRepair, nativeReview, usage }));
      });
    } catch (error) {
      for (const spec of released) {
        const events = invocationEvents(spec.directory);
        t.diagnostic(JSON.stringify({ runId: workflow?.firstExecutionRunId, assignmentOwner: spec.id,
          approvals: events.filter(isApproval).map(event => ({ method: event.method, thread: event.params.threadId })),
          tools: events.filter(event => ['item/started', 'item/completed'].includes(event.method)
            && ['commandExecution', 'mcpToolCall'].includes(event.params.item?.type))
            .map(event => ({ thread: event.params.threadId, type: event.params.item.type,
              server: event.params.item.server, tool: event.params.item.tool, status: event.params.item.status })),
          usage: events.filter(event => event.method === 'thread/tokenUsage/updated')
            .map(event => ({ thread: event.params.threadId, usage: event.params.tokenUsage?.total })),
          turns: events.filter(event => event.method === 'turn/started' || event.method === 'thread/status/changed')
            .map(event => ({ method: event.method, thread: event.params.threadId, status: event.params.status?.type })),
          result: existsSync(join(spec.directory, 'result.json')) ? read(join(spec.directory, 'result.json')) : undefined }));
      }
      throw error;
    } finally {
      const failures = [];
      try {
        for (const spec of launched.values()) {
          if (!existsSync(join(spec.directory, 'containment-required.json'))) continue;
          try {
            await adapter.stop(await adapter.find(spec) ?? { ...spec, address: `retained:${spec.id}` });
            assert.equal(adapter.inspectInvocationProcesses(spec), 'NO_LIVE_PROCESSES');
            const record = join(spec.directory, 'native-environment.json');
            if (!existsSync(record)) continue;
            const { temporary } = read(record);
            const scratch = realpathSync.native(temporary);
            assert.equal(dirname(scratch).toLowerCase(), realpathSync.native(join(homedir(), 'AppData', 'Local', 'Temp')).toLowerCase());
            assert.match(basename(scratch), /^hf-cdx-[a-zA-Z0-9]+$/);
            assert.equal(scratch.toLowerCase(), temporary.toLowerCase());
            rmSync(scratch, { recursive: true, force: true });
          } catch (error) { failures.push(error); }
        }
        await exec(core, ['server', 'stop'], { windowsHide: true, timeout: 15_000 });
      } finally {
        try { await connection?.close(); }
        finally { await server.close(); }
      }
      if (failures.length) throw new AggregateError(failures, 'Could not verify all owned invocation stops');
      safeToClean = true;
      if (released.size && !successful) t.diagnostic(JSON.stringify({ attemptedNativeTurns: auditAttemptedTurns(home) }));
      if (mixedRepair && assignmentOwner) {
        const journal = join(copilotPolicy.home, 'session-state', assignmentOwner.id, 'events.jsonl');
        const events = existsSync(journal) ? readFileSync(journal, 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse) : [];
        if (!liveMixedRepair) assertNoCopilotModelWork(events);
        else if (events.length) {
          const sha256 = publicPolicyDigest(journal);
          writeFileSync(join(copilotPolicy.policyRoot, 'mixed-repair-proof.json'), JSON.stringify({ runId: workflow?.firstExecutionRunId,
            developer: assignmentOwner.id, base, rejected, candidate: nativeRepair?.candidate, completed: successful, journal, sha256 }, null, 2));
          t.diagnostic(JSON.stringify({ retainedJournal: journal, sha256 }));
        }
        if (liveMixedRepair && !successful && events.length) {
          assertRoutedCopilotModelProgress(events);
          t.diagnostic(JSON.stringify({ copilotSession: assignmentOwner.id, nativeRepair,
            observedUsage: events.filter(event => event.type === 'session.usage_record').length }));
        }
      }
    }
  });
