import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {describeEnvironment, environmentCheckCli, environmentsLine, environmentDoctorRows, environmentUnavailableOutput, parseEnvironments, runEnvironmentProbe, type EnvironmentProfile} from '../src/checks/environments.ts';
import {probeRefusal} from '../src/checks/env-cli.ts';
import {exclusiveCheckKey, loadProject, parseProjectChecks, projectCheckInvocations} from '../src/project/project.ts';
import {routeSuggestion} from '../src/work/intake-workflow.ts';
import {checkEnvironment, escapedDefectNote, escapedDefectSuggestion} from '../src/checks/check-resource-output.ts';
import {setupCheckResults} from '../src/checks/setup-checks.ts';

const node = (code: string) => ({executable: process.execPath, args: ['-e', code]});
const profile = (fields: Record<string, unknown> = {}) => ({
  name: 'test', purpose: 'Shared test tenant the integration runs against', level: 'unattended',
  signIn: {tool: 'az', account: 'test-subscription'},
  tools: [{name: 'azure-mcp', kind: 'mcp', access: 'read'}, {name: 'deploy.ps1', kind: 'cli', access: 'write', note: 'owner only'}],
  probe: node('process.exit(0)'), ...fields,
});

test('parses environment profiles with their level, sign-in labels, tools and probe', () => {
  const [parsed] = parseEnvironments([profile()]);
  assert.deepEqual(parsed, {...profile(), tools: profile().tools});
  assert.match(describeEnvironment(parsed!), /^test \[unattended\]: Shared test tenant .* Sign in: az as test-subscription\. Tools: azure-mcp \(mcp, read\), deploy\.ps1 \(cli, write\)\. Probe: /);
  const [minimal] = parseEnvironments([{name: 'prod-db', purpose: 'Production read replica', level: 'read-only', probe: {executable: 'psql', args: ['-p', '5432', '-c', 'select 1']}}]);
  for (const args of [['-p5432'], ['-P', '3306', '-u', 'reader'], ['-Path', 'C:\\probe'], ['/subscriptions/production/resourceGroups/integration-tests/providers']])
    assert.doesNotThrow(() => parseEnvironments([{...minimal, probe: {executable: 'tool', args}}]), args.join(' '));
  assert.deepEqual(minimal!.tools, []);
  assert.equal(minimal!.signIn, undefined);
});

