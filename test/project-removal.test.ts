import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {formatRemovalPreview,previewProjectRemoval,removeProject,RemovalRefused,treeBytes,treeConcurrency} from '../src/install/project-removal.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {FactoryStore} from '../src/store.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {fixtureGit,limits} from './superagent-fixture.ts';
import {execFileSync,spawnSync} from 'node:child_process';

const DOOMED='doomed-project',KEEPER='keeper-project';

/** Every value of every row of every table of a database, found at run time so a table added later is covered. */
function referencing(file:string,needles:string[],skip:string[]=[]){
  const db=new DatabaseSync(file,{readOnly:true}),found:string[]=[];
  try{
    for(const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as {name:string}[]){
      if(skip.includes(name))continue;
      for(const row of db.prepare(`SELECT * FROM "${name}"`).all()){
        const text=JSON.stringify(Object.values(row),(_key,value)=>typeof value==='bigint'?String(value):value);
        for(const needle of needles)if(text.includes(needle))found.push(`${name}: ${needle}`);
      }
    }
  }finally{db.close();}
  return found;
}
const rowCounts=(file:string)=>{
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    return Object.fromEntries((db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as {name:string}[])
      .map(({name})=>[name,Number((db.prepare(`SELECT count(*) AS n FROM "${name}"`).get() as {n:number}).n)]));
  }finally{db.close();}
};

