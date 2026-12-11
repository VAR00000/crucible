import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {GitDelivery} from '../src/git.ts';
import {FactoryStore,type Job} from '../src/store.ts';
import {prepareProject} from '../src/startup.ts';
import {HerdrAdapter,type Invocation,type Handle,type Observation} from '../src/herdr.ts';
import {loadProject,type Project} from '../src/project.ts';
import {preparePolicy} from '../src/temporal/policy.mjs';
import {checkEnvironment,checkInputFiles} from '../src/check-environment.ts';

const execute=promisify(execFile);
class Commands extends HerdrAdapter{
 readonly results=new Map<string,Observation>();
 override async checkEnvironment():Promise<string>{return checkEnvironment();}
 override async launch(spec:Invocation):Promise<Handle>{mkdirSync(spec.directory,{recursive:true});let stdout='',stderr='';
  const checkInputs=spec.checkAdmission?checkInputFiles(spec):undefined;
  try{const result=await execute(spec.executable,spec.args,{cwd:spec.cwd,windowsHide:true,timeout:15000});stdout=result.stdout;stderr=result.stderr;this.results.set(spec.id,{state:'completed',exitCode:0});}
  catch(error){const failure=error as any;stdout=failure.stdout??'';stderr=failure.stderr??'';this.results.set(spec.id,{state:'completed',exitCode:typeof failure.code==='number'?failure.code:-1,failureCode:typeof failure.code==='string'?failure.code:undefined});}
  if(spec.checkAdmission){
   writeFileSync(join(spec.directory,'invocation.json'),JSON.stringify(spec));
   writeFileSync(join(spec.directory,'started.json'),JSON.stringify({id:spec.id,checkEnvironment:checkEnvironment()}));
   writeFileSync(join(spec.directory,'result.json'),JSON.stringify({id:spec.id,...this.results.get(spec.id),checkInputs}));
  }
  writeFileSync(join(spec.directory,'stdout.log'),stdout);writeFileSync(join(spec.directory,'stderr.log'),stderr);return {id:spec.id,address:'completed-tool-command',directory:spec.directory};}
 override async observe(handle:Handle):Promise<Observation>{return this.results.get(handle.id)!;}
 override async stop(_handle:Handle):Promise<void>{}
}
async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-generic-quality-')),repo=join(root,'repo');mkdirSync(repo);const git=new GitDelivery();
 await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Fixture');await git.command(repo,'config','user.email','fixture@example.invalid');
 writeFileSync(join(repo,'package.json'),JSON.stringify({type:'module',scripts:{check:'node --check app.ts',build:'node --check app.ts',test:'node --test app.test.ts'}}));
 writeFileSync(join(repo,'app.ts'),'export const value = 1;\n');writeFileSync(join(repo,'app.test.ts'),"import assert from 'node:assert/strict';import {value} from './app.ts';assert.equal(value,2);\n");
 await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');const store=new FactoryStore(join(root,'factory.sqlite'));
 return {root,repo,git,store};
}
for(const affected of [false,true])test(`Node startup uses ${affected?'the declared delivery test':'project scripts'} ahead of incidental helpers`,async()=>{
 const f=await fixture();try{
  if(affected){
   const packagePath=join(f.repo,'package.json'),manifest=JSON.parse(readFileSync(packagePath,'utf8'));
   manifest.scripts['test:delivery']='node --test app.test.ts';writeFileSync(packagePath,JSON.stringify(manifest));
  }
  mkdirSync(join(f.repo,'scripts'));writeFileSync(join(f.repo,'scripts/Shape.csproj'),'<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework></PropertyGroup></Project>');writeFileSync(join(f.repo,'scripts/helper.py'),'print("helper")\n');
  await f.git.command(f.repo,'add','.');await f.git.command(f.repo,'commit','-m','auxiliary tools');
  const project=await prepareProject(f.repo,f.store);assert.deepEqual(project.checks.map(check=>check.name),['npm run check','npm run build',affected?'npm run test:delivery':'npm run test']);assert.equal(project.target,'main');
 }finally{f.store.close();}
});
test('mixed primary stacks need explicit checks; removed collector configuration names its replacement',async()=>{
 const f=await fixture();try{
  writeFileSync(join(f.repo,'App.csproj'),'<Project Sdk="Microsoft.NET.Sdk"/>');await f.git.command(f.repo,'add','.');await f.git.command(f.repo,'commit','-m','mixed primary stack');
  await assert.rejects(prepareProject(f.repo,f.store),/Mixed primary.*declare them under `checks`/);
  const path=join(f.repo,'herdr-factory.json'),configuration={id:'explicit',repo:'.',target:'main',checks:[{name:'full project check',executable:process.execPath,args:['--test','app.test.ts']}]};
  writeFileSync(path,JSON.stringify(configuration));
  const project=await prepareProject(f.repo,f.store);assert.equal(project.id,'explicit');assert.equal(project.checks[0]!.kind,'test','An omitted kind is an ordinary command');
  writeFileSync(path,JSON.stringify({...configuration,qualityPolicy:{mode:'project-checks',reason:'legacy'}}));
  assert.equal(loadProject(path).id,'explicit','A legacy project-checks policy is the default and is accepted');
  writeFileSync(path,JSON.stringify({...configuration,quality:{language:'python',python:'python',duplication:'jscpd',sources:['src'],tests:['tests'],testArgs:['-m','unittest']}}));
  assert.throws(()=>loadProject(path),/quality collectors were removed.*under `checks`/);
  writeFileSync(path,JSON.stringify({...configuration,checks:[]}));
  assert.throws(()=>loadProject(path),/Declare at least one command under `checks`/);
 }finally{f.store.close();}
});

