import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess,{spawn,spawnSync,type ChildProcess,type SpawnOptions,type SpawnSyncOptionsWithStringEncoding} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import {copyFileSync,cpSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter,dirname,join} from 'node:path';
import {backup as sqliteBackup,DatabaseSync} from 'node:sqlite';
import {test as nodeTest,type TestContext} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {FactoryStore,TEMPORAL_WORKER_PROTOCOL} from '../src/store.ts';
import {activationInProgress,lockInstallationStartup,lockWorkerStartup} from '../src/worker-ownership.ts';
import {canonicalPath} from '../src/platform/path-identity.ts';
import {factoryTaskQueue} from '../src/runtime/worker-queue.ts';
import {completeNativeLaunchEnvironment,writeNativeLaunch} from '../src/platform/native-launch-environment.ts';
import {installer} from '../src/install/installer.ts';
import {createInstallerSystem,inspectActivationProcesses,restartInstallationWorkerInChild,type InstallerSystem} from '../src/install/installer-system.ts';
import {checkoutProcesses,inspectProcesses,inspectWindowsProcesses,workerRestartCommand,type InstallationProcess} from '../src/install/installation-processes.ts';
import {installationFile,samePath} from '../src/platform/installation-profile.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {installedCommit,readReleaseHistory,recordStartedRelease,releaseBackupPath,releaseDatabaseManifest,releaseDatabaseSchema} from '../src/platform/release.ts';
import {initializedReleaseDatabaseManifest} from '../src/release-database-recording.ts';
import {dashboardCredentials,ownerOrigin} from '../src/platform/dashboard-auth.ts';
import {readDashboardRecord} from '../src/dashboard-launch.ts';
import {installSuperagent} from '../src/superagent/superagent-install.ts';
import {superagentDefaults} from '../src/superagent/superagent-queue.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {stopOwnedProcess,windowsJobExecutable} from '../src/platform/windows-job.ts';
import {dashboardFixturePort} from './dashboard-fixtures.ts';
import {copyBuiltWindowsJob} from './windows-job-fixture.ts';
import {bundledNpmCli} from '../src/platform/npm-cli.ts';
import {quotedArgument} from '../src/platform/shell-quote.ts';
import {workerStartCommand} from '../src/runtime/worker-supervision.ts';
const test=nodeTest;
const linux=process.platform==='linux';
/** Skip reason for behaviour that only Windows has. Off Linux and Windows nothing activates. */
const windowsOnly=(reason:string)=>process.platform!=='win32'&&reason;
const powershellInventory={skip:windowsOnly('The PowerShell process inventory exists only on Windows; Linux reads /proc')};
const script = () => import(new URL('../scripts/activate.mjs',import.meta.url).href);
const result = (stdout='',status=0) => ({stdout,stderr:'',status});
const sourceRoot = new URL('../',import.meta.url);
const activatorFile = 'scripts/activate.mjs';
// Releases up to 1.3.0 kept the worker in experiments/temporal, and those up to 1.5.0 still had forwarding files there.
const startupFile = 'experiments/temporal/worker-startup.mjs';
const currentStartupFile = 'src/temporal/worker-startup.mjs';
const legacyWorkerFile = 'experiments/temporal/run-worker.mjs';
const workerFile = 'src/temporal/run-worker.mjs';
const ownershipFile = 'src/worker-ownership.ts';
const predecessorRoot = (name:string) => new URL('./fixtures/'+name+'/',import.meta.url);

function copyReleaseFile(source:URL,root:string,file:string,snapshot=file) {
  const destination=join(root,file);
  mkdirSync(dirname(destination),{recursive:true});
  copyFileSync(new URL(snapshot,source),destination);
}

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

function releaseFixture(t: TestContext,writeRelease?:(root:string,phase:'previous'|'next')=>void,name='fixture',scripts?:Record<string,string>){
  const base = mkdtempSync(join(tmpdir(),'hf-activate-'));
  const root = join(base,'checkout');
  mkdirSync(root);
  t.after(()=>rmSync(base,{recursive:true,force:true}));
  const git = (args:string[]) => spawnSync('git',['-c','core.autocrlf=false',...args],{cwd:root,encoding:'utf8',windowsHide:true});
  const must = (...args:string[]) => {
    const run = git(args);
    assert.equal(run.status,0,run.stderr);
    return run.stdout.trim();
  };
  const commit = (version:string) => {
    writeFileSync(join(root,'package.json'),JSON.stringify({name,type:'module',version,scripts:version==='2.0.0'?scripts:undefined}));
    writeFileSync(join(root,'package-lock.json'),version);
    must('add','.');
    must('-c','user.name=Activation Fixture','-c','user.email=activation@example.invalid','commit','-m',version);
    return must('rev-parse','HEAD');
  };
  must('init','-b','main');
  // No slash after node_modules: the linked one some tests use is a file to Git on Linux.
  writeFileSync(join(root,'.gitignore'),'.factory/\nnode_modules\ndist/\n');
  mkdirSync(join(root,'src'));
  writeFileSync(join(root,'src','store.ts'),`export const TEMPORAL_WORKER_PROTOCOL=${TEMPORAL_WORKER_PROTOCOL};\n`);
  writeRelease?.(root,'previous');
  const previous = commit('1.0.0');
  must('switch','-c','next');
  writeRelease?.(root,'next');
  const next = commit('2.0.0');
  must('switch','main');
  for(const directory of ['node_modules','dist']){
    mkdirSync(join(root,directory));
    writeFileSync(join(root,directory,'previous'),'working');
  }
  const active = join(base,'active state'),idle = join(base,'idle state');
  const processes = [
    {pid:20,identity:'20',kind:'worker',state:active},
    {pid:21,identity:'21',kind:'worker',state:idle},
    {pid:22,identity:'22',kind:'dashboard',state:active},
    {pid:23,identity:'23',kind:'orchestrator',state:active,name:'Orchestrator demo'},
  ];
  const calls:string[]=[];
  const options = {
    git,defaultState:active,inspect:()=>processes,dashboardListeners:()=>[],running:async()=>[],print:(message:string)=>calls.push(message),
    checkCredentials:()=>{},probePort:async()=>{},
    stop:({pid}:{pid:number})=>{calls.push('stop '+pid);return 'stopped' as const;},
    restartWorker:async ({pid}:{pid:number})=>{calls.push('restart '+pid);},
    npm:(args:string[],cwd:string)=>{
      calls.push(args.join(' '));
      if(args[0]==='ci'){
        assert.notEqual(cwd,root);
        assert.equal(readFileSync(join(cwd,'package-lock.json'),'utf8'),'2.0.0');
        assert.equal(readFileSync(join(root,'node_modules','previous'),'utf8'),'working');
        mkdirSync(join(cwd,'node_modules'));
        writeFileSync(join(cwd,'node_modules','new'),'installed');
      }else{
        assert.equal(cwd,root);
        assert.ok(existsSync(join(root,'node_modules','new')));
        mkdirSync(join(root,'dist'));
        writeFileSync(join(root,'dist','new'),'built');
      }
    },
    smoke:()=>{calls.push('smoke');assert.ok(existsSync(join(root,'dist','new')));},
    dashboard:async()=>{calls.push('dashboard');return 'http://127.0.0.1:8240/';},
  };
  return {root,previous,next,calls,options,active,idle,processes,must,git:(...args:string[])=>git(args)};
}

const restartAddress = '127.0.0.1:7311';
const restartNamespace = 'fresh-restart';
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

/** Activators of earlier releases import src/ by its flat names; `target` says where each module file is found. */
function writeFlatNames(directory: string, target: (path: string) => string) {
  for (const folder of readdirSync(new URL('src/', sourceRoot), {withFileTypes: true}).filter(entry => entry.isDirectory() && entry.name !== 'temporal'))
    for (const name of readdirSync(new URL('src/' + folder.name + '/', sourceRoot)))
      writeFileSync(join(directory, 'src', name), 'export * from ' + JSON.stringify(target(folder.name + '/' + name)) + ';');
}

