import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {appendFileSync,cpSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename,join,relative} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {CostLedger,costLedgerFile} from '../src/checks/cost-budget.ts';
import {invocationScope} from '../src/checks/planning-budget.ts';
import {previewProjectRemoval,removeProject} from '../src/install/project-removal.ts';
import {syncSetupRecord} from '../src/install/setup-settings.ts';
import {canonicalPath} from '../src/platform/path-identity.ts';
import {repositoryFolder} from '../src/platform/repository-folder.ts';
import {archivedProjects,setArchived} from '../src/project/dashboard-archive.ts';
import {deliveryProject,discardCreatedDelivery} from '../src/project/delivery-branch.ts';
import {GitDelivery} from '../src/project/git.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {FactoryStore} from '../src/store.ts';
import {noteGoalPause,readGoalPauses} from '../src/work/factory-pause.ts';
import {ticketLedgerName} from '../src/work/ticket-verdict.ts';
import {generator,type Random} from './properties.ts';

// Several projects can share one repository, and two repositories can hold branches of the same name. Whatever one project does, every other
// project keeps its branches, folders, records and money. Each of these was once decided by a name alone.

const run=(folder:string,...args:string[])=>{
  const result=spawnSync('git',['-C',folder,...args],{encoding:'utf8',windowsHide:true});
  assert.equal(result.status,0,args.join(' ')+': '+result.stderr+result.stdout);
  return result.stdout.trim();
};
function repository(folder:string,files:Record<string,string>){
  mkdirSync(folder,{recursive:true});
  run(folder,'init','-q','-b','main');
  appendFileSync(join(folder,'.git','config'),'[user]\n\tname = Fixture\n\temail = fixture@example.invalid\n[core]\n\tautocrlf = false\n\teol = lf\n');
  for(const [name,text] of Object.entries(files))writeFileSync(join(folder,name),text);
  run(folder,'add','.');run(folder,'commit','-q','-m','first');
  return folder;
}
function temporary(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'hf-shared-repository-'));
  t.after(()=>rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  return root;
}
const ids=['shop','shop.api','shop_api','shop-api','Shop','shop 2'];
const names=['one','two','three'].map(name=>'factory/assignment-'+name);
const limit={projectDay:{tokens:1_000_000}};
const branches=(repo:string)=>new Map(run(repo,'for-each-ref','--format=%(refname:short) %(objectname)','refs/heads/').split('\n').filter(Boolean).map(line=>line.split(' ') as [string,string]));

