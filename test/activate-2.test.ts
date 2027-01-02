import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess,{spawn,spawnSync,type ChildProcess,type SpawnOptions} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import {cpSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {registerHooks,syncBuiltinESMExports} from 'node:module';
import {FactoryStore,} from '../src/store.ts';
import {activationInProgress,lockInstallationStartup,lockWorkerStartup} from '../src/worker-ownership.ts';
import {canonicalPath} from '../src/platform/path-identity.ts';
import {factoryTaskQueue} from '../src/runtime/worker-queue.ts';
import {installer} from '../src/install/installer.ts';
import {createInstallerSystem,type InstallerSystem} from '../src/install/installer-system.ts';
import {checkoutProcesses,inspectProcesses,inspectWindowsProcesses,workerRestartCommand} from '../src/install/installation-processes.ts';
import {samePath} from '../src/platform/installation-profile.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {readReleaseHistory,recordStartedRelease,releaseDatabaseManifest,releaseDatabaseSchema} from '../src/platform/release.ts';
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
import {test,linux,windowsOnly,script,result,sourceRoot,activatorFile,startupFile,currentStartupFile,legacyWorkerFile,workerFile,predecessorRoot,copyReleaseFile,releaseFixture,restartAddress,restartNamespace,writeFlatNames,linkFlatSource,mockProcessInventory} from './activate-fixture.ts';

// Continued from activate.test.ts, one of the longest files on Windows CI.

const powershellInventory={skip:windowsOnly('The PowerShell process inventory exists only on Windows; Linux reads /proc')};
const ownershipFile = 'src/worker-ownership.ts';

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
  await activate(root,next,{...options,force:true,npm:(args:string[],cwd:string)=>{
    if(args[0]==='run')assert.equal(readFileSync(join(root,'dist','previous'),'utf8'),'working','the hooks of open sessions still run from dist/');
    options.npm(args,cwd);
  }});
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
      else mkdirSync(join(cwd,'dist'),{recursive:true});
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
    npm:(args:string[],cwd:string)=>mkdirSync(join(cwd,args[0]==='ci'?'node_modules':'dist'),{recursive:true}),smoke:()=>{},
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
  // The dashboard reads the page's own view.js when it starts.
  cpSync(join(source,'tools','dashboard'),join(root,'tools','dashboard'),{recursive:true});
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
        child.stdout.on('data',data=>{stdout+=data;if(stdout.includes('Crucible dashboard http'))ready();});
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
        export const updateUnfinished=()=>false;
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
            await assert.rejects(start,/Crucible activation is in progress/);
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
            mkdirSync(join(root,'dist'),{recursive:true});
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
      assert.ok(existsSync(join(root,'dist','new')));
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

test('a deliberate activation stop must be recorded before signalling a main-era worker',async t=>{
  const {root,next,options,active,processes,calls}=releaseFixture(t);
  mkdirSync(active);
  new FactoryStore(join(active,'factory.sqlite')).close();
  mkdirSync(join(active,'worker.log'));
  const {activate}=await script();
  await assert.rejects(activate(root,next,{...options,inspect:()=>[processes[0]]}),/record.*worker stop/i);
  assert.ok(!calls.includes('stop 20'));
});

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
        mkdirSync(join(root, 'dist'), {recursive: true});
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
      "import {mkdirSync,writeFileSync} from 'node:fs';\nmkdirSync('dist',{recursive:true});writeFileSync('dist/release','"+version+"');\n");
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