/** A src/ of the flat layout an earlier release had, in front of this tree's modules. */
function linkFlatSource(directory: string) {
  mkdirSync(join(directory, 'src'));
  const current = (path: string) => new URL('src/' + path, sourceRoot).href;
  for (const name of readdirSync(new URL('src/', sourceRoot)).filter(name => name.endsWith('.ts')))
    writeFileSync(join(directory, 'src', name), 'export * from ' + JSON.stringify(current(name)) + ';');
  writeFlatNames(directory, current);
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
    for (const file of ['platform/path-identity.ts', 'platform/state-home.ts', 'runtime/worker-log.ts', 'platform/dashboard-log.ts', 'platform/windows-long-paths.ts', 'platform/local-app-data.ts', 'checks/check-owner-records.ts', 'platform/activation-marker.ts', 'platform/linux-job.ts'])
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
    for (const file of ['agents/chat.ts', 'work/temporal-assignment-status.ts', 'work/temporal-rpc.ts', 'platform/windows-job.ts'])
      writeStub(join(root, 'src', file), 'export * from ' + JSON.stringify(new URL('../src/' + file, import.meta.url).href) + ';');
    mkdirSync(join(root, 'deploy', 'temporal'), {recursive: true});
    writeFileSync(join(root, 'deploy', 'temporal', 'compose-service.mjs'),
      "export function localTemporalDeployment() { throw Error('Unexpected Temporal deployment'); } export {localTemporalDeployment as restartRetainedTemporalDeployment};");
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
  t.after(async () => {for (const stop of cleanup) await stop();});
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

for (const legacyActivator of [false, true]) test(
  'installed crucible update restarts a stopped worker through the selected checkout (' +
  (legacyActivator ? 'installer fallback' : 'activation callback') + ')', async t => {
  const cleanup = restartFixtureCleanup(t);
  const scratch = mkdtempSync(join(tmpdir(), 'hf-packed-restart-'));
  t.after(() => rmSync(scratch, {recursive: true, force: true, maxRetries: 5}));
  const source = fileURLToPath(sourceRoot);
  const npm = process.env.npm_execpath ?? bundledNpmCli();
  const pack = spawnSync(process.execPath, [npm, 'pack', '--offline', '--cache', join(scratch, 'npm-cache'),
    '--ignore-scripts', '--json', '--pack-destination', scratch], {cwd: source, encoding: 'utf8', windowsHide: true});
  assert.equal(pack.status, 0, pack.error?.message ?? pack.stderr);
  const [{filename}] = JSON.parse(pack.stdout);
  const packageDir = 'node_modules/crucible';
  const packed = join(scratch, packageDir);
  mkdirSync(packed, {recursive: true});
  const unpack = spawnSync('tar', ['-xf', filename, '-C', packageDir, '--strip-components=1'],
    {cwd: scratch, encoding: 'utf8', windowsHide: true});
  assert.equal(unpack.status, 0, unpack.error?.message ?? unpack.stderr);
  for (const file of ['scripts/crucible.mjs', 'dist/src/install/installer-system.js', 'dist/src/install/installation-processes.js', 'dist/src/store.js'])
    assert.ok(existsSync(join(packed, file)), file + ' is shipped in the updater');
  // Load locked dependencies from the harness checkout. Crucible itself comes from the tarball.
  symlinkSync(join(source, 'node_modules'), join(packed, 'node_modules'), 'junction');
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
  const {scripts:{build}}=JSON.parse(readFileSync(new URL('package.json',sourceRoot),'utf8'));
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
    npm:(args:string[],cwd:string)=>mkdirSync(join(cwd,args[0]==='ci'?'node_modules':'dist'))};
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
    npm:(args:string[],cwd:string)=>mkdirSync(join(cwd,args[0]==='ci'?'node_modules':'dist'))};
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
    npm:(args:string[],cwd:string)=>mkdirSync(join(cwd,args[0]==='ci'?'node_modules':'dist'))};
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
            mkdirSync(join(cwd, args[0] === 'ci' ? 'node_modules' : 'dist'));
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

test('activation restarts every stopped dashboard after success and rollback',async t=>{
  const {activate} = await script();
  for (const fail of [false,true]) {
    const f = releaseFixture(t);
    const custom = f.idle;
    const started:string[] = [];
    const run = activate(f.root,f.next,{...f.options,
      inspect:()=>[f.processes[2],{kind:'dashboard',state:custom,pid:24,identity:'24'}],
      smoke:()=>{if(fail)throw Error('Fixture smoke failure.');},
      dashboard:async(state:string)=>{started.push(state);return 'http://fixture.invalid/';},
    });
    if (fail) await assert.rejects(run,/previous release was preserved/);
    else await run;
    assert.deepEqual(started,[f.active,custom]);
    assert.deepEqual(f.calls.filter(call=>call.startsWith('stop ')),['stop 22','stop 24']);
  }
});

test('running goals block activation even with force, which still permits an open Orchestrator after goals drain',async t=>{
  const {activate} = await script();
  const {root,previous,next,calls,options,active,must}=releaseFixture(t);
  const running = async()=>[{state:active,workflowId:'factory-intake-running',runId:'running'}];
  for (const force of [true,false]) {
    await assert.rejects(activate(root,next,{...options,running,force}),
      /finish or cancel.*factory-intake-running/is);
  }
  assert.ok(calls.some(call=>call.includes('factory-intake-running')));
  await assert.rejects(activate(root,next,options),/Orchestrator demo/);
  assert.equal(must('rev-parse','HEAD'),previous);
  assert.ok(!calls.some(call=>call.startsWith('stop ')));
  calls.length=0;
  await activate(root,next,{...options,force:true});
  assert.equal(must('rev-parse','HEAD'),next);
  assert.deepEqual(calls.filter(call=>call.startsWith('stop ')),['stop 20','stop 21','stop 22']);
  assert.deepEqual(calls.filter(call=>call.startsWith('restart ')),['restart 20','restart 21']);
  assert.ok(calls.some(call=>/Orchestrator demo.*Close it/.test(call)));
  assert.ok(calls.indexOf('smoke')<calls.indexOf('dashboard'));
  assert.ok(calls.some(call=>call.includes('http://127.0.0.1:8240/')));
  assert.deepEqual(readdirSync(join(root,'.factory')),['worker-activation.sqlite']);
});

test('activation records the package version, UTC IDs, commit subjects and the previous activation',async t=>{
  const {activate} = await script();
  const {root,next,options,active,calls}=releaseFixture(t);
  const history=()=>JSON.parse(readFileSync(join(active,'releases.json'),'utf8'));
  mkdirSync(active,{recursive:true});
  writeFileSync(join(active,'release-smoke.jsonl'),JSON.stringify({commit:next,at:'2026-12-01T19:00:00Z',
    status:'delivered',durationMs:500,agents:{developer:'fixture'},crucibleFaults:0})+'\n');
  for(const time of ['2026-12-01T19:40:00Z','2026-12-01T22:15:00Z','2026-12-01T23:59:00Z','2026-12-02T00:01:00Z']){
    await activate(root,next,{...options,force:true,now:()=>new Date(time),npm:(args:string[],cwd:string)=>{
      if(args[0]==='ci')mkdirSync(join(cwd,'node_modules'));
      else mkdirSync(join(cwd,'dist'));
    },smoke:()=>{}});
  }
  assert.deepEqual(history(),[
    {id:'2026.12.01',version:'2.0.0',commit:next,activatedAt:'2026-12-01T19:40:00.000Z',previous:null,changes:['2.0.0'],databases:[]},
    {id:'2026.12.01.2',version:'2.0.0',commit:next,activatedAt:'2026-12-01T22:15:00.000Z',previous:'2026.12.01',changes:[],databases:[]},
    {id:'2026.12.01.3',version:'2.0.0',commit:next,activatedAt:'2026-12-01T23:59:00.000Z',previous:'2026.12.01.2',changes:[],databases:[]},
    {id:'2026.12.02',version:'2.0.0',commit:next,activatedAt:'2026-12-02T00:01:00.000Z',previous:'2026.12.01.3',changes:[],databases:[]},
  ]);
  assert.ok(calls.includes(`Activated Crucible 2.0.0 (commit ${next.slice(0,7)}, activated 2026-12-01 22:15 UTC)`));
  assert.ok(calls.includes(`Release smoke for ${next} · delivery recorded`));
  await assert.rejects(activate(root,next,{...options,force:true,now:()=>new Date('2026-12-02T00:02Z'),
    npm:(args:string[],cwd:string)=>mkdirSync(join(cwd,args[0]==='ci'?'node_modules':'dist')),smoke:()=>{},
    dashboard:async()=>{throw Error('test dashboard failure');}}),/previous release was preserved/);
  assert.equal(history().length,4);
});

test('activation publishes its identifier only after the dashboard is listening',async t=>{
  const {activate}=await script();
  const {root,next,options,active}=releaseFixture(t);
  const history=join(active,'releases.json');
  let publishedDuringStartup;
  await assert.rejects(activate(root,next,{...options,force:true,dashboard:async()=>{
    publishedDuringStartup??=existsSync(history);
    throw Error('dashboard did not start');
  }}),/dashboard did not start/);
  assert.equal(publishedDuringStartup,false);
  assert.equal(existsSync(history),false);
});

test('activation refreshes a recorded superagent skill only after the release succeeds',async t=>{
  const {activate}=await script();
  const f=releaseFixture(t,(root,phase)=>{
    const skill=join(root,'skills','superagent','crucible-superagent');
    mkdirSync(skill,{recursive:true});
    writeFileSync(join(skill,'SKILL.md'),phase);
  });
  const home=join(dirname(f.root),'home');
  mkdirSync(home);
  const skillEnvironment={USERPROFILE:home,LOCALAPPDATA:home,CLAUDE_CONFIG_DIR:join(home,'.claude'),COPILOT_HOME:join(home,'.copilot')};
  const queue=new WatchQueue(f.active);
  let skill: string;
  try { skill=installSuperagent(queue,f.active,f.root,{...superagentDefaults,name:'lookout',tool:'codex'},skillEnvironment).skill; }
  finally { queue.close(); }
  const options={...f.options,inspect:()=>[],skillEnvironment};
  await assert.rejects(activate(f.root,f.next,{...options,dashboard:async()=>{throw Error('test dashboard failure');}}),
    /previous release was preserved/);
  assert.equal(readFileSync(join(skill,'SKILL.md'),'utf8'),'previous');
  await activate(f.root,f.next,options);
  assert.equal(readFileSync(join(skill,'SKILL.md'),'utf8'),'next');
  assert.equal(f.calls.filter(line=>line.startsWith(`Updated superagent skill ${skill}`)).length,1);
});