interface Claim {project:string;repo:string;branch:string}
/** Some projects with finished work, in one shared and one separate repository. `claims` says which project made which branch where. */
function world(source:string,root:string,random:Random){
  const state=join(root,'state');mkdirSync(state);
  const repos=['shared','apart'].map(name=>{cpSync(join(source,name),join(root,name),{recursive:true});return join(root,name);});
  // Of the branches that the source has, some are missing here.
  for(const repo of repos){const without=names.filter(()=>!random.int(3));if(without.length)run(repo,'branch','-q','-D',...without);}
  const store=new FactoryStore(join(state,'factory.sqlite')),claims:Claim[]=[],ledger=new CostLedger(costLedgerFile(state));
  const projects=random.shuffle(ids).slice(0,2+random.int(3)).map((id,index)=>{
    const repo=index<2?repos[0]!:random.pick(repos),there=[...branches(repo).keys()];
    const project={id,repo:repo as string,target:random.pick(['main','main','release',...there.filter(name=>name.startsWith('factory/'))]),checks:[],deliveryBranches:['feature/*']};
    store.registerProject(project);
    return project;
  });
  const moved=random.pick([...projects,undefined]);
  for(const project of projects)for(let count=random.int(3);count>0;count--){
    const intake=store.createIntake(project.id,'Work of '+project.id,{project,backend:null});
    store.updateIntake(intake.id,intake.revision,{dashboardDismissedAt:new Date(0).toISOString()});
    const branch=random.pick(names),evidence=join(state,'native',intake.id,'artifacts','run',branch.slice('factory/'.length));
    mkdirSync(evidence,{recursive:true});writeFileSync(join(evidence,'result.json'),project.id);
    claims.push({project:project.id,repo:project.repo,branch});
    mkdirSync(join(state,'project-setup-drafts'),{recursive:true});writeFileSync(join(state,'project-setup-drafts',intake.id+'-draft.json'),'{}');
    if(random.int(2)){
      const ticket={type:'github' as const,url:'https://github.com/example/shop/issues/'+(1+random.int(3)),id:'1'};
      store.saveTicket({intake:intake.id,outcome:'done',ticket} as unknown as Parameters<typeof store.saveTicket>[0]);
      mkdirSync(join(state,'ledgers'),{recursive:true});writeFileSync(join(state,'ledgers',ticketLedgerName(ticket.url)),'{}');
    }
    if(random.int(2))noteGoalPause(state,intake.id,'owner',new Date(0));
    const scope=invocationScope(store,store.intake(intake.id),'developer'),key='run-'+intake.id;
    ledger.admit(key,scope,'claude',{});
    ledger.record(key,scope,'claude',{},new Date().toISOString(),[{input:1000*(1+random.int(9)),output:0,cached:0,cacheCreation:0}],'claude-haiku-5-5','low',true);
  }
  // The goals of one project ran in another repository than the one it has now.
  if(moved){
    moved.repo=repos.find(repo=>repo!==moved.repo)!;moved.target='main';
    const database=new DatabaseSync(store.filename);
    try{database.prepare('UPDATE projects SET document=? WHERE id=?').run(JSON.stringify(moved),moved.id);}finally{database.close();}
  }
  for(const project of projects)if(random.int(2))setArchived(state,project.id,true);
  return {state,store,repos,projects,claims,ledger,notes:new Set<string>()};
}
type World=ReturnType<typeof world>;

/** Everything that belongs to one project, apart from the commits of a target that it shares. */
function belongings({state,store,ledger}:World,id:string){
  const intakes=store.intakes(id);
  const files=(folder:string)=>existsSync(folder)?readdirSync(folder,{recursive:true,encoding:'utf8'}).sort():'gone';
  return {registration:store.project(id),intakes,archived:archivedProjects(state).includes(id),
    goals:intakes.map(({id:goal})=>({tickets:store.tickets(goal),evidence:files(join(state,'native',goal)),draft:existsSync(join(state,'project-setup-drafts',goal+'-draft.json')),
      ledgers:store.tickets(goal).map(({ticket})=>existsSync(join(state,'ledgers',ticketLedgerName(ticket!.url)))),paused:readGoalPauses(state)[goal]})),
    spent:ledger.projectSpend(invocationScope(store,{project:id} as never,'developer').state,id,new Date().toISOString(),limit).today?.total?.tokens??0};
}

const actions={
  async removal({state,store,claims}:World,id:string){
    await removeProject(state,store,id,{finished:async()=>true,discardUnlanded:true});
    return (repo:string,branch:string)=>claims.some(claim=>claim.project===id&&claim.repo===repo&&claim.branch===branch);
  },
  async delivery({store,repos}:World,id:string){
    const {repo,target}=store.project(id),base=run(repo,'rev-parse',target),tree=run(repo,'rev-parse',target+'^{tree}');
    const made=run(repo,'commit-tree',tree,'-p',base,'-m','delivered');
    await new GitDelivery().publish({repo,target},made,base);
    assert.equal(run(repo,'rev-parse',target),made);
    assert.ok(repos.includes(repo));
    return (where:string,branch:string)=>where===repo&&branch===target;
  },
  async 'refused request'({store,notes}:World,id:string,random:Random){
    const project=store.project(id),branch='feature/'+random.pick(['cart','search']);
    const selected=await deliveryProject(store,project,branch);
    if(random.int(2)){
      // The owner sets up a second project that delivers to the new branch, before the request is refused.
      store.registerProject({id:'late',repo:project.repo,target:branch,checks:[]});
      await discardCreatedDelivery(store,selected);
      if(!branches(project.repo).has(branch))notes.add('a refused request deleted the branch that another project delivers to');
      return ()=>false;
    }
    await discardCreatedDelivery(store,selected);
    return (repo:string,name:string)=>repo===project.repo&&name===branch;
  },
  async archive({state}:World,id:string){setArchived(state,id,!archivedProjects(state).includes(id));return ()=>false;},
};