test('removing a project deletes every record of it and its goals, and leaves a second project on the same repository untouched',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-remove-'));
  const {repo,git}=fixtureGit(state);
  writeFileSync(join(repo,'crucible.json'),'{}');
  git('add','--','crucible.json');git('commit','-m','Add project file');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{try{store.close();}catch{/* Closed by the test. */}});
  const register=(id:string)=>{const project={id,repo,target:'main',checks:[]};store.registerProject(project);return project;};
  const doomed=register(DOOMED),keeper=register(KEEPER);
  const worktree=(job:string,commit:boolean)=>{
    const path=join(state,'worktrees',job,'work'),branch='factory/'+job;
    mkdirSync(join(state,'worktrees',job),{recursive:true});
    git('worktree','add','-b',branch,path,'main');
    if(commit){
      writeFileSync(join(path,job+'.txt'),job);
      spawnSync('git',['-C',path,'add','.'],{windowsHide:true});
      spawnSync('git',['-C',path,'-c','user.name=F','-c','user.email=f@example.invalid','commit','-m','Candidate '+job],{windowsHide:true});
    }
    return {path,branch,base:'main'};
  };
  const goal=(project:typeof doomed,text:string)=>{
    const intake=store.createIntake(project.id,text,{project,backend:null});
    const evidence=join(state,'native',intake.id,'artifacts','run','assignment-'+intake.id.slice(0,8));
    mkdirSync(evidence,{recursive:true});writeFileSync(join(evidence,'result.json'),'{"fixture":true}');
    return intake;
  };
  const job=(project:typeof doomed,commit:boolean)=>{
    const accepted=store.accept({project:project.id,outcome:'Change '+project.id,acceptance:['It works.'],dependencies:[]});
    const workspace=worktree(accepted.id,commit);
    return store.update(accepted.id,accepted.revision,'delivered',{phase:'Delivered',workspace});
  };
  const finished=goal(doomed,'Retired work.'),open=goal(doomed,'Still planning.');
  store.updateIntake(finished.id,finished.revision,{dashboardDismissedAt:new Date().toISOString()});
  const doomedJob=job(doomed,true),keeperJob=job(keeper,true);
  const keeperGoal=goal(keeper,'Keeper work.');
  store.updateIntake(keeperGoal.id,keeperGoal.revision,{dashboardDismissedAt:new Date().toISOString()});
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>queue.close());
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const token='sa_'+'b'.repeat(43);
  queue.installSuperagent({...limits,name:'lookout',credential:'c',tokenHash:hashSuperagentToken(token),tool:'claude',project:DOOMED});
  queue.installSuperagent({...limits,name:'wide',credential:'c2',tokenHash:hashSuperagentToken('sa_'+'c'.repeat(43)),tool:'claude'});
  queue.superagents.permissions('wide',['owner'],[],{project:DOOMED});
  queue.superagents.permissions('wide',['owner'],[],{project:KEEPER});
  const time=new Date().toISOString();
  const hold=(project:string,goalId:string)=>({key:'hold-'+goalId,hold:goalId,holdType:'ticket' as const,
    event:{kind:'needs-owner' as const,project,goal:goalId,ticket:null,reason:'A ruling is needed.'}});
  queue.observe({time,complete:true,active:[open.id,keeperGoal.id],uncertain:[],candidates:[hold(DOOMED,open.id),hold(KEEPER,keeperGoal.id)],
    goals:{[open.id]:{project:DOOMED,ticket:null},[keeperGoal.id]:{project:KEEPER,ticket:null}}});
  const finishedOnly=async()=>true;
  const options={finished:finishedOnly};

  // A goal still planning refuses the removal and names the command that ends it.
  const preview=await previewProjectRemoval(state,store,DOOMED,options);
  assert.deepEqual(preview.blocking.map(item=>[item.id,item.state,item.end]),[[open.id,'planning',`crucible cancel --intake ${open.id}`]]);
  assert.match(formatRemovalPreview(preview),/Refused until these goals end/);
  await assert.rejects(removeProject(state,store,DOOMED,options),(error:Error)=>error instanceof RemovalRefused&&error.message.includes(`crucible cancel --intake ${open.id}`));
  assert.equal(store.projects().length,2,'a refused removal changes nothing');
  store.updateIntake(open.id,open.revision,{dashboardDismissedAt:new Date().toISOString()});
  queue.observe({time:new Date(Date.now()+1000).toISOString(),complete:true,active:[keeperGoal.id],uncertain:[],candidates:[hold(KEEPER,keeperGoal.id)],
    goals:{[keeperGoal.id]:{project:KEEPER,ticket:null}}});

  // Commits only on a branch to be removed need their own confirmation.
  const second=await previewProjectRemoval(state,store,DOOMED,options);
  assert.deepEqual(second.blocking,[]);
  assert.deepEqual(second.unlanded.map(item=>item.branch),['factory/'+doomedJob.id]);
  assert.deepEqual(second.removes.branches,['factory/'+doomedJob.id]);
  assert.deepEqual(second.identities.map(item=>item.name),['lookout']);
  assert.deepEqual(second.removes.grants,[{identity:'wide',kind:'owner'}]);
  assert.ok(second.removes.queuedEvents>=1);
  assert.match(formatRemovalPreview(second),/--discard-unlanded/);
  await assert.rejects(removeProject(state,store,DOOMED,options),/--discard-unlanded/);
  await assert.rejects(removeProject(state,store,DOOMED,{...options,discardUnlanded:true,removeIdentities:['wide']}),/not a superagent identity scoped only/);

  const keeperBefore={factory:rowCounts(join(state,'factory.sqlite')),keeperRows:referencing(join(state,'factory.sqlite'),[KEEPER,keeperGoal.id,keeperJob.id]).length,
    queue:referencing(join(state,'watcher','queue.sqlite'),[KEEPER],['watch_superagent_log','watch_log']).length};
  const result=await removeProject(state,store,DOOMED,{...options,discardUnlanded:true,removeIdentities:['lookout']});
  assert.equal(result.backups.length,2);
  for(const backup of result.backups)assert.ok(existsSync(backup));
  assert.deepEqual(result.identitiesRemoved,['lookout']);

  // No row of any table of either database names the project, its goals or its assignments.
  const needles=[DOOMED,finished.id,open.id,doomedJob.id];
  assert.deepEqual(referencing(join(state,'factory.sqlite'),needles),[]);
  // The action log and the watcher's rolling diagnostic log keep their history of the project, as the issue asks for the action log.
  assert.deepEqual(referencing(join(state,'watcher','queue.sqlite'),needles,['watch_superagent_log','watch_log']),[]);
  const log=JSON.stringify(queue.superagents.log());
  assert.match(log,/project remove/,'the action log keeps the removal');
  assert.equal(store.projects().some(item=>item.id===DOOMED),false);
  const wide=queue.superagents.get('wide');
  assert.deepEqual(wide.ownerProjects,[KEEPER]);

  // The disk: the project's evidence, worktree and branch are gone; the repository and the other project are not touched.
  assert.equal(existsSync(join(state,'native',finished.id)),false);
  assert.equal(existsSync(join(state,'worktrees',doomedJob.id)),false);
  const branches=spawnSync('git',['-C',repo,'branch','--format=%(refname:short)'],{encoding:'utf8',windowsHide:true}).stdout.split(/\r?\n/);
  assert.ok(!branches.includes('factory/'+doomedJob.id));
  assert.ok(branches.includes('main')&&branches.includes('factory/'+keeperJob.id));
  assert.ok(existsSync(join(repo,'crucible.json')));
  assert.ok(existsSync(join(state,'worktrees',keeperJob.id,'work',keeperJob.id+'.txt')));
  assert.ok(existsSync(join(state,'native',keeperGoal.id)));
  assert.equal(store.project(KEEPER).id,KEEPER);
  assert.equal(referencing(join(state,'factory.sqlite'),[KEEPER,keeperGoal.id,keeperJob.id]).length,keeperBefore.keeperRows);
  assert.equal(referencing(join(state,'watcher','queue.sqlite'),[KEEPER],['watch_superagent_log','watch_log']).length,keeperBefore.queue);
  assert.ok(readFileSync(join(repo,'crucible.json'),'utf8'));

  // Running it again finishes cleanly, and the same ID registers again as a new project.
  await assert.rejects(removeProject(state,store,DOOMED,options),/not registered/);
  store.registerProject({id:DOOMED,repo,target:'main',checks:[]});
  assert.deepEqual(store.intakes(DOOMED),[]);
  assert.deepEqual(store.list(DOOMED),[]);
});