for (const [label, input, message] of [
  ['a password field', [profile({password: 'x'})], /never stores passwords, tokens or keys: remove password/],
  ['a token in signIn', [profile({signIn: {tool: 'gh', account: 'bot', token: 'x'}})], /remove token from environment test signIn/],
  ['a secret in the probe', [profile({probe: {executable: 'tool', args: ['--client-secret', 'abc']}})], /passes --client-secret on the command line/],
  ['an inline password flag', [profile({probe: {executable: 'tool', args: ['--password=abc']}})], /passes --password on the command line/],
  ['a connection string', [profile({probe: {executable: 'sqlcmd', args: ['Server=x;Password=abc']}})], /looks like it carries a credential/],
  ['a URL with a password', [profile({probe: {executable: 'curl', args: ['https://user:pass@example.test/health']}})], /looks like it carries a credential/],
  ['a token-shaped value', [profile({purpose: 'uses ghp_' + 'a'.repeat(36)})], /looks like it carries a credential/],
  ['a password in an environment assignment', [profile({probe: {executable: 'env', args: ['PGPASSWORD=hunter2', 'psql']}})], /looks like it carries a credential/],
  ['an account key', [profile({probe: {executable: 'az', args: ['storage', 'container', 'list', '--account-key', 'abc']}})], /passes --account-key/],
  ['a curl user:password', [profile({probe: {executable: 'curl', args: ['-u', 'admin:hunter2', 'https://example.test']}})], /passes -u/],
  ['an authorization header', [profile({probe: {executable: 'curl', args: ['-H', 'Authorization: Bearer abc', 'https://example.test']}})], /looks like it carries a credential/],
  ['a glued MySQL password', [profile({probe: {executable: 'mysql', args: ['-uroot', '-phunter2']}})], /passes -p/],
  ['a sqlcmd password', [profile({probe: {executable: 'sqlcmd', args: ['-U', 'sa', '-P', 'hunter2']}})], /passes -P/],
  ['a service principal password', [profile({probe: {executable: 'az', args: ['login', '--service-principal', '-u', 'id', '-p', 'hunter2']}})], /passes -p/],
  ['a storage key', [profile({probe: {executable: 'tool', args: ['Kx9' + 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7dE9==']}})], /looks like it carries a credential/],
  ['a write tool on a read-only profile', [profile({level: 'read-only'})], /read-only, so it cannot list a write tool/],
  ['an unknown field', [profile({deploy: 'x'})], /Unknown field deploy in environment test/],
  ['an unknown level', [profile({level: 'always'})], /needs a level: unattended, ask-first or read-only/],
  ['no probe', [profile({probe: undefined})], /needs a probe/],
  ['a duplicate name', [profile(), profile({name: 'TEST'})], /Two environments are named TEST/],
  ['a bad name', [profile({name: 'has space'})], /An environment name uses/],
  ['a bad tool kind', [profile({tools: [{name: 'x', kind: 'api', access: 'read'}]})], /needs a name, a kind \(mcp, cli or connector\), access/],
  ['not a list', {}, /environments must be an array/],
] as const) {
  test('refuses an environment profile with ' + label, () => {
    assert.throws(() => parseEnvironments(input), (error: unknown) => error instanceof Error && message.test(error.message));
  });
}

test('the probe reports success, failure with its redacted last output, a missing tool and a timeout', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'crucible-env-probe-'));
  try {
    const parse = (fields: Record<string, unknown>) => parseEnvironments([profile(fields)])[0]!;
    const passed = await runEnvironmentProbe(parse({}), repo);
    assert.equal(passed.ok, true);
    assert.match(passed.detail, /^Probe passed in \d+\.\d s\.$/);
    const failed = await runEnvironmentProbe(parse({probe: node('console.error("AADSTS700082: expired");process.exit(3)')}), repo);
    assert.deepEqual([failed.ok, failed.exitCode], [false, 3]);
    assert.match(failed.detail, /exit code 3\. Last output: AADSTS700082: expired Check that az is signed in as test-subscription\./);
    const leaked = await runEnvironmentProbe(parse({probe: node('console.error(["Server=db", "Pass" + "word=hunter2"].join(";"));process.exit(1)')}), repo);
    assert.match(leaked.detail, /Last output: Server=db;Password=\[credential redacted\]/);
    assert.doesNotMatch(leaked.detail, /hunter2/);
    const missing = await runEnvironmentProbe(parse({probe: {executable: 'crucible-missing-probe-tool', args: []}}), repo);
    assert.equal(missing.ok, false);
    assert.match(missing.detail, /crucible-missing-probe-tool was not found/);
    const started = Date.now();
    const slow = await runEnvironmentProbe(parse({probe: {...node('require("child_process").spawn(process.execPath,["-e","setTimeout(()=>{},20000)"],{stdio:"inherit"});setTimeout(()=>{},20000)'), timeoutMs: 300}}), repo);
    assert.ok(Date.now() - started < 5000, 'a probe whose child keeps the pipes open still stops at its timeout');
    assert.equal(slow.ok, false);
    assert.match(slow.detail, /did not finish within 0\.3 s/);
  } finally {
    rmSync(repo, {recursive: true, force: true});
  }
});

test('ask-first profiles need the owner\'s go and never run for a superagent identity', () => {
  const ask = {...parseEnvironments([profile({level: 'ask-first'})])[0]!} as EnvironmentProfile;
  assert.match(probeRefusal(ask, {})!, /ask-first: every run needs the owner's go\. The owner runs crucible env check test --yes in their own terminal/);
  assert.equal(probeRefusal(ask, {ownerGo: true}), undefined);
  assert.match(probeRefusal(ask, {identity: 'ops', ownerGo: true})!, /a superagent identity cannot check it/);
  for (const level of ['unattended', 'read-only'])
    assert.equal(probeRefusal(parseEnvironments([profile({level, tools: []})])[0]!, {identity: 'ops'}), undefined);
});

test('a project config carries its environments and refuses invalid ones', t => {
  const root = mkdtempSync(join(tmpdir(), 'crucible-env-project-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const file = join(root, 'crucible.json');
  const base = {id: 'sample', repo: '.', target: 'main', checks: [{name: 'test', executable: 'node', args: ['--test']}]};
  writeFileSync(file, JSON.stringify({...base, environments: [profile()]}));
  assert.equal(loadProject(file).environments?.[0]?.name, 'test');
  writeFileSync(file, JSON.stringify(base));
  assert.equal(loadProject(file).environments, undefined);
  writeFileSync(file, JSON.stringify({...base, environments: [profile({apiKey: 'x'})]}));
  assert.throws(() => loadProject(file), /remove apiKey/);
});

test('env list and env check describe and probe the declared environments', t => {
  const root = mkdtempSync(join(tmpdir(), 'crucible-env-cli-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const repo = join(root, 'project'), state = join(root, 'state');
  mkdirSync(repo);
  mkdirSync(state);
  const env: NodeJS.ProcessEnv = {...process.env, LOCALAPPDATA: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: join(root, 'gitconfig')};
  delete env.CRUCIBLE_SUPERAGENT_TOKEN;
  delete env.CRUCIBLE_SUPERAGENT_RUN;
  assert.equal(spawnSync('git', ['init', '-b', 'main'], {cwd: repo, env, encoding: 'utf8'}).status, 0);
  writeFileSync(join(repo, 'crucible.json'), JSON.stringify({id: 'sample', repo: '.', target: 'main',
    checks: [{name: 'test', executable: 'node', args: ['--test']}], environments: [
      profile(),
      profile({name: 'staging', level: 'ask-first', probe: node('process.exit(0)')}),
      profile({name: 'broken', level: 'read-only', signIn: undefined, tools: [], probe: node('console.log("401 Unauthorized");process.exit(1)')}),
    ]}));
  const cli = fileURLToPath(new URL('../scripts/crucible.mjs', import.meta.url));
  const env_ = (...args: string[]) => spawnSync(process.execPath, [cli, 'env', ...args, '--state', state], {cwd: repo, env, encoding: 'utf8'});

  const list = env_('list');
  assert.equal(list.status, 0, list.stderr);
  assert.deepEqual(list.stdout.trim().split('\n').map(line => line.split(' ')[0]), ['test', 'staging', 'broken']);
  const json = env_('list', '--json');
  assert.equal(json.status, 0, json.stderr);
  const listed = JSON.parse(json.stdout);
  assert.equal(listed.project, 'sample');
  assert.deepEqual(listed.environments.map((item: {name: string; agentsMayProbe: boolean}) => [item.name, item.agentsMayProbe]),
    [['test', true], ['staging', false], ['broken', true]]);

  const passed = env_('check', 'test');
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /^test: connected\. Probe passed/);
  const failed = env_('check', 'broken', '--json');
  assert.equal(failed.status, 1);
  assert.deepEqual([JSON.parse(failed.stdout).ok, JSON.parse(failed.stdout).level], [false, 'read-only']);
  assert.match(JSON.parse(failed.stdout).detail, /exit code 1\. Last output: 401 Unauthorized$/);
  const asked = env_('check', 'staging');
  assert.equal(asked.status, 1);
  assert.match(asked.stderr, /ask-first: every run needs the owner's go/);
  assert.equal(JSON.parse(env_('check', 'staging', '--json').stdout).needsOwnerGo, true);
  assert.equal(env_('check', 'staging', '--yes').status, 0);
  const unknown = env_('check', 'prod');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /no environment named prod\. Known: test, staging, broken\./);
});

test('doctor has a row per profile: probed when unattended or read-only, described when offline or ask-first', async () => {
  const profiles = parseEnvironments([profile(), profile({name: 'staging', level: 'ask-first'}),
    profile({name: 'replica', level: 'read-only', tools: [], probe: node('process.exit(2)')})]);
  const probed: string[] = [];
  const probe = (item: EnvironmentProfile) => {
    probed.push(item.name);
    return {name: item.name, ok: item.name === 'test', exitCode: item.name === 'test' ? 0 : 2, durationMs: 5,
      detail: item.name === 'test' ? 'Probe passed in 0.0 s.' : 'The probe failed with exit code 2.'};
  };
  assert.deepEqual(await environmentDoctorRows(profiles, '.', {probe}), [
    {name: 'Environment test', ok: true, note: 'unattended; Probe passed in 0.0 s.'},
    {name: 'Environment staging', ok: true, info: true, note: "ask-first; probe not run without the owner's go. Run crucible env check staging --yes."},
    {name: 'Environment replica', ok: false, warning: true, note: 'read-only; The probe failed with exit code 2.'},
  ]);
  assert.deepEqual(probed, ['test', 'replica']);
  probed.length = 0;
  assert.ok((await environmentDoctorRows(profiles, '.', {offline: true, probe})).every(row => row.info && /probe not run/.test(row.note)));
  assert.deepEqual(probed, []);
});

const local = {name: 'unit', executable: 'node', args: ['--test']};
const smoke = {name: 'smoke', environment: 'test', executable: 'node', args: ['scripts/smoke.mjs']};

test('an environment check runs after the local checks through the wrapper, one at a time and only at delivery', () => {
  const {checks} = parseProjectChecks({checks: [smoke, local], environments: [profile()]});
  assert.deepEqual(checks.map(check => check.name), ['unit', 'smoke']);
  const check = checks[1]!;
  assert.deepEqual({...check, args: undefined}, {name: 'smoke', kind: 'test', executable: process.execPath, args: undefined,
    environment: 'test', tier: 'full', exclusive: true, runOnContribution: false});
  assert.equal(check.args[0], environmentCheckCli);
  assert.deepEqual(JSON.parse(check.args[1]!), {environment: 'test', level: 'unattended', probe: profile().probe,
    signIn: profile().signIn, command: {executable: 'node', args: ['scripts/smoke.mjs']}});
  const fast = parseProjectChecks({checks: [local, {...smoke, tier: 'fast', exclusive: false}], environments: [profile()]}).checks[1]!;
  assert.deepEqual([fast.tier, fast.exclusive], ['fast', false]);
});

for (const [label, checks, environments, message] of [
  ['an unknown environment', [local, smoke], [], /names environment test, which the project does not declare/],
  ['an ask-first environment', [local, smoke], [profile({level: 'ask-first'})], /ask-first, so the Runner cannot check against it unattended/],
  ['no local check', [smoke], [profile()], /An environment check requires at least one local check/],
  ['cross-base reuse', [local, {...smoke, crossBaseInputs: {exclude: ['docs']}}], [profile()], /cannot reuse results across bases/],
  ['an affected check', [local, {name: 'affected', kind: 'affected', environment: 'test', commands: []}], [profile()], /Only a command check can name an environment/],
] as const) {
  test('refuses an environment check with ' + label, () => {
    assert.throws(() => parseProjectChecks({checks, environments}), message);
  });
}

test('the environment check wrapper probes first and marks an unreachable environment as unavailable', t => {
  const root = mkdtempSync(join(tmpdir(), 'crucible-env-check-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const marker = join(root, 'ran');
  const run = (probeExit: number, commandExit: number) => {
    rmSync(marker, {force: true});
    const [, check] = parseProjectChecks({checks: [local, {...smoke, executable: process.execPath,
      args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)},'1');console.log('smoke output');process.exit(${commandExit})`]}],
    environments: [profile({probe: node(`console.log('probe said no');process.exit(${probeExit})`)})]}).checks;
    return spawnSync(check!.executable, check!.args, {cwd: root, encoding: 'utf8',
      env: {...process.env, CRUCIBLE_ENVIRONMENT_PROBE_ATTEMPTS: '2', CRUCIBLE_ENVIRONMENT_PROBE_RETRY_MS: '10'}});
  };
  const passed = run(0, 0);
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(passed.stdout, /^Environment check against test \(unattended\)\.\nsmoke output\n$/);
  const failed = run(0, 4);
  assert.equal(failed.status, 4, 'the command\'s own failure is an ordinary check failure');
  assert.equal(environmentUnavailableOutput(failed.stdout), false);
  const [, missingTool] = parseProjectChecks({checks: [local, {...smoke, executable: 'crucible-missing-environment-tool', args: []}],
    environments: [profile()]}).checks;
  const missing = spawnSync(missingTool!.executable, missingTool!.args, {cwd: root, encoding: 'utf8'});
  assert.equal(missing.status, 75, 'a tool missing on the Runner is infrastructure, not a finding');
  assert.match(missing.stdout, /Crucible environment unavailable: test\. crucible-missing-environment-tool was not found on the Runner/);
  const unreachable = run(1, 0);
  assert.equal(unreachable.status, 75);
  assert.equal(existsSync(marker), false, 'the command never runs against an unreachable environment');
  assert.match(unreachable.stdout, /Probe attempt 1 of 2: The probe failed with exit code 1\. Last output: probe said no/);
  assert.match(unreachable.stdout.trim().split('\n').at(-1)!, /^Crucible environment unavailable: test\. The probe failed with exit code 1\./);
  assert.equal(environmentUnavailableOutput(unreachable.stdout), true);
  assert.equal(environmentUnavailableOutput(unreachable.stdout + 'a later line\n'), false, 'only the last line counts');
});

test('naming the investigation route opts out of the route suggestion', () => {
  const intake = (text: string) => ({messages: [{role: 'user' as const, content: text}]});
  const environments = parseEnvironments([profile()]);
  assert.equal(routeSuggestion(intake('investigation: the test tenant rejects saves'), {environments}).due, false);
  assert.equal(routeSuggestion(intake('the test tenant rejects saves'), {environments}).due, true);
  assert.equal(routeSuggestion(intake('this needs investigation'), {}).due, true, 'only a project with environments has the route');
  assert.equal(environmentsLine(undefined), undefined);
  const line = environmentsLine(parseEnvironments([profile({level: 'ask-first'}), profile({name: 'replica', level: 'read-only', tools: [{name: 'psql', kind: 'cli', access: 'read'}]})]))!;
  assert.match(line, /^environments: test \[ask-first\]; replica \[read-only\] read tools: psql \(cli\)\. /);
  assert.match(line, /Never read an ask-first environment yourself: ask the owner to check it in their own terminal/);
});

test('environment checks against one profile share its lock, and a coverage check counts as local', () => {
  const {checks} = parseProjectChecks({checks: [local, smoke, {...smoke, name: 'smoke-2'}], environments: [profile()]});
  const [, first, second] = projectCheckInvocations({id: 'job', directory: '/tmp/job', cwd: '/tmp/job'}, checks, 1000, undefined, undefined, undefined, '/repo');
  assert.ok(first!.exclusiveCheck && first!.exclusiveCheck === second!.exclusiveCheck);
  assert.notEqual(first!.exclusiveCheck, exclusiveCheckKey('/repo', 'smoke'));
  assert.doesNotThrow(() => parseProjectChecks({checks: [smoke], environments: [profile()],
    coverage: {executable: 'node', args: ['--test'], report: 'coverage/lcov.info'}}));
});

test('setup verification never runs an environment check', t => {
  const root = mkdtempSync(join(tmpdir(), 'crucible-env-setup-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const repo = join(root, 'repo'), state = join(root, 'state'), marker = join(root, 'ran');
  mkdirSync(repo);
  const file = join(repo, 'crucible.json');
  writeFileSync(file, '{}');
  const {checks} = parseProjectChecks({checks: [{name: 'unit', executable: process.execPath, args: ['-e', 'process.exit(0)']},
    {...smoke, executable: process.execPath, args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)},'1')`]}],
  environments: [profile({probe: node(`require('node:fs').writeFileSync(${JSON.stringify(marker)},'1')`)})]});
  const result = setupCheckResults(state, repo, file, checks, 60_000, true)!;
  assert.deepEqual(result.results.map(item => [item.name, item.exitCode]), [['unit', 0]]);
  assert.deepEqual(result.unverified, ['smoke']);
  assert.equal(existsSync(marker), false);
});

test('an environment check keeps its invocation identity, its profile is read from the wrapper, and the escaped-defect note names the passed local checks', () => {
  const {checks} = parseProjectChecks({checks: [local, smoke], environments: [profile()]});
  const [localInvocation, environmentInvocation] = projectCheckInvocations({id: 'dev', directory: 'd', cwd: 'c'}, checks, 1000);
  // Receipts recorded before #856 are compared with these invocations, so no field may be added to them.
  assert.equal('environmentCheck' in environmentInvocation!, false);
  assert.equal(checkEnvironment(localInvocation!), undefined);
  assert.equal(checkEnvironment(environmentInvocation!), 'test');
  const note = escapedDefectNote('smoke', 'test', ['test', 'lint']);
  assert.match(note, /^Escaped defect: environment check smoke \(test\) failed although every local check passed on this candidate \(test, lint\)\./);
  assert.match(note, /\.factory\/lessons\.md \(one of the at most two lessons, file within 40 lines\) naming the local check that would have caught it/);
  assert.doesNotMatch(note, /FOLLOW-UP/);
  assert.match(note, /Never edit the project's `checks` yourself/);
  assert.match(escapedDefectSuggestion('smoke', 'test', ['test', 'lint']), /^Environment check smoke \(test\) failed after the local checks passed \(test, lint\)\. Consider adding a local check/);
});
