import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess,{spawn,spawnSync,type ChildProcess,type SpawnOptions,type SpawnSyncOptionsWithStringEncoding} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import {copyFileSync,cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter,dirname,join} from 'node:path';
import {backup as sqliteBackup,DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {FactoryStore,TEMPORAL_WORKER_PROTOCOL} from '../src/store.ts';
import {activationInProgress,lockInstallationStartup,lockWorkerStartup,workerInstallation} from '../src/worker-ownership.ts';
import {canonicalPath} from '../src/path-identity.ts';
import {factoryTaskQueue} from '../src/worker-queue.ts';
import {installer} from '../src/installer.ts';
import {createInstallerSystem,type InstallerSystem} from '../src/installer-system.ts';
import {checkoutProcesses,inspectWindowsProcesses,workerRestartCommand} from '../src/installation-processes.ts';
import {samePath} from '../src/installation-profile.ts';
import {processIdentity} from '../src/process-identity.ts';
import {captureWorkerRuntime} from '../src/activation-worker.ts';
import {readReleaseHistory,recordStartedRelease,releaseBackupPath,releaseDatabaseManifest,releaseDatabaseSchema} from '../src/release.ts';
import {initializedReleaseDatabaseManifest} from '../src/release-database-recording.ts';
import {dashboardCredentials} from '../src/dashboard-auth.ts';
import {readDashboardRecord} from '../src/dashboard-launch.ts';
import {installSuperagent} from '../src/superagent-install.ts';
import {superagentDefaults} from '../src/superagent-queue.ts';
import {WatchQueue} from '../src/watch-queue.ts';
import {stopOwnedProcess,windowsJobExecutable} from '../src/windows-job.ts';
import {dashboardFixturePort} from './dashboard-fixtures.ts';
import {copyBuiltWindowsJob} from './windows-job-fixture.ts';

const script = () => import(new URL('../scripts/activate.mjs',import.meta.url).href);
const result = (stdout='',status=0) => ({stdout,stderr:'',status});
const sourceRoot = new URL('../',import.meta.url);
const activatorFile = 'scripts/activate.mjs';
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
  try {
    insert.run('goal',JSON.stringify({id:'goal',
      temporalAdmission:{...endpoint,workflowId:'live',startIssued:true},
      temporalTurnHistory:[{...endpoint,workflowId:'finished',runId:'old-run'}]}));
    insert.run('draft',JSON.stringify({id:'draft',temporalAdmission:{...endpoint,workflowId:'unissued',startIssued:false}}));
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
        if(id==='expired')throw new WorkflowNotFoundError();
        return {runId:runId??'live-run',closeTime:id==='finished'?new Date():undefined};
      }})};
    },
  });
  assert.deepEqual(await runningGoals([state],temporal),[{state,workflowId:'live',runId:'live-run'}]);
  assert.deepEqual(requests,[['live',undefined],['finished','old-run'],['expired','expired-run']]);
  offline=true;
  await assert.rejects(runningGoals([state],temporal),/Could not verify running goals in factory at 127\.0\.0\.1:1/);
  assert.equal(closed,2);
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
  writeFileSync(join(root,'.gitignore'),'.factory/\nnode_modules/\ndist/\n');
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
    stop:({pid}:{pid:number})=>calls.push('stop '+pid),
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
  return {root,previous,next,calls,options,active,idle,processes,must};
}

