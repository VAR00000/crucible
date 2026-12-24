import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {backendIntakeCommand} from '../src/agents/backend-command.ts';
import {copilotIntakeCommand} from '../src/agents/copilot.ts';
import {environmentMcpHeadlessArgs, environmentMcpReasons, planEnvironmentMcp, sweepEnvironmentMcpDirectories} from '../src/checks/environment-mcp.ts';
import {environmentsLine, parseEnvironments} from '../src/checks/environments.ts';

const SECRET = 'owner-server-value-1234';
const profile = (fields: Record<string, unknown> = {}) => ({
  name: 'staging', purpose: 'Shared staging tenant', level: 'unattended',
  tools: [{name: 'azure', kind: 'mcp', access: 'read'}, {name: 'absent', kind: 'mcp', access: 'read'}, {name: 'deployer', kind: 'mcp', access: 'write'}],
  probe: {executable: 'node', args: ['-e', '0']}, ...fields,
});
const server = {type: 'stdio', command: 'azure-mcp', args: ['serve'], env: {AZURE_TOKEN: SECRET}};
const environments = (fields?: Record<string, unknown>) => parseEnvironments([profile(fields)]);
const askFirst = () => ({name: 'prod', purpose: 'Production', level: 'ask-first', tools: [{name: 'azure', kind: 'mcp', access: 'read'}], probe: {executable: 'node', args: ['-e', '0']}});

/** An owner home (with a space in its path) holding each CLI's own configuration declaring `azure` and `deployer`. */
function owner(t: test.TestContext, codex = `[mcp_servers.azure]\ncommand = "azure-mcp"\n[mcp_servers.azure.env]\nAZURE_TOKEN = "${SECRET}"\n[mcp_servers.deployer]\ncommand = "deploy"\n`) {
  const home = mkdtempSync(join(tmpdir(), 'hf env mcp ')), repo = join(home, 'my repo');
  mkdirSync(repo); mkdirSync(join(home, '.copilot')); mkdirSync(join(home, '.codex')); mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude.json'), JSON.stringify({mcpServers: {azure: server, deployer: {command: 'deploy'}, herdr_factory: {command: 'x'}}}));
  writeFileSync(join(home, '.copilot', 'mcp-config.json'), JSON.stringify({mcpServers: {azure: {type: 'local', command: 'azure-mcp', tools: ['*'], env: {AZURE_TOKEN: SECRET}}, deployer: {command: 'deploy'}}}));
  writeFileSync(join(home, '.codex', 'config.toml'), codex);
  t.after(() => rmSync(home, {recursive: true, force: true}));
  return {home, repo, env: {HOME: home, USERPROFILE: home} as NodeJS.ProcessEnv};
}

test('Codex disables every profile server its owner configured and never writes enabled=true or a value', t => {
  const {repo, env} = owner(t), args = environmentMcpHeadlessArgs(environments(), 'codex', repo, {env});
  // `absent` is not in config.toml, where a bare enabled=false table would be invalid.
  assert.deepEqual(args, ['-c', 'mcp_servers.azure.enabled=false', '-c', 'mcp_servers.deployer.enabled=false']);
  assert.deepEqual(environmentMcpHeadlessArgs(environments({level: 'ask-first'}), 'codex', repo, {env}), args);
  assert.deepEqual(environmentMcpHeadlessArgs(undefined, 'codex', repo, {env}), []);
  for (const cli of ['claude', 'copilot'] as const) assert.deepEqual(environmentMcpHeadlessArgs(environments(), cli, repo, {env}), [], cli);
});

test('Codex config: dotted keys, inline tables, quoted keys, comments and the trusted project layer are read', t => {
  const {repo, env, home} = owner(t, '');
  writeFileSync(join(home, '.codex', 'config.toml'), [`mcp_servers.dotted.command = "d"`,
    `projects."${repo.replaceAll('\\', '/')}".trust_level = "trusted"`,
    `[mcp_servers.'quoted name']`, `command = "q"`,
    `[mcp_servers]`, `inline = { command = "i", enabled = true }`, `off = { command = "o", enabled = false }`,
    `[ "mcp_servers" . spaced ]`, `command = "s"`, `# [mcp_servers.commented]`, `note = """`, `[mcp_servers.fake]`, `"""`].join('\n') + '\n');
  mkdirSync(join(repo, '.codex'));
  writeFileSync(join(repo, '.codex', 'config.toml'), '[mcp_servers.project]\ncommand = "p"\n');
  const wanted = parseEnvironments([profile({tools: ['dotted', 'inline', 'off', 'quoted name', 'spaced', 'project', 'fake', 'commented'].map(name => ({name, kind: 'mcp', access: 'read'}))})]);
  const disabled = () => environmentMcpHeadlessArgs(wanted, 'codex', repo, {env}).filter(arg => arg !== '-c');
  // Codex cannot address a name with a space in `-c`, so that one gets no exclusion.
  assert.deepEqual(disabled(), ['dotted', 'inline', 'off', 'spaced', 'project'].map(name => `mcp_servers.${name}.enabled=false`));
  rmSync(join(repo, '.codex', 'config.toml'));
  assert.ok(!disabled().includes('mcp_servers.project.enabled=false'));
});

test('Codex config: a UTF-8 BOM and space-separated datetimes parse, and an unparseable file is reported', t => {
  const {repo, env, home} = owner(t, '\uFEFF# note\nwhen = 1979-05-27 07:32:00Z\n[mcp_servers.azure]\ncommand = "a"\nsince = 1979-05-27 07:32:00-07:00\n');
  const written: string[] = [], run = () => environmentMcpHeadlessArgs(environments(), 'codex', repo, {env});
  t.mock.method(process.stderr, 'write', (text: string) => { written.push(text); return true; });
  assert.deepEqual(run(), ['-c', 'mcp_servers.azure.enabled=false']); assert.deepEqual(written, []);
  writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.azure\ncommand = ');
  assert.deepEqual(run(), []);
  assert.match(written.join(''), /could not parse .*config\.toml.*exclusions/);
});