test('a branch, worktree or folder that another project of the same repository uses is detected and kept',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-remove-shared-'));
  const {repo,git}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>store.close());
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  for(const id of [DOOMED,KEEPER])store.registerProject({id,repo,target:'main',checks:[]});
  const path=join(state,'worktrees','shared','work');
  mkdirSync(join(state,'worktrees','shared'),{recursive:true});
  git('worktree','add','-b','factory/shared',path,'main');
  const artifacts=join(state,'artifacts-shared');
  mkdirSync(artifacts);writeFileSync(join(artifacts,'note.txt'),'shared');
  const workspace={path,branch:'factory/shared',base:'main'};
  for(const project of [DOOMED,KEEPER]){
    const accepted=store.accept({project,outcome:'Shared '+project,acceptance:['x'],dependencies:[]});
    store.update(accepted.id,accepted.revision,'delivered',{phase:'Delivered',workspace,artifactDirectory:artifacts});
  }
  const preview=await previewProjectRemoval(state,store,DOOMED,{finished:async()=>true});
  assert.deepEqual(preview.removes.branches,[]);
  assert.deepEqual(preview.removes.worktrees,[]);
  assert.deepEqual(preview.removes.evidence,[]);
  assert.ok(preview.keeps.shared.some(item=>item.kind==='branch'&&item.item==='factory/shared'),JSON.stringify(preview.keeps.shared));
  assert.ok(preview.keeps.shared.some(item=>item.item===artifacts));
  await removeProject(state,store,DOOMED,{finished:async()=>true});
  assert.ok(existsSync(join(path,'.git')),'the shared worktree stays');
  assert.ok(existsSync(join(artifacts,'note.txt')),'the shared folder stays');
  assert.match(spawnSync('git',['-C',repo,'branch','--list','factory/shared'],{encoding:'utf8',windowsHide:true}).stdout,/factory\/shared/);
});

test('a branch that another project delivers to stays and is explained, and the worktree on it goes (#1444)',async t=>{
  for(const how of ['registered','registered in another worktree','registered in a folder that is out of reach','accepted earlier'] as const){
    const state=mkdtempSync(join(tmpdir(),'crucible-remove-delivers-'));
    const {repo,git,store,path,branch,options}=worktreeFixture(t,state,state),keeper={id:KEEPER,repo,target:branch,checks:[]};
    if(how==='registered in another worktree'){keeper.repo=join(state,'linked');git('worktree','add','-b','side',keeper.repo,'main');}
    if(how==='registered in a folder that is out of reach')keeper.repo=join(state,'not-connected');
    if(how==='accepted earlier'){
      // Its goal still names the branch; the project itself has another target by now.
      store.registerProject({...keeper,target:'main'});
      store.createIntake(KEEPER,'Earlier');
      const database=new DatabaseSync(store.filename);
      database.prepare("UPDATE intakes SET document=json_set(document,'$.temporalProject',json(?)) WHERE json_extract(document,'$.project')=?").run(JSON.stringify(keeper),KEEPER);
      database.close();
    }else store.registerProject(keeper);
    const preview=await previewProjectRemoval(state,store,DOOMED,options);
    assert.deepEqual([preview.removes.branches,preview.removes.worktrees.map(item=>item.path)],[[],[path]],how);
    assert.match(formatRemovalPreview(preview),new RegExp(`Kept, project ${KEEPER} delivers to ${how.endsWith('out of reach')?'a branch of this name, and its folder .*not-connected cannot be read now':'it'}: branch ${branch}`),how);
    await removeProject(state,store,DOOMED,options);
    assert.equal(existsSync(path),false,how);
    assert.match(git('branch','--list',branch),/assignment-left/,how);
  }
});

