import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync,cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {registerHooks} from 'node:module';
import {FactoryStore} from '../src/store.ts';
import {activationInProgress,lockInstallationStartup,lockWorkerStartup,workerInstallation} from '../src/worker-ownership.ts';
import {canonicalPath,samePath} from '../src/path-identity.ts';
import {factoryTaskQueue} from '../src/worker-queue.ts';

const script = () => import(new URL('../scripts/activate.mjs',import.meta.url).href);
const result = (stdout='',status=0) => ({stdout,stderr:'',status});
const sourceRoot = new URL('../',import.meta.url);
const activatorFile = 'scripts/activate.mjs';
const startupFile = 'experiments/temporal/worker-startup.mjs';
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
  ],{identity:(pid:number)=>pid===14?'1239999':'1234567',read:(file:string)=>files.get(file),
    defaultState:state});
  assert.deepEqual(processes.map(({pid,kind,name}: {pid:number;kind:string;name?:string})=>[pid,kind,name]),[
    [10,'worker',undefined],[11,'orchestrator','factory-demo'],[12,'dashboard',undefined],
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

function releaseFixture(t: import('node:test').TestContext,writeRelease?:(root:string,phase:'previous'|'next')=>void){
  const root = mkdtempSync(join(tmpdir(),'hf-activate-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git = (args:string[]) => spawnSync('git',writeRelease?['-c','core.autocrlf=false',...args]:args,{cwd:root,encoding:'utf8',windowsHide:true});
  const must = (...args:string[]) => {
    const run = git(args);
    assert.equal(run.status,0,run.stderr);
    return run.stdout.trim();
  };
  const commit = (version:string) => {
    writeFileSync(join(root,'package.json'),JSON.stringify(writeRelease?{name:'fixture',type:'module',version}:{name:'fixture',version}));
    writeFileSync(join(root,'package-lock.json'),version);
    must('add','.');
    must('-c','user.name=Activation Fixture','-c','user.email=activation@example.invalid','commit','-m',version);
    return must('rev-parse','HEAD');
  };
  must('init','-b','main');
  writeFileSync(join(root,'.gitignore'),'.factory/\nnode_modules/\ndist/\n/active state/\n/idle state/\n');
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
  const active = join(root,'active state'),idle = join(root,'idle state');
  const processes = [
    {pid:20,identity:'20',kind:'worker',state:active},
    {pid:21,identity:'21',kind:'worker',state:idle},
    {pid:22,identity:'22',kind:'dashboard',state:active},
    {pid:23,identity:'23',kind:'orchestrator',state:active,name:'Orchestrator demo'},
  ];
  const calls:string[]=[];
  const options = {
    git,defaultState:active,inspect:()=>processes,dashboardListeners:()=>[],running:async()=>[],print:(message:string)=>calls.push(message),
    stop:({pid}:{pid:number})=>calls.push('stop '+pid),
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
  return {root,previous,next,calls,options,active,processes,must};
}

test('running goals and a named Orchestrator block activation, and force stops only idle workers and dashboards',async t=>{
  const {activate} = await script();
  const {root,previous,next,calls,options,active,must}=releaseFixture(t);
  const running = async()=>[{state:active,workflowId:'factory-intake-running',runId:'running'}];
  await assert.rejects(activate(root,next,{...options,running}),/Wait for running goals/);
  assert.ok(calls.some(call=>call.includes('factory-intake-running')));
  await assert.rejects(activate(root,next,options),/Orchestrator demo/);
  assert.equal(must('rev-parse','HEAD'),previous);
  assert.ok(!calls.some(call=>call.startsWith('stop ')));
  calls.length=0;
  await activate(root,next,{...options,running,force:true});
  assert.equal(must('rev-parse','HEAD'),next);
  assert.deepEqual(calls.filter(call=>call.startsWith('stop ')),['stop 21','stop 22']);
  assert.ok(calls.some(call=>/Orchestrator demo.*old code/.test(call)));
  assert.ok(calls.indexOf('smoke')<calls.indexOf('dashboard'));
  assert.ok(calls.some(call=>call.includes('http://127.0.0.1:8240/')));
  assert.deepEqual(readdirSync(join(root,'.factory')),['worker-activation.sqlite']);
});

test('activation refusal names the owner-held goal and ticket and how to unblock activation',async t=>{
  const {activate}=await script();
  const {root,next,options,active}=releaseFixture(t);
  const ticket='https://github.com/acme/widgets/issues/13';
  const running=async()=>[{state:active,workflowId:'factory-intake-held',runId:'held',intake:'fixture-intake',
    blockedTickets:[{key:'export',url:ticket}]}];
  await assert.rejects(activate(root,next,{...options,running}),error=>error instanceof Error&&
    error.message.includes('factory-intake-held')&&error.message.includes(ticket)&&/answer or re-check/i.test(error.message)&&
    /cancel/i.test(error.message));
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

for(const step of ['npm install','lockfile verification','npm run build','smoke test','dashboard']){
  test(`activation restores the previous release and working files after a ${step} failure`,async t=>{
    const {activate} = await script();
    const {root,previous,next,options,must,calls,processes}=releaseFixture(t);
    const fail = () => {throw Error('injected failure');};
    const activateOptions = {...options,inspect:()=>processes.slice(1,3),
      npm:(args:string[],cwd:string)=>{
        assert.equal(activationInProgress(root),true);
        options.npm(args,cwd);
        if(step==='lockfile verification'&&args[0]==='ci')writeFileSync(join(cwd,'package-lock.json'),'changed');
        if(step===(args[0]==='ci'?'npm install':'npm run build'))fail();
      },
      smoke:step==='smoke test'?fail:options.smoke,
      worker:async({state}:{state:string})=>{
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
    assert.ok(calls.includes('dashboard'),'the stopped dashboard is restarted with the restored version');
  });
}

for(const predecessor of ['predecessor-a','predecessor-b'])for(const rollback of [false,true]){
  test(`${predecessor} keeps its activation marker during a worker startup attempt (${rollback?'rollback':'upgrade'})`,async t=>{
    const snapshot=predecessorRoot(predecessor),supervised=predecessor==='predecessor-b';
    const {root,previous,next,options,must,processes,calls}=releaseFixture(t,(root,phase)=>{
      if(phase==='previous'){
        // Share support modules. Git switches the activator and the worker startup modules under test.
        cpSync(new URL('src/',sourceRoot),join(root,'src'),{recursive:true});
        for(const file of ['scripts/windows-job.cs','experiments/temporal/worker-queue.mjs','experiments/temporal/worker-readiness.ts'])
          copyReleaseFile(sourceRoot,root,file);
        copyReleaseFile(snapshot,root,activatorFile);
        if(supervised){
          copyReleaseFile(snapshot,root,startupFile);
          copyReleaseFile(snapshot,root,ownershipFile,ownershipFile+'.txt');
        }
      }else{
        for(const file of [activatorFile,startupFile,ownershipFile])copyReleaseFile(sourceRoot,root,file);
      }
    });
    const rootURL=pathToFileURL(root+'/'),startup=new URL(startupFile,rootURL).href;
    // The old activator keeps its loaded modules. A new startup reads the replaced files from the same root.
    const installedStartup=startup+'?installed';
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
      if(parent===startup||parent===installedStartup){
        const stub=stubs.get(specifier);
        if(stub)return nextResolve('data:text/javascript,'+encodeURIComponent(stub),context);
        // The ownership module uses the URL's .ts suffix to locate the installation root.
        if(parent===installedStartup&&specifier.endsWith('/'+ownershipFile))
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
      assert.ok(samePath(entry,join(root,'experiments','temporal','run-worker.mjs')));
      assert.deepEqual(args,workerArgs);
      assert.equal(env.HERDR_TEMPORAL_ADDRESS,address);
      assert.equal(env.HERDR_TEMPORAL_NAMESPACE,namespace);
      release=store.claimRunner({address,namespace,taskQueue:factoryTaskQueue(canonicalPath(store.filename)),identity:'fixture'},
        canonicalPath(root),{state});
      launches.push(must('rev-parse','HEAD'));
    };
    try {
      const {activate}=await import(new URL(activatorFile,rootURL).href);
      const start=async()=>{
        const {ensureTemporalWorker}=await import(installedStartup);
        return ensureTemporalWorker(store,state,'',{environment});
      };
      const activation=activate(root,next,{...options,inspect:()=>[{...worker,args:workerArgs},processes[2]],
        dashboard:async()=>{
          const head=must('rev-parse','HEAD');
          if(head===next){
            assert.ok(readFileSync(join(root,startupFile)).equals(readFileSync(new URL(startupFile,sourceRoot))));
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
        // Verify the installed worker can start once activation clears the marker.
        assert.equal((await start()).address,address);
      }
      assert.deepEqual(dashboards,rollback?[next,previous]:[next]);
      assert.deepEqual(launches,rollback?(supervised?[previous]:[]):[next]);
      assert.equal(must('rev-parse','HEAD'),rollback?previous:next);
      for(const directory of ['node_modules','dist'])
        assert.deepEqual(readdirSync(join(root,directory)),[rollback?'previous':'new']);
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
  const startup=new URL('../experiments/temporal/worker-startup.mjs?rollback-fixture',import.meta.url).href;
  const fixtures=new Map([
    ['@temporalio/client',`export const Connection={lazy:()=>({ensureConnected:async()=>{},close:async()=>{}})};export const Client=class{};`],
    ['./worker-readiness.ts','export async function probeTemporalStartup(){};export async function waitForWorkerReady(){};'],
    ['../../src/chat.ts',`export function assertRunnerNativeEnvironment(){}; export function inspectFactoryTerminal(){throw Error('worker has not claimed');}
      export async function launchFactoryProcess(...args){globalThis[Symbol.for('activation rollback fixture')](...args);return 'fixture';}`],
  ]);
  const hooks=registerHooks({resolve(specifier,context,nextResolve) {
    if(context.parentURL===activator&&specifier.endsWith('/worker-startup.mjs'))return nextResolve(startup,context);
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
    await assert.rejects(activate(root,next,{...options,inspect:()=>[{...processes[0],args:[active,intake.id,address,namespace]}],
      smoke:()=>{throw Error('forced rollback');}}),/forced rollback.*previous release was preserved.*crucible run --intake <id>/);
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

test('the real Windows process inventory finds this install\'s running dashboard by its verified identity',async t=>{
  const {inspectInstallation} = await script();
  const root = mkdtempSync(join(tmpdir(),'hf-activate-inventory-')),state = join(root,'state');
  mkdirSync(join(root,'src'));mkdirSync(state);
  writeFileSync(join(root,'src','dashboard.ts'),'setInterval(()=>{},1000);');
  const {spawn} = await import('node:child_process');
  const child = spawn(process.execPath,['--no-warnings',join(root,'src','dashboard.ts'),'--state',state],{windowsHide:true,stdio:'ignore'});
  t.after(()=>{child.kill();rmSync(root,{recursive:true,force:true,maxRetries:5});});
  await new Promise(resolve=>child.once('spawn',resolve));
  const {processIdentity} = await import('../src/process-identity.ts');
  const found = inspectInstallation(root,join(root,'default-state'));
  assert.deepEqual(found,[{kind:'dashboard',state,pid:child.pid,identity:processIdentity(child.pid!)}],
    'without a verified identity activation would stop nothing and could not swap node_modules');
});
