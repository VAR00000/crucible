import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {rememberState,repositoryState} from '../src/project/startup.ts';
import {dashboardCredentials,legacyDashboardCredentials} from '../src/platform/dashboard-auth.ts';
import {factoryHome,StateHomeConflict,stateIdentity} from '../src/platform/state-home.ts';
import {migrateStateHome,startupStateHome,stateMigrationChecks,type StateMigrationChecks} from '../src/install/state-migration.ts';
import type {Project} from '../src/project/project.ts';
const queueModule:string='../src/temporal/worker-queue.mjs';
const {factoryTaskQueue}=await import(queueModule) as {factoryTaskQueue(state:string):string};
const evidenceModule:string='../src/temporal/evidence-references.mjs';
const {evidenceReferences}=await import(evidenceModule) as {evidenceReferences(identity:object,outcome:object,options:object):unknown};

const git=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',...args],
 {cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
const idle:StateMigrationChecks={runningGoals:async()=>[],processes:()=>[]};
const key=(path:string)=>path.replace(/\\/g,'/').toLowerCase();

/** A scratch %LOCALAPPDATA% holding a Herdr Factory state with a routed repository, factory worktrees and dashboard credentials. */
async function legacyHome(t:TestContext){
 const root=mkdtempSync(join(tmpdir(),'hf-state-migration-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const localAppData=join(root,'Local'),legacy=join(localAppData,'herdr-factory'),current=join(localAppData,'crucible');
 mkdirSync(legacy,{recursive:true});
 const repo=join(root,'project');mkdirSync(repo);
 git(repo,'init','-q','-b','main');writeFileSync(join(repo,'README.md'),'demo\n');git(repo,'add','-A');git(repo,'commit','-qm','initial');
 const store=new FactoryStore(join(legacy,'factory.sqlite'));
 const project:Project={id:'demo',repo,target:'main',checks:[{name:'test',executable:'node',args:['--version'],kind:'test'}]};
 ensureTemporalRoute(store,project);
 const route=store.temporalRouteForRepository(repo)!;
 store.close();
 await rememberState(repo,legacy);
 const worktree=join(legacy,'worktrees','job-1','work'),artifact=join(legacy,'native','intake-1','artifacts','temporal-1','job-2','work');
 git(repo,'worktree','add','-q','-b','factory/job-1',worktree);
 git(repo,'worktree','add','-q','-b','factory/job-2',artifact);
 writeFileSync(join(worktree,'progress.txt'),'uncommitted work\n');
 mkdirSync(join(legacy,'instructions'));writeFileSync(join(legacy,'instructions','orchestrator.md'),'rules\n');
 writeFileSync(join(legacy,'config.json'),'{"version":1}\n');
 const credentials=legacyDashboardCredentials(legacy,localAppData);
 mkdirSync(credentials);writeFileSync(join(credentials,'owner-key'),'secret');writeFileSync(join(credentials,'sessions.json'),'{"phone":1}');
 return {localAppData,legacy,current,repo,worktree,artifact,route,credentials,identity:realpathSync.native(legacy)};
}

test('the first start moves herdr-factory to crucible and keeps state, worktrees, ownership and dashboard sessions working',async t=>{
 const home=await legacyHome(t);
 const queue=factoryTaskQueue(home.route.state),cookieDirectory=dashboardCredentials(home.legacy,home.localAppData);
 assert.equal(cookieDirectory,home.credentials,'before the move the old credential directory is used');
 const result=await migrateStateHome(home.localAppData,idle);
 assert.deepEqual([result.status,result.state,result.warnings],['migrated',home.current,[]]);
 assert.equal(factoryHome(home.localAppData),home.current);

 // Everything moved in one rename; the old path is a junction, so recorded absolute paths still resolve.
 assert.ok(lstatSync(home.legacy).isSymbolicLink());
 assert.equal(realpathSync.native(home.legacy).toLowerCase(),realpathSync.native(home.current).toLowerCase());
 assert.equal(readFileSync(join(home.current,'instructions','orchestrator.md'),'utf8'),'rules\n');
 assert.equal(readFileSync(join(home.current,'config.json'),'utf8'),'{"version":1}\n');
 assert.equal(readFileSync(join(home.legacy,'worktrees','job-1','work','progress.txt'),'utf8'),'uncommitted work\n');

 // Git knows the worktrees at their new place, and they still work through the old path.
 const listed=git(home.repo,'worktree','list','--porcelain').split('\n').filter(line=>line.startsWith('worktree ')).map(line=>key(line.slice(9)));
 const moved=[join(home.current,'worktrees','job-1','work'),join(home.current,'native','intake-1','artifacts','temporal-1','job-2','work')];
 for(const path of moved)assert.ok(listed.includes(key(realpathSync.native(path))),`${path} in ${listed.join(', ')}`);
 assert.match(git(moved[0]!,'status','--porcelain'),/progress\.txt/);
 assert.equal(git(home.worktree,'rev-parse','--abbrev-ref','HEAD'),'factory/job-1');
 assert.equal(git(home.repo,'worktree','list').includes('prunable'),false);

 // The state keeps its identity: the repository route, its task queue and the dashboard credentials are unchanged.
 assert.equal(stateIdentity(home.current),home.identity);
 const store=new FactoryStore(join(home.current,'factory.sqlite'));
 try{
  const route=store.temporalRouteForRepository(home.repo);
  assert.deepEqual(route,home.route);
  assert.equal(factoryTaskQueue(route!.state),queue);
  assert.deepEqual(store.projects().map(project=>project.id),['demo']);
 }finally{store.close();}
 const credentials=dashboardCredentials(home.current,home.localAppData);
 assert.match(credentials,/crucible-dashboard-[0-9a-f]{24}$/);
 assert.equal(credentials.slice(-24),home.credentials.slice(-24));
 assert.equal(existsSync(home.credentials),false);
 assert.equal(readFileSync(join(credentials,'sessions.json'),'utf8'),'{"phone":1}');

 // Starting in the repository finds the state where it lives now, not through the junction.
 assert.equal(key(await repositoryState(home.repo,join(home.localAppData,'elsewhere'))),key(realpathSync.native(home.current)));

 // Later starts find crucible and leave it alone.
 assert.equal((await migrateStateHome(home.localAppData,{runningGoals:async()=>{throw Error('not asked');},processes:()=>['not asked']})).status,'current');
});

test('a running goal, a Factory process or an unverifiable Temporal keeps the old directory in use, untouched',async t=>{
 const home=await legacyHome(t);
 const refusals:[StateMigrationChecks,RegExp][]=[
  [{runningGoals:async()=>[{workflowId:'goal-7'}],processes:()=>[]},/1 goal\(s\) still running: goal-7/],
  [{runningGoals:async()=>[],processes:()=>['node.exe (PID 42)']},/Factory processes still use it: node\.exe \(PID 42\)/],
  [{runningGoals:async()=>{throw Error('connection refused');},processes:()=>[]},/running goals could not be verified \(connection refused\)/],
 ];
 for(const [checks,reason] of refusals){
  const result=await migrateStateHome(home.localAppData,checks);
  assert.equal(result.status,'legacy');
  assert.equal(result.state,home.legacy);
  assert.match(result.reason!,reason);
  assert.equal(existsSync(home.current),false);
  assert.equal(lstatSync(home.legacy).isSymbolicLink(),false);
  assert.equal(existsSync(join(home.legacy,'state-identity.json')),false);
  assert.equal(factoryHome(home.localAppData),home.legacy,'the old directory stays the home');
 }
 assert.equal(dashboardCredentials(home.legacy,home.localAppData),home.credentials,'the old credential directory is still read');
});

test('a failed move or link leaves everything in the old directory, which stays in use',async t=>{
 const home=await legacyHome(t);
 const denied=await migrateStateHome(home.localAppData,idle,{rename:()=>{throw Object.assign(Error('busy'),{code:'EBUSY'});}});
 assert.equal(denied.status,'legacy');
 assert.match(denied.reason!,/could not be moved \(EBUSY\)/);
 assert.equal(existsSync(join(home.legacy,'state-identity.json')),false);
 assert.equal(existsSync(home.current),false);

 const unlinked=await migrateStateHome(home.localAppData,idle,{link:()=>{throw Object.assign(Error('denied'),{code:'EPERM'});}});
 assert.equal(unlinked.status,'legacy');
 assert.match(unlinked.reason!,/could not be linked/);
 assert.equal(existsSync(home.current),false);
 assert.equal(lstatSync(home.legacy).isDirectory(),true);
 assert.equal(existsSync(join(home.legacy,'state-identity.json')),false);
 assert.equal(readFileSync(join(home.legacy,'worktrees','job-1','work','progress.txt'),'utf8'),'uncommitted work\n');
 assert.equal(git(home.worktree,'rev-parse','--abbrev-ref','HEAD'),'factory/job-1');
 assert.equal(existsSync(home.credentials),true);
 const store=new FactoryStore(join(home.legacy,'factory.sqlite'));
 try{assert.deepEqual(store.temporalRouteForRepository(home.repo),home.route);}finally{store.close();}
});

test('without any home the Crucible directory is used and nothing is migrated',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-state-fresh-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 assert.equal(factoryHome(root),join(root,'crucible'));
 assert.deepEqual(await migrateStateHome(root,idle),{status:'fresh',state:join(root,'crucible'),warnings:[]});
});

test('the real checks find a process naming the old directory and read open goals from its store',{skip:process.platform!=='win32'&&'Windows process inventory'},async t=>{
 const home=await legacyHome(t);
 const checks=stateMigrationChecks();
 assert.deepEqual(await checks.runningGoals(home.legacy),[],'a state without Temporal work has no open goal');
 const holder=spawn(process.execPath,['-e','setTimeout(()=>{},60000)',join(home.legacy,'factory.sqlite')],{stdio:'ignore',windowsHide:true});
 t.after(()=>holder.kill());
 await new Promise(done=>holder.once('spawn',done));
 const sibling=spawn(process.execPath,['-e','setTimeout(()=>{},60000)',home.legacy+'-dashboard-0123'],{stdio:'ignore',windowsHide:true});
 t.after(()=>sibling.kill());
 await new Promise(done=>sibling.once('spawn',done));
 const users=await checks.processes(home.legacy);
 assert.ok(users.some(line=>line.includes(`PID ${holder.pid}`)),users.join('; '));
 assert.ok(!users.some(line=>line.includes(`PID ${sibling.pid}`)),'a sibling directory with the same prefix is not the state');
 const result=await migrateStateHome(home.localAppData,checks);
 assert.equal(result.status,'legacy');
 assert.match(result.reason!,new RegExp(`PID ${holder.pid}`));
});

test('a move interrupted between the rename and the junction is resumed from the identity marker',async t=>{
 const home=await legacyHome(t);
 // What the migration leaves when it stops right after the directory rename.
 writeFileSync(join(home.legacy,'state-identity.json'),JSON.stringify({legacy:home.identity,from:home.legacy}));
 renameSync(home.legacy,home.current);
 assert.equal(factoryHome(home.localAppData),home.current);
 const result=await migrateStateHome(home.localAppData,idle);
 assert.deepEqual([result.status,result.warnings],['migrated',[]]);
 assert.ok(lstatSync(home.legacy).isSymbolicLink());
 assert.equal(git(home.worktree,'rev-parse','--abbrev-ref','HEAD'),'factory/job-1');
 const listed=git(home.repo,'worktree','list','--porcelain');
 assert.ok(key(listed).includes(key(realpathSync.native(join(home.current,'worktrees','job-1','work')))),listed);
 assert.equal(existsSync(home.credentials),false);
 assert.equal(readFileSync(join(dashboardCredentials(home.current,home.localAppData),'sessions.json'),'utf8'),'{"phone":1}');
 assert.equal((await migrateStateHome(home.localAppData,idle)).status,'current','a completed move is not repeated');
});

test('two independent homes, or an old path linked elsewhere, are refused before either store is used',async t=>{
 const home=await legacyHome(t);
 mkdirSync(home.current);writeFileSync(join(home.current,'config.json'),'{}');
 assert.throws(()=>factoryHome(home.localAppData),StateHomeConflict);
 await assert.rejects(migrateStateHome(home.localAppData,idle),StateHomeConflict);
 await assert.rejects(startupStateHome(home.localAppData,()=>{}),StateHomeConflict);
 assert.equal(lstatSync(home.legacy).isSymbolicLink(),false,'nothing was moved');

 const elsewhere=join(home.localAppData,'elsewhere');
 renameSync(home.legacy,elsewhere);symlinkSync(elsewhere,home.legacy,'junction');
 writeFileSync(join(home.current,'state-identity.json'),JSON.stringify({legacy:home.identity,from:home.legacy}));
 assert.throws(()=>factoryHome(home.localAppData),/links to .*elsewhere/);
 await assert.rejects(migrateStateHome(home.localAppData,idle),StateHomeConflict);
});

test('the starting CLI does not count as a process using the old home',async t=>{
 const home=await legacyHome(t);
 const self=4242;
 const checks=stateMigrationChecks({self,
  inspect:()=>[{kind:'orchestrator',state:home.legacy,pid:self,name:'Orchestrator'},{kind:'dashboard',state:home.legacy,pid:77}],
  naming:()=>[{pid:self,name:'node.exe'},{pid:78,name:'hc.exe'}]});
 assert.deepEqual(await checks.processes(home.legacy),['dashboard (PID 77)','hc.exe (PID 78)']);
 const alone=stateMigrationChecks({self,inspect:()=>[{kind:'orchestrator',state:home.legacy,pid:self}],naming:()=>[{pid:self,name:'node.exe'}]});
 assert.deepEqual(await alone.processes(home.legacy),[]);
});

test('evidence recorded under the old home stays available after the move, and nested links stay refused',async t=>{
 const home=await legacyHome(t);
 // Windows records may differ in case from the directory; Linux paths are case-sensitive.
 const recordedRoot=join(process.platform==='win32'?home.identity.toLowerCase():home.identity,'native','intake-1','artifacts','temporal-1');
 const author=join(home.identity,'native','intake-1','artifacts','temporal-1','job-2'),verifier=join(author,'verify');
 mkdirSync(verifier,{recursive:true});
 mkdirSync(join(home.localAppData,'outside'));
 symlinkSync(join(home.localAppData,'outside'),join(author,'linked'),'junction');
 assert.equal((await migrateStateHome(home.localAppData,idle)).status,'migrated');
 const references=evidenceReferences({workflowId:'w',runId:'r'},{directory:author,verification:{status:'passed',directory:verifier},
  repairHistory:{attempts:[{sequence:1,directory:join(author,'linked')}]}},{artifactRoot:recordedRoot}) as any;
 assert.equal(references.author.available,true,JSON.stringify(references.author));
 assert.equal(references.verification.artifact.available,true);
 assert.equal(key(references.author.directory),key(join(realpathSync.native(home.current),'native','intake-1','artifacts','temporal-1','job-2')));
 assert.equal(references.repairHistory?.attempts?.[0]?.author?.available??references.attempts?.[0]?.author?.available,false,'a link inside the artifacts is still refused');
});

test('a second migration waits its turn: a live lock holder blocks it, a stale lock does not',async t=>{
 const home=await legacyHome(t);
 const lock=join(home.localAppData,'crucible-migration.lock');
 mkdirSync(lock);writeFileSync(join(lock,'owner.json'),JSON.stringify({pid:process.pid,identity:processIdentity(process.pid)}));
 const blocked=await migrateStateHome(home.localAppData,idle);
 assert.equal(blocked.status,'legacy');
 assert.match(blocked.reason!,/another start is moving it \(PID \d+\)/);
 assert.equal(existsSync(join(home.legacy,'state-identity.json')),false,'no marker is written without the lock');
 assert.equal(existsSync(home.current),false);
 writeFileSync(join(lock,'owner.json'),JSON.stringify({pid:process.pid,identity:'0'}));
 assert.equal((await migrateStateHome(home.localAppData,idle)).status,'migrated','a lock whose holder is gone is taken over');
 assert.equal(existsSync(lock),false,'the lock is released');
});
