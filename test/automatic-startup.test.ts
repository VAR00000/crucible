import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawn,spawnSync,execFile} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,realpathSync,writeFileSync,unlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter,join,resolve} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {promisify} from 'node:util';
import {before,describe,test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {GitDelivery} from '../src/project/git.ts';
import {FactoryStore} from '../src/store.ts';
import {signedInAgentCiSkip, herdrCoreSkip} from './fixture-prerequisites.ts';
import {defaultHerdrCorePath} from '../src/agents/herdr-core-path.ts';

const execute=promisify(execFile),cli=resolve('src/cli.ts');
// The stand-ins answer only the metadata commands startup needs. Exercise real CLI discovery,
// containment, catalog validation and project checks without access to an account or a Core server.
async function installStartupProbes(directory:string){
  const claude=join(directory,process.platform==='win32'?'claude.exe':'claude');
  if(process.platform==='win32'){
    const source=join(directory,'StartupProbe.cs');
    writeFileSync(source,String.raw`using System;
      class StartupProbe {
        static int Main(string[] args) {
          switch(String.Join(" ",args)){
            case "ls --json": Console.WriteLine("[]"); return 0;
            case "--version": Console.WriteLine("2.1.332 (Claude Code)"); return 0;
            case "auth status --json":
              Console.WriteLine("{\"loggedIn\":true}");
              return Environment.GetEnvironmentVariable("FIXTURE_AUTH_FAILURE")=="1"?1:0;
            default: return 9;
          }
        }
      }`);
    await execute(join(process.env.WINDIR!,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),
      ['/nologo','/out:'+claude,source],{windowsHide:true,timeout:15_000});
  }else{
    writeFileSync(claude,`#!/bin/sh
case "$*" in
  'ls --json') echo '[]' ;;
  '--version') echo '2.1.332 (Claude Code)' ;;
  'auth status --json') echo '{"loggedIn":true}'; if [ "$FIXTURE_AUTH_FAILURE" = 1 ]; then exit 1; fi ;;
  *) exit 9 ;;
esac
`,{mode:0o700});
  }
  return claude;
}

const claudeReady=!signedInAgentCiSkip&&!herdrCoreSkip&&(()=>{
  const status=spawnSync('claude',['auth','status','--json'],{encoding:'utf8',windowsHide:true,timeout:15000,shell:false});
  try{return status.status===0&&JSON.parse(status.stdout).loggedIn===true;}catch{return false;}
})();
const installedSkip=herdrCoreSkip||signedInAgentCiSkip||(claudeReady?false:'needs the claude CLI installed and signed in (claude auth status)');

for(const installed of [false,true])describe(installed?'installed Herdr Core and Claude':'isolated startup probes',
 {skip:installed&&installedSkip},()=>{
const appData=mkdtempSync(join(tmpdir(),'hf-startup-appdata-'));
mkdirSync(join(appData,'crucible'));
writeFileSync(join(appData,'crucible','config.json'),JSON.stringify({version:1,default:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'}}));
const preload=join(appData,'console-worker.mjs');
const consoleTurn=new URL('../src/temporal/console-turn.mjs',import.meta.url).href;
const noWorker='data:text/javascript,'+encodeURIComponent("export function ensureTemporalWorker() { throw Error('Startup discovery fixture has no Worker'); }");
// Test project discovery and the retained input without dispatching a planning turn.
writeFileSync(preload,`import {registerHooks} from 'node:module';
 registerHooks({resolve(specifier,context,nextResolve){
  if(specifier==='./worker-startup.mjs'&&context.parentURL?.toLowerCase()===${JSON.stringify(consoleTurn.toLowerCase())})
   return {url:${JSON.stringify(noWorker)},shortCircuit:true};
  return nextResolve(specifier,context);
 }});`);
const environment:NodeJS.ProcessEnv={...process.env,LOCALAPPDATA:appData,HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1',
 DOTNET_CLI_HOME:join(appData,'dotnet'),NUGET_PACKAGES:join(appData,'nuget'),
 DOTNET_CLI_TELEMETRY_OPTOUT:'1',DOTNET_GENERATE_ASPNET_CERTIFICATE:'false',DOTNET_ADD_GLOBAL_TOOLS_TO_PATH:'false',
 HERDR_CORE_PATH:process.env.HERDR_CORE_PATH??defaultHerdrCorePath()};
if(!installed)before(async()=>{
  environment.HERDR_CORE_PATH=await installStartupProbes(appData);
  for(const key of Object.keys(environment))if(key.toLowerCase()==='path')delete environment[key];
  environment.PATH=appData+delimiter+(process.env.PATH??'');
});
const dotnetSdk=spawnSync('dotnet',['--list-sdks'],{env:environment,encoding:'utf8',windowsHide:true,timeout:15000}).stdout?.match(/^(\d+)\.\d+\.\d+/m)?.[1];
async function repository(){
  const root=mkdtempSync(join(tmpdir(),'hf-auto-start-')),repo=join(root,'repo'),state=join(root,'state');mkdirSync(repo);mkdirSync(state);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Test');await git.command(repo,'config','user.email','factory@example.invalid');
  writeFileSync(join(repo,'calc.py'),'def identity(value):\n    return value\n');
  writeFileSync(join(repo,'test_calc.py'),'import unittest\nfrom calc import identity\nclass Tests(unittest.TestCase):\n    def test_identity(self): self.assertEqual(identity(42),42)\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','existing project');
  return {root,repo,state,git};
}
async function open(cwd:string,args:string[],message?:string,env:NodeJS.ProcessEnv=environment){
  const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,cli,...args],{cwd,env,windowsHide:true,stdio:['pipe','pipe','pipe']});let output='',errors='';
  const closed=once(child,'close');
  child.stdout.on('data',chunk=>{output+=chunk;});child.stderr.on('data',chunk=>{errors+=chunk;});
  const until=async(done:()=>boolean)=>{const end=Date.now()+15000;while(!done()&&child.exitCode===null&&Date.now()<end)await setTimeout(30);assert.ok(done(),output+'\n'+errors);};
  try{
    await until(()=>output.includes('You> '));
    if(message){child.stdin.write(message+'\n');await until(()=>output.includes('Retained conversation'));}
    child.stdin.end();await until(()=>child.exitCode!==null);assert.equal(child.exitCode,0,errors);return output;
  }finally{if(child.exitCode===null&&child.signalCode===null)child.kill();await closed;}
}

if(!installed)test('a failed auth command cannot open a chat even with positive JSON',async()=>{
  const {repo,state}=await repository();
  const result=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,cli,'--state',state],
    {cwd:repo,env:{...environment,FIXTURE_AUTH_FAILURE:'1'},windowsHide:true,timeout:15_000,encoding:'utf8'});
  assert.ifError(result.error);
  assert.notEqual(result.status,0);
  assert.match(result.stderr,/claude auth status --json/);
  assert.doesNotMatch(result.stdout,/You> /);
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{assert.deepEqual(store.projects(),[]);assert.deepEqual(store.intakes(),[]);}finally{store.close();}
});

test('starting inside a Python repository keeps the selected branch without a config or source edits',async()=>{
  const {repo,state,git}=await repository(),nested=join(repo,'folder');mkdirSync(nested);
  const before=await git.command(repo,'status','--porcelain'),head=await git.command(repo,'rev-parse','HEAD');
  const store=new FactoryStore(join(state,'factory.sqlite')),release=(()=>{});
  try{
    await open(nested,['--state',state],'Add a useful documented example');
    const intake=store.intakes()[0];assert.ok(intake);const project=store.project(intake.project);
    assert.equal(realpathSync.native(project.repo),realpathSync.native(repo));assert.equal(project.target,'main');
    assert.equal(await git.command(repo,'for-each-ref','--format=%(refname)','refs/heads/delivery'),'');assert.equal(await git.command(repo,'rev-parse','main'),head);
    assert.equal(await git.command(repo,'status','--porcelain'),before);assert.deepEqual(store.list(),[],'Startup and discussion never delegate implementation');
    const check=project.checks[0]!;const result=await execute(check.executable,check.args,{cwd:repo,windowsHide:true,timeout:15000});assert.match(result.stdout+result.stderr,/Ran 1 test/);
  }finally{release();store.close();}
});

test('starting in an SDK-style C# repository identifies its real production and test projects automatically',
 async t=>{
  const {repo,state,git}=await repository();unlinkSync(join(repo,'calc.py'));unlinkSync(join(repo,'test_calc.py'));
  mkdirSync(join(repo,'Production'));mkdirSync(join(repo,'Tests'));
  writeFileSync(join(repo,'Production/Production.csproj'),`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net${dotnetSdk??10}.0</TargetFramework></PropertyGroup></Project>`);
  writeFileSync(join(repo,'Production/Calc.cs'),'public static class Calc { public static int Identity(int value) => value; }');
  writeFileSync(join(repo,'Tests/Tests.csproj'),`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net${dotnetSdk??10}.0</TargetFramework><IsTestProject>true</IsTestProject></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" Version="17.14.1"/><PackageReference Include="xunit" Version="2.9.3"/><PackageReference Include="xunit.runner.visualstudio" Version="3.1.4"/><PackageReference Include="coverlet.collector" Version="10.1.0"/><ProjectReference Include="../Production/Production.csproj"/></ItemGroup></Project>`);
  writeFileSync(join(repo,'Tests/Tests.cs'),'using Xunit; public class Tests { [Fact] public void Identity() => Assert.Equal(42,Calc.Identity(42)); }');
  writeFileSync(join(repo,'.gitignore'),'bin/\nobj/\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','C# project');
  const store=new FactoryStore(join(state,'factory.sqlite')),release=(()=>{});
  try{
    await open(repo,['--state',state],'Document the calculation');const intake=store.intakes()[0]!;const project=store.project(intake.project);
    assert.equal(project.target,'main');
    assert.deepEqual(project.checks[0]?.args,['test','Tests/Tests.csproj','--nologo']);
    const check=project.checks[0]!;
    assert.equal(check.executable,'dotnet');
    await t.test('execute the discovered .NET test',{skip:dotnetSdk?false:'needs a .NET SDK (dotnet --list-sdks is empty)'},async()=>{
      const result=await execute(check.executable,check.args,{cwd:repo,env:environment,windowsHide:true,timeout:120000});
      assert.match(result.stdout,/Passed:\s+1/);
    });
    assert.deepEqual(store.list(),[]);assert.equal(await git.command(repo,'status','--porcelain'),'');
  }finally{release();store.close();}
});

test('startup finds an earlier repository-local state automatically without an explicit state argument',async()=>{
  const {repo}=await repository(),state=join(repo,'.factory','state');mkdirSync(state,{recursive:true});
  const store=new FactoryStore(join(state,'factory.sqlite'));store.registerProject({id:'previous',repo,target:'main',checks:[{name:'existing',kind:'test',executable:process.execPath,args:['--version']}]});
  const intake=store.createIntake('previous','Retain this conversation');store.updateIntake(intake.id,intake.revision,{pending:false});const release=(()=>{});
  try{
    const output=await open(repo,[],undefined,{...environment,HERDR_FACTORY_STATE:undefined,CRUCIBLE_STATE:undefined});
    assert.ok(output.includes(intake.id));assert.equal(store.intakes().length,1);assert.deepEqual(store.list(),[]);
  }finally{release();store.close();}
});

test('automatic setup honors a local factory configuration instead of replacing custom commands and delivery settings',async()=>{
  const {repo,state,git}=await repository();mkdirSync(join(repo,'.factory'));
  const configured={id:'hand-configured',repo:'..',target:'main',concurrency:2,checks:[{name:'custom tests',kind:'test',executable:process.execPath,args:['--version']}]};
  writeFileSync(join(repo,'.factory/project.json'),JSON.stringify(configured));
  const store=new FactoryStore(join(state,'factory.sqlite')),release=(()=>{});
  try{
    await open(repo,['--state',state],'Keep using this project setup');const intake=store.intakes()[0]!;
    assert.equal(intake.project,'hand-configured');assert.deepEqual(store.project(intake.project).checks,configured.checks);assert.equal(store.project(intake.project).target,'main');
    assert.equal(await git.command(repo,'for-each-ref','--format=%(refname)','refs/heads/delivery'),'');
  }finally{release();store.close();}
});

test('a repository first opened with custom state is recognized later through a linked worktree without any flags',async()=>{
  const {root,repo,state,git}=await repository(),store=new FactoryStore(join(state,'factory.sqlite')),release=(()=>{});
  try{
    await open(repo,['--state',state],'Remember this project and conversation');const intake=store.intakes()[0]!;
    store.updateIntake(intake.id,intake.revision,{pending:false});
    const alias=join(root,'linked');await git.command(repo,'worktree','add','-b','other-view',alias,'HEAD');
    const output=await open(alias,[],undefined,{...environment,HERDR_FACTORY_STATE:undefined,CRUCIBLE_STATE:undefined});
    assert.ok(!output.includes(intake.id),'Another branch must not inherit this conversation');assert.match(output,/local delivery branch: other-view/);
    const project=store.projects().find(item=>item.target==='other-view')!;assert.ok(project);assert.equal(realpathSync.native(project.repo),realpathSync.native(alias));
    assert.equal(store.intakes().length,1);assert.equal(store.projects().length,2);
  }finally{release();store.close();}
});

test('Python test runner detection respects pytest configuration even when tests do not import pytest',async()=>{
  const {repo,state,git}=await repository();
  writeFileSync(join(repo,'pyproject.toml'),'[project]\nname="existing-python"\nversion="0.1.0"\n[tool.pytest.ini_options]\ntestpaths=["."]\n');
  writeFileSync(join(repo,'test_calc.py'),'from calc import identity\ndef test_identity():\n    assert identity(42)==42\n');
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','pytest configuration');
  const store=new FactoryStore(join(state,'factory.sqlite')),release=(()=>{});
  try{
    await open(repo,['--state',state],'Keep the existing test runner');const project=store.project(store.intakes()[0]!.project);
    assert.deepEqual(project.checks[0]!.args,['-m','pytest']);
  }finally{release();store.close();}
});

test('an unrelated saved folder that is no longer a Git repository does not prevent automatic startup',async()=>{
  const {root,repo,state}=await repository(),old=join(root,'old-project');mkdirSync(old);
  const store=new FactoryStore(join(state,'factory.sqlite'));store.registerProject({id:'old',repo:old,target:'main',checks:[{name:'old tests',kind:'test',executable:process.execPath,args:['--version']}]});
  const release=(()=>{});
  try{await open(repo,['--state',state],'Work on this repository');assert.equal(store.intakes().length,1);assert.notEqual(store.intakes()[0]!.project,'old');}
  finally{release();store.close();}
});
});
