import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {copyFileSync,cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter,dirname,join} from 'node:path';
import {backup as sqliteBackup,DatabaseSync} from 'node:sqlite';
import {type TestContext} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {FactoryStore,} from '../src/store.ts';
import {canonicalPath} from '../src/platform/path-identity.ts';
import {factoryTaskQueue} from '../src/runtime/worker-queue.ts';
import {completeNativeLaunchEnvironment,writeNativeLaunch} from '../src/platform/native-launch-environment.ts';
import {installer} from '../src/install/installer.ts';
import {inspectActivationProcesses,restartInstallationWorkerInChild} from '../src/install/installer-system.ts';
import {inspectProcesses,workerRestartCommand,type InstallationProcess} from '../src/install/installation-processes.ts';
import {installationFile} from '../src/platform/installation-profile.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {installedCommit,readReleaseHistory,releaseBackupPath,releaseDatabaseManifest,releaseDatabaseSchema} from '../src/platform/release.ts';
import {stopOwnedProcess} from '../src/platform/windows-job.ts';
import {bundledNpmCli} from '../src/platform/npm-cli.ts';
import {test,linux,windowsOnly,script,result,sourceRoot,activatorFile,startupFile,currentStartupFile,legacyWorkerFile,workerFile,predecessorRoot,copyReleaseFile,releaseFixture,restartAddress,restartNamespace,linkFlatSource,mockProcessInventory} from './activate-fixture.ts';

test('activation refuses a dirty checkout, a different branch, and a non-fast-forward before inspecting processes',async()=>{
  const {activate} = await script();
  for(const [command,answer,message] of [
    ['status',result('?? local.txt'),/checkout is dirty/],
    ['branch',result('feature'),/release branch main/],
    ['merge-base',result('',1),/not a fast-forward/],
  ] as const){
    await assert.rejects(activate('unused','release',{
      git:(args:string[])=>args[0]===command?answer:
        result(({branch:'main','rev-parse':'a'.repeat(40)} as Record<string,string>)[args[0]!]??''),
      inspect:()=>assert.fail('A release refusal must happen before process inspection'),
    }),message);
  }
});

test('process inventory binds launchers to their install and rejects a reused PID and foreign checkout',async()=>{
  const {installationProcesses} = await script();
  const root = join(tmpdir(),'installed factory'),other = join(tmpdir(),'other factory'),state = join(tmpdir(),'project state');
  const launcher = (prefix:string) => join(state,prefix+'-c5736a4c-a1f9-4e04-b6c7-317d80a03662.mjs');
  const worker = join(root,'experiments','temporal','run-worker.mjs');
  const scriptLine = (target:string,args:string[]) => ' process.argv='+JSON.stringify([process.execPath,target,...args])+
    ';await import('+JSON.stringify(pathToFileURL(target).href)+');\n';
  const files = new Map([
    [launcher('runner'),scriptLine(worker,[state,'intake','127.0.0.1:7233','default'])],
    [launcher('foreground'),scriptLine(join(root,'dist','src','cli.js'),['chat','--internal-foreground','{"name":"factory-demo"}','--state',state])],
  ]);
  const row = (pid:number,file:string,args='') => ({pid,created:'1234560',
    commandLine:`"${process.execPath}" --no-warnings "${file}" ${args}`});
  const processes = installationProcesses(root,[
    row(10,launcher('runner')),row(11,launcher('foreground')),
    row(12,join(root,'src','dashboard.ts'),`--state "${state}" --port 8240`),
    row(13,join(other,'src','dashboard.ts'),`--state "${state}"`),
    row(14,launcher('runner')),row(15,join(root,'src','cli.ts'),'config'),
    {pid:16,created:'1234560',commandLine:`"node" "${join(root,'scripts','crucible.mjs')}" chat --plain --state "${state}"`},
    row(17,join(root,'scripts','herdr-factory.mjs'),'--plain'),
    row(18,join(root,'dist','src','herdr-factory-alias.js'),'chat'),
    row(19,join(root,'scripts','crucible.mjs'),'version'),
    row(20,join(other,'scripts','crucible.mjs'),'chat --plain'),
    row(21,join(root,'src','temporal','run-worker.mjs'),`"${state}"`),
    row(22,join(other,'src','temporal','run-worker.mjs'),`"${state}"`),
  ],{identity:(pid:number)=>pid===14?'1239999':'1234567',read:(file:string)=>files.get(file),
    defaultState:state});
  assert.deepEqual(processes.map(({pid,kind,name}: {pid:number;kind:string;name?:string})=>[pid,kind,name]),[
    [10,'worker',undefined],[11,'orchestrator','factory-demo'],[12,'dashboard',undefined],
    [16,'orchestrator','Orchestrator'],[17,'orchestrator','Orchestrator'],[18,'orchestrator','Orchestrator'],
    [21,'worker',undefined],
  ]);
});