test('whatever one project does, the other projects of its repository and the same names elsewhere stay as they are',{timeout:840_000},async t=>{
  const seed=Number(process.env.CRUCIBLE_PROPERTY_SEED??1444),found=new Map<string,string>(),did:Record<string,number>={};
  const source=temporary(t);
  for(const name of ['shared','apart']){const repo=repository(join(source,name),{x:name+'\n'});for(const branch of ['release',...names])run(repo,'branch',branch);}
  for(let index=0;index<60;index++){
    const random=generator(seed*1000+index),root=temporary(t),all=world(source,root,random);
    try{
      const acting=random.pick(all.projects).id,action=random.pick(['removal','removal','removal','delivery','refused request','archive'] as const),label=`${action} of ${acting} (seed ${seed}, case ${index})`;
      const others=all.projects.filter(project=>project.id!==acting),before=others.map(project=>belongings(all,project.id)),refs=all.repos.map(branches);
      const mine=await actions[action](all,acting,random).catch((error:Error)=>{throw Error(label+': '+error.message,{cause:error});});
      did[action]=(did[action]??0)+1;
      assert.deepEqual(others.map(project=>belongings(all,project.id)),before,label);
      for(const note of all.notes)if(!found.has(note))found.set(note,label);
      for(const [place,repo] of all.repos.entries()){
        const now=branches(repo);
        for(const [branch,commit] of refs[place]!){
          if(now.get(branch)===commit)continue;
          const needed=others.find(project=>all.claims.some(claim=>claim.project===project.id&&claim.repo===repo&&claim.branch===branch)||action==='removal'&&project.repo===repo&&project.target===branch);
          // A project may deliver to any branch that the owner gave it, but it deletes only its own.
          if(mine(repo,branch)&&(action!=='removal'||!needed))continue;
          const kind=action!=='removal'?`${action} changed a branch of another project`:!mine(repo,branch)?'removal deleted a branch in a repository where the project never used that name':
            needed!.target===branch?'removal deleted the branch that another project delivers to':'removal deleted a branch that another project works on';
          if(!found.has(kind))found.set(kind,label+': '+branch);
        }
      }
    }finally{all.store.close();all.ledger.close();}
    rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
  t.diagnostic(JSON.stringify({did,found:[...found]}));
  assert.deepEqual([...found],[]);
});

/** A project file in each of two repositories that know nothing of each other, and both name the project `shop`. */
function twins(t:TestContext){
  const root=temporary(t),state=join(root,'state'),text=JSON.stringify({id:'shop',repo:'.',target:'main',checks:[{name:'test',executable:'node',args:['test.js']}]})+'\n';
  mkdirSync(state);
  const [first,second]=['first','second'].map(name=>repository(join(root,name),{'crucible.json':text,x:name+'\n'})) as [string,string];
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const register=(id:string,repo:string)=>{const project={id,repo,target:'main',checks:[{name:'test',kind:'test' as const,executable:'node',args:['test.js']}],configFile:join(repo,'crucible.json')};store.registerProject(project);return project;};
  return {root,state,store,first,second,register};
}
async function inFolder<T>(folder:string,action:()=>Promise<T>):Promise<T>{
  const was=process.cwd();process.chdir(folder);
  try{return await action();}finally{process.chdir(was);}
}

test('a renamed folder takes all its projects along, and no project of another repository',async t=>{
  const {root,state,store,first,second,register}=twins(t),ledger=new CostLedger(costLedgerFile(state));
  try{
    const shop=register('shop',first);register('shop-release',first);register('other',second);
    ensureTemporalRoute(store,shop);
    const spend=store.createIntake('shop','Spent',{project:shop,backend:null});
    const scope=invocationScope(store,spend,'developer');
    ledger.admit('first',scope,'claude',limit);
    ledger.record('first',scope,'claude',limit,new Date().toISOString(),[{input:1_000_000,output:0,cached:0,cacheCreation:0}],'claude-haiku-5-5','low',true);
    store.updateIntake(spend.id,spend.revision,{dashboardDismissedAt:new Date(0).toISOString()});
    const admitted=(key:string,project:string)=>ledger.admit(key,invocationScope(store,store.createIntake(project,key),'developer'),'claude',limit).admitted;
    const before=admitted('before','shop'),other=store.project('other'),moved=join(root,'renamed');
    assert.equal(before,false,'the limit is used up');
    for(const intake of store.intakes('shop'))if(!intake.dashboardDismissedAt)store.updateIntake(intake.id,intake.revision,{dashboardDismissedAt:new Date(0).toISOString()});
    renameSync(first,moved);
    await inFolder(moved,()=>syncSetupRecord(state,undefined));
    assert.deepEqual(['shop','shop-release'].map(id=>store.project(id).repo.endsWith('renamed')),[true,true]);
    assert.deepEqual(store.project('other'),other);
    assert.equal(admitted('other','other'),true,'another repository has its own limit');
    assert.equal(admitted('after','shop'),false,'the limit of the day goes along');
    assert.equal(admitted('release','shop-release'),false,'and holds for every project of the folder');
    const tomorrow=new Date(Date.now()+86_400_000).toISOString(),next=store.createIntake('shop','Tomorrow');
    assert.equal(ledger.admit('tomorrow',invocationScope(store,next,'developer'),'claude',limit,tomorrow).admitted,true,'the next day starts fresh');
    // The warning about the limit names the new folder, and appears once for it.
    const warnings=ledger.notices(scope.state).filter(notice=>notice.scope==='project').map(notice=>notice.repository);
    assert.deepEqual(warnings,[invocationScope(store,next,'developer').repository]);
  }finally{store.close();ledger.close();}
});

/** One limit is used up by a goal of `shop`, which is registered at `place`. */
function spent({state,store,register}:ReturnType<typeof twins>,place:string){
  const ledger=new CostLedger(costLedgerFile(state)),shop=register('shop',place);
  ensureTemporalRoute(store,shop);
  const goal=store.createIntake('shop','Spent',{project:shop,backend:null});
  ledger.record('spent-'+goal.id,invocationScope(store,goal,'developer'),'claude',limit,new Date().toISOString(),[{input:1_000_000,output:0,cached:0,cacheCreation:0}],'claude-haiku-5-5','low',true);
  const admitted=(goal:string,from=store)=>ledger.admit('turn-'+goal,invocationScope(from,from.intake(goal),'verifier'),'claude',limit).admitted;
  const end=()=>{const now=store.intake(goal.id);store.updateIntake(now.id,now.revision,{dashboardDismissedAt:new Date(0).toISOString()});};
  return {ledger,goal,admitted,end};
}

test('all worktrees of a repository share its daily limit, also when a project goes on in another one',async t=>{
  const all=twins(t),{root,state,store,first,register}=all,linked=join(root,'linked');
  run(first,'worktree','add','-q','-b','side',linked);
  const {ledger,goal,admitted}=spent(all,linked),second=join(root,'state-2');
  mkdirSync(second);
  const elsewhere=new FactoryStore(join(second,'factory.sqlite'));
  try{
    register('shop-release',linked);
    const installed={id:'other-installation',repo:linked,target:'main',checks:[]};
    elsewhere.registerProject(installed);
    const theirs=elsewhere.createIntake(installed.id,'Theirs',{project:installed,backend:null});
    await inFolder(first,()=>syncSetupRecord(state,undefined));
    assert.ok(store.project('shop').repo.endsWith('first'));
    assert.equal(admitted(store.createIntake('shop','New').id),false,'a new goal in the new place');
    assert.equal(admitted(goal.id),false,'the goal that still works in the old place');
    assert.equal(admitted(store.createIntake('shop-release','Stays').id),false,'a project that stays there');
    assert.equal(admitted(theirs.id,elsewhere),false,'another installation');
    // What an older version recorded today names the worktree itself.
    const database=new DatabaseSync(costLedgerFile(state));
    try{database.prepare("UPDATE cost_usage SET document=json_set(document,'$.repository',?)").run(canonicalPath(linked));}finally{database.close();}
    assert.equal(admitted(store.createIntake('shop','After an update').id),false,'on the day of the update');
  }finally{store.close();elsewhere.close();ledger.close();}
});

test('the daily limit goes along when the project was registered under a link to its folder',async t=>{
  const all=twins(t),{root,state,store,first}=all,link=join(root,'link'),moved=join(root,'moved');
  symlinkSync(first,link,'junction');
  const {ledger,admitted,end}=spent(all,link);
  try{
    end();
    renameSync(first,moved);
    await inFolder(moved,()=>syncSetupRecord(state,undefined));
    assert.ok(store.project('shop').repo.endsWith('moved'));
    assert.equal(admitted(store.createIntake('shop','New').id),false);
  }finally{store.close();ledger.close();}
});

test('a removal finds the work of a linked worktree that is gone, and keeps a branch that it cannot place',async t=>{
  for(const routed of [true,false]){
    const all=twins(t),{root,state,store,first,register}=all,linked=join(root,'linked'),branch='factory/assignment-a',path=join(state,'worktrees','assignment-a','work');
    try{
      run(first,'worktree','add','-q','-b','side',linked);
      const shop=register('shop',linked);
      if(routed)ensureTemporalRoute(store,shop);
      const goal=store.createIntake('shop','Work',{project:shop,backend:null});
      store.updateIntake(goal.id,goal.revision,{dashboardDismissedAt:new Date(0).toISOString()});
      mkdirSync(join(state,'native',goal.id,'artifacts','run','assignment-a'),{recursive:true});
      if(routed){mkdirSync(join(path,'..'),{recursive:true});run(first,'worktree','add','-q','-b',branch,path,'main');}
      else run(first,'branch',branch);
      await inFolder(first,()=>syncSetupRecord(state,undefined));
      run(first,'worktree','remove','--force',linked);
      const options={finished:async()=>true},{removes,keeps}=await previewProjectRemoval(state,store,'shop',options);
      assert.deepEqual([removes.branches,removes.worktrees.map(item=>item.path),removes.unchecked],routed?[[branch],[path],[]]:[[],[],[]]);
      assert.equal(keeps.shared.some(item=>item.item===branch&&/cannot tell/.test(item.reason)),!routed);
      await removeProject(state,store,'shop',options);
      assert.equal(branches(first).has(branch),!routed);
      assert.equal(existsSync(path),false);
    }finally{store.close();}
  }
});

test('a project is removed on request when only a linked worktree of its deleted repository is left',async t=>{
  const all=twins(t),{root,state,store,first,register}=all,linked=join(root,'linked');
  try{
    run(first,'worktree','add','-q','-b','side',linked);
    const shop=register('shop',linked);
    ensureTemporalRoute(store,shop);
    const goal=store.createIntake('shop','Work',{project:shop,backend:null});
    store.updateIntake(goal.id,goal.revision,{dashboardDismissedAt:new Date(0).toISOString()});
    renameSync(first,join(root,'away'));
    await removeProject(state,store,'shop',{finished:async()=>true,discardUnlanded:true});
    assert.deepEqual(store.projects(),[]);
  }finally{store.close();}
});

test('a folder that nobody can place may be any repository, so its branches count as in use',t=>{
  const {root,store,first,second,register}=twins(t);
  try{
    store.registerProject({...register('shop',first),target:'release'});
    mkdirSync(join(first,'part'));
    // Git in a folder below the repository works on the same repository.
    for(const [folder,used] of [[first,true],[join(first,'part'),true],[join(root,'gone'),true],[second,false]] as const)
      assert.equal(store.deliveryTargets(folder).has('release'),used,folder);
    assert.equal(store.deliveryTargets(first,'shop').size,0);
  }finally{store.close();}
});

test('one folder stands for a repository and all its worktrees, and none for a folder that cannot be read',t=>{
  const {root,store,first,second}=twins(t),at=(name:string)=>join(root,name),folder=(name:string)=>repositoryFolder(at(name));
  store.close(); // Windows deletes no folder with an open file in it.
  run(first,'worktree','add','-q','-b','side',at('linked'));
  run(root,'clone','-q','--bare',first,at('bare.git'));
  run(at('bare.git'),'worktree','add','-q','-b','side-2',at('of-bare'));
  run(root,'clone','-q','--separate-git-dir',at('apart-git'),first,at('apart'));
  run(at('apart'),'worktree','add','-q','-b','side-3',at('of-apart'));
  run(first,'-c','protocol.file.allow=always','submodule','--quiet','add',second,'part');
  run(join(first,'part'),'worktree','add','-q','-b','side-4',at('of-part'));
  for(const name of ['plain','empty'])mkdirSync(at(name));
  writeFileSync(at('empty/.git'),'');
  assert.equal(folder('linked'),canonicalPath(first));
  assert.equal(folder('first'),canonicalPath(first));
  assert.notEqual(folder('second'),folder('first'));
  for(const [main,other] of [['bare.git','of-bare'],['apart','of-apart'],['first/part','of-part']] as const){
    assert.ok(folder(main),main);
    assert.equal(folder(other),folder(main),main);
    assert.equal(repositoryFolder(folder(main)!),folder(main),'the folder that stands for it stands for itself');
  }
  assert.equal(folder('bare.git'),canonicalPath(at('bare.git')));
  assert.notEqual(folder('first/part'),folder('first'));
  // A file where a folder should be fails as an unreadable folder does.
  for(const name of ['plain','empty','nowhere','first/x'])assert.equal(folder(name),undefined,name);
  // Newer versions of Git can write the link relative to the worktree.
  const link=join(at('linked'),'.git'),text=readFileSync(link,'utf8').trim();
  // Git hides this file on Windows, and a hidden file can't be opened for writing anew.
  rmSync(link);
  writeFileSync(link,'gitdir: '+relative(realpathSync(at('linked')),realpathSync(text.slice('gitdir: '.length))).replaceAll('\\','/')+'\n');
  assert.equal(folder('linked'),canonicalPath(first));
  renameSync(first,at('away'));
  for(const name of ['linked','first'])assert.equal(folder(name),undefined,name);
  assert.ok(second);
});

test('a project whose folder is out of reach is not taken over by another repository with the same name',async t=>{
  const cases={
    'a draft':{moves:false},
    'a draft, and the other folder once worked for another project here':{moves:false,other:true},
    'a draft from before requests recorded their repository':{moves:false,old:true},
    'a draft, and the repository was released since':{moves:false,released:true},
    'no work':{moves:true},
  } as Record<string,{moves:boolean;other?:boolean;old?:boolean;released?:boolean}>;
  for(const [work,{moves,other,old,released}] of Object.entries(cases)){
    const {root,state,store,first,second,register}=twins(t);
    try{
      const shop=register('shop',first);
      ensureTemporalRoute(store,shop);
      if(other){ensureTemporalRoute(store,register('other',second));}
      if(work!=='no work')store.createIntake('shop','Draft',{project:shop,backend:null,brief:{outcome:'x',acceptance:['x'],dependencies:[]}});
      if(old)forgetRoutes(store);
      if(released)assert.ok(store.releaseRepositoryBinding(first));
      const away=join(root,'away');
      renameSync(first,away);
      const where=()=>[store.project('shop').repo,...store.intakes('shop').map(intake=>intake.temporalProject!.repo)].map(repo=>basename(repo));
      const there=inFolder(second,()=>syncSetupRecord(state,undefined));
      // Without any work nothing can be lost: the owner registers the project in its new place.
      if(moves){await there;assert.deepEqual(where(),['second'],work);continue;}
      await assert.rejects(there,/cannot tell that .*second is the folder of project shop.*give it an "id" of its own/s,work);
      assert.deepEqual(where(),['first','first'],work);
      // The folder itself, under its new name, still takes the draft along.
      await inFolder(away,()=>syncSetupRecord(state,undefined));
      assert.deepEqual(where(),['away','away'],work);
    }finally{store.close();}
  }
});
/** What the requests of an earlier version look like. */
function forgetRoutes(store:FactoryStore){
  const database=new DatabaseSync(store.filename);
  try{assert.ok(Number(database.prepare("UPDATE intakes SET document=json_remove(document,'$.repositoryRoute') WHERE json_extract(document,'$.repositoryRoute') IS NOT NULL").run().changes)>0);}
  finally{database.close();}
}
