import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFile,spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,realpathSync,writeFileSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {test} from 'node:test';
import {GitDelivery} from '../src/project/git.ts';
import {prepareProject,repositoryState} from '../src/project/startup.ts';
import {FactoryStore} from '../src/store.ts';
import {rememberState} from './remembered-state.ts';

// A command run in a repository without a project file finds its project, checks and state by itself.
const execute=promisify(execFile);

async function repository(){
  const root=mkdtempSync(join(tmpdir(),'hf-auto-start-')),repo=join(root,'repo'),state=join(root,'state');mkdirSync(repo);mkdirSync(state);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Test');await git.command(repo,'config','user.email','factory@example.invalid');
  writeFileSync(join(repo,'calc.py'),'def identity(value):\n    return value\n');
  writeFileSync(join(repo,'test_calc.py'),'import unittest\nfrom calc import identity\nclass Tests(unittest.TestCase):\n    def test_identity(self): self.assertEqual(identity(42),42)\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','existing project');
  return {root,repo,state,git};
}

test('starting inside a Python repository keeps the selected branch without a config or source edits',async()=>{
  const {repo,state,git}=await repository(),nested=join(repo,'folder');mkdirSync(nested);
  const before=await git.command(repo,'status','--porcelain'),head=await git.command(repo,'rev-parse','HEAD');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const project=await prepareProject(nested,store);
    assert.equal(realpathSync.native(project.repo),realpathSync.native(repo));assert.equal(project.target,'main');
    assert.equal(await git.command(repo,'for-each-ref','--format=%(refname)','refs/heads/delivery'),'');assert.equal(await git.command(repo,'rev-parse','main'),head);
    assert.equal(await git.command(repo,'status','--porcelain'),before);
    const check=project.checks[0]!;const result=await execute(check.executable,check.args,{cwd:repo,windowsHide:true,timeout:15000});assert.match(result.stdout+result.stderr,/Ran 1 test/);
  }finally{store.close();}
});

test('starting in an SDK-style C# repository identifies its real production and test projects automatically',async t=>{
  const environment={...process.env,DOTNET_CLI_TELEMETRY_OPTOUT:'1',DOTNET_GENERATE_ASPNET_CERTIFICATE:'false',DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false'};
  const dotnetSdk=spawnSync('dotnet',['--list-sdks'],{env:environment,encoding:'utf8',windowsHide:true,timeout:15000}).stdout?.match(/^(\d+)\.\d+\.\d+/m)?.[1];
  const {repo,state,git}=await repository();unlinkSync(join(repo,'calc.py'));unlinkSync(join(repo,'test_calc.py'));
  mkdirSync(join(repo,'Production'));mkdirSync(join(repo,'Tests'));
  writeFileSync(join(repo,'Production/Production.csproj'),`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net${dotnetSdk??10}.0</TargetFramework></PropertyGroup></Project>`);
  writeFileSync(join(repo,'Production/Calc.cs'),'public static class Calc { public static int Identity(int value) => value; }');
  writeFileSync(join(repo,'Tests/Tests.csproj'),`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net${dotnetSdk??10}.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.14.1"/><PackageReference Include="xunit" Version="2.9.3"/><PackageReference Include="xunit.runner.visualstudio" Version="3.1.4"/><PackageReference Include="coverlet.collector" Version="10.1.0"/><ProjectReference Include="../Production/Production.csproj"/></ItemGroup></Project>`);
  writeFileSync(join(repo,'Tests/Tests.cs'),'using Xunit; public class Tests { [Fact] public void Identity() => Assert.Equal(42,Calc.Identity(42)); }');
  writeFileSync(join(repo,'.gitignore'),'bin/\nobj/\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','C# project');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const project=await prepareProject(repo,store);
    assert.equal(project.target,'main');
    assert.deepEqual(project.checks[0]?.args,['test','Tests/Tests.csproj','--nologo']);
    const check=project.checks[0]!;
    assert.equal(check.executable,'dotnet');
    await t.test('execute the discovered .NET test',{skip:dotnetSdk?false:'needs a .NET SDK (dotnet --list-sdks is empty)'},async()=>{
      const result=await execute(check.executable,check.args,{cwd:repo,env:environment,windowsHide:true,timeout:120000});
      assert.match(result.stdout,/Passed:\s+1/);
    });
    assert.equal(await git.command(repo,'status','--porcelain'),'');
  }finally{store.close();}
});

test('startup finds an earlier repository-local state automatically without an explicit state argument',async()=>{
  const {root,repo}=await repository(),state=join(repo,'.factory','state');mkdirSync(state,{recursive:true});
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    store.registerProject({id:'previous',repo,target:'main',checks:[{name:'existing',kind:'test',executable:process.execPath,args:['--version']}]});
    assert.equal(realpathSync.native(await repositoryState(repo,join(root,'default'))),realpathSync.native(state));
    assert.equal((await prepareProject(repo,store)).id,'previous');
  }finally{store.close();}
});

test('automatic setup honors a local factory configuration instead of replacing custom commands and delivery settings',async()=>{
  const {repo,state,git}=await repository();mkdirSync(join(repo,'.factory'));
  const configured={id:'hand-configured',repo:'..',target:'main',concurrency:2,checks:[{name:'custom tests',kind:'test',executable:process.execPath,args:['--version']}]};
  writeFileSync(join(repo,'.factory/project.json'),JSON.stringify(configured));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const project=await prepareProject(repo,store);
    assert.equal(project.id,'hand-configured');assert.deepEqual(project.checks,configured.checks);assert.equal(project.target,'main');
    assert.equal(await git.command(repo,'for-each-ref','--format=%(refname)','refs/heads/delivery'),'');
  }finally{store.close();}
});

test('a repository first opened with custom state is recognized later through a linked worktree without any flags',async()=>{
  const {root,repo,state,git}=await repository(),store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const first=await prepareProject(repo,store);store.registerProject(first);await rememberState(repo,state);
    const alias=join(root,'linked');await git.command(repo,'worktree','add','-b','other-view',alias,'HEAD');
    assert.equal(realpathSync.native(await repositoryState(alias,join(root,'default'))),realpathSync.native(state));
    const project=await prepareProject(alias,store);
    assert.equal(project.target,'other-view');assert.notEqual(project.id,first.id,'Another branch is another project');
    assert.equal(realpathSync.native(project.repo),realpathSync.native(alias));
  }finally{store.close();}
});

test('Python test runner detection respects pytest configuration even when tests do not import pytest',async()=>{
  const {repo,state,git}=await repository();
  writeFileSync(join(repo,'pyproject.toml'),'[project]\nname="existing-python"\nversion="0.1.0"\n[tool.pytest.ini_options]\ntestpaths=["."]\n');
  writeFileSync(join(repo,'test_calc.py'),'from calc import identity\ndef test_identity():\n    assert identity(42)==42\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','pytest configuration');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{assert.deepEqual((await prepareProject(repo,store)).checks[0]!.args,['-m','pytest']);}
  finally{store.close();}
});

test('an unrelated saved folder that is no longer a Git repository does not prevent automatic startup',async()=>{
  const {root,repo,state}=await repository(),old=join(root,'old-project');mkdirSync(old);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    store.registerProject({id:'old',repo:old,target:'main',checks:[{name:'old tests',kind:'test',executable:process.execPath,args:['--version']}]});
    assert.notEqual((await prepareProject(repo,store)).id,'old');
  }finally{store.close();}
});