test('goal discovery queries only retained executions with an issued start and refuses an unreadable Temporal binding',async t=>{
  const {runningGoals} = await script();
  const state=mkdtempSync(join(tmpdir(),'hf-activation-state-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const file=join(state,'factory.sqlite');
  new FactoryStore(file).close();
  const database=new DatabaseSync(file);
  const insert=database.prepare('INSERT INTO intakes VALUES (?, ?)');
  const endpoint={address:'127.0.0.1:1',namespace:'factory'};
  const delivery={...endpoint,workflowType:'goalWorkflow'};
  try {
    insert.run('goal',JSON.stringify({id:'goal',
      temporalAdmission:{...endpoint,workflowId:'live',startIssued:true},
      temporalTurnHistory:[{...endpoint,workflowId:'finished',runId:'old-run'}]}));
    insert.run('draft',JSON.stringify({id:'draft',temporalAdmission:{...delivery,workflowId:'unissued',startIssued:false}}));
    insert.run('uncertain',JSON.stringify({id:'uncertain',temporalAdmission:{...delivery,workflowId:'unconfirmed',startIssued:true}}));
    insert.run('legacy',JSON.stringify({id:'legacy',temporalAdmission:{...delivery,workflowId:'legacy-start'}}));
    insert.run('purged',JSON.stringify({id:'purged',temporalTurn:{...endpoint,workflowId:'expired',runId:'expired-run'}}));
  } finally {database.close();}
  class WorkflowNotFoundError extends Error {}
  const requests:(string|undefined)[][]=[];
  let offline=false,closed=0;
  const temporal=async()=>({
    WorkflowNotFoundError,
    Connection:{lazy:({address}:{address:string})=>{
      assert.equal(address,endpoint.address);
      return {withDeadline:async(_:number,read:()=>unknown)=>read(),close:async()=>{closed++;}};
    }},
    Client:class {
      constructor({namespace}:{namespace:string}){assert.equal(namespace,endpoint.namespace);}
      workflow={getHandle:(id:string,runId?:string)=>({describe:async()=>{
        requests.push([id,runId]);
        if(offline)throw Error('unavailable');
        if(['expired','unconfirmed','legacy-start'].includes(id))throw new WorkflowNotFoundError();
        return {runId:runId??'live-run',closeTime:id==='finished'?new Date():undefined};
      }})};
    },
  });
  assert.deepEqual(await runningGoals([state],temporal),[{state,workflowId:'live',runId:'live-run'}]);
  assert.deepEqual(requests,[['live',undefined],['finished','old-run'],['unconfirmed',undefined],['legacy-start',undefined],
    ['expired','expired-run']]);
  assert.deepEqual(await runningGoals([state],temporal,{uncertainStarts:true}),[
    {state,workflowId:'live',runId:'live-run'},{state,workflowId:'unconfirmed',workflowType:'goalWorkflow'},
  ]);
  offline=true;
  await assert.rejects(runningGoals([state],temporal),/Could not verify running goals in factory at 127\.0\.0\.1:1/);
  assert.equal(closed,3);
});

test('goal discovery for several goals without a Temporal server ends in an error, not in a crash (#1346)',async t=>{
  const {runningGoals} = await script();
  const state=mkdtempSync(join(tmpdir(),'hf-activation-down-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const file=join(state,'factory.sqlite');
  new FactoryStore(file).close();
  const database=new DatabaseSync(file),insert=database.prepare('INSERT INTO intakes VALUES (?, ?)');
  try{
    for(const id of ['a','b','c','d'])insert.run(id,JSON.stringify({id,
      temporalAdmission:{address:'127.0.0.1:1',namespace:'factory',workflowId:id,startIssued:true}}));
  }finally{database.close();}
  // The real client: a call that still waited for its retry when the connection closed threw from its timer.
  await assert.rejects(runningGoals([state]),/Could not verify running goals in factory at 127\.0\.0\.1:1/);
  await new Promise(resolve=>setTimeout(resolve,1_500));
});

test('activation smoke tests project config and exercises self-refusal against an isolated Factory-shaped repository',async t=>{
  const {smokeTest} = await script();
  const root=mkdtempSync(join(tmpdir(),'hf-activate-smoke-fixture-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'src'));
  mkdirSync(join(root,'dist','src'),{recursive:true});
  writeFileSync(join(root,'package.json'),'{"name":"crucible","type":"module"}');
  writeFileSync(join(root,'src','cli.ts'),'');
  writeFileSync(join(root,'dist','src','cli.js'),`
    import assert from 'node:assert/strict';
    import { existsSync, readFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { fileURLToPath } from 'node:url';
    const [, , command, target] = process.argv;
    if (command === 'config') {
      assert.equal(process.env.LOCALAPPDATA, process.cwd());
      const { permissions } = JSON.parse(readFileSync('crucible.json', 'utf8'));
      console.log(JSON.stringify({ permissions: { yolo: { from: 'project', value: permissions.yolo } } }));
    } else {
      assert.equal(command, 'init');
      assert.notEqual(join(target, 'package.json'), fileURLToPath(new URL('../../package.json', import.meta.url)));
      assert.ok(existsSync(join(target, '.git')));
      assert.ok(existsSync(join(target, 'src', 'cli.ts')));
      assert.equal(JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')).name, 'crucible');
      console.error('Crucible does not develop itself');
      process.exitCode = 1;
    }
  `);
  smokeTest(root);
});
const restartWarning = 'fixture worker startup warning';
const restartOutput = 'fixture worker startup output';
const restartDependency = 'src/restart-dependency.mjs';
const restartEntry = 'src/activation-restart.ts';

test('worker restart kills a stalled release child and reports the readiness deadline', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-stalled-restart-'));
  t.after(() => rmSync(root, {recursive: true, force: true, maxRetries: 5}));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, restartEntry), [
    "import {readFileSync, writeFileSync} from 'node:fs';",
    "readFileSync(0, 'utf8');",
    "writeFileSync('restart.pid', String(process.pid));",
    "console.log('fixture child stalled');",
    "setTimeout(() => { process.exitCode = 2; }, 250);",
  ].join('\n'));
  const {PassThrough} = await import('node:stream');
  const output = new PassThrough();
  t.mock.timers.enable({apis: ['setTimeout']});
  output.once('data', () => t.mock.timers.tick(120_000));
  const worker = {kind: 'worker' as const, pid: process.pid, state: root, identity: 'fixture',
    environment: completeNativeLaunchEnvironment({})};
  await assert.rejects(restartInstallationWorkerInChild(root, {...worker, restartRecord: worker}, output),
    /The previous worker did not report readiness/);
  assert.equal(processIdentity(Number(readFileSync(join(root, 'restart.pid'), 'utf8'))), undefined);
});

const restartWorkerSource = [
  "import { writeFileSync, realpathSync } from 'node:fs';",
  "import { join } from 'node:path';",
  "import { FactoryStore } from '../../src/store.ts';",
  "import { completeNativeLaunchEnvironment } from '../../src/platform/native-launch-environment.ts';",
  "import { processIdentity } from '../../src/platform/process-identity.ts';",
  "import { factoryTaskQueue } from '../../src/runtime/worker-queue.ts';",
  "const [state, intake, address, namespace, mode] = process.argv.slice(2);",
  "const store = new FactoryStore(join(state, 'factory.sqlite'));",
  "const taskQueue = factoryTaskQueue(store.filename), identity = 'fixture-' + process.pid;",
  "const cwd = realpathSync(process.cwd());",
  "const codexHome = process.env.CODEX_HOME, claudeConfig = process.env.CLAUDE_CONFIG_DIR;",
  "store.claimRunner({address, namespace, taskQueue, identity}, process.env.FIXTURE_ROOT ?? cwd, {",
  "  state, launchEnvironment: process.env.FIXTURE_INCOMPLETE_ENV ? {CODEX_HOME: codexHome} : completeNativeLaunchEnvironment()});",
  "if (process.env.FIXTURE_ROOT || !mode) {",
  "  console.error('fixture secondary dashboard launch');",
  "  writeFileSync(join(state, 'dashboard-requested'), 'yes');",
  "}",
  "if (process.env.FIXTURE_ROOT) console.log('claimed');",
  "else {",
  "  const pid = process.pid, processId = processIdentity(pid);",
  "  const {selectedStoreRelease} = await import('../../src/store.ts');",
  "  const {selected} = await import('../../src/restart-dependency.mjs');",
  "  writeFileSync(join(state, 'started.json'), JSON.stringify({",
  "    release: selected, storeRelease: selectedStoreRelease, pid, processId, intake, address, namespace,",
  "    superviseDashboard: mode !== '--diagnostic-start',",
  "    codexHome, claudeConfig, cwd, starter: process.ppid,",
  "    copilotHome: process.env.COPILOT_HOME, path: process.env.PATH, localAppData: process.env.LOCALAPPDATA,",
  "  }));",
  "  console.log(JSON.stringify({address, namespace, taskQueue, identity}));",
  "}",
  "setInterval(() => {}, 1000);",
].join('\n');

function writeStub(path: string, text: string) {
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, text);
}

function writeRestartRelease(root: string, release: string, {entry = true, failure = false, stall = false, legacy = false,
    productionStartup = false} = {}) {
  const worker = legacy ? legacyWorkerFile : workerFile;
  mkdirSync(join(root, 'src'), {recursive: true});
  mkdirSync(dirname(join(root, worker)), {recursive: true});
  for (const file of ['platform/process-identity.ts', 'runtime/worker-queue.ts', 'worker-ownership.ts', 'platform/native-launch-environment.ts'])
    writeStub(join(root, 'src', file), 'export * from ' + JSON.stringify(new URL('../src/' + file, import.meta.url).href) + ';');
  writeStub(join(root, 'src', 'work', 'temporal-delegation.ts'), "export function assertIntakeTarget() { throw Error('Unexpected intake replay'); }");
  writeFileSync(join(root, 'src', 'store.ts'), [
    'import {FactoryStore as Store, TEMPORAL_WORKER_PROTOCOL} from ' + JSON.stringify(new URL('../src/store.ts', import.meta.url).href) + ';',
    'export {TEMPORAL_WORKER_PROTOCOL};',
    ...(release === 'original' ? ['export {Store as FactoryStore};'] : [
      'export const selectedStoreRelease = ' + JSON.stringify(release) + ';',
      'export class FactoryStore extends Store { restartRelease() { return selectedStoreRelease; } }',
    ]),
  ].join('\n'));
  writeFileSync(join(root, restartDependency), release === 'original' ? 'export const old = true;' :
    'export const selected = ' + JSON.stringify(release) + ';');
  if (release === 'original' || release === 'previous' || legacy) {
    writeFileSync(join(root, worker), restartWorkerSource);
  } else {
    copyReleaseFile(sourceRoot, root, worker, workerFile);
    for (const file of ['platform/path-identity.ts', 'platform/temporal-address.ts', 'platform/state-home.ts', 'runtime/worker-log.ts', 'platform/dashboard-log.ts', 'platform/windows-long-paths.ts', 'platform/local-app-data.ts', 'checks/check-owner-records.ts', 'platform/activation-marker.ts', 'platform/linux-job.ts'])
      writeStub(join(root, 'src', file), 'export * from ' + JSON.stringify(new URL('../src/' + file, import.meta.url).href) + ';');
    copyReleaseFile(sourceRoot, root, 'src/worker-ownership.ts');
    copyReleaseFile(sourceRoot, root, join(dirname(worker), 'worker-queue.mjs'), 'src/temporal/worker-queue.mjs');
    writeFileSync(join(root, 'src', 'dashboard-launch.ts'), [
      "import {writeFileSync} from 'node:fs';",
      "import {join} from 'node:path';",
      "export const codeIdentity = () => 'fixture';",
      "export const announceDashboard = state => writeFileSync(join(state, 'dashboard-requested'), 'yes');",
    ].join('\n'));
    writeFileSync(join(root, dirname(worker), 'worker-host.mjs'), [
      "import {writeFileSync, realpathSync} from 'node:fs';",
      "import {join} from 'node:path';",
      "import {processIdentity} from '../../src/platform/process-identity.ts';",
      "import {selectedStoreRelease} from '../../src/store.ts';",
      "import {selected} from '../../src/restart-dependency.mjs';",
      "export async function runTemporalWorker({state, address, namespace, taskQueue, identity, superviseDashboard, onReady}) {",
      "  const pid = process.pid, processId = processIdentity(pid);",
      "  writeFileSync(join(state, 'started.json'), JSON.stringify({",
      "    release: selected, storeRelease: selectedStoreRelease, pid, processId, intake: process.argv[3],",
      "    address, namespace, superviseDashboard, cwd: realpathSync(process.cwd()), starter: process.ppid,",
      "    codexHome: process.env.CODEX_HOME, claudeConfig: process.env.CLAUDE_CONFIG_DIR,",
      "    copilotHome: process.env.COPILOT_HOME, path: process.env.PATH, localAppData: process.env.LOCALAPPDATA,",
      "    ...(process.env.CRUCIBLE_CONFIG === undefined ? {} : {config: process.env.CRUCIBLE_CONFIG}),",
      "  }));",
      "  onReady({address, namespace, taskQueue, identity});",
      "  await new Promise(() => setInterval(() => {}, 1000));",
      "}",
    ].join('\n'));
  }
  const startup = legacy ? startupFile : currentStartupFile;
  // This is the worker-startup service boundary. The release's real restart entry
  // opens its store and supplies the binding, profiles and worker-only mode.
  writeFileSync(join(root, startup), [
    "import { selected } from '../../src/restart-dependency.mjs';",
    "import { spawn } from 'node:child_process';",
    "import { once } from 'node:events';",
    "import { join } from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    "import { writeNativeLaunch } from '../../src/platform/native-launch-environment.ts';",
    "export async function ensureStateWorker(store, state, {binding, environment, intake, diagnose, skipDashboardStart}) {",
    "  if (store.restartRelease() !== selected) throw Error('Startup received the wrong release store');",
    "  if (intake !== undefined || (!diagnose && !skipDashboardStart)) throw Error('Startup received a replay instead of a worker-only restart');",
    "  console.log(" + JSON.stringify(restartOutput) + ");",
    "  console.error(" + JSON.stringify(restartWarning) + ");",
    ...(stall ? ["  await new Promise(() => setInterval(() => {}, 1000));"] :
      failure ? ["  throw Error('fixture worker startup failed');"] : [
      "  const worker = fileURLToPath(new URL('./run-worker.mjs', import.meta.url));",
      "  const mode = diagnose ? '--diagnostic-start' : '--skip-dashboard-start';",
      "  const launch = writeNativeLaunch(join(state, 'restarted-worker.mjs'), worker,",
      "    [state, '', binding.address, binding.namespace, mode], environment, true);",
      "  const child = spawn(process.execPath, [launch],",
      "    {cwd: process.cwd(), env: process.env, detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});",
      "  child.stderr.pipe(process.stderr, {end: false});",
      "  try {",
      "    const ready = await Promise.race([once(child.stdout, 'data'), once(child, 'close')]);",
      "    if (!String(ready[0]).includes(binding.namespace)) throw Error('Fixture worker did not report readiness');",
      "  } finally { child.stdout.destroy(); child.stderr.destroy(); child.unref(); }",
    ]),
    "}",
  ].join('\n'));
  if (productionStartup) {
    copyReleaseFile(sourceRoot, root, startup);
    for (const file of ['agents/chat.ts', 'work/temporal-assignment-status.ts', 'work/temporal-rpc.ts', 'work/factory-pause.ts', 'platform/windows-job.ts'])
      writeStub(join(root, 'src', file), 'export * from ' + JSON.stringify(new URL('../src/' + file, import.meta.url).href) + ';');
    mkdirSync(join(root, 'deploy', 'temporal'), {recursive: true});
    writeFileSync(join(root, 'deploy', 'temporal', 'compose-service.mjs'),
      "export function localTemporalDeployment() { throw Error('Unexpected Temporal deployment'); } export const updateUnfinished = () => false; export {localTemporalDeployment as restartRetainedTemporalDeployment};");
    writeFileSync(join(root, dirname(worker), 'worker-readiness.ts'), [
      "import {existsSync, readFileSync} from 'node:fs';",
      "import {join} from 'node:path';",
      "import {setTimeout as delay} from 'node:timers/promises';",
      "export async function probeTemporalStartup() {}",
      "export async function waitForWorkerReady() {",
      "  const ready = join(readFileSync('fixture-state', 'utf8'), 'started.json');",
      "  const deadline = Date.now() + 5000;",
      "  while (!existsSync(ready) && Date.now() < deadline) await delay(25);",
      "  if (!existsSync(ready)) throw Error('Fixture worker did not report readiness');",
      "}",
    ].join('\n'));
    // Stub the external Core service and Temporal connection. The release runs the real worker startup and launcher.
    mkdirSync(join(root, 'fixture-modules', '@temporalio', 'client'), {recursive: true});
    writeFileSync(join(root, 'fixture-modules', '@temporalio', 'client', 'index.js'),
      'exports.Client = class {}; exports.Connection = {lazy: () => ({ensureConnected: async () => {}, close: async () => {}})};');
    writeFileSync(join(root, 'run'), [
      "import {spawn} from 'node:child_process';",
      "import {writeFileSync} from 'node:fs';",
      "const [node, launcher] = process.argv.slice(-2);",
      "writeFileSync('fixture-state', process.argv[process.argv.indexOf('--cwd') + 1]);",
      "const env = {...process.env, PATH: 'service-bin', LOCALAPPDATA: process.cwd(),",
      "  CRUCIBLE_CONFIG: 'service-config',",
      "  CLAUDE_CONFIG_DIR: process.cwd(), CODEX_HOME: process.cwd(), COPILOT_HOME: process.cwd()};",
      "const child = spawn(node, [launcher], {cwd: process.cwd(), env, detached: true, windowsHide: true, stdio: 'ignore'});",
      "child.unref();",
      "console.log(JSON.stringify({address: 'fixture'}));",
    ].join('\n'));
    writeFileSync(join(root, 'get'), [
      "import {readFileSync} from 'node:fs';",
      "const state = readFileSync('fixture-state', 'utf8');",
      "console.log(JSON.stringify({state: 'live', labels: {'factory-state': state}}));",
    ].join('\n'));
  }
  if (entry) {
    const source = existsSync(new URL(restartEntry, sourceRoot)) ? sourceRoot : predecessorRoot('predecessor-1.2.1');
    const file = source === sourceRoot ? restartEntry : 'src/activation-worker.ts.txt';
    copyReleaseFile(source, root, restartEntry, file);
  } else rmSync(join(root, restartEntry), {force: true});
  writeFileSync(join(root, 'src', 'cli.ts'), "throw Error('Fixture received a synthesized CLI launch');");
}

function restartFixtureCleanup(t: TestContext) {
  const cleanup: (() => void | Promise<void>)[] = [];
  t.after(async () => {
    // The process inventory and the clock are real again while the fixture's processes end.
    t.mock.reset();
    syncBuiltinESMExports();
    for (const stop of cleanup) await stop();
  });
  return cleanup;
}

async function originalRestartWorker(cleanup: ReturnType<typeof restartFixtureCleanup>, root: string, state: string,
    {generated = false, stateWorker = false, diagnostic = false, incomplete = false} = {}) {
  mkdirSync(state);
  const store = new FactoryStore(join(state, 'factory.sqlite'));
  const intake = retainRestartIntake(store, join(dirname(state), 'restart project'));
  store.close();
  const args = [state, stateWorker ? '' : intake, restartAddress, restartNamespace, ...(diagnostic ? ['--diagnostic-start'] : [])];
  const codexHome = join(state, 'recorded Codex profile');
  const claudeConfig = join(state, 'recorded Claude profile');
  const copilotHome = join(state, 'recorded Copilot profile');
  const path = join(state, 'recorded bin'), localAppData = join(state, 'recorded local app data');
  const env: NodeJS.ProcessEnv = {...process.env, FIXTURE_ROOT: root, CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: claudeConfig,
    COPILOT_HOME: copilotHome, PATH: path, LOCALAPPDATA: localAppData, HERDR_CORE_PATH: process.execPath,
    FIXTURE_INCOMPLETE_ENV: incomplete ? 'yes' : ''};
  delete env.CRUCIBLE_CONFIG;
  const worker = join(root, workerFile);
  const executableArgs = generated
    ? [writeNativeLaunch(join(state, 'runner-11111111-1111-1111-1111-111111111111.mjs'), worker, args, env)]
    : [worker, ...args];
  const child = spawn(process.execPath, ['--no-warnings', ...executableArgs], {cwd: state, env, windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']});
  const closed = once(child, 'close');
  cleanup.push(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  });
  cleanup.push(() => stateReleased(state));
  const result = await Promise.race([once(child.stdout!, 'data'), closed]);
  assert.match(String(result[0]), /claimed/);
  assert.ok(child.pid);
  const [row] = inspectProcesses(child.pid);
  assert.equal(row?.pid, child.pid);
  assert.ok(row?.commandLine);
  rmSync(join(state, 'dashboard-requested'));
  const claimed = new FactoryStore(join(state, 'factory.sqlite'), {readOnly: true});
  const recordedEnvironment = claimed.runnerOwner()?.launchEnvironment;
  claimed.close();
  return {child, closed, codexHome, claudeConfig, copilotHome, path, localAppData, row, intake, diagnostic, recordedEnvironment};
}

/**
 * A restarted worker has an exit observer, and under Crucible's own startup a supervisor. Both write into the state after the worker has ended,
 * and both name the state on their command line, so the folder can only go once no such process is left (#1338).
 */
async function stateReleased(state: string) {
  for (const deadline = Date.now() + 15_000;;) {
    const left = inspectProcesses(undefined, true).filter(row => row.commandLine?.includes(state));
    if (!left.length) return;
    assert.ok(Date.now() < deadline, 'Still running for ' + state + ':\n' + left.map(row => row.commandLine).join('\n'));
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

function stopRestartFixture(state: string) {
  const file = join(state, 'started.json');
  if (!existsSync(file)) return;
  const {pid, processId} = JSON.parse(readFileSync(file, 'utf8'));
  if (processIdentity(pid) === processId) assert.equal(stopOwnedProcess(pid, processId), 'stopped');
}

function assertRestarted(root: string, state: string, release: string, original: Awaited<ReturnType<typeof originalRestartWorker>>) {
  const {pid, processId, starter, ...launch} = JSON.parse(readFileSync(join(state, 'started.json'), 'utf8'));
  assert.equal(processIdentity(pid), processId, 'the selected worker is still running after readiness');
  assert.notEqual(pid, original.row.pid);
  assert.notEqual(starter, process.pid);
  assert.equal(existsSync(join(state, 'dashboard-requested')), false);
  assert.deepEqual(launch, {release, storeRelease: release, intake: '', address: restartAddress, namespace: restartNamespace,
    superviseDashboard: !original.diagnostic, codexHome: original.codexHome, claudeConfig: original.claudeConfig,
    copilotHome: original.copilotHome, path: original.path, localAppData: original.localAppData, cwd: root});
}

for (const scenario of ['preloaded', 'not preloaded', 'state worker', 'incomplete environment', 'diagnostic', 'rollback', 'legacy startup', 'missing entry', 'missing command',
  'missing owner', 'mismatched owner', 'child failure', 'child timeout', 'already absent']) {
  test('activation restarts through the selected checkout (' + scenario + ')', async t => {
    const cleanup = restartFixtureCleanup(t);
    const {activate} = await script();
    const rollback = scenario === 'rollback', legacy = scenario === 'legacy startup', productionStartup = scenario === 'state worker';
    const freshDashboard = scenario === 'preloaded' || scenario === 'child failure';
    const f = releaseFixture(t, (root, phase) => {
      if (phase === 'next' && legacy) rmSync(join(root, 'src', 'temporal'), {recursive: true});
      writeRestartRelease(root, phase === 'previous' && !rollback ? 'original' : phase, {
        entry: phase === 'next' ? scenario !== 'missing entry' : rollback,
        failure: scenario === 'child failure', stall: scenario === 'child timeout', legacy: phase === 'next' && legacy,
        productionStartup: phase === 'next' && productionStartup,
      });
      if (freshDashboard && phase === 'next') writeFileSync(join(root, 'src', 'dashboard-launch.ts'), [
        "import {writeFileSync} from 'node:fs';",
        "import {join} from 'node:path';",
        "import {selected} from './restart-dependency.mjs';",
        "export const codeIdentity = () => 'fixture';",
        "export const announceDashboard = state => writeFileSync(join(state, 'dashboard-requested'), 'yes');",
        "export async function ensureDashboard(state, {force, expectedPort}) {",
        "  if (!force || expectedPort !== 8240) throw Error('Fixture received incorrect dashboard options');",
        "  writeFileSync(join(state, 'dashboard-start.json'), JSON.stringify({pid: process.pid, release: selected}));",
        "  return {url: 'http://127.0.0.1:8240/'};",
        "}",
      ].join('\n'));
    });
    cleanup.push(() => stopRestartFixture(f.active));
    if (scenario === 'preloaded') assert.equal((await import(pathToFileURL(join(f.root, restartDependency)).href)).old, true);
    const original = await originalRestartWorker(cleanup, f.root, f.active,
      {generated: scenario === 'preloaded', stateWorker: productionStartup, diagnostic: scenario === 'diagnostic',
        incomplete: scenario === 'incomplete environment'});
    const row = {...original.row};
    if (scenario === 'missing command') row.commandLine = '';
    if (scenario === 'missing owner' || scenario === 'mismatched owner') {
      const database = new DatabaseSync(join(f.active, 'factory.sqlite'));
      if (scenario === 'missing owner') database.exec('DELETE FROM runner_lock');
      else database.exec("UPDATE runner_lock SET owner = json_set(owner, '$.identity', '1')");
      database.close();
    }
    mockProcessInventory(t, () => result(JSON.stringify(row)));
    const updaterCodex = process.env.CODEX_HOME, updaterClaude = process.env.CLAUDE_CONFIG_DIR;
    process.env.CODEX_HOME = join(f.active, 'updater Codex profile');
    process.env.CLAUDE_CONFIG_DIR = join(f.active, 'updater Claude profile');
    const stderr: string[] = [], stdout: string[] = [];
    if (scenario === 'child timeout') t.mock.timers.enable({apis: ['setTimeout']});
    const capture = (stream: NodeJS.WriteStream, output: string[]) =>
      t.mock.method(stream, 'write', (chunk: string | Buffer) => {
        output.push(String(chunk));
        if (scenario === 'child timeout' && output === stderr && stderr.join('').includes(restartWarning))
          t.mock.timers.tick(120_000);
        return true;
      });
    const writeErr = capture(process.stderr, stderr), writeOut = capture(process.stdout, stdout);
    try {
      const activation = activate(f.root, f.next, {...f.options, inspect: undefined, restartWorker: undefined,
        // /proc cannot be mocked like the PowerShell query, so hand the changed row to the same inventory.
        ...(linux && scenario === 'missing command' ? {inspect: () => inspectActivationProcesses(f.root,
          [{...row, argv: undefined}], f.active, [f.active])} : {}),
        ...(freshDashboard ? {dashboard: undefined} : {}),
        ...(productionStartup ? {npm(args: string[], cwd: string) {
          f.options.npm(args, cwd);
          if (args[0] === 'run') {
            const target = join(f.root, 'node_modules', '@temporalio');
            mkdirSync(target, {recursive: true});
            cpSync(join(f.root, 'fixture-modules', '@temporalio'), target, {recursive: true});
          }
        }} : {}),
        stop: ({pid, identity}: InstallationProcess) => {
          assert.equal(pid, original.row.pid);
          const outcome = stopOwnedProcess(pid, identity);
          assert.equal(outcome, 'stopped');
          return scenario === 'already absent' ? 'absent' : outcome;
        }, ...(rollback ? {smoke() { throw Error('forced rollback'); }} : {})});
      const failure = new Map([
        ['missing entry', /no worker restart entry point/], ['missing command', /verified launch/],
        ['missing owner', /verified launch/], ['mismatched owner', /verified launch/],
        ['incomplete environment', /incomplete launch environment/],
        ['child failure', /fixture worker startup failed/], ['child timeout', /did not report readiness/],
      ]).get(scenario);
      if (failure) {
        await assert.rejects(activation, (error: Error & {recoveryRequired?: boolean}) => {
          assert.equal(error.recoveryRequired, true);
          assert.match(error.message, /could not restart/);
          assert.match(error.message, failure);
          assert.match(error.message, /To restart it manually, run:/);
          if (scenario === 'incomplete environment')
            assert.ok(error.message.includes(workerRestartCommand(f.root, {kind: 'worker', state: f.active,
              pid: original.row.pid, identity: original.row.created, workerArgs: [f.active, original.intake]})));
          return true;
        });
      } else if (rollback) {
        await assert.rejects(activation, /forced rollback.*previous release was preserved/);
        assert.ok(f.calls.includes('Activation failed. The previous release was preserved. Restarted 1 stopped worker(s).'));
        assertRestarted(f.root, f.active, 'previous', original);
      } else {
        await activation;
        if (!freshDashboard) assert.equal(f.calls.filter(call => call === 'dashboard').length, 1);
        assert.ok(f.calls.includes('Dashboard http://127.0.0.1:8240/'));
        assert.ok(f.calls.some(line => line.startsWith('Activated Crucible 2.0.0')));
        assert.ok(f.calls.some(line => line.startsWith('Release smoke for ' + f.next)));
        if (scenario !== 'already absent') assertRestarted(f.root, f.active, 'next', original);
        if (productionStartup) {
          const store = new FactoryStore(join(f.active, 'factory.sqlite'), {readOnly: true});
          try { assert.deepEqual(store.runnerOwner()?.launchEnvironment, original.recordedEnvironment); }
          finally { store.close(); }
        }
      }
      if ((!failure && scenario !== 'already absent' && !productionStartup) || scenario === 'child failure') {
        assert.match(stderr.join(''), new RegExp(restartWarning));
        assert.match(stdout.join(''), new RegExp(restartOutput));
        assert.equal(stderr.join('').split(restartWarning).length, 2, 'startup ran exactly once');
      } else if (failure || scenario === 'already absent') assert.equal(existsSync(join(f.active, 'started.json')), false);
    } finally {
      writeErr.mock.restore();
      writeOut.mock.restore();
      if (updaterCodex === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = updaterCodex;
      if (updaterClaude === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = updaterClaude;
    }
    await original.closed;
    assert.equal(f.must('rev-parse', 'HEAD'), rollback ? f.previous : f.next);
    if (freshDashboard) {
      const {pid, release} = JSON.parse(readFileSync(join(f.active, 'dashboard-start.json'), 'utf8'));
      assert.notEqual(pid, process.pid);
      assert.equal(release, 'next');
    }
    if (scenario === 'preloaded') {
      await assert.rejects(import(pathToFileURL(join(f.root, currentStartupFile)).href),
        /does not provide an export named 'selected'/);
    }
  });
}

/** Crucible as `npx` gets it: only the packed files. Its locked dependencies come from the harness checkout. */
function unpackPublishedPackage(scratch: string) {
  const source = fileURLToPath(sourceRoot), npm = process.env.npm_execpath ?? bundledNpmCli();
  const pack = spawnSync(process.execPath, [npm, 'pack', '--offline', '--cache', join(scratch, 'npm-cache'),
    '--ignore-scripts', '--json', '--pack-destination', scratch], {cwd: source, encoding: 'utf8', windowsHide: true});
  assert.equal(pack.status, 0, pack.error?.message ?? pack.stderr);
  const [{filename}] = JSON.parse(pack.stdout);
  const packageDir = 'node_modules/crucible', packed = join(scratch, packageDir);
  mkdirSync(packed, {recursive: true});
  const unpack = spawnSync('tar', ['-xf', filename, '-C', packageDir, '--strip-components=1'],
    {cwd: scratch, encoding: 'utf8', windowsHide: true});
  assert.equal(unpack.status, 0, unpack.error?.message ?? unpack.stderr);
  symlinkSync(join(source, 'node_modules'), join(packed, 'node_modules'), 'junction');
  return packed;
}

test('the published package can offer Herdr Core and the Temporal CLI where neither is installed (#1342)', t => {
  const scratch = mkdtempSync(join(tmpdir(), 'hf-packed-offers-'));
  t.after(() => rmSync(scratch, {recursive: true, force: true, maxRetries: 5}));
  const packed = unpackPublishedPackage(scratch);
  const script = [
    "const {offerHerdrCore, offerTemporalCli} = await import(process.argv[1]);",
    "const home = process.argv[2], printed = [];",
    "const system = {platform: process.platform, env: {LOCALAPPDATA: home}, run: () => ({ok: false}), print: text => printed.push(text), ask: async () => ''};",
    "await offerHerdrCore(system, {dry: true}, {path: home + '/herdr/hc'});",
    "await offerTemporalCli(system, {address: '127.0.0.1:7233', namespace: 'default'}, home, {dry: true});",
    "const {readUpstreamPins} = await import(process.argv[3]);",
    "console.log(JSON.stringify({printed, pins: readUpstreamPins()}));",
  ].join('\n');
  const built = (file: string) => pathToFileURL(join(packed, 'dist', 'src', file)).href;
  const offered = spawnSync(process.execPath, ['--input-type=module', '-e', script, built('install/windows-admin.js'),
    join(scratch, 'home'), built('platform/upstream-pins.js')], {cwd: scratch, encoding: 'utf8', windowsHide: true});
  assert.equal(offered.status, 0, offered.error?.message ?? offered.stderr);
  const {printed, pins} = JSON.parse(offered.stdout);
  assert.match(printed[0], new RegExp('^Would offer to install Herdr Core ' + pins.herdrCore.version.replaceAll('.', '\\.')));
  assert.match(printed[1], /^Would offer to install Temporal CLI/);
});

for (const legacyActivator of [false, true]) test(
  'installed crucible update restarts a stopped worker through the selected checkout (' +
  (legacyActivator ? 'installer fallback' : 'activation callback') + ')', async t => {
  const cleanup = restartFixtureCleanup(t);
  const scratch = mkdtempSync(join(tmpdir(), 'hf-packed-restart-'));
  t.after(() => rmSync(scratch, {recursive: true, force: true, maxRetries: 5}));
  const packed = unpackPublishedPackage(scratch);
  for (const file of ['scripts/crucible.mjs', 'dist/src/install/installer-system.js', 'dist/src/install/installation-processes.js', 'dist/src/store.js'])
    assert.ok(existsSync(join(packed, file)), file + ' is shipped in the updater');
  assert.equal(existsSync(join(packed, restartEntry)), false);
  assert.equal(existsSync(join(packed, 'dist', 'src', 'temporal')), false);
  const root = join(scratch, 'selected checkout'), state = join(scratch, 'state');
  const selected = join(scratch, 'selected source');
  cleanup.push(() => stopRestartFixture(state));
  mkdirSync(join(root, 'scripts'), {recursive: true});
  writeRestartRelease(root, 'original', {entry: false});
  writeRestartRelease(selected, 'new release');
  writeFileSync(join(root, 'package.json'), '{"name":"crucible","type":"module","version":"1.0.0"}');
  const git = spawnSync('git', ['init', '-q', '-b', 'main'], {cwd: root, encoding: 'utf8', windowsHide: true});
  assert.equal(git.status, 0, git.stderr);
  writeFileSync(join(root, activatorFile), [
    "import {cpSync} from 'node:fs';",
    "export const restartsWorkers = " + !legacyActivator + ", supportsBeforeStop = true, supportsReleaseSelection = true;",
    "export async function runningGoals() { return []; }",
    "export async function activate(root, target, {inspect, stop, restartWorker}) {",
    "  const [worker] = inspect();",
    "  if (stop(worker) !== 'stopped') throw Error('Fixture worker was not stopped');",
    "  cpSync(" + JSON.stringify(join(selected, 'src')) + ", root + '/src', {recursive:true});",
    ...(legacyActivator ? [] : ["  await restartWorker(worker);"]),
    "}",
  ].join('\n'));
  const original = await originalRestartWorker(cleanup, root, state);
  const defaultState = join(scratch, 'default state');
  const profileBinding = {address: 'profile.invalid:7233', namespace: 'profile'};
  const env = {...process.env, LOCALAPPDATA: scratch, CRUCIBLE_DEFAULT_STATE: defaultState, CRUCIBLE_INSTALL_STATE: defaultState,
    CRUCIBLE_CONFIG: join(scratch, 'config.json'), CRUCIBLE_INSTALL_PREFIX: join(scratch, 'bin'), HERDR_FACTORY_DASHBOARD: '',
    CRUCIBLE_STATE: '', HERDR_FACTORY_STATE: '', CODEX_HOME: join(scratch, 'updater Codex profile'),
    CLAUDE_CONFIG_DIR: join(scratch, 'updater Claude profile')};
  mkdirSync(dirname(installationFile(root)));
  const profile = JSON.stringify({version: 1, root, state: defaultState, config: env.CRUCIBLE_CONFIG,
    prefix: env.CRUCIBLE_INSTALL_PREFIX, answers: {Q3: profileBinding, Q9: {port: 8240}, Q15: false}});
  writeFileSync(installationFile(root), profile);
  const system = pathToFileURL(join(packed, 'dist', 'src', 'install', 'installer-system.js')).href;
  const wrapper = join(scratch, 'installer-system-fixture.mjs');
  const preload = join(scratch, 'fixture-preload.mjs');
  const target = 'b'.repeat(40);
  writeFileSync(wrapper, [
    'import {createInstallerSystem as actual} from ' + JSON.stringify(system) + ';',
    'export * from ' + JSON.stringify(system) + ';',
    'export function createInstallerSystem(overrides) {',
    '  return actual({...overrides,',
    '    checkUpgradeDashboard: async () => {}, health: async () => undefined,',
    '    linked: () => ({root: ' + JSON.stringify(root) + ', valid: true}),',
    '    processes: () => ' + JSON.stringify([original.row]) + ',',
    '    run(command, args) {',
    "      if (command === 'where.exe') return {ok: true, text: ''};",
    "      if (command !== 'git') throw Error('Unexpected fixture command ' + command);",
    "      if (args[0] === 'ls-remote') return {ok: true, text: " + JSON.stringify(target + '\trefs/tags/v2.0.0') + "};",
    "      if (args.includes('FETCH_HEAD^{commit}')) return {ok: true, text: " + JSON.stringify(target) + "};",
    "      if (args[0] === 'rev-parse') return {ok: true, text: 'a'.repeat(40)};",
    "      if (args[0] === 'fetch' || args.includes('diff')) return {ok: true, text: ''};",
    // The release's own setup script says that it installs on Linux (#1073).
    "      if (args[0] === 'show') return {ok: true, text: \"platform !== 'linux'\"};",
    "      throw Error('Unexpected fixture git command ' + args.join(' '));",
    '    },',
    '  });',
    '}',
  ].join('\n'));
  writeFileSync(preload, [
    "import {registerHooks} from 'node:module';",
    "registerHooks({resolve(specifier, context, nextResolve) {",
    "  if (specifier === './installer-system.js' && context.parentURL === " +
      JSON.stringify(pathToFileURL(join(packed, 'dist', 'src', 'install', 'installer.js')).href) + ")",
    "    return nextResolve(" + JSON.stringify(pathToFileURL(wrapper).href) + ", context);",
    "  const resolved = nextResolve(specifier, context);",
    "  if (resolved.url.startsWith(" + JSON.stringify(pathToFileURL(join(root, 'src')).href + '/') + "))",
    "    throw Error('The installed updater resolved a selected release source module');",
    "  return resolved;",
    "}});",
  ].join('\n'));
  const updated = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, join(packed, 'scripts', 'crucible.mjs'),
    'update', 'v2.0.0', '--install', root, '--state', defaultState, '--json'],
    {env, cwd: scratch, encoding: 'utf8', windowsHide: true});
  assert.equal(updated.status, 0, updated.error?.message ?? updated.stdout + updated.stderr);
  await original.closed;
  const report = JSON.parse(updated.stdout);
  assert.equal(report.status, 'updated');
  assert.equal(report.commit, target);
  assert.match(updated.stderr, new RegExp(restartWarning));
  assert.match(updated.stderr, new RegExp(restartOutput));
  assert.doesNotMatch(updated.stderr, /fixture secondary dashboard launch/);
  assert.deepEqual(JSON.parse(readFileSync(installationFile(root), 'utf8')).answers.Q3, profileBinding);
  assertRestarted(root, state, 'new release', original);
});

test('activation builds the Windows job helper before smoke testing or starting the dashboard',
  {skip:windowsOnly('windows-job.exe is a compiled Windows helper; Linux runs its job helper from source')},async t=>{
  const {activate}=await script();
  const build='tsc && node scripts/build-windows-job.mjs';
  const files=['scripts/windows-job.cs','scripts/build-windows-job.mjs'];
  const f=releaseFixture(t,(root,phase)=>{
    if(phase==='previous')return;
    writeFileSync(join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{outDir:'dist',rootDir:'.',types:[]},include:['src/*.ts']}));
    for(const file of files)copyReleaseFile(sourceRoot,root,file);
  },'fixture',{build});
  const npm=process.env.npm_execpath??bundledNpmCli();
  const env={...process.env,PATH:fileURLToPath(new URL('node_modules/.bin',sourceRoot))+delimiter+process.env.PATH};
  const runBuild=(cwd:string)=>{
    const result=spawnSync(process.execPath,[npm,'run','build'],{cwd,env,encoding:'utf8',windowsHide:true});
    assert.equal(result.status,0,result.stdout+result.stderr);
  };
  const verifiedHash=(root:string)=>{
    const helper=join(root,'dist','src','windows-job.exe');
    const sha256=createHash('sha256').update(readFileSync(helper)).digest('hex');
    assert.equal(readFileSync(helper+'.sha256','utf8'),sha256+'\n');
    const identity=spawnSync(helper,['live-identity',String(process.pid)],{encoding:'utf8',windowsHide:true});
    assert.equal(identity.status,0,identity.stderr);
    assert.match(identity.stdout,/^\d+\s*$/);
    return sha256;
  };
  let activatedHash:string|undefined;
  await activate(f.root,f.next,{...f.options,inspect:()=>[],
    npm:(args:string[],cwd:string)=>args[0]==='ci'?f.options.npm(args,cwd):runBuild(cwd),
    smoke:()=>{activatedHash=verifiedHash(f.root);},
    dashboard:async()=>{assert.equal(verifiedHash(f.root),activatedHash);return 'http://127.0.0.1:8240/';},
  });
  const other=join(dirname(f.root),'rebuild with spaces');
  for(const file of [...files,'src/store.ts','package.json','tsconfig.json']){
    mkdirSync(dirname(join(other,file)),{recursive:true});
    copyFileSync(join(f.root,file),join(other,file));
  }
  const obsoleteHelper=join(other,'dist','src','activation-worker.js');
  mkdirSync(dirname(obsoleteHelper),{recursive:true});
  writeFileSync(obsoleteHelper,'// Emitted by the previous release.');
  runBuild(other);
  assert.ok(!existsSync(obsoleteHelper), 'An incremental build removes the obsolete activation worker');
  assert.equal(verifiedHash(other),activatedHash,'The same source and compiler produce the same helper');
});

for (const location of ['default state', 'named state', 'running state', 'legacy state', 'backup directory', 'legacy backup directory']) {
  test(`activation refuses a ${location} inside the checkout before writing or stopping processes`, async t => {
    const {activate} = await script();
    const f = releaseFixture(t);
    const inside = location === 'legacy state' ? join(f.root,'.factory','state') : join(f.root,'dist','state');
    mkdirSync(inside,{recursive:true});
    const database = join(inside,'factory.sqlite');
    new FactoryStore(database).close();
    if (location.endsWith('directory')) {
      mkdirSync(f.active);
      symlinkSync(inside,join(f.active,location === 'backup directory' ? 'backups' : 'watcher'),'junction');
    }
    const previous = readFileSync(database);
    const scratch = join(f.root,'.factory');
    const scratchBefore = existsSync(scratch) ? readdirSync(scratch) : undefined;
    const states = location === 'named state' ? [inside] : [];
    const processes = location === 'running state' ? [{...f.processes[2],state:inside}] : [];

    await assert.rejects(activate(f.root,f.next,{...f.options,states,inspect:()=>processes,
      defaultState:location === 'default state' ? inside : f.active,beforeStop:()=>{f.calls.push('backup');},
    }),/outside the checkout/i);
    assert.deepEqual(f.calls,[]);
    assert.equal(f.must('rev-parse','HEAD'),f.previous);
    assert.deepEqual(existsSync(scratch) ? readdirSync(scratch) : undefined,scratchBefore);
    assert.deepEqual(readFileSync(database),previous);
    if (!location.endsWith('directory')) assert.equal(existsSync(f.active),false);
  });
}

test('an idle canary can activate stable on another history and roll back a failed build',async t=>{
  const {activate} = await script();
  const f = releaseFixture(t);
  const database = join(f.active, 'factory.sqlite');
  mkdirSync(f.active);
  new FactoryStore(database).close();
  f.must('switch', '-c', 'stable');
  writeFileSync(join(f.root,'package.json'), '{"name":"fixture","version":"2.0.0"}');
  writeFileSync(join(f.root,'package-lock.json'), '2.0.0');
  f.must('add','package.json','package-lock.json');
  f.must('-c','user.name=Activation Fixture','-c','user.email=activation@example.invalid','commit','-m','stable release');
  const stable = f.must('rev-parse','HEAD');
  f.must('checkout','-B','main',f.next);
  const selection = {expectedHead:f.next, previousChannel:'canary', previousVersion:'2.0.0-canary.20261202',
    channel:'stable', version:'2.0.0'};
  const activateStable = (beforeStop: () => void) => activate(f.root, stable,
    {...f.options, inspect:()=>[], beforeStop, selection});
  await assert.rejects(activate(f.root,stable,{...f.options,inspect:()=>[],selection,
    npm:(args:string[],cwd:string)=>{if(args[0]==='run') throw Error('Fixture build failure.'); f.options.npm(args,cwd);}}),
    /Fixture build failure.*previous release was preserved/s);
  assert.equal(f.must('rev-parse','HEAD'),f.next);
  assert.equal(readFileSync(join(f.root,'dist','previous'),'utf8'),'working');
  f.calls.length = 0;
  await activateStable(()=>f.calls.push('backup'));
  assert.equal(f.must('branch','--show-current'),'main');
  assert.equal(f.must('rev-parse','HEAD'),stable);
  assert.ok(f.calls.indexOf('backup') < f.calls.indexOf('ci'));
  assert.equal(readReleaseHistory(f.active).at(-1)?.channel,'stable');
});

// The newest published activator runs from its snapshot beside this tree's src/, as an installed release would load it.
async function latestActivator(t:TestContext) {
  const directory=mkdtempSync(join(tmpdir(),'hf-latest-activator-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  copyReleaseFile(predecessorRoot('predecessor-latest'),directory,activatorFile);
  linkFlatSource(directory);
  return import(pathToFileURL(join(directory,activatorFile)).href);
}

for (const [name,load] of [['this release',()=>script()],['the newest published release',latestActivator]] as const)
test(`${name}'s activator upgrades to a canary that contains an install recorded at its core version (#871)`,async t=>{
  const {activate} = await load(t);
  const f = releaseFixture(t);
  mkdirSync(f.active);
  new FactoryStore(join(f.active,'factory.sqlite')).close();
  const options = {...f.options,inspect:()=>[],smoke:()=>{},
    npm:(args:string[],cwd:string)=>mkdirSync(join(cwd,args[0]==='ci'?'node_modules':'dist'),{recursive:true})};
  await activate(f.root,f.previous,options);
  // A checkout set up from a canary tag before #871 recorded package.json's core, which sorts above every canary of it.
  const canary = '2.0.0-canary.20261212.2';
  await activate(f.root,f.next,{...options,selection:{expectedHead:f.previous,previousChannel:'canary',previousVersion:'2.0.0',
    channel:'canary',version:canary,confirmRestore:async()=>assert.fail('An upgrade must not offer a restore')}});
  assert.equal(f.must('rev-parse','HEAD'),f.next);
  assert.equal(readReleaseHistory(f.active).at(-1)?.commit,f.next);
});

test('a downgrade checks the recorded schemas of factory and watcher databases before backup',async t=>{
  const {activate} = await script();
  const f = releaseFixture(t);
  const custom = f.idle;
  const factory = join(f.active,'factory.sqlite'), queue = join(custom,'watcher','queue.sqlite');
  mkdirSync(f.active);
  mkdirSync(dirname(queue),{recursive:true});
  new FactoryStore(factory).close();
  const changeQueue = (sql:string) => {
    using database = new DatabaseSync(queue);
    database.exec(sql);
  };
  changeQueue('CREATE TABLE events (id INTEGER PRIMARY KEY);');
  const options = {...f.options,states:[custom],inspect:()=>[],smoke:()=>{},
    npm:(args:string[],cwd:string)=>mkdirSync(join(cwd,args[0]==='ci'?'node_modules':'dist'),{recursive:true})};
  await activate(f.root,f.previous,options);
  const canary = '2.0.0-canary.20261202.2';
  await activate(f.root,f.next,{...options,selection:{expectedHead:f.previous,previousChannel:'stable',previousVersion:'1.0.0',
    channel:'canary',version:canary}});
  changeQueue('CREATE INDEX changed_without_a_version ON events (id);');
  const downgrade = (beforeStop:()=>void) => activate(f.root,f.previous,{...options,beforeStop,selection:{
    expectedHead:f.next,previousChannel:'canary',previousVersion:canary,channel:'stable',version:'1.0.0'}});
  let backedUp = false;
  await assert.rejects(downgrade(()=>{backedUp=true;}), /state migration.*queue\.sqlite/s);
  assert.equal(backedUp,false);
  assert.equal(f.must('rev-parse','HEAD'),f.next);
  const history = JSON.parse(readFileSync(join(f.active,'releases.json'),'utf8'));
  assert.equal(history[0].databases.length,2);
  assert.deepEqual(history[0].databases.map((item:{path:string;schema:string})=>{
    assert.match(item.schema,/^[a-f0-9]{64}$/);
    return canonicalPath(item.path);
  }),[canonicalPath(factory),canonicalPath(queue)]);
  assert.deepEqual(history[1].databases,history[0].databases);
  changeQueue('DROP INDEX changed_without_a_version; INSERT INTO events VALUES (1);');
  await downgrade(()=>{backedUp=true;});
  assert.equal(backedUp,true);
  assert.equal(f.must('rev-parse','HEAD'),f.previous);
});

test('candidate restores the 1.3.0 queue after an upgrade that recorded only backup presence', async t => {
  const {activate} = await script();
  const f = releaseFixture(t);
  const queue = join(f.active, 'watcher', 'queue.sqlite');
  mkdirSync(dirname(queue), {recursive:true});
  const change = (file:string, sql:string) => {
    using db = new DatabaseSync(file);
    db.exec(sql);
  };
  const stable = '1.3.0', canary = '2.0.0-canary.20261205';
  const activatorCommit = installedCommit(fileURLToPath(sourceRoot));
  assert.match(activatorCommit ?? '', /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
  assert.notEqual(activatorCommit, f.previous);
  assert.notEqual(activatorCommit, f.next);
  const options = {...f.options, inspect:()=>[], smoke:()=>{},
    npm:(args:string[],cwd:string)=>mkdirSync(join(cwd,args[0]==='ci'?'node_modules':'dist'),{recursive:true})};
  change(queue, 'PRAGMA user_version=1');
  await activate(f.root, f.previous, {...options, selection:{
    expectedHead:f.previous, channel:'stable', version:stable,
  }});
  assert.equal(readReleaseHistory(f.active).at(-1)?.databases?.[0]?.schema,
    '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945');
  const ddl = readFileSync(new URL('watch-schema.sql', predecessorRoot('predecessor-1.3.0')), 'utf8').replaceAll('\r\n', '\n');
  change(queue, ddl + "\nINSERT INTO watch_meta VALUES ('tail', '1'), ('sample', 'private fixture row');");
  const stamp = '2026-12-05T00-00-00.000Z-12345678';
  const saved = releaseBackupPath(queue, stamp);
  const originalSchema = releaseDatabaseSchema(queue, {checkIntegrity:true});
  assert.equal(originalSchema, '15bf0200ec86c7c84c479c4cf58e6c2169b3c28b58d8b45896d1470172599b5c');
  await activate(f.root, f.next, {...options, selection:{
    expectedHead:f.previous, previousChannel:'stable', previousVersion:stable, channel:'canary', version:canary,
  }, beforeStop:async()=>{
    mkdirSync(dirname(saved), {recursive:true});
    using db = new DatabaseSync(queue, {readOnly:true});
    await sqliteBackup(db, saved);
    return {from:f.previous, stamp, files:[{path:canonicalPath(queue), present:true}]};
  }, dashboard:async()=>{
    change(queue, "CREATE INDEX canary_only ON watch_meta(value); UPDATE watch_meta SET value='2';");
    return 'http://fixture.invalid';
  }});
  const candidateSchema = releaseDatabaseSchema(queue);
  assert.notEqual(candidateSchema, originalSchema);
  const original = readFileSync(saved);
  let confirmations = 0;
  let approveRestore = false;
  const output: string[] = [];
  const downgrade = () => activate(f.root, f.previous, {...options, selection:{
    expectedHead:f.next, previousChannel:'canary', previousVersion:canary, channel:'stable', version:stable,
    confirmRestore:async()=>{confirmations++; return approveRestore;},
  }, print:(line:string)=>output.push(line)});
  const assertDiagnostics = (declared:string) => {
    assert.deepEqual(output.filter(line=>line.startsWith('Rollback ')), [
      `Rollback activator scripts/activate.mjs at ${activatorCommit}, installed departure ${f.next}, target ${f.previous}`,
      `Rollback history record #2 at ${f.next}, snapshot from ${f.previous}`,
      `Rollback backup <state 1>/watcher/queue.sqlite, declared schema hash ${declared}, computed schema hash ${originalSchema}`,
    ]);
    for (const privateValue of [f.root, f.active, 'private fixture row', 'private fixture credential'])
      assert.ok(!output.some(line=>line.includes(privateValue)));
  };
  rmSync(saved);
  await assert.rejects(downgrade(), /no verified upgrade backup.*queue\.sqlite/i);
  writeFileSync(saved, 'damaged');
  await assert.rejects(downgrade(), /no verified upgrade backup.*integrity check/i);
  writeFileSync(saved, original);
  change(saved, 'CREATE INDEX unexpected ON watch_meta(value);');
  await assert.rejects(downgrade(), /no upgrade backup matching the recorded schema.*queue\.sqlite/i);
  writeFileSync(saved, original);
  const historyPath = join(f.active, 'releases.json');
  const originalHistory = readFileSync(historyPath);
  const history = readReleaseHistory(f.active);
  const departure = history.at(-1);
  const recorded = departure?.databaseBackup?.files[0];
  assert.ok(recorded);
  assert.ok(departure);
  assert.deepEqual(recorded, {path:canonicalPath(queue), present:true});
  departure.changes.push('private fixture credential');
  recorded.schema = candidateSchema;
  writeFileSync(historyPath, JSON.stringify(history));
  output.length = 0;
  await assert.rejects(downgrade(), {
    message:'Cannot downgrade. There is no verified upgrade backup for <state 1>/watcher/queue.sqlite. The backup schema hash does not match the declared hash.',
  });
  assertDiagnostics(candidateSchema);
  assert.equal(confirmations, 0);
  assert.equal(f.must('rev-parse', 'HEAD'), f.next);
  assert.equal(releaseDatabaseSchema(queue), candidateSchema);

  recorded.schema = originalSchema;
  writeFileSync(historyPath, JSON.stringify(history));
  output.length = 0;
  await assert.rejects(downgrade(), /Downgrade cancelled/);
  assertDiagnostics(originalSchema);
  assert.equal(confirmations, 1);
  assert.equal(f.must('rev-parse', 'HEAD'), f.next);

  writeFileSync(historyPath, originalHistory);
  output.length = 0;
  approveRestore = true;
  await downgrade();
  assertDiagnostics('absent (legacy backup)');
  assert.equal(confirmations, 2);
  assert.equal(f.must('rev-parse', 'HEAD'), f.previous);
  assert.equal(releaseDatabaseSchema(queue), originalSchema);
  using db = new DatabaseSync(queue, {readOnly:true});
  assert.equal(db.prepare("SELECT value FROM watch_meta WHERE key='tail'").get()?.value, '1');
});

for (const target of ['stale target hash', 'missing target entry'] as const) {
  test(`downgrade refuses a backup with a mismatched stored hash (${target})`, async t => {
    const {activate} = await script();
    const f = releaseFixture(t);
    f.must('merge', '--ff-only', f.next);
    const factory = join(f.active, 'factory.sqlite');
    const stamp = '2024-01-02T00-00-00.000Z-12345678';
    const backup = releaseBackupPath(factory, stamp);
    mkdirSync(dirname(backup), {recursive:true});
    {
      using database = new DatabaseSync(factory);
      database.exec('CREATE TABLE work (id INTEGER PRIMARY KEY);');
    }
    const staleManifest = releaseDatabaseManifest([f.active]);
    {
      using database = new DatabaseSync(factory);
      database.exec('CREATE INDEX before_upgrade ON work (id);');
    }
    copyFileSync(factory, backup);
    const departureManifest = releaseDatabaseManifest([f.active]);
    {
      using database = new DatabaseSync(backup);
      database.exec('DROP INDEX before_upgrade;');
    }
    const stable = {id:'stable', commit:f.previous, version:'1.0.0', activatedAt:'2024-01-01T00:00:00.000Z',
      previous:null, changes:[], channel:'stable', databases:target === 'stale target hash' ? staleManifest : []};
    const canary = {...stable, id:'canary', commit:f.next, version:'2.0.0-canary.20261202', previous:stable.id,
      channel:'canary', databases:departureManifest, databaseBackup:{from:f.previous, stamp,
        files:departureManifest.map(database=>({...database, present:true}))}};
    writeFileSync(join(f.active, 'releases.json'), JSON.stringify([stable, canary]));
    await assert.rejects(activate(f.root, f.previous, {...f.options, inspect:()=>[], selection:{
      expectedHead:f.next, previousChannel:'canary', previousVersion:canary.version, channel:'stable', version:stable.version,
    }}), /no verified upgrade backup.*factory\.sqlite/i);
    assert.equal(f.must('rev-parse', 'HEAD'), f.next);
  });
}

for (const scenario of ['match', 'older backup', 'adjacent backup', 'ambiguous', 'restore', 'recorded restore',
  'recorded stale hash', 'recorded swapped backups', 'recorded backup without hash',
  'recorded missing backup', 'recorded corrupt backup', 'recorded earlier backup',
  'inferred wrong schema', 'missing', 'failed build', 'held database'] as const) {
  test(`stable downgrade uses the upgrade backup (${scenario})`,
    {skip:scenario==='held database'&&process.platform==='win32'&&'Windows refuses the rename itself while the database is open'},async t => {
    const {activate} = await script();
    const f = releaseFixture(t, (root, phase) => {
      if (phase === 'previous') {
        mkdirSync(join(root, 'src'), {recursive:true});
        writeFileSync(join(root, 'src', 'cli.ts'), '');
      }
    }, 'crucible');
    const factory = join(f.active, 'factory.sqlite');
    const queue = join(f.active, 'watcher', 'queue.sqlite');
    const backups = join(f.active, 'backups');
    mkdirSync(dirname(queue), {recursive: true});
    const change = (file: string, sql: string) => {
      using database = new DatabaseSync(file);
      database.exec(sql);
    };
    const rows = (file: string) => {
      using database = new DatabaseSync(file, {readOnly: true});
      return database.prepare('SELECT id FROM work ORDER BY id').all().map(row => row.id);
    };
    const stale = ['recorded stale hash','recorded swapped backups','recorded backup without hash',
      'recorded missing backup','recorded corrupt backup','recorded earlier backup'].includes(scenario);
    if (stale) new DatabaseSync(queue).close();
    const staleSchema = stale ? releaseDatabaseSchema(queue) : undefined;
    const swapped = scenario === 'recorded swapped backups';
    for (const file of [factory, queue]) change(file,
      'PRAGMA journal_mode = WAL; CREATE TABLE work (id INTEGER PRIMARY KEY); INSERT INTO work VALUES (1);');
    if (swapped) change(queue, 'CREATE TABLE queue_only (id INTEGER PRIMARY KEY);');
    if (scenario !== 'match') {
      const schemas = releaseDatabaseManifest([f.active]).map(database => staleSchema && (swapped || database.path.endsWith('queue.sqlite'))
        ? {...database, schema: staleSchema} : database);
      writeFileSync(join(f.active, 'releases.json'), JSON.stringify([{
        id: 'stable', commit: f.previous, version: '1.0.0', activatedAt: '2024-01-01T00:00:00.000Z', previous: null, changes: [],
        ...(scenario.startsWith('recorded ') || scenario === 'inferred wrong schema' ? {databases: schemas} : {}),
      }]));
    }
    const output: string[] = [], prompts: string[] = [];
    let remote = f.next, answer = '', failBuild = false;
    const run = (channel: 'stable' | 'canary') => installer(['update', '--channel', channel], {
      env: {LOCALAPPDATA: f.root, CRUCIBLE_INSTALL_ROOT: f.root, CRUCIBLE_DEFAULT_STATE: f.active,
        CRUCIBLE_INSTALL_PREFIX: join(f.root, 'bin')},
      print: line => output.push(line), linked: () => ({valid: false}),
      ask: async prompt => { prompts.push(prompt); return answer; },
      knownStates: async () => [f.active], active: async () => [], checkUpgradeDashboard: async () => {},
      latestRelease: async () => channel === 'canary' ? 'v2.0.0-canary.20261202' : 'v1.0.0',
      run: (command, args) => {
        assert.equal(command, 'git');
        if (args[0] === 'ls-remote') return {ok: true, text: remote + '\t' + args.at(-2)};
        if (args[0] === 'fetch') return {ok: true, text: ''};
        if (args.includes('FETCH_HEAD^{commit}')) return {ok: true, text: remote};
        if (args[0] === 'show' && args[1]?.endsWith(':scripts/install-environment.mjs')) return {ok: true, text: "platform !== 'linux'"};
        if (args[0] === 'merge-base') return {ok: f.git(...args).status === 0, text: ''};
        return {ok: true, text: f.must(...args)};
      },
      activate: async (_profile, next, states, beforeStop, selection) => {
        await activate(f.root, next, {...f.options, states, beforeStop, selection, inspect: () => [f.processes[2]],
          npm: (args: string[], cwd: string) => {
            if (args[0] === 'run' && failBuild) {
              assert.deepEqual(rows(factory), [1]);
              assert.deepEqual(rows(queue), [1]);
              assert.equal(readdirSync(backups).filter(name=>name.startsWith('restore-')).length,2);
              assert.ok(!readdirSync(dirname(queue)).some(name=>name.startsWith('restore-')));
              assert.doesNotThrow(() => change(queue, 'CREATE INDEX newer ON work (id);'));
              throw Error('Fixture build failure.');
            }
            mkdirSync(join(cwd, args[0] === 'ci' ? 'node_modules' : 'dist'), {recursive:true});
          }, smoke: () => {}});
        return true;
      },
    });
    assert.equal(await run('canary'), 0, output.join('\n'));
    const backup = readdirSync(backups).find(file => /^queue-before-.*\.sqlite$/.test(file));
    assert.ok(backup);
    if (scenario === 'recorded stale hash') {
      const snapshot = readReleaseHistory(f.active).at(-1)?.databaseBackup;
      assert.ok(snapshot);
      assert.equal(snapshot.files.length, 2);
      for (const {path,present,schema} of snapshot.files) {
        assert.ok(present);
        assert.equal(schema, releaseDatabaseSchema(releaseBackupPath(path,snapshot.stamp)));
      }
    }
    if (scenario === 'recorded swapped backups') {
      const queueBackup = join(backups, backup), factoryBackup = join(backups, backup.replace(/^queue-/, 'factory-'));
      const swapping = join(backups, 'swapping.sqlite');
      fs.renameSync(queueBackup, swapping);
      fs.renameSync(factoryBackup, queueBackup);
      fs.renameSync(swapping, factoryBackup);
    }
    if (scenario === 'recorded backup without hash') {
      const history = readReleaseHistory(f.active);
      const snapshot = history.at(-1)?.databaseBackup;
      assert.ok(snapshot);
      snapshot.files = snapshot.files.map(({path,present}) => ({path,present}));
      writeFileSync(join(f.active, 'releases.json'), JSON.stringify(history));
    }
    if (scenario === 'older backup' || scenario === 'adjacent backup') {
      fs.renameSync(join(backups,backup),join(dirname(queue),backup));
      const factoryBackup = backup.replace(/^queue-/, 'factory-');
      fs.renameSync(join(backups,factoryBackup),join(f.active,factoryBackup));
    }
    if (scenario === 'older backup' || scenario === 'ambiguous' || scenario === 'inferred wrong schema') {
      const history = readReleaseHistory(f.active).map(({databaseBackup, ...release}) => release);
      writeFileSync(join(f.active, 'releases.json'), JSON.stringify(history));
      if (scenario === 'ambiguous') copyFileSync(join(backups, backup),
        join(backups, 'queue-before-2024-01-02T00-00-00.000Z-12345678.sqlite'));
    }
    if (scenario === 'recorded earlier backup') {
      const history = readReleaseHistory(f.active);
      const {databaseBackup, ...departure} = history.at(-1)!;
      assert.ok(databaseBackup);
      history.push({...departure, id:'later-canary', previous:departure.id});
      writeFileSync(join(f.active, 'releases.json'), JSON.stringify(history));
    }
    for (const file of [factory, queue]) change(file, 'INSERT INTO work VALUES (2);');
    if (scenario === 'restore' || scenario === 'adjacent backup' || scenario === 'failed build' || scenario === 'held database' || scenario.startsWith('recorded ') ||
        scenario === 'inferred wrong schema' || scenario === 'missing')
      change(queue, 'CREATE INDEX newer ON work (id);');
    if (scenario === 'inferred wrong schema')
      change(join(backups, backup), 'CREATE INDEX wrong ON work (id);');
    if (scenario === 'recorded corrupt backup') {
      const file = join(backups, backup);
      {
        using db = new DatabaseSync(file,{defensive:false});
        db.exec(`CREATE INDEX damaged ON work (id);
          PRAGMA writable_schema=ON;
          UPDATE sqlite_schema SET sql='CREATE INDEX damaged ON work (id + 1)' WHERE name='damaged';`);
      }
      using db = new DatabaseSync(file,{readOnly:true});
      assert.doesNotThrow(()=>releaseDatabaseSchema(file));
      assert.notEqual(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok');
    }
    if (scenario === 'missing' || scenario === 'recorded missing backup') {
      rmSync(join(backups, backup));
      copyFileSync(queue, join(backups, 'queue-before-unrelated.sqlite'));
    }
    remote = f.previous;
    f.calls.length = 0;
    output.length = 0;
    if (['missing', 'ambiguous', 'inferred wrong schema', 'recorded missing backup', 'recorded corrupt backup',
      'recorded earlier backup', 'recorded swapped backups', 'recorded backup without hash'].includes(scenario)) {
      assert.equal(await run('stable'), 1);
      assert.match(output.join('\n'), scenario === 'ambiguous' ? /no verified upgrade backup/i :
        scenario === 'recorded swapped backups' ? /no .*upgrade backup.*factory\.sqlite/is : /no .*upgrade backup.*queue\.sqlite/is);
      if (scenario === 'recorded corrupt backup') assert.match(output.join('\n'), /integrity check/i);
      assert.deepEqual(prompts, []);
      assert.equal(f.must('rev-parse', 'HEAD'), f.next);
    } else if (scenario === 'match' || scenario === 'older backup') {
      assert.equal(await run('stable'), 0, output.join('\n'));
      assert.deepEqual(prompts, []);
      assert.equal(f.must('rev-parse', 'HEAD'), f.previous);
      assert.deepEqual(rows(factory), [1, 2]);
      assert.deepEqual(rows(queue), [1, 2]);
      assert.deepEqual(rows(join(backups, backup)), [1]);
    } else {
      assert.equal(await run('stable'), 1);
      assert.match(prompts[0] ?? '', /work done since the upgrade will be lost/i);
      assert.ok(!f.calls.some(call => call.startsWith('stop ')));
      assert.equal(f.must('rev-parse', 'HEAD'), f.next);
      assert.deepEqual(rows(factory), [1, 2]);
      assert.deepEqual(rows(queue), [1, 2]);
      answer = 'yes';
      if (scenario === 'held database') {
        const holder = spawn(process.execPath, ['-e', 'require("node:fs").openSync(process.argv[1], "r"); console.log("held"); setInterval(() => {}, 1000)',
          factory], {cwd: tmpdir(), stdio: ['ignore', 'pipe', 'inherit']});
        const closed = once(holder, 'close');
        t.after(async () => { holder.kill(); await closed; });
        await once(holder.stdout!, 'data');
        assert.equal(await run('stable'), 1, output.join('\n'));
        assert.match(output.join('\n'), new RegExp(`database restore failed\\. PID ${holder.pid} still uses .*previous release was preserved`, 's'));
        assert.equal(f.must('rev-parse', 'HEAD'), f.next);
        assert.deepEqual(rows(factory), [1, 2]);
        assert.deepEqual(rows(queue), [1, 2]);
        return;
      }
      failBuild = scenario === 'failed build';
      assert.equal(await run('stable'), failBuild ? 1 : 0, output.join('\n'));
      assert.equal(f.must('rev-parse', 'HEAD'), failBuild ? f.next : f.previous);
      assert.deepEqual(rows(factory), failBuild ? [1, 2] : [1]);
      assert.deepEqual(rows(queue), failBuild ? [1, 2] : [1]);
      const createIndex = () => change(queue, 'CREATE INDEX newer ON work (id);');
      if (failBuild) {
        assert.match(output.join('\n'), /Fixture build failure.*previous release was preserved/s);
        assert.throws(createIndex, /index newer already exists/i);
      } else assert.doesNotThrow(createIndex);
      assert.deepEqual(rows(join(backups, backup)), [1]);
    }
    assert.ok(!existsSync(join(dirname(queue),backup)));
  });
}

function retainRestartIntake(store: FactoryStore, repo: string) {
  const project = 'restart-fixture';
  if (!store.projects().some(item => item.id === project)) {
    const git = spawnSync('git', ['init', '-q', '-b', 'main', repo], {encoding: 'utf8', windowsHide: true});
    assert.equal(git.status, 0, git.stderr);
    store.registerProject({id: project, repo, target: 'main', checks: []});
    assert.deepEqual(store.fenceDrainedRepository(repo, 'restart-fixture'), []);
    assert.deepEqual(store.selectTemporalRoute(repo, 'restart-fixture'), []);
  }
  const intake = store.createIntake(project, 'Retain an issued planning turn');
  const retained = store.recordTemporalAdmission(intake.id, {revision: intake.revision, address: restartAddress,
    namespace: restartNamespace, taskQueue: factoryTaskQueue(store.temporalRouteForIntake(intake.id)!.state),
    fingerprint: 'fixture', workflowType: 'intakeTurnWorkflow'});
  assert.ok(store.claimTemporalStart(intake.id, retained.workflowId));
  return intake.id;
}
