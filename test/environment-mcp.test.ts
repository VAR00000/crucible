import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {backendIntakeCommand} from '../src/agents/backend-command.ts';
import {claudeForegroundLaunch} from '../src/agents/claude-frontend.ts';
import {codexFrontendCommand} from '../src/frontend/codex-frontend.ts';
import {copilotIntakeCommand} from '../src/agents/copilot.ts';
import {environmentMcpLaunch, environmentMcpScratchRoot, environmentMcpMissing, environmentMcpReasons, environmentMcpUnavailable, planEnvironmentMcp, sweepEnvironmentMcpDirectories} from '../src/checks/environment-mcp.ts';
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
const claudeArgs = (directory: string, environmentMcpArgs: string[]) => claudeForegroundLaunch({directory, bindingPath: join(directory, 'b.json'), session: 's', resuming: false, name: 'n',
  backend: {cli: 'claude', model: 'm', reasoning: 'low'}, command: {executable: 'claude', args: []}, systemPrompt: 'p', initialPrompt: 'i', addDirectories: [], environmentMcpArgs}).args;

test('Claude launches strict with the declared server in a private temp --mcp-config file in a path with spaces, removed by cleanup', t => {
  const {repo, env} = owner(t), base = mkdtempSync(join(tmpdir(), 'hf scratch ')), saved = {TMPDIR: process.env.TMPDIR, USERPROFILE: process.env.USERPROFILE};
  // Linux scratch is the TMPDIR directory; Windows deliberately anchors under the user profile, which the test points at the spaced directory.
  const scratch = process.platform === 'win32' ? join(base, 'AppData', 'Local', 'Temp') : base;
  process.env.TMPDIR = base; process.env.USERPROFILE = base;
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } rmSync(base, {recursive: true, force: true}); });
  assert.equal(environmentMcpScratchRoot(), scratch);
  const plan = environmentMcpLaunch(environments(), 'claude', repo, env);
  assert.equal(plan.args[0], '--mcp-config');
  const file = plan.args[1]!;
  assert.ok(file.startsWith(scratch) && file.includes(' '), 'the file lives in the user temp directory, here under a path with a space');
  assert.match(readdirSync(scratch)[0]!, new RegExp(`^crucible-env-mcp-${process.pid}-`));
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {mcpServers: {azure: server}});
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual([plan.attached, plan.unavailable, plan.excluded], [['azure'], ['absent'], ['absent', 'deployer']]);
  const directory = mkdtempSync(join(tmpdir(), 'hf-claude-env-')), args = claudeArgs(directory, plan.args);
  rmSync(directory, {recursive: true, force: true});
  assert.ok(args.includes('--strict-mcp-config') && args.some((arg, index) => arg === file && args[index - 1] === '--mcp-config'));
  assert.ok(!args.some(arg => arg.includes('deployer') || arg.includes(SECRET)), 'strict mode is the exclusion: only the attached file loads');
  plan.cleanup();
  assert.equal(existsSync(file), false);
  assert.deepEqual(readdirSync(scratch), []);
});

test('Codex disables every profile server it does not attach and writes neither enabled=true nor a value', t => {
  const {repo, env} = owner(t), plan = environmentMcpLaunch(environments(), 'codex', repo, env);
  assert.deepEqual(plan.attached, ['azure']);
  // `deployer` (write tool) is configured, so it is disabled; `absent` is not in config.toml, where a bare enabled=false table would be invalid.
  assert.deepEqual(plan.args, ['-c', 'mcp_servers.deployer.enabled=false']);
  const command = codexFrontendCommand({executable: 'codex', args: []}, join(tmpdir(), 'binding.json'), {}, undefined, plan.args);
  assert.ok(command.args.join(' ').includes('mcp_servers.deployer.enabled=false'));
  assert.ok(!command.args.join(' ').includes('enabled=true') && !command.args.join(' ').includes(SECRET));
  const askFirstPlan = environmentMcpLaunch(environments({level: 'ask-first'}), 'codex', repo, env);
  assert.deepEqual([askFirstPlan.attached, askFirstPlan.args], [[], ['-c', 'mcp_servers.azure.enabled=false', '-c', 'mcp_servers.deployer.enabled=false']]);
  assert.deepEqual(codexFrontendCommand({executable: 'codex', args: []}, join(tmpdir(), 'binding.json'), {}, undefined, askFirstPlan.args).args
    .filter((_, index, all) => all[index - 1] === '-c' && /^mcp_servers\.(azure|deployer)\.enabled=false$/.test(all[index]!)).length, 2);
  assert.equal(plan.cleanup(), undefined);
});

