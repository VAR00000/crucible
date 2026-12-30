import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {GitDelivery} from '../src/project/git.ts';
import {parseProjectChecks} from '../src/project/project.ts';
import {projectFileAt} from '../src/guard/project-file-gate.ts';
type Source={repo:string;configFile?:string};
type Activities={reviewCandidate:(invocation:{cwd:string},base:string,publishedRecovery?:unknown,project?:Source)=>Promise<unknown>};
const activitiesModule='../src/temporal/activities.mjs';
const {reviewCandidate}=await import(activitiesModule) as Activities;

const good={name:'unit',executable:'node',args:['--test']};
const bad={name:'syntax',executable:'node',args:['--check','src/math.mjs'],kind:'syntax'};

async function fixture(file='crucible.json'){
 const root=mkdtempSync(join(tmpdir(),'hf-project-gate-')),repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
 await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Gate');await git.command(repo,'config','user.email','gate@example.invalid');
 writeFileSync(join(repo,file),JSON.stringify({id:'p',repo:'.',target:'main',checks:[good]}));await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
 const base=await git.command(repo,'rev-parse','HEAD');
 const commit=async(config:unknown)=>{writeFileSync(join(repo,file),typeof config==='string'?config:JSON.stringify(config));
  await git.command(repo,'add',file);await git.command(repo,'commit','-m','edit');};
 return {repo,base,commit,close:()=>rmSync(root,{recursive:true,force:true})};
}

test('a candidate whose project file no longer parses goes back to the Developer with the parse error',async()=>{
 for(const file of ['crucible.json','herdr-factory.json']){
  const f=await fixture(file);try{
   await f.commit({id:'p',repo:'.',target:'main',checks:[good,bad]});
   const result=await reviewCandidate({cwd:f.repo},f.base,undefined,{repo:f.repo}) as {finding?:string;repairable?:true;candidate?:string};
   assert.equal(result.repairable,true);assert.equal(result.candidate,undefined);
   assert.match(result.finding!,new RegExp(`^${file.replace('.','\\.')} no longer loads: Invalid project check command "syntax"`));
   assert.match(result.finding!,/test, property, affected, ci/);
  }finally{f.close();}
 }
});

test('a malformed project file is rejected too, and a valid change or an unrelated change passes',async()=>{
 const f=await fixture();try{
  await f.commit('{"id":');
  const broken=await reviewCandidate({cwd:f.repo},f.base,undefined,{repo:f.repo}) as {finding:string;repairable?:true};
  assert.equal(broken.repairable,true);assert.match(broken.finding,/^crucible\.json no longer loads: /);
  await f.commit({id:'p',repo:'.',target:'main',checks:[good,{name:'syntax',executable:'node',args:['--check','a.mjs']}]});
  const head=await new GitDelivery().command(f.repo,'rev-parse','HEAD');
  assert.deepEqual(await reviewCandidate({cwd:f.repo},f.base,undefined,{repo:f.repo}),{candidate:head});
 }finally{f.close();}
});

test('the check error names the check and the valid kinds',()=>{
 assert.throws(()=>parseProjectChecks({checks:[bad]}),/Invalid project check command "syntax": kind "syntax" is not valid; use one of test, property, affected, ci/);
 assert.throws(()=>parseProjectChecks({checks:[{name:'u',executable:'node',args:'x'}]}),/Invalid project check command "u": .*args/);
 assert.throws(()=>parseProjectChecks({checks:[{executable:'node',args:[]}]}),/Invalid project check command: .*name/);
});

type Review={finding?:string;repairable?:true;candidate?:string};
const review=(f:{repo:string;base:string},configFile?:string)=>reviewCandidate({cwd:f.repo},f.base,undefined,{repo:f.repo,configFile}) as Promise<Review>;

