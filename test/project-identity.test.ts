import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {DashboardData} from '../src/dashboard/dashboard-data.ts';
import {projectFile,rememberProjectFile} from '../src/project/project-file.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {rememberState} from './remembered-state.ts';
import {freeProjectId,projectLabel} from '../src/state/project-identity.ts';
import {FactoryStore} from '../src/store.ts';
import {retainedGoalCapture} from '../src/work/dependent-tickets.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';

const cli=fileURLToPath(new URL('../scripts/crucible.mjs',import.meta.url));

/** Several real folders under one state, driven through the real command line as the owner would. */
function fixture(t:TestContext){
  const root=realpathSync.native(mkdtempSync(join(tmpdir(),'hf-project-identity-'))),state=join(root,'state');
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(state);
  const run=(cwd:string,...args:string[])=>start(cwd,...args,'--state',state);
  /** Runs without --state, so the command finds the state itself. */
  const start=(cwd:string,...args:string[])=>{
    const result=spawnSync(process.execPath,[cli,...args],{cwd,encoding:'utf8',
      env:{...process.env,LOCALAPPDATA:root,CRUCIBLE_CONFIG:join(root,'global.json')}});
    return {status:result.status,out:result.stdout,err:result.stderr,all:result.stdout+result.stderr};
  };
  const folder=(...path:string[])=>{
    const repo=join(root,...path);
    mkdirSync(repo,{recursive:true});
    execFileSync('git',['init','-q','-b','main'],{cwd:repo});
    // init commits with the owner's own Git identity, which a CI runner does not have.
    for(const [key,value] of [['user.name','Owner'],['user.email','owner@example.invalid']])execFileSync('git',['config',key!,value!],{cwd:repo});
    writeFileSync(join(repo,'index.js'),'export const one=1;\n');
    return repo;
  };
  const init=(repo:string,...args:string[])=>run(repo,'init','--check','unit=node --version','--yes',...args);
  const config=(repo:string)=>JSON.parse(readFileSync(join(repo,'crucible.json'),'utf8'));
  const configure=(repo:string,change:object)=>writeFileSync(join(repo,'crucible.json'),JSON.stringify({...config(repo),...change},null,2)+'\n');
  const withStore=<T>(use:(store:FactoryStore)=>T,readOnly=true):T=>{
    const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly});
    try{return use(store);}finally{store.close();}
  };
  const projects=()=>withStore(store=>store.projects().map(({id,repo})=>({id,repo})));
  const message=join(root,'request.txt');
  writeFileSync(message,'Add a greeting.');
  return {root,state,run,start,folder,init,config,configure,withStore,projects,message};
}

/** One published read of the dashboard, without its background work. */
async function dashboard(state:string){
  const data=new DashboardData(state,'','',()=>undefined);
  data.observeTemporal=async()=>{};
  try{return await data.refresh(undefined,undefined,{readOnly:true,mode:'publish'});}finally{data.close();}
}

test('two folders with one name become two projects, and init says which ID the second one got (#1045)',t=>{
  const {folder,init,config,projects}=fixture(t);
  const work=folder('work','app'),client=folder('client','app');
  assert.equal(init(work).status,0);
  const second=init(client);
  assert.equal(second.status,0,second.err);
  assert.equal(config(client).id,'app-2');
  assert.ok(second.all.includes(`The project ID is app-2, because app already belongs to ${work}.`),second.all);
  assert.deepEqual(projects(),[{id:'app',repo:work},{id:'app-2',repo:client}]);
  // Rewriting a project file is not a new project: the ID stays, whatever the folder is called.
  assert.equal(init(client,'--force').status,0);
  assert.equal(config(client).id,'app-2');
  assert.deepEqual(projects().map(project=>project.id),['app','app-2']);
});