test('a removal interrupted after the records went finishes the folders it still owed when run again',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-remove-resume-'));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>store.close());
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const left=join(state,'native','left-over');
  mkdirSync(left,{recursive:true});writeFileSync(join(left,'evidence.json'),'{}');
  mkdirSync(join(state,'project-removals'));
  writeFileSync(join(state,'project-removals','ghost.json'),JSON.stringify({id:'ghost',startedAt:'now',directories:[left],files:[],runs:[],goals:['left-over']}));
  const result=await removeProject(state,store,'ghost');
  assert.equal(result.resumed,true);
  assert.equal(existsSync(left),false);
  assert.equal(existsSync(join(state,'project-removals','ghost.json')),false);
  await assert.rejects(removeProject(state,store,'ghost'),/not registered/);
});

test('a worktree and branch of a goal that ran on another repository are removed in that repository, and a dirty worktree is refused up front (#69)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-remove-other-repo-'));
  const {repo}=fixtureGit(state);
  const other=join(state,'repo-two');
  mkdirSync(other);
  const git=(...args:string[])=>{
    const result=spawnSync('git',['-c','user.name=F','-c','user.email=f@example.invalid','-C',other,...args],{encoding:'utf8',windowsHide:true});
    assert.equal(result.status,0,result.stderr);
    return result.stdout;
  };
  git('init','-b','main');writeFileSync(join(other,'tracked.txt'),'one');git('add','tracked.txt');git('commit','-m','Initial');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>store.close());
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  store.registerProject({id:DOOMED,repo:other,target:'main',checks:[]});
  const intake=store.createIntake(DOOMED,'Work elsewhere',{project:{id:DOOMED,repo:other,target:'main',checks:[]},backend:null});
  store.updateIntake(intake.id,intake.revision,{dashboardDismissedAt:new Date().toISOString()});
  // An older release registered the project on another repository since: the goal's own capture still names the repository its work ran on.
  const database=new DatabaseSync(store.filename);
  database.prepare('UPDATE projects SET document=? WHERE id=?').run(JSON.stringify({id:DOOMED,repo,target:'main',checks:[]}),DOOMED);
  database.close();
  assert.equal(store.project(DOOMED).repo,repo);
  assert.equal(store.intake(intake.id).temporalProject?.repo,other);
  const assignment='assignment-elsewhere',branch='factory/'+assignment,path=join(state,'worktrees',assignment,'work');
  mkdirSync(join(state,'native',intake.id,'artifacts','run',assignment),{recursive:true});
  mkdirSync(join(state,'worktrees',assignment),{recursive:true});
  git('worktree','add','-b',branch,path,'main');
  const options={finished:async()=>true};
  const preview=await previewProjectRemoval(state,store,DOOMED,options);
  assert.deepEqual(preview.removes.worktrees.map(item=>item.path),[path]);
  assert.deepEqual(preview.removes.branches,[branch]);
  // Uncommitted changes to a tracked file: the preview warns and removal refuses before any step runs, with instructions.
  writeFileSync(join(path,'tracked.txt'),'edited, not committed');
  const dirty=await previewProjectRemoval(state,store,DOOMED,options);
  assert.deepEqual(dirty.removes.dirty.map(item=>[item.path,item.files]),[[path,['tracked.txt']]]);
  assert.match(formatRemovalPreview(dirty),/uncommitted changes[\s\S]*--discard-unlanded/);
  await assert.rejects(removeProject(state,store,DOOMED,options),(error:Error)=>error instanceof RemovalRefused&&/uncommitted changes/.test(error.message)&&/--discard-unlanded/.test(error.message)&&/Nothing was removed/.test(error.message));
  assert.equal(existsSync(join(state,'project-removals')),false,'no journal was written');
  assert.equal(existsSync(path),true);
  assert.equal(store.projects().some(item=>item.id===DOOMED),true);
  // --discard-unlanded also discards the uncommitted changes, through the guarded removal.
  const result=await removeProject(state,store,DOOMED,{...options,discardUnlanded:true});
  assert.deepEqual(result.worktrees,[path]);
  assert.equal(existsSync(path),false);
  assert.equal(git('branch','--list',branch).trim(),'');
});

