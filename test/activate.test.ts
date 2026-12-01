import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {FactoryStore} from '../src/store.ts';

const script = () => import(new URL('../scripts/activate.mjs',import.meta.url).href);
const result = (stdout='',status=0) => ({stdout,stderr:'',status});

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

function releaseFixture(t: import('node:test').TestContext){
  const root = mkdtempSync(join(tmpdir(),'hf-activate-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git = (args:string[]) => spawnSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true});
  const must = (...args:string[]) => {
    const run = git(args);
    assert.equal(run.status,0,run.stderr);
    return run.stdout.trim();
  };
  const commit = (version:string) => {
    writeFileSync(join(root,'package.json'),JSON.stringify({name:'fixture',version}));
    writeFileSync(join(root,'package-lock.json'),version);
    must('add','.');
    must('-c','user.name=Activation Fixture','-c','user.email=activation@example.invalid','commit','-m',version);
    return must('rev-parse','HEAD');
  };
  must('init','-b','main');
  writeFileSync(join(root,'.gitignore'),'.factory/\nnode_modules/\ndist/\n');
  const previous = commit('1.0.0');
  must('switch','-c','next');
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
  assert.deepEqual(readdirSync(join(root,'.factory')),[]);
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
        options.npm(args,cwd);
        if(step==='lockfile verification'&&args[0]==='ci')writeFileSync(join(cwd,'package-lock.json'),'changed');
        if(step===(args[0]==='ci'?'npm install':'npm run build'))fail();
      },
      smoke:step==='smoke test'?fail:options.smoke,
      dashboard:async()=>{if(step==='dashboard'&&calls.filter(call=>call==='dashboard').length===0){
        calls.push('dashboard');fail();
      }return options.dashboard();},
    };
    await assert.rejects(activate(root,next,activateOptions),step==='lockfile verification'?
      /npm install failed.*lockfile changed/:new RegExp(step+' failed.*injected failure'));
    assert.equal(must('rev-parse','HEAD'),previous);
    assert.equal(must('status','--porcelain'),'');
    for(const directory of ['node_modules','dist'])assert.deepEqual(readdirSync(join(root,directory)),['previous']);
    assert.deepEqual(readdirSync(join(root,'.factory')),[]);
    assert.ok(calls.includes('dashboard'),'the stopped dashboard is restarted with the restored version');
  });
}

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