test('a second copy of a project is refused by name and leaves the first project alone (#1045)',t=>{
  const {root,state,run,folder,init,configure,projects,withStore,message}=fixture(t);
  const work=folder('work','app'),client=folder('client','app');
  assert.equal(init(work).status,0);
  configure(work,{tracker:{type:'github',repo:'acme/work-app'}});
  rememberProjectFile(state,'app',join(work,'crucible.json'));
  cpSync(join(work,'crucible.json'),join(client,'crucible.json'));
  configure(client,{tracker:{type:'github',repo:'acme/client-app'}});
  const taken=`The project ID app already belongs to ${work}.`;
  for(const args of [['init'],['init','--force'],['init','--id','app','--force'],['intake',join(client,'crucible.json'),message],['setup','sync']]){
    const refused=run(client,...args);
    assert.equal(refused.status,1,args.join(' ')+': '+refused.all);
    assert.ok(refused.err.includes(taken),args.join(' ')+': '+refused.err);
    assert.ok(refused.err.includes(`If it is a second copy of the same project, work from ${work}.`),refused.err);
  }
  const status=run(client,'setup','status');
  assert.ok(status.out.includes(taken),status.out);
  assert.deepEqual(projects(),[{id:'app',repo:work}]);
  assert.equal(withStore(store=>store.intakes().length),0);
  // The refused request used to record its own file for the first project, whose queue and checks then came from the second folder.
  assert.equal(projectFile(state,{id:'app',repo:work}),join(work,'crucible.json'));
  // A record an older release left behind is not believed either.
  writeFileSync(join(state,'dashboard','projects.json'),JSON.stringify({app:join(client,'crucible.json')}));
  assert.equal(projectFile(state,{id:'app',repo:work}),join(work,'crucible.json'));
  assert.ok(existsSync(join(root,'client','app')));
});

test('no registration or route points a project ID at another folder (#1045)',t=>{
  const {folder,init,withStore}=fixture(t);
  const work=folder('work','app'),client=folder('client','app');
  assert.equal(init(work).status,0);
  withStore(store=>{
    const registered=store.project('app'),other={...registered,repo:client};
    assert.throws(()=>store.registerProject(other),/already belongs to/);
    assert.throws(()=>store.registerProject(other,{ifAbsent:true}),/already belongs to/);
    assert.throws(()=>ensureTemporalRoute(store,other),/already belongs to/);
    assert.equal(store.project('app').repo,work);
  },false);
});

