import './require-harness.ts';
import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import childProcess,{execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,symlinkSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join,parse,toNamespacedPath} from 'node:path';
import {GitDelivery} from '../src/project/git.ts';
import {findHelperExecutable} from '../src/platform/helper-executable.ts';
import {installedGit,windowsLongPathWarning} from '../src/platform/windows-long-paths.ts';

test('the Windows long-path probe reports the exact fixes for disabled settings',()=>{
 const key=String.raw`HKLM\SYSTEM\CurrentControlSet\Control\FileSystem`;
 const warning=(registry:string|undefined,git:string|undefined)=>windowsLongPathWarning('win32',(command,args)=>{
  if(command==='reg.exe'){
   assert.deepEqual(args,['query',key,'/v','LongPathsEnabled']);
   return registry;
  }
  assert.equal(command,'git');
  assert.deepEqual(args,['config','--show-scope','--type=bool','--get','core.longpaths']);
  return git;
 });
 const enabled='    LongPathsEnabled    REG_DWORD    0x1\r\n';
 const disabled='    LongPathsEnabled    REG_DWORD    0x0\r\n';
 assert.equal(warning(enabled,'system\ttrue'),undefined);
 const registryOnly=warning(disabled,'system\ttrue');
 assert.ok(registryOnly?.includes(`reg add ${key} /v LongPathsEnabled /t REG_DWORD /d 1 /f`));
 assert.doesNotMatch(registryOnly??'',/git config/);
 const gitOnly=warning(enabled,'local\tfalse');
 assert.match(gitOnly??'',/git config --local core\.longpaths true/);
 assert.doesNotMatch(gitOnly??'',/reg add/);
 const both=warning(disabled,undefined);
 assert.match(both??'',/reg add.*git config --global core\.longpaths true/);
 assert.doesNotMatch(both??'',/[\r\n]/);
 assert.equal(windowsLongPathWarning('linux',()=>assert.fail('Windows settings must not be read')),undefined);
});

test('Git discovery uses a portable executable on PATH outside the project and working directory',
 {skip:process.platform!=='win32'},t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-portable-git-'));
 const project=join(root,'project'),cwd=join(root,'working'),local=join(project,'bin');
 const portable=join(root,'Portable Git','cmd'),alias=join(root,'path-alias'),projectAlias=join(root,'project-alias');
 for(const directory of [local,cwd,join(cwd,'relative'),portable]){
  mkdirSync(directory,{recursive:true});
  writeFileSync(join(directory,'git.exe'),'');
 }
 mkdirSync(join(cwd,'.git'));
 for(const directory of [local,portable])writeFileSync(join(directory,'gh.exe'),'');
 symlinkSync(portable,alias,'junction');
 symlinkSync(local,projectAlias,'junction');
 const unsafe=[cwd,'relative',local,projectAlias].join(';');
 const empty=join(root,'missing');
 const env={ProgramW6432:empty,ProgramFiles:empty,'ProgramFiles(x86)':empty,LOCALAPPDATA:empty,PATH:unsafe+';"'+alias+'"'};
 const saved=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
 const previousCwd=process.cwd();
 const registry=t.mock.method(childProcess,'spawnSync',(command:string)=>{
  assert.match(command,/[\\/]System32[\\/]reg\.exe$/i);
  return {status:1,stdout:''};
 });
 syncBuiltinESMExports();
 try {
  Object.assign(process.env,env);
  process.chdir(cwd);
  const executable=realpathSync.native(join(portable,'git.exe'));
  assert.equal(installedGit(project),executable);
  const projectInstall=join(project,'Git','cmd');
  mkdirSync(projectInstall,{recursive:true});
  writeFileSync(join(projectInstall,'git.exe'),'');
  process.env.ProgramW6432=project;
  assert.equal(installedGit(project),executable,'installation hints must exclude the project too');
  process.env.PATH='..\\Portable Git\\cmd';
  assert.equal(installedGit(project),executable);
  process.env.PATH=unsafe;
  assert.throws(()=>installedGit(project),/Could not find Git for Windows/);
  for(const parent of [root,parse(root).root]){
   process.chdir(parent);
   process.env.PATH=unsafe+';"'+alias+'"';
   assert.equal(installedGit(project),executable,parent);
   assert.equal(findHelperExecutable([join(local,'gh.exe'),join(portable,'gh.exe')],{outside:[project],excludeCheckouts:true}),
    realpathSync.native(join(portable,'gh.exe')),parent);
  }
 } finally {
  process.chdir(previousCwd);
  for(const [key,value] of Object.entries(saved))if(value===undefined)delete process.env[key];else process.env[key]=value;
  registry.mock.restore();
  syncBuiltinESMExports();
 }
});

