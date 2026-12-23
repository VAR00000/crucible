import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {existsSync,lstatSync,mkdirSync,mkdtempSync,realpathSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test,type TestContext} from 'node:test';
import {assertNotFactoryRepository,installationSelfTarget} from '../src/platform/self-target.ts';
import {GitDelivery} from '../src/project/git.ts';
import {loadProject,type Project} from '../src/project/project.ts';
import {prepareProject} from '../src/project/startup.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {FactoryStore,type Intake} from '../src/store.ts';
import {delegateSelectedTemporalIntake} from '../src/work/temporal-delegation.ts';
import {setupCheckResults} from '../src/checks/setup-checks.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {prepareRootAssignment} from '../src/temporal/root-assignment.ts';

const installation=fileURLToPath(new URL('../',import.meta.url));
const refusal=/Crucible does not develop itself/;
const git=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',...args],{cwd,encoding:'utf8',windowsHide:true});

function repository(root:string,name:string,files:Record<string,string>):string{
  const repo=join(root,name);mkdirSync(repo,{recursive:true});
  git(repo,'init','-q','-b','main');
  for(const [file,content] of Object.entries(files)){
    mkdirSync(join(repo,file,'..'),{recursive:true});writeFileSync(join(repo,file),content);
  }
  git(repo,'add','-A');git(repo,'commit','-qm','initial');
  return repo;
}