test('a renamed folder keeps its project, and every step names the command that moves it (#1045)',async t=>{
  const {root,state,run,folder,init,configure,projects,withStore,message}=fixture(t);
  const shop=folder('shop'),webshop=join(root,'webshop');
  assert.equal(init(shop).status,0);
  configure(shop,{maxRepairRounds:4});
  assert.equal(run(shop,'setup','sync').status,0);
  // A finished goal, with what it recorded about the folder it ran in.
  const goal=withStore(store=>{
    const project={...store.project('shop'),configFile:join(shop,'crucible.json')};
    ensureTemporalRoute(store,project);
    const intake=store.createIntake('shop','Add a cart.',{backend:null,project});
    const directory=join(state,'native',intake.id,'artifacts','temporal-0');
    mkdirSync(directory,{recursive:true});
    writeFileSync(join(directory,'goal.json'),JSON.stringify({intake,project}));
    return store.updateIntake(intake.id,intake.revision,{pending:false,dashboardDismissedAt:'2026-12-22T10:00:00.000Z',
      planningArchitectureRules:[[join(shop,'.factory','architecture.md'),'0'.repeat(64)]]}).id;
  },false);
  renameSync(shop,webshop);
  const moved=/registered for .*shop, which no longer exists.*run crucible setup sync in it/s;
  for(const args of [['init'],['init','--force'],['intake',join(webshop,'crucible.json'),message]]){
    const refused=run(webshop,...args);
    assert.equal(refused.status,1,refused.all);
    assert.match(refused.err,moved);
  }
  assert.match(run(webshop,'setup','status').out,moved);
  assert.match(run(root,'setup','status','shop').out,/The folder of project shop, .*, no longer exists.*crucible setup sync/);
  const lost=await dashboard(state);
  assert.match(lost.projects.find(project=>project.id==='shop')?.warnings?.join(' ')??'',/no longer exists.*crucible setup sync/);

  const sync=run(webshop,'setup','sync');
  assert.equal(sync.status,0,sync.err);
  assert.match(sync.out,/Moved project shop from .*shop to .*webshop\. Its goals and settings came along/);
  assert.deepEqual(projects(),[{id:'shop',repo:webshop}]);
  withStore(store=>{
    const intake=store.intake(goal);
    assert.equal(store.project('shop').maxRepairRounds,4);
    assert.equal(intake.temporalProject?.repo,webshop);
    assert.equal(intake.projectConfigFile,join(webshop,'crucible.json'));
    assert.deepEqual(intake.planningArchitectureRules?.map(([path])=>dirname(dirname(path)).toLowerCase()),[webshop.toLowerCase()]);
    assert.equal(retainedGoalCapture(state,{...intake,temporalGoalManifest:undefined,temporalAdmission:{revision:0} as never})?.project.repo,webshop,
      'the goal\'s manifest names the old folder; readers get the new one');
  });
  assert.equal(projectFile(state,{id:'shop',repo:webshop}),join(webshop,'crucible.json'));
  assert.match(run(webshop,'init').out,/Already initialized/);
  assert.match(run(webshop,'setup','sync').out,/already matches/);
  // A misspelled setting does nothing, so sync names it (#1139).
  const settings=readFileSync(join(webshop,'crucible.json'),'utf8');
  writeFileSync(join(webshop,'crucible.json'),JSON.stringify({...JSON.parse(settings),maxRepairRound:2}));
  assert.match(run(webshop,'setup','sync').out,/settings Crucible does not know, so they do nothing: maxRepairRound\./);
  writeFileSync(join(webshop,'crucible.json'),settings);
  assert.deepEqual((await dashboard(state)).projects.map(({id,name,warnings})=>({id,name,lost:/no longer exists/.test(warnings?.join()??'')})),
    [{id:'shop',name:'shop',lost:false}]);
});

test('the move finds a remembered state, takes the project ID as its name and brings every ID of the folder along (#1045)',async t=>{
  const {root,state,run,start,folder,init,configure,projects,withStore}=fixture(t);
  const shop=folder('shop'),webshop=join(root,'webshop'),elsewhere=folder('elsewhere');
  assert.equal(init(shop).status,0);
  // A new target needs a new ID (docs/REFERENCE.md), so one folder can hold two.
  configure(shop,{id:'shop-next'});
  assert.equal(run(shop,'init').status,0);
  await rememberState(shop,state);
  assert.match(start(shop,'setup','sync').out,/already matches/,'found through the repository\'s own record');
  withStore(store=>store.registerProject({...store.project('shop'),configFile:join(shop,'first.json')}),false);
  renameSync(shop,webshop);
  for(const id of ['shop','shop-next']){
    const lost=run(elsewhere,'setup','sync','--project',id);
    assert.equal(lost.status,1,lost.all);
    assert.match(lost.err,new RegExp(`The folder of project ${id}, .*, no longer exists`));
  }
  const sync=start(webshop,'setup','sync','--project','shop-next');
  assert.equal(sync.status,0,sync.err);
  assert.match(sync.out,/Moved project shop-next from .*shop to .*webshop/);
  assert.deepEqual(projects().sort((a,b)=>a.id.localeCompare(b.id)),[{id:'shop',repo:webshop},{id:'shop-next',repo:webshop}]);
  assert.equal(withStore(store=>store.project('shop').configFile),join(webshop,'first.json'),'each ID keeps its own project file');
});