test('Codex honors an owner enabled=false, and reads dotted keys, inline tables, single-quoted keys and the trusted project layer', t => {
  const toml = [
    `projects."{REPO}"`.replace('{REPO}', '__REPO__') + '.trust_level = "trusted"',
    `[mcp_servers.'quoted name']`, `command = "q"`,
    `[mcp_servers]`, `inline = { command = "i", enabled = true }`, `off = { command = "o", enabled = false }`,
    `[ "mcp_servers" . spaced ]`, `command = "s"`, `# [mcp_servers.commented]`, `note = """`, `[mcp_servers.fake]`, `"""`,
  ];
  const {repo, env, home} = owner(t, '');
  writeFileSync(join(home, '.codex', 'config.toml'), toml.join('\n').replace('__REPO__', repo.replaceAll('\\', '/')) + '\ndotted = 1\n');
  writeFileSync(join(home, '.codex', 'config.toml'), `mcp_servers.dotted.command = "d"\n` + readFileSync(join(home, '.codex', 'config.toml'), 'utf8').replace('dotted = 1\n', ''));
  mkdirSync(join(repo, '.codex'));
  writeFileSync(join(repo, '.codex', 'config.toml'), '[mcp_servers.project]\ncommand = "p"\n');
  const wanted = parseEnvironments([profile({tools: ['dotted', 'inline', 'off', 'quoted name', 'spaced', 'project', 'fake', 'commented'].map(name => ({name, kind: 'mcp', access: 'read'}))})]);
  const plan = planEnvironmentMcp(wanted, 'codex', repo, {env});
  assert.deepEqual(plan.attached, ['dotted', 'inline', 'spaced', 'project'], 'quoted names that fail the name check are never attached');
  assert.ok(plan.unavailable.includes('off') && plan.args.includes('mcp_servers.off.enabled=false'), 'an owner enabled=false stays false and is unavailable');
  assert.ok(!plan.args.some(arg => arg.endsWith('enabled=true')));
  assert.ok(plan.unavailable.includes('quoted name') && !plan.args.some(arg => arg.includes('quoted name')), 'a name Codex cannot address in -c gets no exclusion and is unavailable');
  assert.ok(!plan.attached.includes('fake') && !plan.attached.includes('commented'));
  rmSync(join(repo, '.codex', 'config.toml'));
  assert.ok(!planEnvironmentMcp(wanted, 'codex', repo, {env}).attached.includes('project'));
});

test('Copilot passes no file and no inline definition, and disables each profile server it does not attach', t => {
  const {repo, env} = owner(t), scratch = new Set(readdirSync(tmpdir())), plan = environmentMcpLaunch(environments(), 'copilot', repo, env);
  assert.deepEqual([plan.attached, plan.unavailable], [['azure'], ['absent']]);
  assert.deepEqual(plan.args, ['--disable-mcp-server=absent', '--disable-mcp-server=deployer']);
  assert.ok(!plan.args.some(arg => arg.includes('--additional-mcp-config') || arg.includes(SECRET)));
  assert.deepEqual(readdirSync(tmpdir()).filter(name => !scratch.has(name) && name.startsWith('crucible-env-mcp-')), []);
  const ask = environmentMcpLaunch(environments({level: 'ask-first'}), 'copilot', repo, env);
  assert.deepEqual([ask.attached, ask.args], [[], ['--disable-mcp-server=azure', '--disable-mcp-server=absent', '--disable-mcp-server=deployer']]);
});

test('a server named by an unattended read tool and an ask-first profile is excluded on every backend', t => {
  const {repo, env} = owner(t), parsed = parseEnvironments([profile(), askFirst()]);
  for (const cli of ['claude', 'codex', 'copilot'] as const) {
    const plan = planEnvironmentMcp(parsed, cli, repo, {env});
    assert.deepEqual(plan.attached, [], cli);
    assert.ok(plan.unavailable.includes('azure') && plan.excluded.includes('azure'), cli);
  }
  assert.ok(environmentMcpLaunch(parsed, 'codex', repo, env).args.includes('mcp_servers.azure.enabled=false'));
  assert.ok(environmentMcpLaunch(parsed, 'copilot', repo, env).args.includes('--disable-mcp-server=azure'));
  assert.deepEqual(environmentMcpLaunch(parsed, 'claude', repo, env).args, []);
});

test('Claude takes a project .mcp.json server only when the owner approved it, and finds local scope case-insensitively on Windows', t => {
  const {repo, env, home} = owner(t);
  writeFileSync(join(home, '.claude.json'), JSON.stringify({projects: {[repo.replaceAll('\\', '/').toUpperCase()]: {mcpServers: {local: {command: 'l'}}, enabledMcpjsonServers: ['approved']}}}));
  writeFileSync(join(repo, '.mcp.json'), JSON.stringify({mcpServers: {approved: {command: 'a'}, unapproved: {command: 'u'}, blocked: {command: 'b'}}}));
  const wanted = parseEnvironments([profile({tools: ['approved', 'unapproved', 'blocked', 'local'].map(name => ({name, kind: 'mcp', access: 'read'}))})]);
  const attached = (platform: NodeJS.Platform) => planEnvironmentMcp(wanted, 'claude', repo, {env, platform}).attached;
  assert.deepEqual(attached('win32'), ['approved', 'local']);
  if (process.platform !== 'win32') assert.deepEqual(attached('linux'), [], 'case-sensitive elsewhere: the local entry, its approval and its server are not found');
  mkdirSync(join(repo, '.claude'));
  writeFileSync(join(repo, '.claude', 'settings.json'), JSON.stringify({enableAllProjectMcpServers: true, disabledMcpjsonServers: ['blocked']}));
  assert.deepEqual(attached('win32'), ['approved', 'unapproved', 'local']);
});

