import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {Server, Socket} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import sqlite from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {dashboardCredentials, dashboardRecordFile, ownerKey, ownerOrigin} from '../src/platform/dashboard-auth.ts';
import {factoryRoot, recordDashboard} from '../src/dashboard-launch.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {loadProject} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {cliDouble, fixtureGit} from './superagent-fixture.ts';
import {commandAuthority} from '../src/superagent/superagent-authority.ts';

const cli = new URL('../src/cli.ts', import.meta.url);

test('an error of the CLI hides the credentials in it (#1408)', t => {
  const {path:root, remove} = fs.mkdtempDisposableSync(join(tmpdir(), 'crucible-cli-secret-'));
  t.after(remove);
  const token='ghp_'+'a1B2c3'.repeat(6);
  const run=(...args:string[])=>childProcess.spawnSync(process.execPath,[fileURLToPath(cli),...args],
    {encoding:'utf8',env:{...process.env,LOCALAPPDATA:root,HERDR_FACTORY_DASHBOARD:''}});
  for(const args of [['dashboard','--ensure'],['conversation','x']])for(const [folder,secret] of [[token,token],['password=hunter2','hunter2']] as const){
    const result=run(...args,'--state',join(root,folder));
    assert.equal(result.status,1);
    assert.match(result.stderr,/^No Crucible state found at .*\[credential redacted\]/);
    assert.ok(!result.stderr.includes(secret),result.stderr);
  }
  // The other branches need a broken installation or service to run, so their text is checked: all of it goes through the masking.
  const raw=fs.readFileSync(cli,'utf8').split('\n').map(line=>line.trim()).filter(line=>/console\.error\(|writeFileSync\(2,/.test(line)&&
    !/maskCredentials\(|redactCredentials\(intakeReplyText|writeFileSync\(2,(?:'[^']*'|`\$\{undelivered\}[^`]*`)\)/.test(line));
  assert.deepEqual(raw,[]);
});

test('intake accepts an owner reply when another reader saves the same planning result', t => {
  const {path:state, remove} = fs.mkdtempDisposableSync(join(tmpdir(), 'crucible-cli-reply-'));
  t.after(remove);
  const {repo,git} = fixtureGit(state);
  const projectFile = join(repo, 'crucible.json'), answerFile = join(state, 'reply.txt');
  const filename = join(state, 'factory.sqlite');
  const projectConfig={id:'sample', repo:'.', target:'main',planning:{requireCaseBlock:false}};
  fs.writeFileSync(projectFile,JSON.stringify({...projectConfig,bootstrap:true,checks:[]}));
  git('add','--','crucible.json');
  git('commit','-m','Bootstrap baseline');
  fs.writeFileSync(projectFile, JSON.stringify({...projectConfig,
    checks:[{name:'check', executable:process.execPath, args:['--version']}]}));
  fs.writeFileSync(answerFile, 'Use JSON.');
  const store = new FactoryStore(filename);
  let id: string;
  try {
    const project = loadProject(projectFile, undefined, state);
    ensureTemporalRoute(store, project);
    const draft = store.createIntake(project.id, 'Export the report.', {project, backend:null});
    id = store.updateIntake(draft.id, draft.revision, {pending:false,
      messages:[...draft.messages, {role:'assistant', content:'Which format?', ownerPending:true}]}).id;
  } finally { store.close(); }

  const moduleUrl = (path:string) => JSON.stringify(new URL('../' + path, import.meta.url).href);
  const run = cliDouble(state, {'./temporal-delegation.ts':`
    import assert from 'node:assert/strict';
    import {createHash, randomUUID} from 'node:crypto';
    import {mkdirSync, writeFileSync} from 'node:fs';
    import {join} from 'node:path';
    import {defaultPayloadConverter} from ${JSON.stringify(import.meta.resolve('@temporalio/client'))};
    import {FactoryStore} from ${moduleUrl('src/store.ts')};
    import {startRoutedIntakeTurn} from ${moduleUrl('src/temporal/assignment-client.ts')};
    import {reconcileIntakeTurn} from ${moduleUrl('src/temporal/intake-turn-client.ts')};
    export async function processTemporalConsoleTurn(store, state, id) {
      const current = store.intake(id);
      assert.equal(current.messages.at(-1).content, 'Use JSON.');
      const directory = join(state, 'invocation');
      const invocation = {id:randomUUID(), directory, cwd:current.temporalProject.repo,
        executable:process.execPath, args:[], timeoutMs:1000};
      const path = join(directory, 'intake-reply.json');
      const reply = JSON.stringify({message:'I will use JSON.', notes:'JSON selected.', ready:true, start:true, ownerPending:false,
        brief:{outcome:'Export the report as JSON.', acceptance:['A report exports valid JSON.'], dependencies:[]}});
      mkdirSync(directory);
      writeFileSync(path, reply);
      const runId = randomUUID();
      const encode = value => ({payloads:[defaultPayloadConverter.toPayload(value)]});
      let handle;
      const address = '127.0.0.1:1';
      const client = {
        options:{namespace:'default'}, connection:{options:{address}},
        getHandle:() => handle,
        start:async (type, {workflowId,taskQueue,memo}) => handle = {
          describe:async () => ({type,workflowId,taskQueue,memo,runId,status:{name:'COMPLETED'}}),
          result:async () => ({path,sha256:createHash('sha256').update(reply).digest('hex')}),
          fetchHistory:async () => ({events:[
            {workflowExecutionStartedEventAttributes:{firstExecutionRunId:runId,originalExecutionRunId:runId,input:encode(invocation)}},
            {eventId:2,activityTaskScheduledEventAttributes:{activityType:{name:'executeInvocation'},input:encode(invocation)}},
            {activityTaskCompletedEventAttributes:{scheduledEventId:2,result:encode({state:'completed',exitCode:0,directory})}},
            {activityTaskScheduledEventAttributes:{activityType:{name:'retainIntakeReply'},input:encode(directory)}},
          ]}),
        },
      };
      await startRoutedIntakeTurn(client,store,id,current.revision,'fixture',invocation);
      const other = new FactoryStore(store.filename);
      const apply = store.updateIntake.bind(store);
      store.updateIntake = (id, revision, changes) => {
        // A worker can commit the very same readback after the CLI reads the pending revision.
        other.updateIntake(id, revision, {...changes, deliveryStartAt:changes.deliveryStartAt-1});
        return apply(id, revision, changes);
      };
      try { return await reconcileIntakeTurn(client,store,id); }
      finally { other.close(); }
    }
    export function delegateSelectedTemporalIntake(store, _state, id, revision) {
      const intake = store.intake(id);
      assert.equal(intake.revision, revision);
      assert.equal(intake.start, true);
      return {workflowId:'fixture'};
    }`,
  }, '');
  const result = run(['intake', projectFile, answerFile, id, '--json']);
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr,/Warning:.*crucible\.json.*main/);
  const reply = JSON.parse(result.stdout);
  assert.equal(reply.pending, false);
  assert.equal(reply.started.workflowId, 'fixture');
  assert.deepEqual(reply.messages.slice(-2).map((message: {content:string}) => message.content),
    ['Use JSON.', 'I will use JSON.']);
  assert.equal(reply.revision, 3);
});

// The fullest valid positional form for each command that takes operands.
const operands: Record<string, string[]> = {
  'architecture template': ['Invariant','PAY-003','Payments'],
  'architecture knowledge': ['project'],
  'architecture copies': ['project'],
  chat: ['project.json', 'goal'],
  init: ['project','--dry-run'],
  intake: ['project.json', 'request.txt', 'goal'],
  send: ['goal', 'session', 'request', 'message.txt'],
  conversation: ['goal'],
  delegate: ['goal', '1'],
  submit: ['project.json', 'brief.json'],
  status: ['--intake', 'goal', 'outcome'],
  discard: ['goal'],
  dismiss: ['goal'],
  'continue-dependants': ['goal'],
  'notify handled': ['event'],
  'schedule pause': ['schedule'],
  'schedule resume': ['schedule'],
  land: ['goal','base..tip'],
  'project archive': ['project'],
  'project unarchive': ['project'],
  'project remove': ['project'],
  open: ['goal'],
  config: ['project.json'],
  'contract check': ['project.json'],
  'env list': ['project.json'],
  'env check': ['test', 'project.json'],
  'architecture check': ['repo'],
  'setup status': ['project.json','--verify-checks'],
  'setup checks add': ['Unit'],
  'setup budget': ['--goal', '1000', '--day', 'usd:2'],
  'setup decline': ['budgets'],
  'setup tracker none': [],
  'setup sync': [],
  'setup tracker scope': ['tag:widgets'],
  'setup intake': ['auto'],
  'setup reviewers':['a','b','c','d','e','f','g','h','i','j'],
  cleanup: ['project.json'],
  release: ['project.json'],
  run: ['--intake', 'goal'],
  pause: ['--intake', 'goal', '1', 'request', 'outcome'],
  resume: ['--intake', 'goal', '1', 'request', 'outcome'],
  cancel: ['--intake', 'goal', 'outcome'],
  amend: ['--intake', 'goal', '1', 'request', 'message.txt', 'outcome'],
  recheck: ['--intake', 'goal', 'outcome'],
  'notify escalate': ['event-1'],
  watch: ['job'],
  'watch register': ['--name', 'fixture'],
  'watch unregister': ['--name', 'fixture'],
  'watch wait': ['--name', 'fixture'],
  'watch ack': ['--name', 'fixture', 'event'],
  'superagent install': ['fixture','--tool','codex','--daily-check'],
  'superagent refresh-skill': ['--tool','codex'],
  'superagent connect': ['--session','owner-chat','--as','fixture'],
  'superagent remove': ['fixture'],
  'superagent reopen': ['on'],
  'superagent open': ['fixture'],
  'superagent permissions': ['fixture'],
  'superagent heartbeat': ['--as','fixture'],
  'superagent claim': ['event','--as','fixture'],
  'superagent release': ['event'],
  'superagent complete': ['event','--as','fixture','--reason','checked'],
  'superagent brief': ['event'],
  'superagent note': ['note','--as','fixture'],
  'superagent answer': ['event','decision.json'],
  'superagent limits': ['fixture','--runs-per-day','4'],
  'superagent scope': ['fixture','--project','sample'],
  'superagent reset-session': ['fixture'],
  'superagent pause': ['fixture'],
  'superagent resume': ['fixture'],
  'remote-run list': ['--as','fixture'],
  'remote-run brief': ['request','--as','fixture'],
  'remote-run started': ['request','--session','cloud-session','--as','fixture'],
  'remote-run finished': ['request','--as','fixture'],
  'remote-run failed': ['request','--reason','checked','--as','fixture'],
  'remote-run cancel-request': ['request'],
  'schedule add': ['fixture','--name','watcher','--cron','0 9 * * *'],
  'schedule remove': ['fixture'],
  update: ['v1.2.1'],
};

test('a non-wake Windows job permits owner commands when the native helper is unavailable', {skip: process.platform !== 'win32' && 'Only the Windows job helper is a build output that can be missing'}, t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'hf-cli-job-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const source = fileURLToPath(new URL('../', import.meta.url));
  fs.cpSync(join(source, 'src'), join(root, 'src'), {recursive:true});
  fs.copyFileSync(join(source, 'package.json'), join(root, 'package.json'));
  fs.symlinkSync(join(source, 'node_modules'), join(root, 'node_modules'), 'junction');
  const helper = new URL('../src/platform/windows-job.ts', import.meta.url).href;
  const inJob = `
    import assert from 'node:assert/strict';
    import {spawnSync} from 'node:child_process';
    import {randomUUID} from 'node:crypto';
    import {attachWorkerJob, inSuperagentWake, readProcessIdentity, workerJobMembership} from ${JSON.stringify(helper)};
    const id = randomUUID(), identity = readProcessIdentity(process.pid);
    attachWorkerJob(id, process.pid, identity);
    assert.equal(workerJobMembership(id, process.pid, identity), 'owned');
    assert.equal(inSuperagentWake(process.pid), false);
    const run = markers => spawnSync(process.execPath,
      ['--no-warnings', ${JSON.stringify(join(root, 'src', 'cli.ts'))}, 'version', '--json'],
      {env:{...process.env, ...markers}, encoding:'utf8', windowsHide:true, timeout:30000});
    const owner = run();
    assert.ifError(owner.error);
    assert.equal(owner.status, 0, owner.stderr);
    assert.match(JSON.parse(owner.stdout).version, /^\\d+\\.\\d+\\.\\d+/);
    assert.match(owner.stderr, /Windows job helper.*missing.*npm run build/i);
    const wake = run({CRUCIBLE_SUPERAGENT_RUN:''});
    assert.ifError(wake.error);
    assert.equal(wake.status, 1);
    assert.match(wake.stderr, /Use --as.*ask the owner/i);
  `;
  const child = childProcess.spawnSync(process.execPath, ['--no-warnings', '--input-type=module', '-e', inJob], {
    cwd:root, env:{...process.env, LOCALAPPDATA:root}, encoding:'utf8', windowsHide:true, timeout:60_000,
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
});

test('dashboard --ensure --json rejects listeners without a matching process record', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'crucible-dashboard-ensure-'));
  const state = join(root, 'state');
  let pid = process.pid;
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const before = fs.readdirSync(root);
  const server = createServer((request, response) => {
    assert.equal(request.url, '/api/health');
    response.end(JSON.stringify({root: factoryRoot, state, pid, instance: 'fixture'}));
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const {port} = server.address() as {port: number};
  const check = async () => {
    const child = childProcess.spawn(process.execPath, [fileURLToPath(cli), 'dashboard', '--ensure', '--json', '--state', state], {
      cwd: root, env: {...process.env, LOCALAPPDATA: root, CRUCIBLE_DASHBOARD_PORT: String(port), CRUCIBLE_DASHBOARD_STATE: state,
        HERDR_FACTORY_DASHBOARD: 'off', HERDR_TEMPORAL_ADDRESS: '127.0.0.1:1'}, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', data => {stdout += String(data);});
    child.stderr.on('data', data => {stderr += String(data);});
    assert.equal((await once(child, 'close'))[0], 0, stderr);
    assert.equal(stderr, '');
    return JSON.parse(stdout);
  };
  assert.equal((await check()).status, 'waiting', 'an unrecorded listener is untrusted');
  assert.deepEqual(fs.readdirSync(root), before);
  fs.mkdirSync(state);
  const credentials = dashboardCredentials(state, root);
  ownerKey(credentials);
  recordDashboard(credentials, port, 'fixture-code', 'fixture', state);
  assert.deepEqual(await check(), {status: 'running', state, url: `${ownerOrigin(state, port)}/`});
  const file = dashboardRecordFile(credentials), record = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({...record, processIdentity: '0'}));
  assert.equal((await check()).status, 'waiting', 'a reused PID is untrusted');
  pid = process.ppid;
  const identity = processIdentity(pid);
  assert.ok(identity);
  fs.writeFileSync(file, JSON.stringify({...record, pid, processIdentity: identity}));
  assert.equal((await check()).status, 'waiting', 'the recorded process must own the socket');
});

test('CLI preflights help and malformed arguments for every command in its usage', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'crucible-cli-'));
  const state = join(root, 'state');
  const current = {argv: process.argv, env: process.env, exitCode: process.exitCode, cwd: process.cwd()};
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    process.argv = current.argv;
    process.env = current.env;
    process.exitCode = current.exitCode;
    process.chdir(current.cwd);
    fs.rmSync(root, {recursive: true, force: true});
  });
  process.chdir(root);
  process.env = {...current.env, LOCALAPPDATA: root, CRUCIBLE_STATE: state, CRUCIBLE_INSTALL_STATE: state,
    CRUCIBLE_INSTALL_ROOT: join(root, 'checkout'), CRUCIBLE_INSTALL_PREFIX: join(root, 'bin'),
    CRUCIBLE_INSTALL_CONFIG: join(root, 'config.json'), HERDR_TEMPORAL_ADDRESS: '127.0.0.1:1'};

  const exited = new Error('CLI exited');
  let stdout = '', stderr = '', code: number | undefined, invocation = 0;
  const effects: string[] = [];
  const record = (effect: string) => () => {
    effects.push(effect);
    throw Error('Unexpected CLI effect: ' + effect);
  };
  t.mock.method(process, 'exit', (value = 0) => { code = value; throw exited; });
  t.mock.method(console, 'log', (...args: unknown[]) => { stdout += args.join(' ') + '\n'; });
  for (const method of ['error', 'warn'] as const)
    t.mock.method(console, method, (...args: unknown[]) => { stderr += args.join(' ') + '\n'; });
  for (const method of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const)
    t.mock.method(childProcess, method, record('start process: ' + method));
  for (const method of ['mkdirSync', 'appendFileSync', 'renameSync', 'rmSync', 'unlinkSync', 'createWriteStream'] as const)
    t.mock.method(fs, method, record('write filesystem: ' + method));
  t.mock.method(fs, 'writeFileSync', (file: unknown, data: unknown) => {
    if (file === 1) stdout += String(data);
    else if (file === 2) stderr += String(data);
    else record('write filesystem: writeFileSync')();
  });
  t.mock.method(sqlite, 'DatabaseSync', record('open SQLite store'));
  t.mock.method(Server.prototype, 'listen', record('start network listener'));
  t.mock.method(Socket.prototype, 'connect', record('connect to network'));
  t.mock.method(globalThis, 'fetch', record('fetch over network'));
  syncBuiltinESMExports();

  const run = async (args: string[], expected: 'help' | 'error', usage: string) => {
    process.argv = [process.execPath, fileURLToPath(cli), ...args];
    process.exitCode = code = undefined;
    stdout = stderr = '';
    effects.length = 0;
    let failure: unknown;
    try { await import(cli.href + '?invocation=' + ++invocation); }
    catch (error) { if (error !== exited) failure = error; }
    const label = args.join(' ');
    assert.deepEqual([...effects], [], label);
    if (failure) throw failure;
    assert.doesNotMatch(stdout + stderr, /bootstrap=|https?:\/\/hf-[\da-f]+\.localhost/i, label);
    if (expected === 'help') {
      assert.equal(code ?? process.exitCode ?? 0, 0, label);
      assert.equal(stderr, '', label);
      assert.ok(stdout.includes(usage), stdout || label);
    } else {
      assert.notEqual(code ?? process.exitCode ?? 0, 0, label);
      assert.equal(stdout, '', label);
      assert.ok(stderr.includes(usage), stderr || label);
    }
    return stdout;
  };

  const rootUsage = 'Usage: crucible [command]';
  const usage = await run(['--help'], 'help', rootUsage);
  for (const command of ['install','refresh-skill','connect','list','remove','permissions','log','brief','note','heartbeat','claim'])
    assert.match(usage, new RegExp(`^crucible superagent ${command}\\b`, 'm'));
  const commands = [...new Set(usage.split('\n').filter(line => line.startsWith('crucible '))
    .flatMap(line => line.match(/^crucible ([\w-]+(?: [a-z][\w-]*)*)/)?.[1]??[])
    .filter(command => !['--help', 'help', '-h'].includes(command)))];
  assert.ok(commands.includes('dashboard') && commands.includes('watch ack') && commands.includes('--version'));
  assert.ok(commands.includes('contract check') && commands.includes('setup status'));
  for(const name of ['setup checks add','setup budget','setup decline','setup tracker none','setup tracker scope','setup intake'])assert.ok(commands.includes(name));
  await run(['setup','checks','add','Unit'],'error','Usage: crucible setup checks add');
  await run(['setup','checks','add','Unit','extra','--','node'],'error','Usage: crucible setup checks add');
  for (const action of ['list','brief','started','finished','failed','cancel-request']) assert.ok(commands.includes('remote-run '+action));
  t.diagnostic('Command forms covered: ' + commands.length);
  for (const name of commands) await t.test(name, async () => {
    const command = name.split(' '), args = [...command, ...(operands[name] ?? [])];
    const usage = 'Usage: crucible ' + name;
    const tail=name==='setup checks add'?['--','node','--test']:[];
    await run([...args, '--help', '--', '--other'], 'help', usage);
    await run(['-h', ...command, '--unknown-option'], 'help', usage);
    await run([...args, '--unknown-option',...tail], 'error', usage);
    // The refusal names the option, and the usage shows what an identity may add (portal faults 307 and 402).
    assert.ok(stderr.startsWith(`Unknown option --unknown-option for crucible ${name}.`), stderr);
    if (Object.hasOwn(commandAuthority, name)) {
      assert.match(stderr, /--as /, name);
      if (name !== 'uninstall') {
        assert.match(stderr, /--json/, name);
        await run([...args, '--json', '--unknown-option', ...tail], 'error', usage);
        assert.ok(stderr.startsWith('Unknown option --unknown-option'), stderr);
      }
    }
    const valueFlag = ['setup', 'doctor', 'update', 'uninstall'].includes(name) ? '--install' : '--state';
    await run([...args, valueFlag,...tail], 'error', usage);
    await run([...args, 'unexpected-operand',...tail], 'error', usage);
    if (name === 'watch' || name.startsWith('watch ')) await run([...args, '--'], 'error', usage);
    if (name === 'watch register') await run([...args, '--command', process.execPath, '--'], 'error', usage);
    if (['watch list', 'watch unregister', 'watch wait'].includes(name))
      await run([...args, '--', 'unexpected-operand'], 'error', usage);
  });
  await t.test('option boundaries and missing arguments', async () => {
    await run(['cancel','--intake','goal','--as','scout','--other=1'],'error','Usage: crucible cancel --intake <intake-id> [<outcome> [--dependents <build|cancel>]] [--reason <text>] [--as scout] [--json]');
    assert.match(stderr,/^Unknown option --other for crucible cancel\./);
    assert.match(await run(['superagent','resume','--help'],'help','Usage: crucible superagent resume'),/only lists what waits: it answers, claims and changes no request/);
    assert.match(await run(['cleanup','--scratch','--help'],'help','Usage: crucible cleanup'),/--scratch/);
    await run(['cleanup','--scratch','project.json'],'error','Usage: crucible cleanup');
    await run(['cleanup','--scratch=true'],'error','Usage: crucible cleanup');
    await run(['--state', '--help', 'dashboard'], 'help', 'Usage: crucible dashboard');
    await run(['dashboard', '--no-open', '-h'], 'help', 'Usage: crucible dashboard');
    await run(['watch', '-h', 'register', '--'], 'help', 'Usage: crucible watch register');
    await run(['dashboard', '--', '--help'], 'error', 'Usage: crucible dashboard');
    await run(['--', '--help'], 'error', rootUsage);
    await run(['config', '--state', '-x'], 'error', 'Usage: crucible config');
    await run(['config', '--state', '--'], 'error', 'Usage: crucible config');
    await run(['dashboard', '--origin', '--no-open'], 'error', 'Usage: crucible dashboard');
    await run(['dashboard', '--no-open', '--revoke'], 'error', 'Usage: crucible dashboard');
    await run(['superagent', 'permissions', 'scout', '--revoke'], 'error', 'Usage: crucible superagent permissions');
    await run(['dashboard', '--ensure', '--origin', 'https://dashboard.example.invalid'], 'error', 'Usage: crucible dashboard');
    await run(['dashboard', '--json'], 'error', 'Usage: crucible dashboard');
    await run(['run'], 'error', 'Usage: crucible run');
    await run(['status', 'outcome'], 'error', 'Usage: crucible status');
    await run(['watch', 'register', '--name'], 'error', 'Usage: crucible watch register');
    await run(['watch', 'register', '--name', 'fixture', '--', '--help'], 'error', 'Usage: crucible watch register');
    await run(['intake', 'project.json'], 'error', 'Usage: crucible intake');
    await run(['--state'], 'error', rootUsage);
    await run(['--unknown-option'], 'error', rootUsage);
    await run(['unknown-command'], 'error', rootUsage);
    await run(['watch register', '--name', 'fixture'], 'error', rootUsage);
  });
  assert.deepEqual(fs.readdirSync(root), []);
});