test('a second clone does not take a project over while its folder is out of reach (#1045)',t=>{
  const {root,state,run,folder,init,projects,withStore}=fixture(t);
  const shop=folder('shop'),clone=join(root,'clone'),away=join(root,'away');
  assert.equal(init(shop).status,0);
  const attempt=withStore(store=>{
    ensureTemporalRoute(store,store.project('shop'));
    store.createIntake('shop','Add a cart.',{backend:null,project:store.project('shop')});
    return store.temporalRouteForRepository(shop)!.attempt;
  },false);
  // A delivered goal the owner dismissed, so its end needs no Temporal server here.
  const database=new DatabaseSync(join(state,'factory.sqlite'));
  for(const row of database.prepare('SELECT id,document FROM intakes').all())
    database.prepare('UPDATE intakes SET document=? WHERE id=?').run(JSON.stringify({...JSON.parse(String(row.document)),pending:false,
      dashboardDismissedAt:'2026-12-22T10:00:00.000Z',temporalAdmission:{revision:0,workflowId:'delivered',runId:'delivered',routeAttempt:attempt}}),row.id!);
  database.close();
  execFileSync('git',['clone','-q',shop,clone]);
  renameSync(shop,away);
  const refuse=()=>{
    const refused=run(clone,'setup','sync');
    assert.equal(refused.status,1,refused.all);
    assert.match(refused.err,/cannot tell that .*clone is the folder of project shop that was at .*shop: its Git directory has no record.*crucible project remove shop/s);
  };
  refuse();
  // Goals of its own under another ID do not make the clone the first folder.
  withStore(store=>ensureTemporalRoute(store,{...store.project('shop'),id:'shop-2',repo:clone}),false);
  refuse();
  assert.deepEqual(projects(),[{id:'shop',repo:shop},{id:'shop-2',repo:clone}]);
  // The renamed folder itself brings its record along.
  assert.equal(run(away,'setup','sync').status,0);
  assert.deepEqual(projects(),[{id:'shop',repo:away},{id:'shop-2',repo:clone}]);
});