test('removal deletes the reminders and notes scoped to the project, and keeps and lists those of other scopes that only mention its id (#69)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-remove-mentions-'));
  const {repo}=fixtureGit(state);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>store.close());
  for(const id of ['web','api'])store.registerProject({id,repo,target:'main',checks:[]});
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>queue.close());
  queue.installSuperagent({...limits,name:'webbie',credential:'c',tokenHash:hashSuperagentToken('sa_'+'b'.repeat(43)),tool:'claude',project:'web'});
  queue.installSuperagent({...limits,name:'apibot',credential:'c2',tokenHash:hashSuperagentToken('sa_'+'c'.repeat(43)),tool:'claude',project:'api'});
  queue.superagents.note('webbie','Remember the release train.');
  queue.superagents.note('apibot','check web deploy');
  const at=new Date(Date.now()+3600_000).toISOString();
  queue.superagents.addSchedule({name:'api-reminder',registration:'apibot',at,note:'ask about web again'});
  queue.superagents.addSchedule({name:'web-reminder',registration:'webbie',at,note:'ping'});
  const preview=await previewProjectRemoval(state,store,'web',{finished:async()=>true});
  assert.deepEqual(preview.removes.reminders.map(item=>item.name).sort(),['web-reminder','webbie']);
  assert.ok(preview.mentioned.some(item=>item.name==='apibot'&&item.note==='check web deploy'),JSON.stringify(preview.mentioned));
  assert.match(formatRemovalPreview(preview),/Kept, it mentions the project but belongs to another scope: apibot/);
  await removeProject(state,store,'web',{finished:async()=>true});
  assert.deepEqual(queue.superagents.notes('apibot').map(item=>item.text),['check web deploy'],'another project\'s note stays');
  assert.deepEqual(queue.superagents.schedules().map(item=>item.name),['api-reminder'],'another project\'s reminder stays, the project\'s own goes');
  assert.deepEqual(queue.superagents.notes('webbie'),[]);
});

/** A project whose only goal has finished, with one assignment worktree in a repository whose main branch tracks `tracked.txt` and ignores `dist/`. */
function worktreeFixture(t:{after:(fn:()=>void)=>void},root:string,state:string){
  mkdirSync(state,{recursive:true});
  const {repo,git:inRepo}=fixtureGit(state);
  const git=(...args:string[])=>{
    const result=spawnSync('git',['-c','user.name=F','-c','user.email=f@example.invalid','-C',repo,...args],{encoding:'utf8',windowsHide:true});
    assert.equal(result.status,0,result.stderr);
    return result.stdout;
  };
  void inRepo;
  writeFileSync(join(repo,'tracked.txt'),'one');writeFileSync(join(repo,'.gitignore'),'dist/\n');
  git('add','tracked.txt','.gitignore');git('commit','-m','Tracked');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>store.close());
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  store.registerProject({id:DOOMED,repo,target:'main',checks:[]});
  const intake=store.createIntake(DOOMED,'Work',{project:{id:DOOMED,repo,target:'main',checks:[]},backend:null});
  store.updateIntake(intake.id,intake.revision,{dashboardDismissedAt:new Date().toISOString()});
  const assignment='assignment-left',branch='factory/'+assignment,path=join(state,'worktrees',assignment,'work');
  mkdirSync(join(state,'native',intake.id,'artifacts','run',assignment),{recursive:true});
  mkdirSync(join(state,'worktrees',assignment),{recursive:true});
  git('worktree','add','-b',branch,path,'main');
  void root;
  return {repo,git,store,path,branch,options:{finished:async()=>true}};
}

test('untracked and ignored files in a worktree are listed and refused up front, and --discard-unlanded clears them (#69 review)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-remove-leftovers-'));
  const {git,store,path,branch,options}=worktreeFixture(t,state,state);
  // After hooks run in order: the fixture's store closes first, as Windows cannot delete an open database.
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  mkdirSync(join(path,'dist'));writeFileSync(join(path,'dist','out.js'),'built');
  writeFileSync(join(path,'notes.txt'),'untracked source');
  // Disposable directories are not leftovers.
  mkdirSync(join(path,'node_modules','pkg'),{recursive:true});writeFileSync(join(path,'node_modules','pkg','index.js'),'x');
  mkdirSync(join(path,'src','node_modules'),{recursive:true});writeFileSync(join(path,'src','node_modules','a.js'),'x');writeFileSync(join(path,'src','mine.ts'),'untracked');
  const preview=await previewProjectRemoval(state,store,DOOMED,options);
  assert.deepEqual(preview.removes.leftovers.map(item=>item.path),[path]);
  assert.deepEqual([...preview.removes.leftovers[0]!.files].sort(),['dist/out.js','notes.txt','src/mine.ts']);
  assert.match(formatRemovalPreview(preview),/untracked or ignored files[\s\S]*notes\.txt[\s\S]*--discard-unlanded/);
  await assert.rejects(removeProject(state,store,DOOMED,options),(error:Error)=>error instanceof RemovalRefused&&/untracked or ignored/.test(error.message)&&/--discard-unlanded/.test(error.message)&&/Nothing was removed/.test(error.message));
  assert.equal(existsSync(join(state,'project-removals')),false,'no journal was written');
  assert.equal(existsSync(join(path,'dist','out.js')),true);
  const result=await removeProject(state,store,DOOMED,{...options,discardUnlanded:true});
  assert.deepEqual(result.worktrees,[path]);
  assert.equal(existsSync(path),false);
  assert.equal(git('branch','--list',branch).trim(),'');
});