test('a missing, ask-first or write-only server never fails the launch', t => {
  const {repo, env} = owner(t);
  for (const cli of ['claude', 'codex', 'copilot'] as const) {
    const bare = environmentMcpLaunch(environments(), cli, repo, {HOME: join(repo, 'nowhere'), USERPROFILE: join(repo, 'nowhere')});
    assert.deepEqual([bare.attached, bare.unavailable], [[], ['azure', 'absent']], cli + ' no config');
    assert.deepEqual([...environmentMcpUnavailable(environments(), cli, repo, env)], ['absent']);
  }
  assert.deepEqual(environmentMcpLaunch(undefined, 'claude', repo, env).args, []);
});

test('the investigation line names an unavailable mcp tool and no credential outlives the launch', t => {
  const {repo, env} = owner(t), parsed = environments();
  const line = environmentsLine(parsed, environmentMcpUnavailable(parsed, 'claude', repo, env))!;
  assert.match(line, /azure \(mcp\), absent \(mcp, unavailable in this session\)/);
  assert.ok(!line.includes(SECRET));
  const before = new Set(readdirSync(tmpdir()));
  environmentMcpLaunch(parsed, 'claude', repo, env).cleanup();
  assert.deepEqual(readdirSync(tmpdir()).filter(name => !before.has(name) && name.startsWith('crucible-env-mcp-')), []);
});

test('the next launch sweeps temp directories whose owner process is dead and keeps a live owner\'s', t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-sweep-')); t.after(() => rmSync(root, {recursive: true, force: true}));
  const dead = join(root, 'crucible-env-mcp-2147483646-abc'), live = join(root, `crucible-env-mcp-${process.pid}-abc`), other = join(root, 'unrelated');
  for (const directory of [dead, live, other]) { mkdirSync(directory); writeFileSync(join(directory, 'environment-mcp.json'), '{}'); }
  sweepEnvironmentMcpDirectories(root);
  assert.deepEqual([existsSync(dead), existsSync(live), existsSync(other)], [false, true, true]);
  // A reused pid with a different creation identity is not the owner.
  writeFileSync(join(live, 'owner.json'), JSON.stringify({pid: process.pid, identity: 'someone-else'}));
  if (process.platform === 'linux') { sweepEnvironmentMcpDirectories(root); assert.equal(existsSync(live), false); }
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

test('no Crucible state file receives the owner server credential', t => {
  const {repo, env} = owner(t), directory = mkdtempSync(join(tmpdir(), 'hf-claude-state-'));
  t.after(() => rmSync(directory, {recursive: true, force: true}));
  const plan = environmentMcpLaunch(environments(), 'claude', repo, env);
  claudeArgs(directory, plan.args);
  plan.cleanup();
  const walk = (dir: string): string[] => readdirSync(dir, {withFileTypes: true}).flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
  for (const file of walk(directory)) assert.ok(!readFileSync(file, 'utf8').includes(SECRET), file);
});

test('the line gives the reason: blocked by a write tool, or not configured; the missing set follows the current profiles', t => {
  const {repo, env} = owner(t), parsed = parseEnvironments([profile({tools: [{name: 'azure', kind: 'mcp', access: 'read'}, {name: 'azure', kind: 'mcp', access: 'write'}, {name: 'absent', kind: 'mcp', access: 'read'}]})]);
  const missing = environmentMcpMissing(parsed, planEnvironmentMcp(parsed, 'claude', repo, {env}).attached);
  assert.deepEqual(missing.sort(), ['absent', 'azure']);
  const line = environmentsLine(parsed, environmentMcpReasons(parsed, missing))!;
  assert.match(line, /azure \(mcp, unavailable in this session \(blocked: also named by a write tool/);
  assert.match(line, /absent \(mcp, unavailable in this session \(not configured/);
  assert.deepEqual(environmentMcpMissing(parsed, ['azure', 'absent']), [], 'a server attached at launch is not missing');
});

test('Codex config: a UTF-8 BOM and space-separated datetimes parse, and an unparseable file is reported', t => {
  const {repo, env, home} = owner(t, '\uFEFF# note\nwhen = 1979-05-27 07:32:00Z\n[mcp_servers.azure]\ncommand = "a"\nsince = 1979-05-27 07:32:00-07:00\n');
  const wanted = parseEnvironments([profile()]);
  const plan = planEnvironmentMcp(wanted, 'codex', repo, {env});
  assert.deepEqual(plan.attached, ['azure']); assert.deepEqual(plan.warnings, []);
  writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.azure\ncommand = ');
  const broken = planEnvironmentMcp(wanted, 'codex', repo, {env});
  assert.deepEqual(broken.attached, []);
  assert.match(broken.warnings.join('\n'), /could not parse .*config\.toml.*exclusions/);
});