test('a linked worktree is the same project as its repository, and a ticket\'s worktree never takes the project (#1045)',t=>{
  const {root,state,run,folder,init,projects,withStore}=fixture(t);
  const shop=folder('shop'),linked=join(root,'linked');
  assert.equal(init(shop).status,0);
  execFileSync('git',['worktree','add','-q','-b','side',linked],{cwd:shop});
  assert.equal(run(linked,'init').status,0);
  withStore(store=>{
    const worktree={...store.project('shop'),repo:linked};
    ensureTemporalRoute(store,worktree);
    store.registerProject(worktree);
  },false);
  assert.match(run(shop,'setup','status').out,/registered for .*linked, another worktree of this repository.*crucible setup sync/);
  assert.equal(run(shop,'setup','sync').status,0);
  assert.deepEqual(projects(),[{id:'shop',repo:shop}]);
  // The project was last used in the linked worktree, which is gone now. A goal that is still open works in the main folder.
  withStore(store=>{
    store.createIntake('shop','Add a cart.',{backend:null,project:store.project('shop')});
    store.registerProject({...store.project('shop'),repo:linked});
  },false);
  execFileSync('git',['worktree','remove','--force',linked],{cwd:shop});
  const back=run(shop,'setup','sync');
  assert.equal(back.status,0,back.err);
  assert.deepEqual(projects(),[{id:'shop',repo:shop}]);

  const ticket=join(state,'worktrees','ticket','work');
  execFileSync('git',['worktree','add','-q','-b','ticket',ticket],{cwd:shop});
  const taken=run(ticket,'setup','sync');
  assert.equal(taken.status,1,taken.all);
  assert.match(taken.err,/is a worktree of one of Crucible's tickets/);
  assert.doesNotMatch(run(ticket,'setup','status').out,/run crucible setup sync in it/);
  assert.deepEqual(projects(),[{id:'shop',repo:shop}]);
});

test('a goal that has not finished stops the move and is named with the command that ends it (#1045)',t=>{
  const {root,run,folder,init,projects,withStore}=fixture(t);
  const shop=folder('shop'),webshop=join(root,'webshop');
  assert.equal(init(shop).status,0);
  const goal=withStore(store=>{
    ensureTemporalRoute(store,store.project('shop'));
    return store.createIntake('shop','Add a cart.',{backend:null,project:store.project('shop')}).id;
  },false);
  renameSync(shop,webshop);
  const sync=run(webshop,'setup','sync');
  assert.equal(sync.status,1,sync.all);
  assert.ok(sync.err.includes(`${goal} is planning: crucible cancel --intake ${goal}`),sync.err);
  assert.match(sync.err,/Rename the folder back, let them finish or end them, then rename it again/);
  assert.deepEqual(projects(),[{id:'shop',repo:shop}]);
});

test('a listening scope names a registered project and goal, and a folder name leads to the ID (#1046)',t=>{
  const {root,state,run,folder,init,withStore}=fixture(t);
  const shop=folder('my-shop'),other=folder('other');
  assert.equal(init(shop,'--id','storefront').status,0);
  assert.equal(init(other).status,0);
  const goal=withStore(store=>store.createIntake('other','Add a cart.',{backend:null,project:store.project('other')}).id,false);
  const wrong=/No registered project has the ID my-shop\. The folder my-shop is project storefront\. Registered: storefront \(.*my-shop\), other \(.*other\)\./;
  const install=(...args:string[])=>run(root,'superagent','install','scout','--tool','claude','--keep-skill',...args);
  for(const refused of [install('--project','my-shop'),run(root,'watch','register','--name','hook','--project','my-shop','--wake','wait')]){
    assert.equal(refused.status,1,refused.all);
    assert.match(refused.err,wrong);
  }
  const scope=()=>{
    const queue=new WatchQueue(state);
    try{return queue.list().map(({name,project,goal:only})=>({name,project,goal:only}));}finally{queue.close();}
  };
  assert.deepEqual(scope(),[]);
  const installed=install('--project','storefront');
  assert.equal(installed.status,0,installed.err);
  for(const [args,reason] of [[['--project','my-shop'],wrong],[['--goal','nothing'],/No goal has the ID nothing\. crucible status lists/],
    ...[['--project','storefront','--goal',goal],['--goal',goal]].map(args=>[args,new RegExp(`Goal ${goal} belongs to project other, not storefront`)] as const)] as const){
    const refused=run(root,'superagent','scope','scout',...args);
    assert.equal(refused.status,1,refused.all);
    assert.match(refused.err,reason);
  }
  for(const grant of ['owner','start']){
    const refused=run(root,'superagent','permissions','scout','--grant',grant,'--project','my-shop');
    assert.equal(refused.status,1,refused.all);
    assert.match(refused.err,wrong);
  }
  assert.deepEqual(scope(),[{name:'scout',project:'storefront',goal:undefined}]);
  assert.equal(run(root,'superagent','scope','scout','--project','other').status,0);
  assert.equal(run(root,'superagent','scope','scout','--goal',goal).status,0);
  assert.deepEqual(scope(),[{name:'scout',project:'other',goal}]);
  assert.match(run(root,'superagent','scope','scout','--project','storefront').err,/belongs to project other, not storefront\. Add --any-goal/);
  assert.equal(run(root,'superagent','scope','scout','--project','storefront','--any-goal').status,0);
  assert.deepEqual(scope(),[{name:'scout',project:'storefront',goal:undefined}]);
});

test('the dashboard names a project by the ID that commands take (#1046)',async t=>{
  const {state,folder,init}=fixture(t);
  assert.equal(init(folder('my-shop'),'--id','storefront').status,0);
  assert.deepEqual((await dashboard(state)).projects.map(({id,name})=>({id,name})),[{id:'storefront',name:'storefront'}]);
  assert.equal(projectLabel({id:'repo-0123456789abcdef',repo:join('work','my-shop'),targetSource:'checkout'}),'my-shop (repo-0123456789abcdef)',
    'a generated ID says nothing on its own');
});

test('a free project ID counts up past every taken one',()=>{
  assert.equal(freeProjectId('app',[]),'app');
  assert.equal(freeProjectId('app',[{id:'app'},{id:'app-2'},{id:'shop'}]),'app-3');
});