test('a worktree that lost its .git file inside another git work tree is reported broken and never touches the enclosing repository (#69 review)',async t=>{
  const outer=mkdtempSync(join(tmpdir(),'crucible-remove-enclosing-'));
  const outerGit=(...args:string[])=>{
    const result=spawnSync('git',['-c','user.name=F','-c','user.email=f@example.invalid','-C',outer,...args],{encoding:'utf8',windowsHide:true});
    assert.equal(result.status,0,result.stderr);
    return result.stdout;
  };
  outerGit('init','-b','main');writeFileSync(join(outer,'outer.txt'),'committed');outerGit('add','outer.txt');outerGit('commit','-m','Outer');
  writeFileSync(join(outer,'outer.txt'),'precious uncommitted work');
  const state=join(outer,'state');
  const {store,path,options}=worktreeFixture(t,outer,state);
  // After hooks run in order: the fixture's store closes first, as Windows cannot delete an open database.
  t.after(()=>rmSync(outer,{recursive:true,force:true}));
  rmSync(join(path,'.git'));
  writeFileSync(join(path,'tracked.txt'),'edited');
  const preview=await previewProjectRemoval(state,store,DOOMED,options);
  assert.deepEqual(preview.removes.dirty,[],'the enclosing repository\'s files are never listed');
  assert.deepEqual(preview.removes.leftovers,[]);
  assert.deepEqual(preview.removes.broken.map(item=>item.path),[path]);
  assert.match(formatRemovalPreview(preview),/not a Crucible worktree any more/);
  for(const discardUnlanded of [false,true])
    await assert.rejects(removeProject(state,store,DOOMED,{...options,discardUnlanded}),(error:Error)=>error instanceof RemovalRefused&&/not a Crucible worktree any more/.test(error.message)&&/Nothing was removed/.test(error.message));
  assert.equal(readFileSync(join(outer,'outer.txt'),'utf8'),'precious uncommitted work');
  assert.equal(outerGit('diff','--name-only','HEAD').trim(),'outer.txt');
  assert.equal(existsSync(join(state,'project-removals')),false);
  assert.equal(store.projects().some(item=>item.id===DOOMED),true);
});

test('a project whose worktrees hold only ignored build output is removed end to end (public #75)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-remove-build-output-'));
  const {git,store,path,branch}=worktreeFixture(t,state,state);
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  // The reported project: a compiled one, whose .gitignore lists bin/ and obj/, with no unlanded commits and no tracked changes.
  const exclude=join(git('rev-parse','--path-format=absolute','--git-common-dir').trim(),'info','exclude');
  mkdirSync(join(exclude,'..'),{recursive:true});writeFileSync(exclude,'bin/\nobj/\n');
  for(const dir of ['bin/Debug','obj/Debug'])mkdirSync(join(path,dir),{recursive:true});
  writeFileSync(join(path,'bin','Debug','App.dll'),'built');writeFileSync(join(path,'obj','Debug','App.cache'),'built');
  const preview=await previewProjectRemoval(state,store,DOOMED,{finished:async()=>true});
  assert.deepEqual(preview.unlanded,[],'no unlanded commits');
  assert.deepEqual(preview.removes.dirty,[]);
  assert.deepEqual(preview.removes.leftovers.map(item=>item.path),[path],'the build output is what stands in the way');
  assert.ok(preview.removes.worktrees[0]!.bytes>0);
  // Without the discard flag, removal is refused and nothing is removed.
  await assert.rejects(removeProject(state,store,DOOMED,{finished:async()=>true}),
    (error:Error)=>error instanceof RemovalRefused&&/untracked or ignored files/.test(error.message));
  assert.equal(existsSync(join(path,'bin','Debug','App.dll')),true);
  await removeProject(state,store,DOOMED,{finished:async()=>true,discardUnlanded:true});
  assert.equal(existsSync(path),false,'the worktree and its build output are gone');
  assert.equal(git('branch','--list',branch).trim(),'');
  const after=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
  try{assert.deepEqual(after.projects().map(item=>item.id),[]);}finally{after.close();}
});