test('Copilot keeps the declared read server and disables each other profile server', t => {
  const {env} = owner(t), plan = planEnvironmentMcp(environments(), env);
  assert.deepEqual(plan, {attached: ['azure'], unavailable: ['absent'], args: ['--disable-mcp-server=absent', '--disable-mcp-server=deployer']});
  const ask = planEnvironmentMcp(environments({level: 'ask-first'}), env);
  assert.deepEqual([ask.attached, ask.args], [[], ['--disable-mcp-server=azure', '--disable-mcp-server=absent', '--disable-mcp-server=deployer']]);
  assert.deepEqual(planEnvironmentMcp(undefined, env).args, []);
});

test('Copilot: a server also named by an ask-first profile is excluded, and a missing configuration never fails the turn', t => {
  const {env, repo} = owner(t), plan = planEnvironmentMcp(parseEnvironments([profile(), askFirst()]), env);
  assert.deepEqual(plan.attached, []);
  assert.ok(plan.unavailable.includes('azure') && plan.args.includes('--disable-mcp-server=azure'));
  const bare = planEnvironmentMcp(environments(), {HOME: join(repo, 'nowhere'), USERPROFILE: join(repo, 'nowhere')});
  assert.deepEqual([bare.attached, bare.unavailable], [[], ['azure', 'absent']]);
});

test('the environments line gives the reason: blocked by a write tool, or not configured, and no credential', t => {
  const {env} = owner(t), parsed = parseEnvironments([profile({tools: [{name: 'azure', kind: 'mcp', access: 'read'}, {name: 'azure', kind: 'mcp', access: 'write'}, {name: 'absent', kind: 'mcp', access: 'read'}]})]);
  const {unavailable} = planEnvironmentMcp(parsed, env);
  assert.deepEqual([...unavailable].sort(), ['absent', 'azure']);
  const line = environmentsLine(parsed, environmentMcpReasons(parsed, unavailable))!;
  assert.match(line, /azure \(mcp, unavailable in this session \(blocked: also named by a write tool/);
  assert.match(line, /absent \(mcp, unavailable in this session \(not configured/);
  assert.ok(!line.includes(SECRET));
});

test('headless planning turns list every profile mcp tool as unavailable unless they run Copilot with its own servers', t => {
  const {repo, env} = owner(t), parsed = environments();
  const project = {id: 'fixture', repo, target: 'delivery', checks: [], environments: parsed} as any;
  const intake = {id: 'intake', project: 'fixture', revision: 1, messages: [], notes: '', ready: false, pending: true} as any;
  const saved = {...process.env}; Object.assign(process.env, env, {COPILOT_HOME: join(env.HOME!, '.copilot')});
  t.after(() => { for (const key of ['HOME', 'USERPROFILE', 'COPILOT_HOME']) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; } });
  const commands = {codex: {executable: 'codex', args: []}, copilot: {executable: 'copilot', args: []}, claude: {executable: 'claude', args: []}};
  const configured = (cli: 'claude' | 'codex' | 'copilot') => backendIntakeCommand({version: 1, roles: Object.fromEntries(['orchestrator', 'developer', 'verifier'].map(role => [role, {cli, model: 'm', reasoning: 'low'}])) as any}, commands)(intake, project);
  const copilot = configured('copilot');
  assert.match(copilot.stdin!, /azure \(mcp\), absent \(mcp, unavailable in this session \(not configured or disabled by the owner\)\)/);
  assert.ok(copilot.args.includes('--disable-mcp-server=deployer') && copilotIntakeCommand(intake, project).args.includes('--disable-mcp-server=absent'));
  for (const cli of ['claude', 'codex'] as const) {
    const command = configured(cli);
    assert.match(command.stdin!, /azure \(mcp, unavailable in this session\), absent \(mcp, unavailable in this session\)/, cli);
    assert.ok(!command.args.some(arg => arg.includes('mcp-server') || arg.includes('--mcp-config')), cli);
  }
  // A Codex headless turn attaches nothing, so each profile server the owner's Codex config defines is disabled (azure and deployer).
  assert.deepEqual(configured('codex').args, ['-c', 'mcp_servers.azure.enabled=false', '-c', 'mcp_servers.deployer.enabled=false']);
  assert.deepEqual(configured('claude').args.filter(arg => arg === '-c'), []);
});

test('a cleanup sweeps temp directories of old planner chats whose owner process is dead and keeps a live owner\'s', t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-sweep-')); t.after(() => rmSync(root, {recursive: true, force: true}));
  const dead = join(root, 'crucible-env-mcp-2147483646-abc'), live = join(root, `crucible-env-mcp-${process.pid}-abc`), other = join(root, 'unrelated');
  for (const directory of [dead, live, other]) { mkdirSync(directory); writeFileSync(join(directory, 'environment-mcp.json'), '{}'); }
  sweepEnvironmentMcpDirectories(root);
  assert.deepEqual([existsSync(dead), existsSync(live), existsSync(other)], [false, true, true]);
  // A reused pid with a different creation identity is not the owner.
  writeFileSync(join(live, 'owner.json'), JSON.stringify({pid: process.pid, identity: 'someone-else'}));
  if (process.platform === 'linux') { sweepEnvironmentMcpDirectories(root); assert.equal(existsSync(live), false); }
});