for(const incompatible of ['{broken','{"version":2,"entries":[]}','directory'])test('activation survives incompatible history '+incompatible,async t=>{
  const {activate}=await script();
  const {root,next,options,active,calls,must}=releaseFixture(t);
  mkdirSync(active);
  const path=join(active,'releases.json');
  if(incompatible==='directory'){
    mkdirSync(path);
    writeFileSync(join(path,'preserved'),'opaque history');
  }else writeFileSync(path,incompatible);
  await activate(root,next,{...options,force:true});
  assert.equal(must('rev-parse','HEAD'),next);
  assert.equal(JSON.parse(readFileSync(path,'utf8')).at(-1).commit,next);
  const saved=readdirSync(active).find(name=>name.startsWith('releases.json.')&&!name.endsWith('.tmp'));
  assert.ok(saved);
  assert.equal(readFileSync(incompatible==='directory'?join(active,saved,'preserved'):join(active,saved),'utf8'),
    incompatible==='directory'?'opaque history':incompatible);
  assert.equal(calls.filter(line=>/warning:.*release history/i.test(line)).length,1);
});

test('two checkouts sharing state cannot activate concurrently',async t=>{
  const {activate}=await script();
  const first=releaseFixture(t),second=releaseFixture(t);
  const entered=Promise.withResolvers<void>(),proceed=Promise.withResolvers<void>();
  const activation=activate(first.root,first.next,{...first.options,force:true,running:async()=>{
    entered.resolve();await proceed.promise;return [];
  }});
  try{
    await entered.promise;
    await assert.rejects(activate(second.root,second.next,{...second.options,defaultState:first.active,force:true,
      running:async()=>{throw Error('Second checkout entered activation');}}),/activation is already in progress/);
  }finally{proceed.resolve();await activation;}
  assert.equal(second.must('rev-parse','HEAD'),second.previous);
  assert.equal(JSON.parse(readFileSync(join(first.active,'releases.json'),'utf8')).length,1);
});