test('measuring a large tree yields to the event loop and counts every file (public #75)',async t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-tree-bytes-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  let expected=0;
  for(let folder=0;folder<30;folder++){
    mkdirSync(join(root,'d'+folder,'inner'),{recursive:true});
    for(let file=0;file<20;file++){writeFileSync(join(root,'d'+folder,'f'+file),'x'.repeat(file+1));writeFileSync(join(root,'d'+folder,'inner','g'+file),'yy');expected+=file+1+2;}
  }
  let ticks=0,running=true;
  const ticker=(async()=>{while(running){await new Promise<void>(resolve=>setImmediate(resolve));ticks++;}})();
  const bytes=await treeBytes(root);
  running=false;await ticker;
  assert.equal(bytes,expected);
  assert.ok(ticks>=10,`other work ran while the tree was read (${ticks} turns of the event loop)`);
  assert.equal(await treeBytes(join(root,'missing')),0);
});

test('measuring a tree keeps a shared bound on the entries read at once, however deep and wide it is (#75 review)',async t=>{
  const root=mkdtempSync(join(tmpdir(),'crucible-tree-bound-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  let expected=0;
  // 6 levels of 4 folders each would start thousands of reads at once if every folder fanned out on its own.
  const grow=(path:string,depth:number)=>{
    mkdirSync(path,{recursive:true});
    for(let file=0;file<3;file++){writeFileSync(join(path,'f'+file),'abc');expected+=3;}
    if(depth)for(let child=0;child<4;child++)grow(join(path,'d'+child),depth-1);
  };
  grow(root,5);
  let peak=0,starts=0;
  const bytes=await treeBytes(root,inFlight=>{starts++;peak=Math.max(peak,inFlight);});
  assert.equal(bytes,expected);
  assert.ok(starts>1000,`the whole tree was visited (${starts})`);
  assert.ok(peak>1&&peak<=treeConcurrency,`at most ${treeConcurrency} entries in flight, saw ${peak}`);
});

test('a second removal of a project that is being removed is refused, and the lock is released afterwards (#75 review)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-remove-lock-'));
  const {store,path,options}=worktreeFixture(t,state,state);
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const first=removeProject(state,store,DOOMED,options);
  const second=removeProject(state,store,DOOMED,options);
  await assert.rejects(second,(error:Error)=>error instanceof RemovalRefused&&/already running/.test(error.message));
  const result=await first;
  assert.equal(result.project,DOOMED);
  assert.equal(existsSync(path),false);
  // Done: the lock is gone, so the next call gets the ordinary answer.
  await assert.rejects(removeProject(state,store,DOOMED,options),(error:Error)=>error instanceof RemovalRefused&&/not registered/.test(error.message));
});

test('a project being removed takes no new work from another connection, so every accepted goal is kept or backed up (#1441)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-remove-accept-'));
  const {store,options}=worktreeFixture(t,state,state),other=new FactoryStore(store.filename);
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  // Closed before the fixture deletes the folder: Windows deletes no open file.
  try{
    const project=other.project(DOOMED),accepted:string[]=[],refused:string[]=[];
    let running=true;
    const removal=removeProject(state,store,DOOMED,options).finally(()=>{running=false;});
    while(running){
      for(const add of [()=>other.createIntake(DOOMED,'Late goal').id,()=>other.createIntake(DOOMED,'Late plan',{project,backend:null}).id,
        ()=>other.accept({project:DOOMED,outcome:'Late work',acceptance:['It works.'],dependencies:[]}).id]){
        if(!running)break;
        try{accepted.push(add());}catch(error){refused.push((error as Error).message);}
      }
      await new Promise(done=>setTimeout(done,2));
    }
    const result=await removal;
    assert.ok(refused.some(text=>/is being removed right now, so it takes no new work/.test(text)),refused[0]);
    const backup=new DatabaseSync(result.backups[0]!,{readOnly:true});
    try{
      for(const id of accepted)assert.ok(backup.prepare('SELECT 1 FROM intakes WHERE id=? UNION SELECT 1 FROM jobs WHERE id=?').get(id,id),'a goal is gone without a copy');
    }finally{backup.close();}
    // The lock is gone with the removal: the project can be registered and used again.
    other.registerProject(project);
    assert.ok(other.createIntake(DOOMED,'New goal').id);
  }finally{other.close();}
});