const ecosystems:[string,Record<string,string>,string[]][]=[
 ['Rust',{'Cargo.toml':'[package]\nname = "x"\n'},['cargo','test']],
 ['Go',{'go.mod':'module example.com/x\n'},['go','test','./...']],
 ['Make',{'Makefile':'build:\n\techo build\ntest:\n\techo ok\n'},['make','test']],
 ['Node test runner',{'lib.js':'export const one=1;\n','test/lib.test.js':"import test from 'node:test';\ntest('one',()=>{});\n"},[process.execPath,'--test']],
 ['Node test runner without a test script',{'package.json':'{"type":"module"}','test/lib.test.js':"import {test} from 'node:test';\ntest('one',()=>{});\n"},[process.execPath,'--test']],
];
for(const [name,files,command] of ecosystems)test(`automatic startup infers ${name} test commands as a convenience`,async()=>{
 const f=await fixture();try{
  await f.git.command(f.repo,'rm','-q','package.json','app.ts','app.test.ts');
  for(const [file,content] of Object.entries(files)){mkdirSync(dirname(join(f.repo,file)),{recursive:true});writeFileSync(join(f.repo,file),content);}
  await f.git.command(f.repo,'add','.');await f.git.command(f.repo,'commit','-m',name);
  const project=await prepareProject(f.repo,f.store);
  assert.deepEqual(project.checks.map(check=>[check.executable,...check.args]),[command]);
 }finally{f.store.close();}
});

test('automatic startup without inferable commands asks for declared checks in one sentence',async()=>{
 const f=await fixture();try{
  await f.git.command(f.repo,'rm','-q','package.json','app.ts','app.test.ts');
  writeFileSync(join(f.repo,'main.zig'),'pub fn main() void {}\n');await f.git.command(f.repo,'add','.');await f.git.command(f.repo,'commit','-m','zig');
  await assert.rejects(prepareProject(f.repo,f.store),{message:'Cannot infer test commands for this repository; declare them under `checks` in crucible.json.'});
 }finally{f.store.close();}
});

test('Node test files that do not use the built-in runner still need a test script',async()=>{
 const f=await fixture();try{
  await f.git.command(f.repo,'rm','-q','app.ts','app.test.ts');
  writeFileSync(join(f.repo,'package.json'),'{"type":"module"}');mkdirSync(join(f.repo,'test'));
  writeFileSync(join(f.repo,'test','lib.test.js'),"describe('one',()=>it('works',()=>expect(1).toBe(1)));\n");
  await f.git.command(f.repo,'add','.');await f.git.command(f.repo,'commit','-m','jest style');
  await assert.rejects(prepareProject(f.repo,f.store),{message:'Node startup requires a test script or explicit project checks'});
 }finally{f.store.close();}
});