function scratch(t:TestContext){
  const root=mkdtempSync(join(tmpdir(),'hf-self-target-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const factory=repository(root,'factory',{'package.json':'{"name":"fake-factory"}','src/cli.ts':'// factory\n'});
  return {root,factory};
}

test('the running Factory checkout is refused as a project',(t)=>{
  assert.throws(()=>assertNotFactoryRepository(installation),refusal);
  assert.throws(()=>assertNotFactoryRepository(join(installation,'src')),refusal);
  const fixture=scratch(t);
  assert.throws(()=>assertNotFactoryRepository(fixture.factory,fixture.factory),refusal);
});

test('a clone from before the rename (package herdr-factory) is refused by a Crucible checkout',(t)=>{
  const root=mkdtempSync(join(tmpdir(),'hf-self-target-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const factory=repository(root,'crucible',{'package.json':'{"name":"crucible"}','src/cli.ts':''});
  const old=repository(root,'old',{'package.json':'{"name":"herdr-factory"}','src/cli.ts':''});
  assert.throws(()=>assertNotFactoryRepository(old,factory),refusal);
  // The smoke test of a Herdr Factory activation still finds its wording.
  assert.throws(()=>assertNotFactoryRepository(old,factory),/Herdr Factory does not develop itself/);
});

test('a worktree sharing the Factory git common directory is refused',(t)=>{
  const fixture=scratch(t);
  const worktree=join(fixture.root,'worktree');
  git(fixture.factory,'worktree','add','-q','-b','side',worktree);
  // Remove the clone markers so only the shared common directory identifies it.
  rmSync(join(worktree,'package.json'));
  assert.throws(()=>assertNotFactoryRepository(worktree,fixture.factory),refusal);
});

test('another clone of the Factory is refused by its package identity',(t)=>{
  const fixture=scratch(t);
  const clone=join(fixture.root,'clone');
  git(fixture.root,'clone','-q',fixture.factory,clone);
  assert.throws(()=>assertNotFactoryRepository(clone,fixture.factory),refusal);
  const copy=repository(fixture.root,'copy',{'package.json':'{"name":"fake-factory","version":"9.0.0"}','src/cli.ts':''});
  assert.throws(()=>assertNotFactoryRepository(copy,fixture.factory),refusal);
});

test('an unrelated repository is accepted',(t)=>{
  const fixture=scratch(t);
  const unrelated=repository(fixture.root,'unrelated',{'package.json':'{"name":"other"}','src/cli.ts':''});
  assert.doesNotThrow(()=>assertNotFactoryRepository(unrelated,fixture.factory));
  const sameName=repository(fixture.root,'same-name',{'package.json':'{"name":"fake-factory"}'});
  assert.doesNotThrow(()=>assertNotFactoryRepository(sameName,fixture.factory));
  assert.doesNotThrow(()=>assertNotFactoryRepository(unrelated));
  assert.doesNotThrow(()=>assertNotFactoryRepository(join(fixture.root,'missing')));
});

const factoryFiles={'package.json':'{"name":"crucible"}','src/cli.ts':''};

function selfTargetConfig(t:TestContext,root:string){
  const state=join(root,'crucible'),file=join(state,'config.json');
  mkdirSync(state,{recursive:true});
  fixtureEnvironment(t,'LOCALAPPDATA',root);
  fixtureEnvironment(t,'CRUCIBLE_CONFIG',undefined);
  fixtureEnvironment(t,'CRUCIBLE_DEFAULT_STATE',undefined);
  return (selfTarget:unknown)=>writeFileSync(file,JSON.stringify({version:1,selfTarget}));
}

function fixtureEnvironment(t:TestContext,key:string,value:string|undefined){
  const previous=process.env[key];
  if(value===undefined)delete process.env[key];
  else process.env[key]=value;
  t.after(()=>{
    if(previous===undefined)delete process.env[key];
    else process.env[key]=previous;
  });
}

test('a shared Git directory is refused when checkout discovery fails',t=>{
  const {root,factory}=scratch(t),worktree=join(root,'worktree');
  git(factory,'config','extensions.worktreeConfig','true');
  git(factory,'worktree','add','-qb','side',worktree);
  rmSync(join(worktree,'package.json'));
  git(worktree,'config','--worktree','core.bare','true');
  assert.throws(()=>assertNotFactoryRepository(worktree,factory),refusal);
});

test('project Git commands ignore inherited repository redirection',async t=>{
  const {root,factory}=scratch(t);
  const repo=repository(root,'unrelated',{'src/cli.ts':''}),cwd=join(repo,'src');
  const delivery=new GitDelivery();
  const args=['rev-parse','--path-format=absolute','--show-toplevel','--absolute-git-dir','--git-path','index','--git-path','objects'];
  const expected=git(cwd,...args).trim();
  for(const [key,value] of Object.entries({GIT_DIR:join(factory,'.git'),GIT_WORK_TREE:factory,
    GIT_COMMON_DIR:join(factory,'.git'),GIT_INDEX_FILE:join(factory,'.git','index'),GIT_CEILING_DIRECTORIES:repo,
    GIT_OBJECT_DIRECTORY:join(factory,'.git','objects')})){
    const previous=process.env[key];
    process.env[key]=value;
    try{
      assert.doesNotThrow(()=>assertNotFactoryRepository(cwd,factory),key);
      assert.equal(await delivery.command(cwd,...args),expected,key);
    }finally{
      if(previous===undefined)delete process.env[key];
      else process.env[key]=previous;
    }
  }
  const foreign=git(factory,'rev-parse','HEAD').trim();
  fixtureEnvironment(t,'GIT_ALTERNATE_OBJECT_DIRECTORIES',join(factory,'.git','objects'));
  await assert.rejects(delivery.command(cwd,'cat-file','-e',foreign));
});

test('native Git worktree cleanup ignores inherited Git variables',async t=>{
  const {root,factory}=scratch(t),state=join(root,'state'),work=join(state,'checkout'),branch='factory/owned';
  const repo=repository(root,'project',{'README.md':'project'});
  mkdirSync(state);
  git(repo,'worktree','add','-qb',branch,work);
  const head=git(work,'rev-parse','HEAD').trim();
  fixtureEnvironment(t,'GIT_OBJECT_DIRECTORY',join(root,'missing-objects'));
  fixtureEnvironment(t,'GIT_ALTERNATE_OBJECT_DIRECTORIES',join(factory,'.git','objects'));
  await new GitDelivery().removeWorktree(repo,work,state,branch,head);
  assert.equal(existsSync(work),false);
  assert.equal((await new GitDelivery().command(repo,'worktree','list','--porcelain')).match(/^worktree /gm)?.length,1);
});

test('the CLI refuses only Factory clones inside the selected --state directory',t=>{
  const {root}=scratch(t),configure=selfTargetConfig(t,root);
  const state=join(root,'active-state'),clone=repository(state,'clone',factoryFiles);
  configure(clone);
  const cli=(...args:string[])=>spawnSync(process.execPath,[join(installation,'src','cli.ts'),...args,'--state',state],
    {cwd:root,encoding:'utf8',windowsHide:true});
  const config=cli('config','--json');
  assert.equal(config.status,1,config.stdout+config.stderr);
  assert.match(config.stderr,/selfTarget.*installation state/i);

  const inside=repository(state,'ordinary',{'README.md':'fixture'});
  git(inside,'config','user.name','Test');
  git(inside,'config','user.email','test@example.invalid');
  const ordinary=cli('init',inside,'--json');
  assert.equal(ordinary.status,0,ordinary.stdout+ordinary.stderr);
  const eligible=repository(root,'eligible',factoryFiles);
  configure(eligible);
  const valid=cli('config','--json');
  assert.equal(valid.status,0,valid.stdout+valid.stderr);
  assert.equal(JSON.parse(valid.stdout).selfTarget,eligible);
  const init=cli('init',clone,'--json');
  assert.equal(init.status,1,init.stdout+init.stderr);
  assert.match(init.stderr,/installation state directory/i);
});

for(const name of ['.git','worktrees','objects','refs','info','hooks']){
  test(`selfTarget refuses a junction at Git metadata entry ${name}`,t=>{
    const {root}=scratch(t),configure=selfTargetConfig(t,root);
    const clone=repository(root,'clone',factoryFiles);
    const metadata=name==='.git'?join(clone,name):join(clone,'.git',name);
    const destination=join(root,'moved-metadata');
    mkdirSync(metadata,{recursive:true});
    renameSync(metadata,destination);
    symlinkSync(destination,metadata,'junction');
    configure(clone);
    assert.throws(()=>assertNotFactoryRepository(clone),/selfTarget.*reparse point/i);
  });
}

test('selfTarget refuses a junction at the Git common directory',t=>{
  const {root,factory}=scratch(t),configure=selfTargetConfig(t,root);
  const clone=repository(root,'clone',factoryFiles),common=join(root,'common');
  symlinkSync(join(factory,'.git'),common,'junction');
  writeFileSync(join(clone,'.git','commondir'),common.replaceAll('\\','/')+'\n');
  configure(clone);
  assert.throws(()=>assertNotFactoryRepository(clone),/selfTarget.*reparse point/i);
});

test('selfTarget refuses Git metadata directories redirected without a symbolic link',t=>{
  const {root}=scratch(t),configure=selfTargetConfig(t,root);
  const clone=repository(root,'clone',factoryFiles),gitDir=join(clone,'.git');
  configure(clone);
  const native=realpathSync.native;
  const destination=join(native(root),'redirected-metadata');
  mkdirSync(destination);
  for(const path of [gitDir,...['worktrees','objects','refs','info','hooks'].map(name=>join(gitDir,name))]){
    mkdirSync(path,{recursive:true});
    const original=native(path);
    assert.equal(lstatSync(path).isSymbolicLink(),false);
    const mock=t.mock.method(realpathSync,'native',(entry:Parameters<typeof native>[0])=>{
      const real=native(entry);
      return real===original?destination:real;
    });
    try{
      assert.throws(()=>assertNotFactoryRepository(clone),/selfTarget.*reparse point/i,path);
    }finally{mock.mock.restore();}
  }
});

test('selfTarget refuses an objects/info/alternates file',t=>{
  const {root,factory}=scratch(t),configure=selfTargetConfig(t,root);
  const clone=repository(root,'clone',factoryFiles);
  writeFileSync(join(clone,'.git','objects','info','alternates'),join(factory,'.git','objects')+'\n');
  configure(clone);
  assert.throws(()=>assertNotFactoryRepository(clone),/selfTarget.*alternates/i);
});

test('an environment config override cannot grant the installation exception',t=>{
  const {root,factory}=scratch(t),state=join(root,'separate'),otherState=join(root,'other-state');
  const clone=repository(root,'clone',{'package.json':'{"name":"fake-factory"}','src/cli.ts':''});
  const config=join(state,'config.json');
  mkdirSync(state);
  mkdirSync(otherState);
  mkdirSync(join(factory,'.factory'));
  writeFileSync(join(factory,'.factory','installation.json'),JSON.stringify({version:1,root:factory,state,config,prefix:join(state,'commands'),
    answers:{Q3:{address:'127.0.0.1:1'},Q9:{port:8240}}}));
  const override=join(otherState,'config.json');
  fixtureEnvironment(t,'CRUCIBLE_DEFAULT_STATE',otherState);
  fixtureEnvironment(t,'CRUCIBLE_CONFIG',override);
  writeFileSync(override,JSON.stringify({version:1,selfTarget:clone}));
  assert.throws(()=>assertNotFactoryRepository(clone,factory),refusal);
  writeFileSync(config,JSON.stringify({version:1,selfTarget:clone}));
  assert.doesNotThrow(()=>assertNotFactoryRepository(clone,factory));
  process.env.CRUCIBLE_DEFAULT_STATE=state;
  process.env.CRUCIBLE_CONFIG=config;
  assert.doesNotThrow(()=>assertNotFactoryRepository(clone,factory));
});

test('overlap with the running checkout is refused only for Factory repositories',t=>{
  const {root,factory}=scratch(t),outside=join(root,'outside');
  mkdirSync(outside);
  git(outside,'init','-q','--separate-git-dir',join(factory,'nested-git'));
  assert.doesNotThrow(()=>assertNotFactoryRepository(outside,factory));
  const nested=repository(factory,'ordinary',{'README.md':'fixture'});
  assert.doesNotThrow(()=>assertNotFactoryRepository(nested,factory));
  writeFileSync(join(outside,'package.json'),'{"name":"fake-factory"}');
  mkdirSync(join(outside,'src'));
  writeFileSync(join(outside,'src','cli.ts'),'');
  assert.throws(()=>assertNotFactoryRepository(outside,factory),refusal);
});

test('only the configured clone is admitted, including aliases to its exact root',t=>{
  const {root}=scratch(t),configure=selfTargetConfig(t,root);
  const parent=repository(root,'parent',factoryFiles);
  const clone=repository(parent,'clone',factoryFiles);
  const sibling=repository(parent,'clone-other',factoryFiles);
  const child=join(clone,'src'),alias=join(root,'alias'),otherAlias=join(root,'alias-other');
  symlinkSync(clone,alias,'junction');
  symlinkSync(sibling,otherAlias,'junction');
  configure(alias);
  const file=join(root,'project.json');
  writeFileSync(file,JSON.stringify({id:'clone',repo:clone,target:'main',checks:[],bootstrap:true}));
  assert.equal(loadProject(file).repo,clone);
  const variant=(path:string)=>process.platform==='win32'?path.toUpperCase().replaceAll('\\','/'):path;
  assert.doesNotThrow(()=>assertNotFactoryRepository(variant(clone)));
  for(const path of [parent,sibling,child,variant(otherAlias)])
    assert.throws(()=>assertNotFactoryRepository(path),refusal,path);
  assert.equal(installationSelfTarget(root),alias);
});

test('global configuration rejects invalid self targets and the running checkout through a junction',t=>{
  const {root}=scratch(t),configure=selfTargetConfig(t,root);
  const alias=join(root,'running-checkout');
  symlinkSync(installation,alias,'junction');
  for(const path of [installation,alias]){
    configure(path);
    assert.throws(()=>installationSelfTarget(root),/selfTarget.*running installation/i);
    assert.throws(()=>assertNotFactoryRepository(alias),/running installation|Crucible does not develop itself/i);
  }
  for(const value of ['relative/path',[join(root,'one'),join(root,'two')],null]){
    configure(value);
    assert.throws(()=>installationSelfTarget(root),/selfTarget.*absolute path/i);
  }
});

test('only Factory clones in installation state are refused as project roots',t=>{
  const {root}=scratch(t);
  const state=join(root,'crucible'),alias=join(root,'state-alias');
  const clone=repository(root,'clone',factoryFiles);
  const inside=repository(state,'inside',{'package.json':'{"name":"other"}'});
  const insideClone=repository(state,'inside-clone',factoryFiles);
  fixtureEnvironment(t,'LOCALAPPDATA',root);
  fixtureEnvironment(t,'CRUCIBLE_CONFIG',undefined);
  fixtureEnvironment(t,'CRUCIBLE_DEFAULT_STATE',undefined);
  fixtureEnvironment(t,'CRUCIBLE_STATE',join(root,'session-state'));
  symlinkSync(state,alias,'junction');
  const configure=(selfTarget:string)=>writeFileSync(join(state,'config.json'),JSON.stringify({version:1,selfTarget}));
  configure(clone);
  assert.doesNotThrow(()=>assertNotFactoryRepository(clone));
  for(const path of [state,inside,join(alias,'inside')])
    assert.doesNotThrow(()=>assertNotFactoryRepository(path));
  for(const path of [insideClone,join(alias,'inside-clone')])
    assert.throws(()=>assertNotFactoryRepository(path),/installation state directory/i);
  configure(join(alias,'inside-clone'));
  assert.doesNotThrow(()=>assertNotFactoryRepository(inside));
  assert.throws(()=>installationSelfTarget(root),/selfTarget.*installation state/i);
});

test('a configured clone can supply its ticket checkout without admitting worktrees as project roots',async t=>{
  const {root}=scratch(t),configure=selfTargetConfig(t,root);
  const state=join(root,'state'),clone=repository(root,'clone',factoryFiles);
  fixtureEnvironment(t,'CRUCIBLE_DEFAULT_STATE',state);
  configure(clone);
  const manual=join(root,'manual');
  git(clone,'worktree','add','-qb','factory/manual',manual);
  rmSync(join(manual,'src','cli.ts'));
  assert.throws(()=>assertNotFactoryRepository(manual),refusal);
  configure(manual);
  assert.throws(()=>installationSelfTarget(root),/selfTarget must name the clone/i);
  configure(clone);

  const project:Project={id:'clone',repo:clone,target:'main',checks:[],bootstrap:true};
  const intake:Intake={id:'intake',project:project.id,revision:0,ready:true,pending:false,messages:[],notes:'',instructions:captureInstructions(state),
    brief:{outcome:'Update documentation',acceptance:['The README explains the option.'],dependencies:[]}};
  const id='ticket',base=git(clone,'rev-parse','HEAD').trim(),workspaceRoot=join(state,'worktrees');
  assert.doesNotThrow(()=>assertNotFactoryRepository(project.repo));
  const [developer,,review]=await prepareRootAssignment(intake,project,
    {id,base,directory:join(state,'ticket'),workspaceRoot});
  const checkout=join(workspaceRoot,id,'work');
  assert.equal(developer.cwd,checkout);
  assert.equal(review?.team?.project.repo,clone);
  assert.equal(git(checkout,'branch','--show-current').trim(),'factory/ticket');
  assert.equal(git(checkout,'rev-parse','--path-format=absolute','--git-common-dir'),
    git(clone,'rev-parse','--path-format=absolute','--git-common-dir'));
  assert.throws(()=>assertNotFactoryRepository(checkout),/installation state directory/i);
});

test('every project binding path refuses the Factory checkout',async(t)=>{
  const fixture=scratch(t);
  const file=join(fixture.root,'project.json');
  writeFileSync(file,JSON.stringify({id:'self',repo:installation,target:'main',checks:[{name:'t',kind:'test',executable:'node',args:['-v']}]}));
  assert.throws(()=>loadProject(file),refusal);
  const store=new FactoryStore(join(fixture.root,'factory.sqlite'));
  try{
    await assert.rejects(prepareProject(installation,store),refusal);
    assert.throws(()=>ensureTemporalRoute(store,{id:'self',repo:installation,target:'main',checks:[]}),refusal);
    assert.throws(()=>setupCheckResults(fixture.root,installation,file,[{name:'t',kind:'test',executable:'node',args:['-v']}],1000,true),refusal);
    assert.equal(store.projects().length,0);
    // A conversation retained from before the guard cannot be delegated either.
    store.registerProject({id:'self',repo:installation,target:'main',checks:[]});
    const intake=store.createIntake('self','Change the Factory');
    await assert.rejects(delegateSelectedTemporalIntake(store,fixture.root,intake.id,intake.revision),refusal);
  }finally{store.close();}
});