test('work that an older Crucible process adds during the removal survives with the records of the project (#1441)',async t=>{
  for(const moment of ['before the first deletion','after the worktrees went'] as const){
    const state=mkdtempSync(join(tmpdir(),'crucible-remove-old-process-'));
    const {store,path,options}=worktreeFixture(t,state,state);
    t.after(()=>rmSync(state,{recursive:true,force:true}));
    // An older version writes the row without looking for the lock.
    const add=()=>{const database=new DatabaseSync(store.filename);database.prepare('INSERT INTO intakes VALUES (?,?)')
      .run('late',JSON.stringify({id:'late',project:DOOMED,revision:0,messages:[{role:'user',content:'Late'}],notes:'',pending:true,ready:false}));database.close();};
    let added=false;
    const timer=setInterval(()=>{
      const reached=moment==='before the first deletion'?existsSync(join(state,'locks')):!existsSync(path);
      if(reached&&!added){added=true;add();}
    },1);
    const result=await removeProject(state,store,DOOMED,options).catch((reason:Error)=>reason);
    clearInterval(timer);
    assert.ok(added,moment);
    // Added before the survey it is an unfinished goal like any other, and after it the removal stops. It is never deleted without a copy.
    if(result instanceof Error){assert.ok(result instanceof RemovalRefused,result.stack);assert.equal(store.intake('late').id,'late');assert.equal(store.project(DOOMED).id,DOOMED);}
    else{
      const backup=new DatabaseSync(result.backups[0]!,{readOnly:true});
      try{assert.ok(backup.prepare("SELECT 1 FROM intakes WHERE id='late'").get());}finally{backup.close();}
    }
  }
});

test('a refused removal releases the lock so the owner can fix the cause and try again (#75 review)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-remove-lock-refused-'));
  const {store,path,options}=worktreeFixture(t,state,state);
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  writeFileSync(join(path,'notes.txt'),'untracked');
  await assert.rejects(removeProject(state,store,DOOMED,options),(error:Error)=>/untracked or ignored/.test(error.message));
  await removeProject(state,store,DOOMED,{...options,discardUnlanded:true});
  assert.equal(existsSync(path),false);
});

test('work folders of a repository that was moved or deleted stop the removal, because nothing in them can be checked (#1212)',async t=>{
  // Linux keeps a checkout inside the goal's evidence folder, Windows below the state's worktrees folder. Both layouts are read on both.
  for(const how of ['moved','deleted','unreadable','cloned again','inside another repository'] as const)for(const layout of ['evidence','worktrees'] as const){
    const state=mkdtempSync(join(tmpdir(),'crucible-remove-gone-'));
    const {repo,git,store,path:first,options}=worktreeFixture(t,state,state);
    const intake=store.intakes(DOOMED)[0]!,id='assignment-two';
    const evidence=join(state,'native',intake.id,'artifacts','run',id);
    const path=layout==='evidence'?join(evidence,'work'):first;
    if(layout==='evidence'){
      mkdirSync(evidence,{recursive:true});
      git('worktree','remove','--force',first);
      git('worktree','add','-b','factory/'+id,path,'main');
    }
    writeFileSync(join(path,'tracked.txt'),'edited, not committed');writeFileSync(join(path,'mine.ts'),'untracked');
    if(how==='moved')renameSync(repo,repo+'-moved');
    else if(how==='cloned again'){renameSync(repo,repo+'-moved');execFileSync('git',['clone','-q',repo+'-moved',repo],{windowsHide:true});}
    else if(how==='deleted')rmSync(repo,{recursive:true,force:true});
    else rmSync(join(repo,'.git'),{recursive:true,force:true});
    if(how==='inside another repository')execFileSync('git',['init','-q'],{cwd:dirname(repo),windowsHide:true});
    const preview=await previewProjectRemoval(state,store,DOOMED,options),label=how+', '+layout;
    assert.deepEqual(preview.removes.unchecked,[{path,repo}],label);
    assert.match(formatRemovalPreview(preview),/cannot be checked[\s\S]*--discard-unlanded/,label);
    await assert.rejects(removeProject(state,store,DOOMED,options),(error:Error)=>error instanceof RemovalRefused&&error.message.includes(path)&&
      error.message.includes(repo)&&/Nothing was removed/.test(error.message)&&/--discard-unlanded/.test(error.message),label);
    assert.equal(readFileSync(join(path,'mine.ts'),'utf8'),'untracked',label);
    assert.equal(existsSync(join(state,'project-removals')),false,'no journal was written');
    await removeProject(state,store,DOOMED,{...options,discardUnlanded:true});
    assert.equal(existsSync(path),false,label+': the owner chose to delete them');
    assert.deepEqual(store.projects(),[]);
  }
});

test('a project whose repository is gone is removed without a flag when no work folder is left (#1212)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-remove-gone-'));
  const {repo,git,store,path,options}=worktreeFixture(t,state,state);
  git('worktree','remove','--force',path);
  rmSync(repo,{recursive:true,force:true});
  assert.deepEqual((await previewProjectRemoval(state,store,DOOMED,options)).removes.unchecked,[]);
  await removeProject(state,store,DOOMED,options);
  assert.deepEqual(store.projects(),[]);
});