test('a dashboard first start records the installed commit when an older activator wrote no history',async t=>{
  const {root,next,must}=releaseFixture(t);
  must('merge','--ff-only',next);
  const source=fileURLToPath(new URL('../',import.meta.url));
  cpSync(join(source,'src'),join(root,'src'),{recursive:true});
  copyBuiltWindowsJob(root);
  // Use only this worktree's dependencies for the disposable checkout.
  rmSync(join(root,'node_modules','previous'));
  rmdirSync(join(root,'node_modules'));
  symlinkSync(join(source,'node_modules'),join(root,'node_modules'),'junction');
  const local=join(root,'appdata'),state=join(local,'crucible');
  mkdirSync(state,{recursive:true});
  new FactoryStore(join(state,'factory.sqlite')).close();
  const marker=join(root,'.factory','activate.lock');
  mkdirSync(marker,{recursive:true});
  const start=async(checkActivation=false)=>{
    const child=spawn(process.execPath,[join(root,'src','dashboard.ts'),'--state',state,'--port','0'],{
      cwd:root,env:{...process.env,LOCALAPPDATA:local,HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1'},windowsHide:true});
    let stdout='',stderr='';
    child.stderr.on('data',data=>{stderr+=data;});
    const closed=once(child,'close');
    let timer:NodeJS.Timeout|undefined;
    try{
      await Promise.race([closed.then(()=>{throw Error(stderr||stdout);}),new Promise<void>((ready,fail)=>{
        timer=setTimeout(()=>fail(Error('Dashboard did not start: '+stderr)),15_000);
        child.stdout.on('data',data=>{stdout+=data;if(stdout.includes('Factory dashboard http'))ready();});
      })]);
      if(checkActivation){
        assert.deepEqual(readReleaseHistory(state),[],'a predecessor still owns the activation marker');
        rmdirSync(marker);
        const deadline=Date.now()+10_000;
        while(!readReleaseHistory(state).length&&Date.now()<deadline)await new Promise(ready=>setTimeout(ready,100));
        assert.equal(readReleaseHistory(state).at(-1)?.commit,next,'recorded after the predecessor released its marker');
      }
    }finally{clearTimeout(timer);if(child.exitCode===null)child.kill();await closed;}
  };
  await start(true);
  const path=join(state,'releases.json'),initial=readFileSync(path,'utf8');
  assert.equal(JSON.parse(initial).at(-1).commit,next);
  assert.equal(JSON.parse(initial).at(-1).version,'2.0.0');
  await start();
  assert.equal(readFileSync(path,'utf8'),initial);
});

test('a dashboard retries failed release history writes on the next poll',t=>{
  const {root,next,must,active}=releaseFixture(t);
  must('merge','--ff-only',next);
  mkdirSync(active);
  const notices:string[]=[];
  const prior=process.env.CRUCIBLE_DEFAULT_STATE;
  process.env.CRUCIBLE_DEFAULT_STATE=active;
  const rename=fs.renameSync;
  const blocked=t.mock.method(fs,'renameSync',(from:fs.PathLike,to:fs.PathLike)=>{
    if(String(from).startsWith(join(active,'releases'))&&String(from).endsWith('.tmp'))
      throw Object.assign(Error('fixture disk full'),{code:'ENOSPC'});
    rename(from,to);
  });
  syncBuiltinESMExports();
  try{
    assert.equal(recordStartedRelease(root,active,line=>notices.push(line)),false);
    assert.match(notices.join('\n'),/release history could not be recorded.*fixture disk full/);
    assert.deepEqual(readReleaseHistory(active),[]);
    blocked.mock.restore();
    syncBuiltinESMExports();
    assert.equal(recordStartedRelease(root,active,line=>notices.push(line)),true);
    assert.equal(readReleaseHistory(active).at(-1)?.commit,next);
    assert.equal(readReleaseHistory(active).at(-1)?.version,'2.0.0');
  }finally{
    blocked.mock.restore();
    syncBuiltinESMExports();
    if(prior===undefined)delete process.env.CRUCIBLE_DEFAULT_STATE;
    else process.env.CRUCIBLE_DEFAULT_STATE=prior;
  }
});

for(const entry of ['dashboard','activation'] as const)test(`${entry} release history records initialized schemas when database creation has only just started`,async t=>{
  const {root,active,next,options}=releaseFixture(t,(checkout,phase)=>{
    if(phase===(entry==='activation'?'next':'previous'))writeFileSync(join(checkout,'src','release-database-recording.ts'),
      `export {initializedReleaseDatabaseManifest} from ${JSON.stringify(new URL('src/release-database-recording.ts',sourceRoot).href)};`);
  });
  const reference=join(dirname(active),'initialized state');
  for(const state of [active,reference]){
    mkdirSync(join(state,'watcher'),{recursive:true});
    new DatabaseSync(join(state,'factory.sqlite')).close();
    using queue=new DatabaseSync(join(state,'watcher','queue.sqlite'));
    queue.exec('CREATE TABLE watch_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  }
  new FactoryStore(join(reference,'factory.sqlite')).close();
  new WatchQueue(reference).close();
  const paths=releaseDatabaseManifest([active]).map(({path})=>path);
  const schemas=releaseDatabaseManifest([reference]).map(({schema})=>schema);
  assert.notDeepEqual(releaseDatabaseManifest([active]).map(({schema})=>schema),schemas);
  const prior=process.env.CRUCIBLE_DEFAULT_STATE;
  process.env.CRUCIBLE_DEFAULT_STATE=active;
  try{
    if(entry==='activation'){
      const {activate}=await script();
      await activate(root,next,{...options,inspect:()=>[]});
    }else assert.equal(recordStartedRelease(root,active,()=>{}),true);
    assert.deepEqual(readReleaseHistory(active).at(-1)?.databases,paths.map((path,index)=>({path,schema:schemas[index]})));
  }finally{
    if(prior===undefined)delete process.env.CRUCIBLE_DEFAULT_STATE;
    else process.env.CRUCIBLE_DEFAULT_STATE=prior;
  }
});

test('release history records a complete queue when it could first appear during hashing',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-release-schema-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const reference=join(state,'reference');
  new WatchQueue(reference).close();
  const queue=join(state,'watcher','queue.sqlite');
  mkdirSync(dirname(queue),{recursive:true});
  const stat=fs.statSync;
  const scan=t.mock.method(fs,'statSync',(...args:Parameters<typeof stat>)=>{
    if(args[0]===queue&&!existsSync(queue)){
      using partial=new DatabaseSync(queue);
      partial.exec('CREATE TABLE watch_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    }
    return stat(...args);
  });
  syncBuiltinESMExports();
  try{
    const empty=join(state,'empty state');
    const manifest=initializedReleaseDatabaseManifest([state,empty]);
    assert.equal(manifest.length,1);
    const [recorded]=manifest;
    assert.equal(recorded?.schema,releaseDatabaseSchema(join(reference,'watcher','queue.sqlite')));
    assert.ok(!existsSync(join(state,'factory.sqlite')));
    assert.ok(!existsSync(empty));
  }finally{
    scan.mock.restore();
    syncBuiltinESMExports();
  }
});

test('activation inventory accepts a worker started for the state without an intake',async()=>{
  const {installationProcesses} = await script();
  const root = join(tmpdir(), 'fixture install'), state = join(tmpdir(), 'fixture state');
  const args = [state, '', restartAddress, restartNamespace, '--diagnostic-start'];
  const commandLine = ['node', join(root, workerFile), ...args].map(word => '"' + word + '"').join(' ');
  const [worker] = installationProcesses(root, [{pid: 42, created: '42', commandLine}], {defaultState: state, identity: () => '42'});
  assert.deepEqual(worker.workerArgs, args);
  assert.match(workerRestartCommand(root, worker), /--intake '<retained-intake>'/);
});

test('activation refusal names the owner-held goal and ticket and how to unblock activation',async t=>{
  const {activate}=await script();
  const {root,next,options,active}=releaseFixture(t);
  const ticket='https://github.com/acme/widgets/issues/13';
  const running=async()=>[{state:active,workflowId:'factory-intake-held',runId:'held',intake:'fixture-intake',
    blockedTickets:[{key:'export',url:ticket}]}];
  for (const force of [true,false]) {
    await assert.rejects(activate(root,next,{...options,running,force}),error=>error instanceof Error&&
      error.message.includes('factory-intake-held')&&error.message.includes(ticket)&&/answer or re-check/i.test(error.message)&&
      /finish or cancel/i.test(error.message));
  }
});

test('even force cannot activate an older worker protocol while a goal can replay on the shared queue',async t=>{
  const {activate}=await script();
  const {root,previous,next,options,active,must,calls}=releaseFixture(t,(directory,release)=>{
    mkdirSync(join(directory,'src'),{recursive:true});
    writeFileSync(join(directory,'src','store.ts'),
      `export const TEMPORAL_WORKER_PROTOCOL=${release==='previous'?102:101};\n`);
  });
  const running=async()=>[{state:active,workflowId:'factory-intake-running',runId:'running',workflowType:'goalWorkflow'}];
  await assert.rejects(activate(root,next,{...options,running,force:true}),/worker protocol 101.*running goals/i);
  assert.equal(must('rev-parse','HEAD'),previous);
  assert.ok(!calls.some(call=>call.startsWith('stop ')));
  await assert.rejects(activate(root,next,{...options,force:true}),/Close Orchestrator demo.*older worker protocol/);
  assert.equal(must('rev-parse','HEAD'),previous);
});

test('a listener with a relative dashboard entry blocks activation before any changes, even with force',async t=>{
  const {activate}=await script();
  const {root,previous,next,calls,options,must}=releaseFixture(t);
  const commandLine=`"${process.execPath}" src/dashboard.ts --port 8240`;
  await assert.rejects(activate(root,next,{...options,force:true,inspect:()=>[],
    dashboardListeners:()=>[{port:8240,pid:42,address:'127.0.0.1'}],
    listenerCommand:()=>commandLine,
  }),error=>error instanceof Error&&error.message.includes('8240')&&error.message.includes('PID 42')&&error.message.includes(commandLine));
  assert.equal(must('rev-parse','HEAD'),previous);
  assert.equal(existsSync(join(root,'.factory')),false);
  assert.deepEqual(calls,[]);
});

test('activation checks dashboard credentials before scratch, backups or process stops',async t=>{
  const {activate} = await script();
  const {root,previous,next,calls,options,must}=releaseFixture(t);
  await assert.rejects(activate(root,next,{...options,force:true,
    checkCredentials:()=>{throw Error('Dashboard permission check did not run');},
    beforeStop:async()=>{calls.push('backup');},
  }),/Dashboard permission check did not run/);
  assert.equal(must('rev-parse','HEAD'),previous);
  assert.equal(existsSync(join(root,'.factory')),false);
  assert.deepEqual(calls,[]);
});

test('activation retains its recovery files when the previous dashboard cannot restart',async t=>{
  const {activate} = await script();
  const {root,previous,next,options,must,processes}=releaseFixture(t);
  await assert.rejects(activate(root,next,{...options,inspect:()=>[processes[2]],
    smoke:()=>{throw Error('forced smoke failure');},
    dashboard:async()=>{throw Error('previous dashboard unavailable');},
  }),error=>{
    assert.ok(error instanceof Error);
    assert.equal(Reflect.get(error,'recoveryRequired'),true);
    assert.match(error.message,/previous dashboard.*unavailable/s);
    const scratch = readdirSync(join(root,'.factory')).find(name=>name.startsWith('activate-'));
    assert.ok(scratch && error.message.includes(join(root,'.factory',scratch)));
    return true;
  });
  assert.equal(must('rev-parse','HEAD'),previous);
});

for(const step of ['npm install','lockfile verification','npm run build','smoke test','dashboard']){
  test(`activation restores the previous release and working files after a ${step} failure`,async t=>{
    const {activate} = await script();
    const {root,previous,next,options,must,calls,processes}=releaseFixture(t);
    const fail = () => {throw Error('injected failure');};
    let workerRunning = true;
    const activateOptions = {...options,inspect:()=>processes.slice(1,3),
      print:(line:string)=>{
        options.print(line);
        if(!line.startsWith('Activation failed.'))return;
        assert.ok(workerRunning);
        assert.ok(readdirSync(join(root,'.factory')).some(name=>name.startsWith('activate-')&&name!=='activate.lock'));
      },
      stop:(process:{pid:number})=>{if(process.pid===21)workerRunning=false;return options.stop(process);},
      npm:(args:string[],cwd:string)=>{
        assert.equal(activationInProgress(root),true);
        options.npm(args,cwd);
        if(step==='lockfile verification'&&args[0]==='ci')writeFileSync(join(cwd,'package-lock.json'),'changed');
        if(step===(args[0]==='ci'?'npm install':'npm run build'))fail();
      },
      smoke:step==='smoke test'?fail:options.smoke,
      restartWorker:async({state,pid}:{state:string;pid:number})=>{
        assert.equal(pid,21);
        workerRunning=true;
        assert.equal(must('rev-parse','HEAD'),previous);
        assert.equal(activationInProgress(root),false);
        const installation=await lockInstallationStartup(root,false);
        assert.ok(installation,'a worker can enter the installation startup gate again');
        installation.close();
        mkdirSync(state,{recursive:true});
        const gate=await lockWorkerStartup(state,false);
        assert.ok(gate,'a worker can enter the state startup gate again');
        gate.close();
        calls.push('worker restored');
      },
      dashboard:async()=>{if(step==='dashboard'&&calls.filter(call=>call==='dashboard').length===0){
        calls.push('dashboard');fail();
      }return options.dashboard();},
    };
    await assert.rejects(activate(root,next,activateOptions),step==='lockfile verification'?
      /npm install failed.*lockfile changed/:new RegExp(step+' failed.*injected failure'));
    assert.equal(must('rev-parse','HEAD'),previous);
    assert.equal(must('status','--porcelain'),'');
    for(const directory of ['node_modules','dist'])assert.deepEqual(readdirSync(join(root,directory)),['previous']);
    assert.deepEqual(readdirSync(join(root,'.factory')),['worker-activation.sqlite']);
    assert.equal(activationInProgress(root),false);
    assert.ok(calls.includes('worker restored'),'the stopped worker can start on the restored release');
    assert.ok(calls.some(line=>line.startsWith('Activation failed.')));
    assert.ok(calls.includes('dashboard'),'the stopped dashboard is restarted with the restored version');
    assert.ok(workerRunning,'the stopped worker is restarted with the restored version');
  });
}

for(const predecessor of ['predecessor-a','predecessor-b'])for(const rollback of [false,true]){
  test(`${predecessor} keeps its activation marker during a worker startup attempt (${rollback?'rollback':'upgrade'})`,async t=>{
    const snapshot=predecessorRoot(predecessor),supervised=predecessor==='predecessor-b';
    const {root,previous,next,options,must,processes,calls}=releaseFixture(t,(root,phase)=>{
      if(phase==='previous'){
        // Share support modules. Git switches the activator and the worker startup modules under test.
        cpSync(new URL('src/',sourceRoot),join(root,'src'),{recursive:true,
          filter:path=>!samePath(path,fileURLToPath(new URL(currentStartupFile,sourceRoot)))});
        writeFlatNames(root,path=>'./'+path);
        copyReleaseFile(snapshot,root,activatorFile);
        if(supervised){
          copyReleaseFile(snapshot,root,startupFile);
          copyReleaseFile(snapshot,root,ownershipFile,ownershipFile+'.txt');
        }
      }else{
        if(supervised)rmSync(join(root,startupFile));
        for(const file of [activatorFile,currentStartupFile,ownershipFile])copyReleaseFile(sourceRoot,root,file);
      }
    });
    copyBuiltWindowsJob(root);
    const rootURL=pathToFileURL(root+'/'),startup=new URL(startupFile,rootURL).href;
    const currentStartup=new URL(currentStartupFile,rootURL).href;
    const stubs=new Map([
      ['@temporalio/client','export const Connection={lazy:()=>({ensureConnected:async()=>{},close:async()=>{}})};export const Client=class{};'],
      ['./worker-readiness.ts','export async function probeTemporalStartup(){};export async function waitForWorkerReady(){};'],
      ['../../deploy/temporal/compose-service.mjs',`export function localTemporalDeployment(){throw Error('Expected the captured Temporal address');}
        export function restartRetainedTemporalDeployment(){throw Error('Unexpected Temporal recovery');}`],
      ['../../src/agents/chat.ts',`export function assertRunnerNativeEnvironment(){}; export function inspectFactoryTerminal(){throw Error('Worker did not claim');}
        export function runnerNativeEnvironmentError(){throw Error('Unexpected native launch environment mismatch');}
        export async function launchFactoryProcess(...args){globalThis[Symbol.for('predecessor activation launch')](...args);return 'fixture';}`],
    ]);
    const launchEnvironment=new URL('src/platform/native-launch-environment.ts',rootURL).href;
    // Predecessor B imports a helper that a later release folded into nativeLaunchIdentity.
    stubs.set('../../src/native-launch-environment.ts',`import {nativeLaunchIdentity} from ${JSON.stringify(launchEnvironment)};
      export const nativeLaunchFingerprint=environment=>nativeLaunchIdentity(environment).nativeEnvironment;`);
    const hooks=registerHooks({resolve(specifier,context,nextResolve){
      const parent=context.parentURL;
      if(parent===startup||parent===currentStartup){
        const stub=stubs.get(specifier.endsWith('/chat.ts')?'../../src/agents/chat.ts':specifier);
        if(stub)return nextResolve('data:text/javascript,'+encodeURIComponent(stub),context);
        if(parent===startup&&specifier==='./worker-queue.mjs')
          return nextResolve(new URL('src/runtime/worker-queue.ts',rootURL).href,context);
        // The ownership module uses the URL's .ts suffix to locate the installation root.
        if(parent===currentStartup&&specifier==='../worker-ownership.ts')
          return nextResolve(new URL(ownershipFile+'?installed.ts',rootURL).href,context);
      }
      if(parent?.startsWith(rootURL.href)&&!specifier.startsWith('.')&&!URL.canParse(specifier))
        return nextResolve(specifier,{...context,parentURL:import.meta.url});
      return nextResolve(specifier,context);
    }});
    const worker=processes[1]!,state=worker.state,address='127.0.0.1:7311',namespace='predecessor-fixture';
    const workerArgs=[state,'',address,namespace];
    const environment={...process.env,LOCALAPPDATA:root,HERDR_TEMPORAL_ADDRESS:address,HERDR_TEMPORAL_NAMESPACE:namespace};
    mkdirSync(state);
    const store=new FactoryStore(join(state,'factory.sqlite'));
    const launches:string[]=[],dashboards:string[]=[];
    let release:(()=>void)|undefined;
    const globals=globalThis as Record<symbol,unknown>,launchKey=Symbol.for('predecessor activation launch');
    globals[launchKey]=(directory:string,entry:string,args:string[],...rest:NodeJS.ProcessEnv[])=>{
      // The predecessor still passes an unused foreground argument before the environment.
      const env=rest.at(-1)!;
      assert.equal(activationInProgress(root),false);
      assert.equal(directory,state);
      const head=must('rev-parse','HEAD');
      assert.ok(samePath(entry,join(root,head===next?workerFile:legacyWorkerFile)));
      assert.deepEqual(args,workerArgs);
      assert.equal(env.HERDR_TEMPORAL_ADDRESS,address);
      assert.equal(env.HERDR_TEMPORAL_NAMESPACE,namespace);
      release=store.claimRunner({address,namespace,taskQueue:factoryTaskQueue(canonicalPath(store.filename)),identity:'fixture'},
        canonicalPath(root),{state});
      launches.push(head);
    };
    try {
      const {activate}=await import(new URL(activatorFile,rootURL).href);
      const start=async()=>{
        const {ensureTemporalWorker}=await import(currentStartup);
        return ensureTemporalWorker(store,state,'',{environment});
      };
      const activation=activate(root,next,{...options,inspect:()=>[{...worker,args:workerArgs},processes[2]],
        npm:(args:string[],cwd:string)=>{options.npm(args,cwd);if(args[0]==='run')copyBuiltWindowsJob(root);},
        dashboard:async()=>{
          const head=must('rev-parse','HEAD');
          if(head===next){
            assert.equal(existsSync(join(root,startupFile)),false);
            assert.equal(activationInProgress(root),true);
            await assert.rejects(start,/Factory activation is in progress/);
            assert.equal(activationInProgress(root),true,'the attempted startup leaves the marker in place');
            dashboards.push(head);
            if(rollback)throw Error('forced dashboard failure');
          }else{
            assert.equal(head,previous);
            assert.equal(activationInProgress(root),!supervised);
            if(supervised){
              assert.deepEqual(launches,[previous],'B restores the worker before restarting the dashboard');
              assert.ok(readFileSync(join(root,startupFile)).equals(readFileSync(new URL(startupFile,snapshot))));
            }else{
              const gate=await lockInstallationStartup(root,false);
              gate?.close();
              assert.equal(activationInProgress(root),true,'A keeps its directory marker during rollback');
            }
            dashboards.push(head);
          }
          return options.dashboard();
        },
      });
      if(rollback)await assert.rejects(activation,/forced dashboard failure.*previous release was preserved/);
      else {
        await activation;
        assert.deepEqual(launches,[]);
        // The new release starts the worker once the marker is gone.
        assert.equal((await start()).address,address);
      }
      assert.deepEqual(dashboards,rollback?[next,previous]:[next]);
      assert.deepEqual(launches,rollback?(supervised?[previous]:[]):[next]);
      assert.equal(must('rev-parse','HEAD'),rollback?previous:next);
      for(const directory of ['node_modules','dist'])
        assert.deepEqual(readdirSync(join(root,directory)),[rollback?'previous':'new',
          ...(directory==='dist'&&process.platform==='win32'?['src']:[])]);
      assert.deepEqual(calls.filter(call=>call.startsWith('stop ')),['stop 21','stop 22']);
      assert.equal(existsSync(join(root,'.factory','activate.lock')),false);
      const gate=await lockInstallationStartup(root,false);
      assert.ok(gate,'the worker startup gate is available after activation');
      gate.close();
    }finally{
      release?.();
      store.close();
      delete globals[launchKey];
      hooks.deregister();
    }
  });
}

// Freeze the activator and its loaded launcher from the private 1.2.1 (8ed9d722) and 1.3.0 (edd16d45) sources.
// `latest` is the newest published release (test/fixtures/predecessor-latest/TAG, scripts/refresh-predecessor.mjs).
for (const version of ['1.2.1','1.3.0','latest','1.4.0']) {
  const windowsRelease=version==='1.2.1'||version==='1.3.0';
  test(`activator ${version} verifies the new listening dashboard when its native helper is unavailable`,
    {skip:windowsRelease&&windowsOnly(`${version} shipped for Windows only, so no Linux installation can update from it`)},async t=>{
    const snapshot=version==='1.4.0'?sourceRoot:predecessorRoot('predecessor-'+version);
    // Activators since 1.4.0 (this tree and the newest release) keep the replacement dashboard instead of rolling back.
    const current=version==='1.4.0'||version==='latest';
    const dashboardLaunch='src/dashboard-launch.ts';
    const {root,previous,next,options,must,calls,active}=releaseFixture(t,(directory,phase)=>{
      if (phase==='previous') {
        cpSync(new URL('src/',sourceRoot),join(directory,'src'),{recursive:true});
        cpSync(new URL('tools/dashboard/',sourceRoot),join(directory,'tools','dashboard'),{recursive:true});
        if (version!=='1.4.0') writeFlatNames(directory,path=>'./'+path);
        copyReleaseFile(snapshot,directory,activatorFile);
        copyReleaseFile(snapshot,directory,dashboardLaunch,version==='1.4.0'?dashboardLaunch:dashboardLaunch+'.txt');
        mkdirSync(join(directory,'experiments','temporal'),{recursive:true});
        writeFileSync(join(directory,legacyWorkerFile),"import '../../src/temporal/run-worker.mjs';\n");
        // The 1.2.1 and 1.3.0 activators imported the same historical worker helper.
        if (version==='1.2.1'||version==='1.3.0') copyReleaseFile(predecessorRoot('predecessor-1.2.1'),directory,
          'src/activation-worker.ts','src/activation-worker.ts.txt');
      } else {
        copyReleaseFile(sourceRoot,directory,dashboardLaunch);
        rmSync(join(directory,'experiments'),{recursive:true});
      }
    });
    const local=join(dirname(root),'appdata'),entry=join(root,'src','dashboard.ts');
    if(process.platform==='win32')assert.throws(()=>windowsJobExecutable(root),/missing.*npm run build/i);
    mkdirSync(local);
    mkdirSync(active);
    new FactoryStore(join(active,'factory.sqlite')).close();
    const dependencies=fileURLToPath(new URL('node_modules/',sourceRoot));
    rmSync(join(root,'node_modules','previous'));
    rmdirSync(join(root,'node_modules'));
    symlinkSync(dependencies,join(root,'node_modules'),'junction');

    const env={LOCALAPPDATA:local,CRUCIBLE_CONFIG:join(local,'config.json'),CRUCIBLE_DEFAULT_STATE:active,
      CRUCIBLE_DASHBOARD_STATE:active,CRUCIBLE_DASHBOARD_PORT:'',HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1',
      HERDR_TEMPORAL_UI:'http://127.0.0.1:1',HC_TERMINAL_ID:''};
    const original=new Map(Object.keys(env).map(key=>[key,process.env[key]]));
    Object.assign(process.env,env);
    const credentials=dashboardCredentials(active,local);
    const launched:{child:ChildProcess;closed:Promise<unknown[]>;instance?:string}[]=[];
    const start=spawn;
    let failStart=false;
    const capture=t.mock.method(childProcess,'spawn',(command:string,args:string[],options:SpawnOptions)=>{
      if (command!==process.execPath||!args.includes(entry)) return start(command,args,options);
      const instance=args.includes('--launch-id')?args[args.indexOf('--launch-id')+1]:undefined;
      // Exercise rollback when the first replacement exits before it can bind.
      const child=start(command,args,failStart?{...options,env:{...process.env,HERDR_TEMPORAL_UI:'invalid'}}:options);
      failStart=false;
      launched.push({child,instance,closed:once(child,'close')});
      return child;
    });
    syncBuiltinESMExports();
    try {
      const {activate}=await import(pathToFileURL(join(root,activatorFile)).href);
      const old=spawn(process.execPath,['--no-warnings',entry,'--state',active,'--port','0'],
        {cwd:root,windowsHide:true,stdio:['ignore','pipe','inherit']});
      const port=await dashboardFixturePort(old);
      assert.notEqual(port,8240);
      process.env.CRUCIBLE_DASHBOARD_PORT=String(port); // Also constrain the old activator's rollback start.
      const serving=async(launch:(typeof launched)[number]|null|undefined=launched.at(-1))=>{
        const record=readDashboardRecord(credentials);
        assert.ok(record,readFileSync(join(active,'dashboard','dashboard.log'),'utf8'));
        assert.equal(record.port,port);
        if(launch)assert.equal(record.pid,launch.child.pid);
        assert.equal(record.processIdentity,processIdentity(record.pid));
        assert.ok(samePath(record.root,root));
        if(launch?.instance)assert.equal(record.instance,launch.instance);
        const response=await fetch(`http://127.0.0.1:${port}/api/health`,{signal:AbortSignal.timeout(5000)});
        assert.ok(response.ok);
        const health=await response.json() as {state:string;pid:number;identity:string;instance:string};
        assert.ok(samePath(health.state,active));
        assert.equal(health.pid,record.pid);
        assert.equal(health.identity,record.identity);
        assert.equal(health.instance,record.instance);
        return record;
      };
      let dashboard=await serving();
      const run=()=>activate(root,next,{
        git:options.git,defaultState:active,dashboardPort:port,running:options.running,print:options.print,
        inspect:()=>[{kind:'dashboard',state:active,pid:dashboard.pid,identity:dashboard.processIdentity}],
        stop:({pid,identity}:{pid:number;identity:string})=>stopOwnedProcess(pid,identity),
        npm:(args:string[],cwd:string)=>{
          if(args[0]==='ci')symlinkSync(dependencies,join(cwd,'node_modules'),'junction');
          else {
            mkdirSync(join(root,'dist'));
            writeFileSync(join(root,'dist','new'),'built');
          }
        },
        smoke:options.smoke,
      });
      if(!current){
        failStart=true;
        await assert.rejects(run(),/dashboard failed.*could not verify ownership of its listener.*previous release was preserved/s);
        assert.equal(must('rev-parse','HEAD'),previous);
        assert.deepEqual(readdirSync(join(root,'dist')),['previous']);
        const restored=await serving();
        assert.notEqual(restored.instance,dashboard.instance);
        dashboard=restored;
      }

      try {await run();}
      catch(error) {
        const log=readFileSync(join(active,'dashboard','dashboard.log'),'utf8');
        t.diagnostic(log.split('\n').filter(line=>/"event":"(?:start|record-error)"/.test(line)).join('\n'));
        throw error;
      }
      assert.equal(must('rev-parse','HEAD'),next);
      assert.deepEqual(readdirSync(join(root,'dist')),['new']);
      const replacement=current?await serving(null):await serving();
      assert.notEqual(replacement.instance,dashboard.instance);
      // Only this tree's activator prints the owner origin; published activators print their own historical URL.
      if(current)assert.ok(calls.includes(`Dashboard ${ownerOrigin(active,port)}/`),'the update prints the owner origin, not 127.0.0.1');
    } finally {
      capture.mock.restore();
      syncBuiltinESMExports();
      // The current activator launches the replacement from a child, beyond this test's spawn mock.
      const record=readDashboardRecord(credentials);
      if(current && record && samePath(record.root,root) && record.state && samePath(record.state,active) &&
          !launched.some(({child})=>child.pid===record.pid) && processIdentity(record.pid)===record.processIdentity)
        stopOwnedProcess(record.pid,record.processIdentity);
      for (const [name,value] of original) {
        if(value===undefined)delete process.env[name];
        else process.env[name]=value;
      }
      for (const {child} of launched) {
        if(child.exitCode===null&&child.signalCode===null){child.ref();child.kill();}
      }
      await Promise.all(launched.map(({closed})=>closed));
    }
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

test('a deliberate activation stop must be recorded before signalling a main-era worker',async t=>{
  const {root,next,options,active,processes,calls}=releaseFixture(t);
  mkdirSync(active);
  new FactoryStore(join(active,'factory.sqlite')).close();
  mkdirSync(join(active,'worker.log'));
  const {activate}=await script();
  await assert.rejects(activate(root,next,{...options,inspect:()=>[processes[0]]}),/record.*worker stop/i);
  assert.ok(!calls.includes('stop 20'));
});

function mockProcessInventory(t: TestContext, reply: (command: string, timeout?: number) => {
  status: number | null; stdout: string; error?: NodeJS.ErrnoException;
}) {
  const run = childProcess.spawnSync;
  const query = t.mock.method(childProcess, 'spawnSync', (file: string, args: string[], options: SpawnSyncOptionsWithStringEncoding) => {
    const command = args?.at(-1);
    if (command?.includes('Get-CimInstance Win32_Process')) return reply(command, options.timeout);
    return run(file, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { query.mock.restore(); syncBuiltinESMExports(); });
}

const inventoryTimeout = () => ({status: null, stdout: 'partial JSON',
  error: Object.assign(Error('PowerShell query exceeded its deadline'), {code: 'ETIMEDOUT'})});

test('Windows process inventory retries a slow query with a larger bound', powershellInventory, t => {
  const row = {pid: 42, created: '123', commandLine: 'node dashboard.js'};
  const calls: {command: string; timeout?: number}[] = [];
  mockProcessInventory(t, (command, timeout) => {
    calls.push({command, timeout});
    return calls.length === 1 ? inventoryTimeout() : result(JSON.stringify(row));
  });
  assert.deepEqual(inspectWindowsProcesses(row.pid), [row]);
  assert.deepEqual(calls.map(call => call.timeout), [45_000, 45_000]);
  assert.equal(calls[0]!.command, calls[1]!.command);
  assert.match(calls[0]!.command, /-Filter 'ProcessId = 42'/);
});

test('Windows installation inventory queries Node while checkout inventory includes other executables', powershellInventory, t => {
  const commands: string[] = [];
  mockProcessInventory(t, command => { commands.push(command); return result(); });
  assert.deepEqual(inspectWindowsProcesses(), []);
  assert.deepEqual(inspectWindowsProcesses(undefined, true), []);
  assert.match(commands[0]!, /Get-CimInstance Win32_Process -Filter "Name = 'node\.exe'"/);
  assert.match(commands[0]!, /-Property ProcessId,CreationDate,CommandLine\b/);
  assert.doesNotMatch(commands[1]!, /-Filter.*Name/);
  assert.match(commands[1]!, /-Property ProcessId,CreationDate,CommandLine,ExecutablePath\b/);
});

test('Windows process inventory reports a query access failure without retrying', powershellInventory, t => {
  let attempts = 0;
  mockProcessInventory(t, () => { attempts++; return {status: 1, stdout: ''}; });
  assert.throws(() => inspectWindowsProcesses(), /Verify access before changing the checkout/);
  assert.equal(attempts, 1);
});

test('activation reports a repeated inventory timeout with a dashboard listener and refuses to change the checkout', powershellInventory, async t => {
  const {activate, inspectInstallation} = await script();
  const {root, previous, next, options, active, must, calls} = releaseFixture(t);
  let attempts = 0;
  mockProcessInventory(t, () => { attempts++; return inventoryTimeout(); });

  await assert.rejects(activate(root, next, {...options, force: true, inspect: () => inspectInstallation(root, active),
    dashboardListeners: () => [{port: 8240, pid: 42, address: '127.0.0.1'}],
  }), /Dashboard port 8240 is held by PID 42.*timed out after 45 s on both attempts/);
  assert.equal(attempts, 2);
  assert.equal(must('rev-parse', 'HEAD'), previous);
  assert.equal(existsSync(join(root, '.factory')), false);
  assert.deepEqual(calls, []);
});

test('the real process inventory finds this install\'s running dashboard by its verified identity',async t=>{
  const {inspectInstallation} = await script();
  const root = mkdtempSync(join(tmpdir(),'hf-activate-inventory-')),state = join(root,'state');
  mkdirSync(join(root,'src'));mkdirSync(state);
  writeFileSync(join(root,'src','dashboard.ts'),'setInterval(()=>{},1000);');
  const child = spawn(process.execPath,['--no-warnings',join(root,'src','dashboard.ts'),'--state',state],{windowsHide:true,stdio:'ignore'});
  const closed = once(child, 'close');
  t.after(async()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();await closed;rmSync(root,{recursive:true,force:true,maxRetries:5});});
  await new Promise(resolve=>child.once('spawn',resolve));
  const found = inspectInstallation(root,join(root,'default-state'),child.pid);
  assert.deepEqual(found,[{kind:'dashboard',state,pid:child.pid,identity:processIdentity(child.pid!)}],
    'without a verified identity activation would stop nothing and could not swap node_modules');
});

test('checkout inventory captures a process whose only checkout reference is its working directory', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-checkout-process-'));
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {cwd: root, windowsHide: true, stdio: 'ignore'});
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    rmSync(root, {recursive: true, force: true});
  });
  await once(child, 'spawn');
  const found = inspectProcesses(child.pid, true);
  assert.ok(found[0]?.cwd && samePath(found[0].cwd, root));
  assert.ok(found[0]?.executable && samePath(found[0].executable, process.execPath));
  assert.deepEqual(checkoutProcesses(root, found).users.map(row => row.pid), [child.pid]);
});

test('activation reports its outcome before discarding the rollback files', async t => {
  const {activate} = await script();
  const {root, next, options} = releaseFixture(t);
  const factory = join(root, '.factory');
  let reported = false;
  await activate(root, next, {...options, inspect: () => [], print: (line: string) => {
    if (!line.startsWith('Activated ')) return;
    const scratch = readdirSync(factory).find(name => name.startsWith('activate-'));
    assert.ok(scratch && existsSync(join(factory, scratch, 'node_modules', 'previous')));
    reported = true;
  }});
  assert.ok(reported);
  assert.deepEqual(readdirSync(factory), ['worker-activation.sqlite']);
});

for (const failBuild of [false, true]) {
  test(`activation reports a failed worker restart and retains recovery files ${failBuild ? 'after rollback' : 'after the build'}`, async t => {
    const {activate} = await script();
    const {root, previous, next, options, processes, must, calls} = releaseFixture(t);
    const worker = {...processes[1]!, workerArgs: [processes[1]!.state, 'fixture-intake']};
    const factory = join(root, '.factory');
    await assert.rejects(activate(root, next, {...options, inspect: () => [worker],
      npm: (args: string[], cwd: string) => {
        options.npm(args, cwd);
        if (failBuild && args[0] === 'run') throw Error('forced build failure');
      },
      restartWorker: async () => { throw Error('original project was released'); },
    }), (error: Error) => {
      assert.match(error.message, /could not restart.*original project was released/s);
      assert.ok(error.message.includes(`run --intake 'fixture-intake' --state '${worker.state}'`));
      assert.ok(error.message.includes(failBuild ? 'previous release was preserved' :
        `Crucible 2.0.0 (commit ${next.slice(0, 7)}, activated `));
      const scratch = readdirSync(factory).find(name => name.startsWith('activate-'));
      assert.ok(scratch && error.message.includes(join(factory, scratch)));
      assert.ok(existsSync(join(factory, scratch, failBuild ? 'node_modules.failed' : 'node_modules')));
      return true;
    });
    assert.equal(must('rev-parse', 'HEAD'), failBuild ? previous : next);
    assert.ok(!calls.some(line => line.startsWith('Activated ')));
    assert.ok(!existsSync(join(factory, 'activate.lock')));
  });
}

test('update stages the actual previous release and restores its legacy worker after failure and success', async t => {
  const source = fileURLToPath(sourceRoot);
  const scratch = mkdtempSync(join(tmpdir(), 'hf-activation-legacy-'));
  const root = join(scratch, 'install'), state = join(scratch, 'state'), workerState = join(scratch, 'remote-worker-state');
  const endpoint = 'remote.invalid:7233', namespace = 'fixture';
  const env = {...process.env, LOCALAPPDATA: scratch, CRUCIBLE_INSTALL_PREFIX: join(scratch, 'bin'),
    HERDR_TEMPORAL_ADDRESS: endpoint, HERDR_TEMPORAL_NAMESPACE: namespace, HERDR_FACTORY_DASHBOARD: 'off',
    npm_config_cache: join(scratch, 'npm-cache'), CRUCIBLE_STATE: '', HERDR_FACTORY_STATE: '',
    CRUCIBLE_DEFAULT_STATE: state, CRUCIBLE_INSTALL_STATE: state, CRUCIBLE_CONFIG: join(scratch, 'config.json')};
  const cleanup: Promise<unknown>[] = [];
  let child: ChildProcess | undefined;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.all(cleanup);
    rmSync(scratch, {recursive: true, force: true, maxRetries: 5});
  });
  const git = (cwd: string, ...args: string[]) => {
    const command = spawnSync('git', args, {cwd, env, windowsHide: true, encoding: 'utf8'});
    assert.equal(command.status, 0, command.stderr);
    return command.stdout.trim();
  };
  mkdirSync(root);
  git(root, 'init', '-b', 'main');
  writeFileSync(join(root, '.gitignore'), 'src/\nnode_modules\ndist/\n.factory/\n');
  const {scripts: {prepare}} = JSON.parse(readFileSync(new URL('package.json', sourceRoot), 'utf8'));
  const commit = (version: string) => {
    const manifest = {name: 'crucible', type: 'module', version, scripts: {prepare}};
    writeFileSync(join(root, 'package.json'), JSON.stringify(manifest) + '\n');
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify({name: manifest.name, version, lockfileVersion: 3}) + '\n');
    git(root, 'add', '.');
    git(root, '-c', 'user.name=Activation Fixture', '-c', 'user.email=activation@example.invalid', 'commit', '-m', version);
    return git(root, 'rev-parse', 'HEAD');
  };
  copyReleaseFile(predecessorRoot('predecessor-a'), root, activatorFile);
  const base = commit('1.0.0');
  git(root, 'switch', '-c', 'next');
  for (const file of [activatorFile, 'scripts/prepare.mjs', 'scripts/install-environment.mjs'])
    copyReleaseFile(sourceRoot, root, file);
  const target = commit('2.0.0');
  git(root, 'switch', 'main');
  linkFlatSource(root);
  symlinkSync(join(source, 'node_modules'), join(root, 'node_modules'), 'junction');
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'dist', 'previous'), 'old build');
  mkdirSync(state); mkdirSync(workerState);
  new FactoryStore(join(state, 'factory.sqlite')).close();
  const database = join(workerState, 'factory.sqlite');
  new FactoryStore(database).close();

  const owners = () => {
    const store = new FactoryStore(database, {readOnly: true});
    try { return store.runnerIsAlive() ? store.runnerOwner() : undefined; } finally { store.close(); }
  };
  const workerEntry = join(root, 'experiments', 'temporal', 'run-worker.mjs');
  const workerArgs = [workerState, 'fixture-intake'];
  const startWorker = async () => {
    assert.equal(owners(), undefined);
    const fake = `import {FactoryStore} from ${JSON.stringify(pathToFileURL(join(source, 'src', 'store.ts')).href)};
      const store = new FactoryStore(${JSON.stringify(database)});
      store.claimRunner(${JSON.stringify({address: endpoint, namespace, taskQueue: 'fixture', identity: 'fixture'})}, ${JSON.stringify(root)});
      console.log('ready'); setInterval(() => {}, 1_000);`;
    const launched = spawn(process.execPath, ['--input-type=module', '-e', fake], {env, cwd: scratch, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']});
    child = launched;
    const closed = once(launched, 'close'); cleanup.push(closed);
    await Promise.race([once(launched.stdout!, 'data'), closed.then(() => assert.fail('Fake worker exited before claiming ownership'))]);
    assert.equal(owners()?.pid, launched.pid);
  };
  await startWorker();
  const legacy = await import(pathToFileURL(join(root, 'scripts', 'activate.mjs')).href);
  const lines: string[] = [], restartedAt: string[] = [];
  let releaseToStage = base, failBuild = true, stagedInstalls = 0;
  const fakes: Partial<InstallerSystem> = {
    env, print: line => lines.push(line), linked: () => ({valid: false}),
    checkUpgradeDashboard: async () => {},
    processes: () => {
      const owner = owners();
      return owner ? [{pid: owner.pid, created: owner.identity, commandLine: [process.execPath, workerEntry, ...workerArgs]
        .map(word => `"${word}"`).join(' ')}] : [];
    },
    restartWorker: async (install, process) => {
      assert.equal(install, root);
      assert.deepEqual(process.workerArgs, workerArgs);
      await startWorker();
      restartedAt.push(git(root, 'rev-parse', 'HEAD'));
    },
    run: (command, args, cwd) => {
      if (command === 'git') {
        if (args[0] === 'fetch') return {ok: true, text: ''};
        if (args[0] === 'ls-remote') return {ok: true, text: releaseToStage+'\t'+args.at(-2)};
        if (args.includes('FETCH_HEAD^{commit}')) return {ok: true, text: releaseToStage};
        if (args[0] === 'show' && args[1]?.endsWith(':scripts/install-environment.mjs')) return {ok: true, text: "platform !== 'linux'"};
        return {ok: true, text: git(cwd!, ...args)};
      }
      assert.equal(command, 'npm');
      if (args[0] === 'ci') {
        stagedInstalls++;
        assert.equal(owners(), undefined, 'the legacy activator stops the worker before staging');
        const directory = join(workerState,'backups');
        const backups = readdirSync(directory).filter(name => /^factory-before-.*\.sqlite$/.test(name));
        assert.equal(backups.length, 1, 'only this attempt has a backup when the old activator runs');
        assert.equal(readFileSync(join(directory, backups[0]!), 'utf8').slice(0, 15), 'SQLite format 3');
        assert.deepEqual(readdirSync(cwd!).filter(name => name !== '.npmrc').sort(), ['package-lock.json', 'package.json']);
        for (const file of ['package.json', 'package-lock.json']) {
          const staged = readFileSync(join(cwd!, file), 'utf8').trim().replaceAll('\r\n', '\n');
          assert.ok(staged === git(root, 'show', `${releaseToStage}:${file}`).replaceAll('\r\n', '\n'), `staged release ${file}`);
        }
        const npm = process.env.npm_execpath ?? bundledNpmCli();
        const lifecycle = spawnSync(process.execPath, [npm, 'run', 'prepare', '--if-present'], {cwd, env, encoding: 'utf8', windowsHide: true});
        assert.equal(lifecycle.status, 0, lifecycle.stdout + lifecycle.stderr);
        mkdirSync(join(cwd!, 'node_modules'));
      } else {
        assert.deepEqual(args, ['run', 'build']);
        if (failBuild) throw Error('forced build failure');
        mkdirSync(join(root, 'dist'));
        writeFileSync(join(root, 'dist', 'current'), 'new build');
      }
      return {ok: true, text: ''};
    },
  };
  const system = createInstallerSystem(fakes, async () => ({
    runningGoals: async () => [],
    activate: (cwd, release, options) => {
      assert.equal(lines.filter(line => /failed build will leave.*worker stopped/i.test(line) &&
        line.includes(`run --intake 'fixture-intake' --state '${workerState}'`)).length, stagedInstalls + 1,
      'before starting the old activator');
      return legacy.activate(cwd, release, {...options, dashboardListeners: () => [],
        running: async () => [], smoke: () => assert.ok(existsSync(join(root, 'dist', 'current'))),
        dashboard: async () => 'http://fixture.invalid/'});
    },
  }));
  const run = () => installer(['update', releaseToStage===base?'v1.0.0':'v2.0.0', '--install', root, '--state', state],
    {...fakes, activate: system.activate, active: system.active, knownStates: system.knownStates});
  for (const release of [base, target]) {
    releaseToStage = release;
    assert.equal(await run(), 1, lines.join('\n'));
    assert.match(lines.at(-1)!, /forced build failure.*previous release was preserved/s);
    assert.equal(git(root, 'rev-parse', 'HEAD'), base);
    assert.equal(readFileSync(join(root, 'dist', 'previous'), 'utf8'), 'old build');
    assert.equal(owners()?.pid, child?.pid);
    assert.deepEqual(readdirSync(join(workerState,'backups')).filter(name => name.startsWith('factory-before-')), [],
      'rollback removes the backup and leaves no SQLite sidecars');
  }
  failBuild = false;
  assert.equal(await run(), 0, lines.join('\n'));
  assert.equal(git(root, 'rev-parse', 'HEAD'), target);
  assert.equal(owners()?.pid, child?.pid);
  assert.deepEqual(restartedAt, [base, base, target]);
});

test('the activation command runs from the installation checkout and names this system\'s checkout when it does not',()=>{
  const entry=fileURLToPath(new URL(activatorFile,sourceRoot));
  const elsewhere=spawnSync(process.execPath,[entry,'main'],{cwd:tmpdir(),encoding:'utf8',windowsHide:true});
  assert.equal(elsewhere.status,1);
  assert.equal(elsewhere.stderr.trim(),linux?'Run activation from the installation checkout.':
    'Run activation from the Windows installation checkout.');
  const usage=spawnSync(process.execPath,[entry],{cwd:fileURLToPath(sourceRoot),encoding:'utf8',windowsHide:true});
  assert.match(usage.stderr,/^Usage: npm run activate/);
});

test('activation installs and builds with the npm of this Node, and a failed build returns to the previous release',async t=>{
  const {activate}=await script();
  // Real git, npm and renames: only the running processes, the smoke test and the dashboard are stand-ins.
  const f=releaseFixture(t);
  const release=(version:string,failBuild:boolean)=>{
    f.must('switch','next');
    mkdirSync(join(f.root,'dependency'),{recursive:true});
    writeFileSync(join(f.root,'dependency','package.json'),'{"name":"dependency","version":"1.0.0"}');
    writeFileSync(join(f.root,'build.mjs'),(failBuild?"throw Error('forced build failure');\n":'')+
      "import {mkdirSync,writeFileSync} from 'node:fs';\nmkdirSync('dist');writeFileSync('dist/release','"+version+"');\n");
    const dependencies={dependency:'file:dependency'};
    writeFileSync(join(f.root,'package.json'),JSON.stringify({name:'fixture',version,scripts:{build:'node build.mjs'},dependencies}));
    writeFileSync(join(f.root,'package-lock.json'),JSON.stringify({name:'fixture',version,lockfileVersion:3,requires:true,
      packages:{'':{name:'fixture',version,dependencies},dependency:{version:'1.0.0'},
        'node_modules/dependency':{resolved:'dependency',link:true}}},null,2)+'\n');
    f.must('add','.');
    f.must('-c','user.name=Activation Fixture','-c','user.email=activation@example.invalid','commit','-m',version);
    const commit=f.must('rev-parse','HEAD');
    f.must('switch','main');
    return commit;
  };
  const good=release('2.0.0',false),bad=release('3.0.0',true);
  const npmScript=process.env.npm_execpath;
  delete process.env.npm_execpath;
  t.after(()=>{if(npmScript!==undefined)process.env.npm_execpath=npmScript;});
  const {npm:_,smoke:__,...options}=f.options;
  const run=(target:string)=>activate(f.root,target,{...options,inspect:()=>[],
    smoke:()=>assert.ok(existsSync(join(f.root,'dist','release')))});
  // npm links the dependency; on Windows the junction still names the staging folder it was made in.
  const installed=()=>assert.ok(lstatSync(join(f.root,'node_modules','dependency')).isSymbolicLink());
  await run(good);
  assert.equal(f.must('rev-parse','HEAD'),good);
  installed();
  await assert.rejects(run(bad),/npm run build failed.*previous release was preserved/s);
  assert.equal(f.must('rev-parse','HEAD'),good);
  assert.equal(readFileSync(join(f.root,'dist','release'),'utf8'),'2.0.0');
  installed();
});

test('activation refuses to replace node_modules while another process still uses it',
  {skip:process.platform==='win32'&&'Windows refuses the rename itself while a process uses the folder'},async t=>{
  const {activate}=await script();
  const {root,previous,next,options,must}=releaseFixture(t);
  const holder=spawn(process.execPath,['-e','console.log("held");setInterval(()=>{},1000)'],
    {cwd:join(root,'node_modules'),stdio:['ignore','pipe','inherit']});
  const closed=once(holder,'close');
  t.after(async()=>{holder.kill();await closed;});
  await once(holder.stdout!,'data');
  await assert.rejects(activate(root,next,{...options,inspect:()=>[]}),
    new RegExp(`npm install failed\\. PID ${holder.pid} still uses .*node_modules.*previous release was preserved`,'s'));
  assert.equal(must('rev-parse','HEAD'),previous);
  assert.equal(readFileSync(join(root,'node_modules','previous'),'utf8'),'working');
  holder.kill();
  await closed;
  await activate(root,next,{...options,inspect:()=>[]});
  assert.equal(must('rev-parse','HEAD'),next);
});

test('the printed restart command keeps spaces, quotes and dollar signs for the shell the owner uses',()=>{
  const state="/srv/o'brien/My $HOME \"state\" `x`";
  const command=workerRestartCommand('/opt/the factory',{kind:'worker',state,pid:1,identity:'1',workerArgs:[state,'an intake']});
  if(process.platform==='win32'){
    const doubled=state.replaceAll("'","''");
    assert.ok(command.endsWith(`run --intake 'an intake' --state '${doubled}'`),command);
    return;
  }
  const shell=spawnSync('sh',['-c',command.replace(/^node /,"printf '%s\\n' ")],{encoding:'utf8'});
  assert.equal(shell.status,0,shell.stderr);
  assert.deepEqual(shell.stdout.split('\n').slice(0,-1),
    [join('/opt/the factory','src','cli.ts'),'run','--intake','an intake','--state',state]);
});

test('printed commands stay double-quoted unless a POSIX shell would expand the value',()=>{
  for(const platform of ['win32','linux'] as const)
    assert.equal(quotedArgument('/a b/c',platform),'"/a b/c"');
  assert.equal(quotedArgument('C:\\a $b\\c','win32'),'"C:\\a $b\\c"');
  assert.equal(quotedArgument("/a $b/o'c",'linux'),"'/a $b/o'\\''c'");
  const state='/tmp/$HOME';
  assert.equal(workerStartCommand(state,'x'),`crucible run --intake x --state ${quotedArgument(state)}`);
});
