import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {describeEnvironment, environmentDoctorRows, parseEnvironments, runEnvironmentProbe, type EnvironmentProfile} from '../src/environments.ts';
import {probeRefusal} from '../src/env-cli.ts';
import {loadProject} from '../src/project.ts';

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

test('the probe reports success, failure with its last output and a missing tool', () => {
  const repo = mkdtempSync(join(tmpdir(), 'crucible-env-probe-'));
  try {
    const parse = (fields: Record<string, unknown>) => parseEnvironments([profile(fields)])[0]!;
    const passed = runEnvironmentProbe(parse({}), repo);
    assert.equal(passed.ok, true);
    assert.match(passed.detail, /^Probe passed in \d+\.\d s\.$/);
    const failed = runEnvironmentProbe(parse({probe: node('console.error("AADSTS700082: expired");process.exit(3)')}), repo);
    assert.deepEqual([failed.ok, failed.exitCode], [false, 3]);
    assert.match(failed.detail, /exit code 3\. Last output: AADSTS700082: expired Check that az is signed in as test-subscription\./);
    const missing = runEnvironmentProbe(parse({probe: {executable: 'crucible-missing-probe-tool', args: []}}), repo);
    assert.equal(missing.ok, false);
    assert.match(missing.detail, /crucible-missing-probe-tool was not found/);
    const slow = runEnvironmentProbe(parse({probe: {...node('setTimeout(()=>{},10000)'), timeoutMs: 300}}), repo);
    assert.equal(slow.ok, false);
    assert.match(slow.detail, /did not finish within 0\.3 s/);
  } finally {
    rmSync(repo, {recursive: true, force: true});
  }
});

test('ask-first profiles need the owner\'s go and never run for a superagent identity', () => {
  const ask = {...parseEnvironments([profile({level: 'ask-first'})])[0]!} as EnvironmentProfile;
  assert.match(probeRefusal(ask, {})!, /ask-first: every run needs the owner's go\. Ask the owner first, then run crucible env check test --yes/);
  assert.equal(probeRefusal(ask, {ownerGo: true}), undefined);
  assert.match(probeRefusal(ask, {identity: 'ops', ownerGo: true})!, /a superagent identity cannot check it/);
  for (const level of ['unattended', 'read-only'])
    assert.equal(probeRefusal(parseEnvironments([profile({level})])[0]!, {identity: 'ops'}), undefined);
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
      profile({name: 'broken', level: 'read-only', signIn: undefined, probe: node('console.log("401 Unauthorized");process.exit(1)')}),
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
  assert.equal(env_('check', 'staging', '--yes').status, 0);
  const unknown = env_('check', 'prod');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /no environment named prod\. Known: test, staging, broken\./);
});

test('doctor has a row per profile: probed when unattended or read-only, described when offline or ask-first', () => {
  const profiles = parseEnvironments([profile(), profile({name: 'staging', level: 'ask-first'}),
    profile({name: 'replica', level: 'read-only', probe: node('process.exit(2)')})]);
  const probed: string[] = [];
  const probe = (item: EnvironmentProfile) => {
    probed.push(item.name);
    return {name: item.name, ok: item.name === 'test', exitCode: item.name === 'test' ? 0 : 2, durationMs: 5,
      detail: item.name === 'test' ? 'Probe passed in 0.0 s.' : 'The probe failed with exit code 2.'};
  };
  assert.deepEqual(environmentDoctorRows(profiles, '.', {probe}), [
    {name: 'Environment test', ok: true, note: 'unattended; Probe passed in 0.0 s.'},
    {name: 'Environment staging', ok: true, info: true, note: "ask-first; probe not run without the owner's go. Run crucible env check staging --yes."},
    {name: 'Environment replica', ok: false, warning: true, note: 'read-only; The probe failed with exit code 2.'},
  ]);
  assert.deepEqual(probed, ['test', 'replica']);
  probed.length = 0;
  assert.ok(environmentDoctorRows(profiles, '.', {offline: true, probe}).every(row => row.info && /probe not run/.test(row.note)));
  assert.deepEqual(probed, []);
});