test('a candidate that deletes the project file is refused, even when a legacy file would then be found',async()=>{
 const f=await fixture();try{
  const git=new GitDelivery();
  writeFileSync(join(f.repo,'herdr-factory.json'),'{"stale":');await git.command(f.repo,'add','.');await git.command(f.repo,'commit','-m','legacy');
  const base=await git.command(f.repo,'rev-parse','HEAD');
  await git.command(f.repo,'rm','crucible.json');await git.command(f.repo,'commit','-m','delete');
  const result=await review({repo:f.repo,base});
  assert.equal(result.repairable,true);assert.match(result.finding!,/^herdr-factory\.json no longer loads/);
  await git.command(f.repo,'rm','herdr-factory.json');await git.command(f.repo,'commit','-m','delete both');
  assert.match((await review({repo:f.repo,base})).finding!,/^(crucible|herdr-factory)\.json was removed/);
  const sole=await fixture();try{await new GitDelivery().command(sole.repo,'rm','crucible.json');await new GitDelivery().command(sole.repo,'commit','-m','rm');
   assert.match((await review(sole)).finding!,/^crucible\.json was removed/);}finally{sole.close();}
 }finally{f.close();}
});

test('a base without a project file may stay without one',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-project-gate-')),repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
 try{
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Gate');await git.command(repo,'config','user.email','gate@example.invalid');
  writeFileSync(join(repo,'a.txt'),'a');await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
  const base=await git.command(repo,'rev-parse','HEAD');
  writeFileSync(join(repo,'a.txt'),'b');await git.command(repo,'commit','-am','edit');
  assert.equal((await review({repo,base})).candidate,await git.command(repo,'rev-parse','HEAD'));
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('the gate refuses what start refuses beyond the checks, and accepts bootstrap',async()=>{
 const f=await fixture();try{
  const refused:[string,unknown][]=[
   ['id',{repo:'.',target:'main',checks:[good]}],
   ['deliveryBranches',{id:'p',repo:'.',target:'main',checks:[good],deliveryBranches:['bad']}],
   ['checkBudget',{id:'p',repo:'.',target:'main',checks:[good],checkBudget:'x'}],
   ['permissions',{id:'p',repo:'.',target:'main',checks:[good],permissions:'x'}],
  ];
  for(const [name,config] of refused){
   await f.commit(config as object);
   const result=await review(f);
   assert.equal(result.repairable,true,name);assert.match(result.finding!,/^crucible\.json no longer loads: /,name);
  }
  await f.commit({id:'p',repo:'.',target:'main',bootstrap:true,checks:[]});
  assert.ok((await review(f)).candidate,'bootstrap with empty checks is a project start accepts');
 }finally{f.close();}
});

test('the file discovery picks is validated: a new crucible.json shadows a valid legacy file, an unchanged broken base is left alone',async()=>{
 const f=await fixture('herdr-factory.json');try{
  const git=new GitDelivery();
  writeFileSync(join(f.repo,'crucible.json'),JSON.stringify({id:'p',repo:'.',target:'main',checks:[good,bad]}));await git.command(f.repo,'add','.');await git.command(f.repo,'commit','-m','shadow');
  const result=await review(f);
  assert.match(result.finding!,/^crucible\.json no longer loads: Invalid project check command "syntax"/);
  // The shadowing file is itself the base of the next candidate and stays broken: nothing the candidate changed.
  const base=await git.command(f.repo,'rev-parse','HEAD');
  writeFileSync(join(f.repo,'x.txt'),'x');await git.command(f.repo,'add','.');await git.command(f.repo,'commit','-m','other');
  assert.ok((await review({repo:f.repo,base})).candidate);
 }finally{f.close();}
});

test('on Windows a project file added with different letter case is the project file',async()=>{
 const f=await fixture('herdr-factory.json');try{
  const git=new GitDelivery();
  writeFileSync(join(f.repo,'Crucible.json'),JSON.stringify({id:'p',repo:'.',target:'main',checks:[good]}));await git.command(f.repo,'add','.');await git.command(f.repo,'commit','-m','case');
  const head=await git.command(f.repo,'rev-parse','HEAD');
  assert.equal((await projectFileAt(git,f.repo,head,'win32'))?.name,'Crucible.json');
  assert.equal((await projectFileAt(git,f.repo,head,'linux'))?.name,'herdr-factory.json');
  assert.equal((await projectFileAt(git,f.repo,f.base,'win32'))?.name,'herdr-factory.json');
 }finally{f.close();}
});

test('a candidate with no checks and no bootstrap is refused as start refuses it, unless the base already was',async()=>{
 const f=await fixture();try{
  await f.commit({id:'p',repo:'.',target:'main',checks:[]});
  const refused=await review(f);
  assert.equal(refused.repairable,true);assert.match(refused.finding!,/^crucible\.json declares no checks and no bootstrap: Declare at least one command under `checks`/);
  const base=await new GitDelivery().command(f.repo,'rev-parse','HEAD');
  await f.commit({id:'p',repo:'.',target:'main',checks:[],codebaseMemory:false});
  assert.ok((await review({repo:f.repo,base})).candidate,'a base that already had no checks stays startable-as-before');
 }finally{f.close();}
});

test('a project registered with a config file outside the repository is not gated; one at another path in the repository is',async()=>{
 const f=await fixture();try{
  const external=join(tmpdir(),'elsewhere','crucible.json');
  await f.commit('{"id":');
  assert.ok((await review(f,external)).candidate,'the repository crucible.json is not what start reads');
  assert.match((await review(f)).finding!,/^crucible\.json no longer loads/);
  const git=new GitDelivery();
  await git.command(f.repo,'rm','crucible.json');await git.command(f.repo,'commit','-m','delete');
  assert.ok((await review(f,external)).candidate,'deleting the unused repository file is allowed');
 }finally{f.close();}
 const g=await fixture();try{
  mkdirSync(join(g.repo,'config'));const git=new GitDelivery();
  writeFileSync(join(g.repo,'config','crucible.json'),JSON.stringify({id:'p',repo:'..',target:'main',checks:[good]}));await git.command(g.repo,'add','.');await git.command(g.repo,'commit','-m','nonstandard');
  const base=await git.command(g.repo,'rev-parse','HEAD'),file=join(g.repo,'config','crucible.json');
  writeFileSync(file,JSON.stringify({id:'p',repo:'..',target:'main',checks:[good,bad]}));await git.command(g.repo,'commit','-am','break');
  const broken=await review({repo:g.repo,base},file);
  assert.equal(broken.repairable,true);assert.match(broken.finding!,/^config\/crucible\.json no longer loads: Invalid project check command "syntax"/);
  await git.command(g.repo,'rm','-q','config/crucible.json');await git.command(g.repo,'commit','-m','remove');
  assert.match((await review({repo:g.repo,base},file)).finding!,/^config\/crucible\.json was removed/);
 }finally{g.close();}
});

test('the gate runs on a capture only: not for a re-read that passes no project',async()=>{
 const f=await fixture();try{
  await f.commit('{"id":');
  const head=await new GitDelivery().command(f.repo,'rev-parse','HEAD');
  assert.deepEqual(await reviewCandidate({cwd:f.repo},f.base),{candidate:head});
 }finally{f.close();}
});

test('the .factory directory is found regardless of case on Windows, and a symlinked project file is not read as JSON',async()=>{
 const f=await fixture('herdr-factory.json');try{
  const git=new GitDelivery();
  mkdirSync(join(f.repo,'.Factory'));writeFileSync(join(f.repo,'.Factory','Project.json'),'{}');
  await git.command(f.repo,'rm','-q','herdr-factory.json');await git.command(f.repo,'add','.');await git.command(f.repo,'commit','-m','case');
  const head=await git.command(f.repo,'rev-parse','HEAD');
  assert.equal((await projectFileAt(git,f.repo,head,'win32'))?.name,'.Factory/Project.json');
  assert.equal(await projectFileAt(git,f.repo,head,'linux'),undefined);
 }finally{f.close();}
 const g=await fixture();try{
  const git=new GitDelivery();
  writeFileSync(join(g.repo,'real.json'),JSON.stringify({id:'p',repo:'.',target:'main',checks:[good]}));
  await git.command(g.repo,'rm','-q','crucible.json');symlinkSync('real.json',join(g.repo,'crucible.json'));await git.command(g.repo,'add','.');await git.command(g.repo,'commit','-m','link');
  assert.equal((await projectFileAt(git,g.repo,await git.command(g.repo,'rev-parse','HEAD')))?.symlink,true);
  assert.ok((await review(g)).candidate,'a symlinked project file is not a false "no longer loads"');
 }finally{g.close();}
});
