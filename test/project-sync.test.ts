import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {readProjectTrackerQueue} from '../src/dashboard/dashboard-tracker.ts';
import {loadProject} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';

const cli=fileURLToPath(new URL('../scripts/crucible.mjs',import.meta.url));
const azure={type:'azure-devops',organization:'https://dev.azure.com/contoso',project:'Sample'};

/** A registered project whose file named an Azure DevOps tracker and a bootstrap, as in public #78. */
function fixture(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'hf-project-sync-')),repo=join(root,'repo'),state=join(root,'state'),file=join(repo,'crucible.json');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);mkdirSync(state);
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'pipe'});
  const write=(value:object)=>writeFileSync(file,JSON.stringify(value,null,2)+'\n');
  write({id:'sample',repo:'.',target:'main',bootstrap:true,checks:[],tracker:azure});
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject(loadProject(file,undefined,state));}finally{store.close();}
  const stored=()=>{
    const reader=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
    try{return reader.project('sample');}finally{reader.close();}
  };
  const run=(...args:string[])=>spawnSync(process.execPath,[cli,...args.slice(0,args.includes('--')?args.indexOf('--'):args.length),'--state',state,
    ...(args.includes('--')?args.slice(args.indexOf('--')):[])],{cwd:repo,encoding:'utf8',
    env:{...process.env,LOCALAPPDATA:root,CRUCIBLE_CONFIG:join(root,'global.json')}});
  return {root,repo,state,file,write,stored,run};
}

test('setup commands refresh the stored project record (#78)',t=>{
  const {stored,run,file}=fixture(t);
  assert.equal(stored().tracker?.type,'azure-devops');
  const tracker=run('setup','tracker','none');
  assert.equal(tracker.status,0,tracker.stderr);
  assert.equal(stored().tracker?.type,'none');
  assert.match(tracker.stdout,/stored project record/i);
  const config=JSON.parse(readFileSync(file,'utf8'));
  config.checks=[];
  writeFileSync(file,JSON.stringify(config));
  const checks=run('setup','checks','add','unit','--','node','--version');
  assert.equal(checks.status,0,checks.stderr+checks.stdout);
  assert.equal(stored().bootstrap,undefined);
  assert.deepEqual(stored().checks.map(check=>check.name),['unit']);
});

test('setup status reports drift between the record and crucible.json and setup sync resolves it (#78)',t=>{
  const {stored,run,file,write}=fixture(t);
  const status=()=>{
    const result=run('setup','status','--json');
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.equal(status().repository.recordDrift,null);
  // An edit made by hand, or by an older release, leaves the record behind.
  write({id:'sample',repo:'.',target:'main',tracker:{type:'none'},checks:[{name:'unit',executable:'node',args:['--version']}]});
  const drift=status().repository.recordDrift;
  assert.deepEqual(drift.fields,['bootstrap','checks','tracker']);
  assert.equal(drift.fix,'crucible setup sync');
  assert.match(run('setup','status').stdout,/crucible setup sync/);
  assert.equal(stored().tracker?.type,'azure-devops');
  const sync=run('setup','sync');
  assert.equal(sync.status,0,sync.stderr+sync.stdout);
  assert.match(sync.stdout,/bootstrap, checks, tracker/);
  assert.equal(stored().tracker?.type,'none');
  assert.equal(stored().bootstrap,undefined);
  assert.equal(status().repository.recordDrift,null);
  assert.equal(JSON.parse(readFileSync(file,'utf8')).tracker.type,'none');
});

test('the tracker queue follows the current project file, not a stale record (#78)',async t=>{
  const {state,write}=fixture(t);
  write({id:'sample',repo:'.',target:'main',bootstrap:true,checks:[],tracker:{type:'none'}});
  // The record still names Azure DevOps. A stale queue would try the tracker and report it unavailable.
  assert.deepEqual(await readProjectTrackerQueue(state,'sample',{...process.env,PATH:''}),{issues:[]});
});

test('a setup command never moves the record\'s repository or target, and never fails after saving the file (review of #78)',t=>{
  const {stored,run,file}=fixture(t);
  const config=JSON.parse(readFileSync(file,'utf8'));
  writeFileSync(file,JSON.stringify({...config,target:'dev'}));
  // Selected by its id, the registered project's file is read whatever target it now names.
  const saved=run('setup','tracker','none','--project','sample');
  assert.equal(saved.status,0,'the file is saved, so the command succeeds: '+saved.stderr);
  assert.equal(JSON.parse(readFileSync(file,'utf8')).tracker.type,'none');
  assert.match(saved.stdout,/Warning: the stored project record was not refreshed.*target main -> dev.*new project identity/s);
  assert.equal(stored().target,'main');
  assert.equal(stored().tracker?.type,'azure-devops','nothing of a refused refresh is written');
  const drift=JSON.parse(run('setup','status','sample','--json').stdout).repository.recordDrift;
  assert.ok(drift.fields.includes('target'));
  assert.match(drift.fix,/Restore "target".*new project identity/);
  const sync=run('setup','sync','--project','sample');
  assert.equal(sync.status,1);
  assert.match(sync.stderr,/target main -> dev.*new project identity/s);
  assert.equal(stored().target,'main');
});
