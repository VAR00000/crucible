import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test,type TestContext} from 'node:test';
import {assertNotFactoryRepository} from '../src/self-target.ts';
import {loadProject} from '../src/project.ts';
import {prepareProject} from '../src/startup.ts';
import {ensureTemporalRoute} from '../src/temporal-route.ts';
import {FactoryStore} from '../src/store.ts';
import {delegateSelectedTemporalIntake} from '../src/temporal-delegation.ts';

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

test('every project binding path refuses the Factory checkout',async(t)=>{
  const fixture=scratch(t);
  const file=join(fixture.root,'project.json');
  writeFileSync(file,JSON.stringify({id:'self',repo:installation,target:'main',checks:[{name:'t',kind:'test',executable:'node',args:['-v']}]}));
  assert.throws(()=>loadProject(file),refusal);
  const store=new FactoryStore(join(fixture.root,'factory.sqlite'));
  try{
    await assert.rejects(prepareProject(installation,store),refusal);
    assert.throws(()=>ensureTemporalRoute(store,{id:'self',repo:installation,target:'main',checks:[]}),refusal);
    assert.equal(store.projects().length,0);
    // A conversation retained from before the guard cannot be delegated either.
    store.registerProject({id:'self',repo:installation,target:'main',checks:[]});
    const intake=store.createIntake('self','Change the Factory');
    await assert.rejects(delegateSelectedTemporalIntake(store,fixture.root,intake.id,intake.revision),refusal);
  }finally{store.close();}
});