function fixture(t:TestContext){
 const count=Number(process.env.GIT_CONFIG_COUNT??0);assert.ok(Number.isSafeInteger(count)&&count>=0);
 const values={GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_COUNT:String(count+1),['GIT_CONFIG_KEY_'+count]:'core.longpaths',['GIT_CONFIG_VALUE_'+count]:'false'};
 const previous=Object.fromEntries(Object.keys(values).map(key=>[key,process.env[key]]));
 Object.assign(process.env,values);
 t.after(()=>{for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;});
 const root=mkdtempSync(join(tmpdir(),'hf-git-path-')),repo=join(root,'repo');mkdirSync(repo);
 const raw=(cwd:string,...args:string[])=>execFileSync('git',args,{cwd,windowsHide:true,encoding:'utf8'}).trim();
 raw(repo,'init','-b','main');raw(repo,'config','user.name','Test');raw(repo,'config','user.email','test@example.invalid');
 raw(repo,'config','core.longpaths','false');writeFileSync(join(repo,'value.txt'),'baseline');raw(repo,'add','.');raw(repo,'commit','-m','baseline');
 const head=raw(repo,'rev-parse','HEAD');
 const output=(label:string)=>{const parent=join(root,label.repeat(205-root.length-1));mkdirSync(parent);return parent;};
 return {root,repo,head,raw,output};
}

test('Factory Git clones and compares full commit ranges in deep Windows paths without changing saved settings',
 {skip:process.platform!=='win32'},async t=>{
 const f=fixture(t),output=f.output('a'),snapshot=join(output,'snapshot');
 // A no-checkout clone can fit where checking out a tracked file exceeds MAX_PATH.
 const directory='deep-'+'x'.repeat(70),file=join(directory,'value.txt');
 mkdirSync(join(f.repo,directory));writeFileSync(join(f.repo,file),'deep file');
 f.raw(f.repo,'add','.');f.raw(f.repo,'commit','-m','deep file');
 const head=f.raw(f.repo,'rev-parse','HEAD');
 assert.ok(join(snapshot,file).length>260);
 await t.test('raw Git rejects a deep path with core.longpaths disabled',control=>{
  const raw=(cwd:string,...args:string[])=>spawnSync('git',['-c','core.longpaths=false',...args],{cwd,windowsHide:true,encoding:'utf8'});
  const clone=raw(output,'clone','--no-hardlinks','--no-checkout',f.repo,snapshot);
  const negative=clone.status===0?raw(snapshot,'checkout','--detach',head):clone;
  assert.ifError(negative.error);
  if(negative.status===0){
   assert.equal(readFileSync(toNamespacedPath(join(snapshot,file)),'utf8'),'deep file');
   control.skip('Git cloned and checked out a path over MAX_PATH with core.longpaths=false on this Windows configuration');
   return;
  }
  assert.equal(negative.signal,null);
  assert.match(negative.stderr,/Filename too long/i);
 });
 const target=f.output('b'),adapter=new GitDelivery(),cloned=join(target,'snapshot');
 await adapter.command(target,'clone','--no-hardlinks','--no-checkout',f.repo,cloned);
 await adapter.command(cloned,'checkout','--detach',head);
 assert.equal(readFileSync(join(cloned,'value.txt'),'utf8'),'baseline');
 assert.equal(readFileSync(toNamespacedPath(join(cloned,file)),'utf8'),'deep file');
 assert.match(await adapter.command(cloned,'diff','--stat',`${f.head}...${head}`),/1 file changed/);
 assert.equal(f.raw(f.repo,'config','--local','--get','core.longpaths'),'false');
});

for(const aliased of [false,true])test(`Factory Git checks out a deep Windows worktree from ${aliased?'a junction':'the repository root'}`,
 {skip:process.platform!=='win32'},async t=>{
 const f=fixture(t),adapter=new GitDelivery();
 const repo=aliased?join(f.root,'aliases','repo'):f.repo;
 if(aliased){mkdirSync(join(f.root,'aliases'));symlinkSync(f.repo,repo,'junction');}
 const project={repo,target:'main'};
 const path=join(f.output('d'),'new-worktree');
 const workspace=await adapter.create(project,'deep-worktree',path,f.head);
 assert.deepEqual(workspace,{path,branch:'factory/deep-worktree',base:f.head});
 assert.equal(readFileSync(join(path,'value.txt'),'utf8'),'baseline');
 assert.equal(await adapter.candidate(path),f.head);
 writeFileSync(join(path,'value.txt'),'retained edit');
 assert.deepEqual(await adapter.create(project,'deep-worktree',path,f.head),workspace);
 assert.equal(readFileSync(join(path,'value.txt'),'utf8'),'retained edit');
 assert.equal(f.raw(f.repo,'config','--local','--get','core.longpaths'),'false');
});