test('activation builds the Windows job helper before smoke testing or starting the dashboard',async t=>{
  const {activate}=await script();
  const {scripts:{build}}=JSON.parse(readFileSync(new URL('package.json',sourceRoot),'utf8'));
  const files=['scripts/windows-job.cs','scripts/build-windows-job.mjs'];
  const f=releaseFixture(t,(root,phase)=>{
    if(phase==='previous')return;
    writeFileSync(join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{outDir:'dist',rootDir:'.',types:[]},include:['src/*.ts']}));
    for(const file of files)copyReleaseFile(sourceRoot,root,file);
  },'fixture',{build});
  const npm=process.env.npm_execpath??join(dirname(process.execPath),'node_modules','npm','bin','npm-cli.js');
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
  runBuild(other);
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
  const options = {...f.options, inspect:()=>[], smoke:()=>{},
    npm:(args:string[],cwd:string)=>mkdirSync(join(cwd,args[0]==='ci'?'node_modules':'dist'))};
  change(queue, 'PRAGMA user_version=1');
  await activate(f.root, f.previous, {...options, selection:{
    expectedHead:f.previous, channel:'stable', version:stable,
  }});
  assert.equal(readReleaseHistory(f.active).at(-1)?.databases?.[0]?.schema,
    '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945');
  const ddl = readFileSync(new URL('watch-schema.sql', predecessorRoot('predecessor-1.3.0')), 'utf8').replaceAll('\r\n', '\n');
  change(queue, ddl + '\nINSERT INTO watch_meta VALUES (\'tail\', \'1\');');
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
  const original = readFileSync(saved);
  let confirmations = 0;
  const downgrade = () => activate(f.root, f.previous, {...options, selection:{
    expectedHead:f.next, previousChannel:'canary', previousVersion:canary, channel:'stable', version:stable,
    confirmRestore:async()=>{confirmations++; return true;},
  }});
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
  const recorded = history.at(-1)?.databaseBackup?.files[0];
  assert.ok(recorded);
  assert.deepEqual(recorded, {path:canonicalPath(queue), present:true});
  recorded.schema = candidateSchema;
  writeFileSync(historyPath, JSON.stringify(history));
  await assert.rejects(downgrade(), /no verified upgrade backup.*queue\.sqlite/i);
  assert.equal(confirmations, 0);
  assert.equal(f.must('rev-parse', 'HEAD'), f.next);
  assert.equal(releaseDatabaseSchema(queue), candidateSchema);

  writeFileSync(historyPath, originalHistory);
  await downgrade();
  assert.equal(confirmations, 1);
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
  'inferred wrong schema', 'missing', 'failed build'] as const) {
  test(`stable downgrade uses the upgrade backup (${scenario})`, async t => {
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
    if (scenario === 'restore' || scenario === 'adjacent backup' || scenario === 'failed build' || scenario.startsWith('recorded ') ||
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
  assert.ok(calls.some(call=>/Orchestrator demo.*old code/.test(call)));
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

test('activation inventory accepts a worker started for the state without an intake',()=>{
  const args=['state','','127.0.0.1:7311','fixture','--diagnostic-start'];
  const process={kind:'worker' as const,state:args[0]!,pid:42,identity:'42',workerArgs:args};
  assert.equal(captureWorkerRuntime(process),process);
  assert.match(workerRestartCommand('fixture',process),/--intake '<retained-intake>'/);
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
      stop:(process:{pid:number})=>{options.stop(process);if(process.pid===21)workerRunning=false;},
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
        copyReleaseFile(snapshot,root,activatorFile);
        if(supervised){
          copyReleaseFile(snapshot,root,startupFile);
          copyReleaseFile(snapshot,root,ownershipFile,ownershipFile+'.txt');
        }
      }else{
        for(const file of [activatorFile,startupFile,currentStartupFile,legacyWorkerFile,ownershipFile])copyReleaseFile(sourceRoot,root,file);
      }
    });
    copyBuiltWindowsJob(root);
    const rootURL=pathToFileURL(root+'/'),startup=new URL(startupFile,rootURL).href;
    // The old activator keeps its loaded modules. A new startup reads the replaced files from the same root.
    const installedStartup=startup+'?installed';
    const currentStartup=new URL(currentStartupFile,rootURL).href,legacyWorker=new URL(legacyWorkerFile,rootURL).href;
    const workerImports:string[]=[];
    const stubs=new Map([
      ['@temporalio/client','export const Connection={lazy:()=>({ensureConnected:async()=>{},close:async()=>{}})};export const Client=class{};'],
      ['./worker-readiness.ts','export async function probeTemporalStartup(){};export async function waitForWorkerReady(){};'],
      ['../../deploy/temporal/compose-service.mjs',`export function localTemporalDeployment(){throw Error('Expected the captured Temporal address');}
        export function restartRetainedTemporalDeployment(){throw Error('Unexpected Temporal recovery');}`],
      ['../../src/chat.ts',`export function assertRunnerNativeEnvironment(){}; export function inspectFactoryTerminal(){throw Error('Worker did not claim');}
        export async function launchFactoryProcess(...args){globalThis[Symbol.for('predecessor activation launch')](...args);return 'fixture';}`],
    ]);
    const hooks=registerHooks({resolve(specifier,context,nextResolve){
      const parent=context.parentURL;
      if(parent===legacyWorker){
        const target=new URL(specifier,parent).href;
        assert.equal(target,new URL(workerFile,rootURL).href);
        workerImports.push(target);
        return nextResolve('data:text/javascript,export{}',context);
      }
      if(parent===startup||parent===currentStartup){
        const stub=stubs.get(specifier==='../chat.ts'?'../../src/chat.ts':specifier);
        if(stub)return nextResolve('data:text/javascript,'+encodeURIComponent(stub),context);
        if(parent===startup&&specifier==='./worker-queue.mjs')
          return nextResolve(new URL('src/worker-queue.ts',rootURL).href,context);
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
    globals[launchKey]=(directory:string,entry:string,args:string[],_parent:unknown,env:NodeJS.ProcessEnv)=>{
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
        const {ensureTemporalWorker}=await import(installedStartup);
        return ensureTemporalWorker(store,state,'',{environment});
      };
      const activation=activate(root,next,{...options,inspect:()=>[{...worker,args:workerArgs},processes[2]],
        npm:(args:string[],cwd:string)=>{options.npm(args,cwd);if(args[0]==='run')copyBuiltWindowsJob(root);},
        dashboard:async()=>{
          const head=must('rev-parse','HEAD');
          if(head===next){
            assert.ok(readFileSync(join(root,startupFile)).equals(readFileSync(new URL(startupFile,sourceRoot))));
            assert.equal(activationInProgress(root),true);
            await assert.rejects(start,/Factory activation is in progress/);
            await import(legacyWorker);
            assert.deepEqual(workerImports,[new URL(workerFile,rootURL).href]);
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
        // Exercise B's positional call against C with the marker gone.
        assert.equal((await start()).address,address);
      }
      assert.deepEqual(dashboards,rollback?[next,previous]:[next]);
      assert.deepEqual(launches,rollback?(supervised?[previous]:[]):[next]);
      assert.equal(must('rev-parse','HEAD'),rollback?previous:next);
      for(const directory of ['node_modules','dist'])
        assert.deepEqual(readdirSync(join(root,directory)),[rollback?'previous':'new',...(directory==='dist'?['src']:[])]);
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
for (const version of ['1.2.1','1.3.0','1.4.0']) {
  test(`activator ${version} verifies the new listening dashboard when its native helper is unavailable`,async t=>{
    const snapshot=version==='1.4.0'?sourceRoot:predecessorRoot('predecessor-'+version);
    const dashboardLaunch='src/dashboard-launch.ts';
    const {root,previous,next,options,must,calls,active}=releaseFixture(t,(directory,phase)=>{
      if (phase==='previous') {
        cpSync(new URL('src/',sourceRoot),join(directory,'src'),{recursive:true});
        cpSync(new URL('tools/dashboard/',sourceRoot),join(directory,'tools','dashboard'),{recursive:true});
        copyReleaseFile(snapshot,directory,activatorFile);
        copyReleaseFile(snapshot,directory,dashboardLaunch,version==='1.4.0'?dashboardLaunch:dashboardLaunch+'.txt');
      } else {
        copyReleaseFile(sourceRoot,directory,dashboardLaunch);
        cpSync(new URL('experiments/temporal/',sourceRoot),join(directory,'experiments','temporal'),{recursive:true});
      }
    });
    const local=join(dirname(root),'appdata'),entry=join(root,'src','dashboard.ts');
    assert.throws(()=>windowsJobExecutable(root),/missing.*npm run build/i);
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
      const serving=async()=>{
        const record=readDashboardRecord(credentials),launch=launched.at(-1)!;
        assert.ok(record,readFileSync(join(active,'dashboard','dashboard.log'),'utf8'));
        assert.equal(record.port,port);
        assert.equal(record.pid,launch.child.pid);
        assert.equal(record.processIdentity,processIdentity(record.pid));
        assert.ok(samePath(record.root,root));
        if(launch.instance)assert.equal(record.instance,launch.instance);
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
      if(version!=='1.4.0'){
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
      assert.notEqual((await serving()).instance,dashboard.instance);
      assert.ok(calls.includes(`Dashboard http://127.0.0.1:${port}/`));
    } finally {
      capture.mock.restore();
      syncBuiltinESMExports();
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

test('rollback restarts the previous worker for its state after deleting the original intake repository',async t=>{
  const {root,next,options,processes,active,must,previous,calls}=releaseFixture(t);
  const oldRepo=join(active,'removed-repo');
  mkdirSync(oldRepo,{recursive:true});
  const store=new FactoryStore(join(active,'factory.sqlite'));
  store.registerProject({id:'removed',repo:oldRepo,target:'main',checks:[]});
  const intake=store.createIntake('removed','Old launch');
  rmSync(oldRepo,{recursive:true,force:true});
  const address='127.0.0.1:7311',namespace='rollback-fixture';
  const launched:string[][]=[];
  let release:(()=>void)|undefined;
  const activator=new URL('../scripts/activate.mjs?rollback-fixture',import.meta.url).href;
  const startup=new URL('../src/temporal/worker-startup.mjs?rollback-fixture',import.meta.url).href;
  const fixtures=new Map([
    ['@temporalio/client',`export const Connection={lazy:()=>({ensureConnected:async()=>{},close:async()=>{}})};export const Client=class{};`],
    ['./worker-readiness.ts','export async function probeTemporalStartup(){};export async function waitForWorkerReady(){};'],
    ['../chat.ts',`export function assertRunnerNativeEnvironment(){}; export function inspectFactoryTerminal(){throw Error('worker has not claimed');}
      export async function launchFactoryProcess(...args){globalThis[Symbol.for('activation rollback fixture')](...args);return 'fixture';}`],
  ]);
  const hooks=registerHooks({resolve(specifier,context,nextResolve) {
    if(context.parentURL?.endsWith('/src/activation-worker.ts')&&specifier.endsWith('/worker-startup.mjs')) {
      assert.equal(specifier,pathToFileURL(join(root,startupFile)).href);
      return nextResolve(startup,context);
    }
    const stub=context.parentURL===startup&&fixtures.get(specifier);
    return nextResolve(stub?'data:text/javascript,'+encodeURIComponent(stub):specifier,context);
  }});
  const globals=globalThis as Record<symbol,unknown>,fixture=Symbol.for('activation rollback fixture');
  globals[fixture]=(_state:string,_entry:string,args:string[])=>{
    assert.equal(must('rev-parse','HEAD'),previous);
    launched.push(args);
    release=store.claimRunner({address,namespace,taskQueue:factoryTaskQueue(canonicalPath(store.filename)),identity:'fixture'},
      canonicalPath(workerInstallation),{state:active});
  };
  try {
    const {activate}=await import(activator);
    await assert.rejects(activate(root,next,{...options,inspect:()=>[{...processes[0],workerArgs:[active,intake.id,address,namespace]}],
      restartWorker:undefined,smoke:()=>{throw Error('forced rollback');}}),/forced rollback.*previous release was preserved.*crucible run --intake <id>/);
    assert.equal(launched.length,1,calls.find(call=>call.includes('worker could not restart'))??'rollback must launch a state worker');
    assert.equal(launched[0]![0],active);
    assert.equal(launched[0]![1],'');
    assert.deepEqual(launched[0]!.slice(2,4),[address,namespace]);
    assert.ok(store.runnerIsAlive());
  } finally {release?.();store.close();delete globals[fixture];hooks.deregister();}
});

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

test('Windows process inventory retries a slow query with a larger bound', t => {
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

test('Windows installation inventory queries Node while checkout inventory includes other executables', t => {
  const commands: string[] = [];
  mockProcessInventory(t, command => { commands.push(command); return result(); });
  assert.deepEqual(inspectWindowsProcesses(), []);
  assert.deepEqual(inspectWindowsProcesses(undefined, true), []);
  assert.match(commands[0]!, /Get-CimInstance Win32_Process -Filter "Name = 'node\.exe'"/);
  assert.match(commands[0]!, /-Property ProcessId,CreationDate,CommandLine\b/);
  assert.doesNotMatch(commands[1]!, /-Filter.*Name/);
  assert.match(commands[1]!, /-Property ProcessId,CreationDate,CommandLine,ExecutablePath\b/);
});

test('Windows process inventory reports a query access failure without retrying', t => {
  let attempts = 0;
  mockProcessInventory(t, () => { attempts++; return {status: 1, stdout: ''}; });
  assert.throws(() => inspectWindowsProcesses(), /Verify access before changing the checkout/);
  assert.equal(attempts, 1);
});

test('activation reports a repeated inventory timeout with a dashboard listener and refuses to change the checkout', async t => {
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

test('the real Windows process inventory finds this install\'s running dashboard by its verified identity',async t=>{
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

test('Windows checkout inventory captures a process whose only checkout reference is its working directory', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-checkout-process-'));
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {cwd: root, windowsHide: true, stdio: 'ignore'});
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    rmSync(root, {recursive: true, force: true});
  });
  await once(child, 'spawn');
  const found = inspectWindowsProcesses(child.pid, true);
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
  writeFileSync(join(root, '.gitignore'), 'src/\nnode_modules/\ndist/\n.factory/\n');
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
  symlinkSync(join(source, 'src'), join(root, 'src'), 'junction');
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
  const workerArgs = [workerState, 'fixture-intake', endpoint, namespace];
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
      return owner ? [{pid: owner.pid, created: owner.identity, commandLine: [process.execPath, workerEntry, ...workerArgs.slice(0, 2)]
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
        const npm = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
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
    assert.ok(!readdirSync(join(workerState,'backups')).some(name => name.startsWith('factory-before-')));
  }
  failBuild = false;
  assert.equal(await run(), 0, lines.join('\n'));
  assert.equal(git(root, 'rev-parse', 'HEAD'), target);
  assert.equal(owners()?.pid, child?.pid);
  assert.deepEqual(restartedAt, [base, base, target]);
});