test('every project uses its checks with a conflict-marker Git sanity check; whitespace style is left to the project',async()=>{
 const f=await fixture();try{
  const base=await f.git.command(f.repo,'rev-parse','HEAD');
  const project:Project={id:'p',repo:f.repo,target:'main',checks:[{name:'tests',kind:'test',executable:process.execPath,args:['--test']}]};
  const author={id:'author',directory:join(f.root,'author'),cwd:f.repo};
  writeFileSync(join(f.repo,'README.md'),'Trailing  \n');await f.git.command(f.repo,'add','.');await f.git.command(f.repo,'commit','-m','docs');
  const docs=await f.git.command(f.repo,'rev-parse','HEAD');
  const policy=await preparePolicy(author,docs,base,project,true,'workspace');
  assert.equal(policy.finding,undefined);assert.equal(policy.checks?.length,1);assert.equal('quality' in policy,false);
  writeFileSync(join(f.repo,'README.md'),'<<<<<<< ours\na\n=======\nb\n>>>>>>> theirs\n');await f.git.command(f.repo,'commit','-am','conflict');
  const conflicted=await preparePolicy(author,await f.git.command(f.repo,'rev-parse','HEAD'),docs,project,true,'workspace');
  assert.equal(conflicted.repairRequired,true);assert.match(conflicted.finding??'',/conflict marker/);
  const empty=await preparePolicy(author,docs,base,{...project,checks:[]},true,'workspace');
  assert.match(empty.finding??'',/Declare at least one command under `checks`/);
 }finally{f.store.close();}
});

test('project policy defaults to a separate check workspace and an explicit opt-out keeps the Developer cwd',async()=>{
 const f=await fixture();try{
  const base=await f.git.command(f.repo,'rev-parse','HEAD');
  const author=await f.git.create({repo:f.repo,target:'main'},'author',join(f.root,'work'));
  const owner={id:'author',directory:join(f.root,'author'),cwd:author.path};
  const path=join(f.repo,'herdr-factory.json'),config={id:'p',repo:'.',target:'main',checks:[{name:'test',executable:process.execPath,args:['--version']}]};
  const forced=loadProject(path,JSON.stringify({...config,cleanChecks:true}));
  const optedOut=loadProject(path,JSON.stringify({...config,cleanChecks:false}));
  const prepare=(project:Project)=>preparePolicy(owner,base,base,project,true,'workspace');
  const clean=await prepare(loadProject(path,JSON.stringify(config))),explicit=await prepare(forced),developer=await prepare(optedOut);
  assert.notEqual(clean.checks?.[0]?.cwd,owner.cwd);
  assert.equal(clean.checks?.[0]?.checkWorkspace,'clean');
  assert.equal(explicit.policyHash,clean.policyHash);
  assert.equal(developer.checks?.[0]?.cwd,owner.cwd);
  assert.equal(developer.checks?.[0]?.checkWorkspace,'developer');
  assert.notEqual(developer.policyHash,clean.policyHash);
  assert.throws(()=>loadProject(path,JSON.stringify({...config,cleanChecks:'false'})),/cleanChecks must be a boolean/);
 }finally{f.store.close();}
});

for(const mode of ['missing-test','other-manager'] as const)test(`automatic Node ${mode} requires explicit commands`,async()=>{
 const f=await fixture();try{
  if(mode==='missing-test')writeFileSync(join(f.repo,'package.json'),JSON.stringify({scripts:{build:'node --check app.ts'}}));
  else writeFileSync(join(f.repo,'pnpm-lock.yaml'),'lockfileVersion: 9\n');
  await f.git.command(f.repo,'add','.');await f.git.command(f.repo,'commit','-m','project policy');
  await assert.rejects(prepareProject(f.repo,f.store),mode==='missing-test'?/test script/:/pinned package manager/);
 }finally{f.store.close();}
});

test('nested Python primary projects cannot be silently omitted by Node discovery',async()=>{
 for(const path of ['backend/pyproject.toml','services/api/setup.py']){
  const f=await fixture();try{
   const parts=path.split('/');mkdirSync(join(f.repo,...parts.slice(0,-1)),{recursive:true});writeFileSync(join(f.repo,path),'# Primary Python project\n');
   await f.git.command(f.repo,'add','.');await f.git.command(f.repo,'commit','-m','Python service');await assert.rejects(prepareProject(f.repo,f.store),/Mixed primary/);
  }finally{f.store.close();}
 }
});
