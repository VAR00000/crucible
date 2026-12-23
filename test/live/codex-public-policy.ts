import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,writeFileSync,readdirSync,openSync,readSync,closeSync,realpathSync} from 'node:fs';
import {join,resolve,relative,isAbsolute} from 'node:path';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import type {CliCommand} from '../../src/platform/cli-runtime.ts';
import {nativeTestPolicyArgs} from './codex-test-policy.ts';
import {nativeLaunchEnvironment} from '../../src/platform/native-launch-environment.ts';
import {CODEBASE_MEMORY_TOOLS,codebaseMemoryProjectId} from '../../src/memory/codebase-memory.ts';

const hash=(path:string)=>{
 const digest=createHash('sha256'),file=openSync(path,'r'),buffer=Buffer.alloc(64*1024);
 try{for(let length;(length=readSync(file,buffer,0,buffer.length,null))>0;)digest.update(buffer.subarray(0,length));}
 finally{closeSync(file);}
 return digest.digest('hex');
};
export interface GuardedPublicCodex {
 command:CliCommand;files:{path:string;sha256:string}[];native:{executable:string;sha256:string};catalog:{path:string;sha256:string};
 validator?:CliCommand;
 codebaseMemory?:{executable:string;executableSha256:string;workspace:string;cache:string;runtime:string;project:string;tools:string[]};
 sourceFiles:{path:string;sha256:string}[];
}

export interface GuardedCodebaseMemory {executable:string;workspace:string;cache:string;runtime:string;project?:string;tools?:string[]}
export interface CodexRemoteGrant {path:string;workspace:string;home:string;sourceTool?:string}

/** Test-only native executable prefix for exercising the unmodified public CLI. */
async function writeGuardedPublicCodexMode(directory:string,policy:{catalog:string;sha256:string},native:CliCommand,environment:NodeJS.ProcessEnv,
 codebaseMemory:GuardedCodebaseMemory|undefined,direct:boolean,metadataOnly=false,remoteGrant?:CodexRemoteGrant):Promise<GuardedPublicCodex>{
 assert.ok(process.platform==='win32'||process.platform==='linux','Public native launcher qualification targets Windows or Linux');
 const root=resolve(directory),inside=relative(root,resolve(policy.catalog));
 assert.ok(inside&&!isAbsolute(inside)&&inside!=='..'&&!inside.startsWith('..\\')&&!inside.startsWith('../'),'Keep the private test catalog inside its fixture');
 assert.equal(hash(policy.catalog),policy.sha256,'Private test catalog changed');
 if(remoteGrant){
  assert.ok(metadataOnly&&!direct,'Remote grants require the guarded metadata launcher');
  for(const path of [remoteGrant.path,remoteGrant.workspace,remoteGrant.home]){
   const within=relative(root,path);
   assert.ok(isAbsolute(path)&&within&&!isAbsolute(within)&&within!=='..'&&!within.startsWith('..\\')&&!within.startsWith('../'),
    'The remote grant, workspace and native home must stay inside the fixture');
  }
  assert.equal(realpathSync.native(remoteGrant.workspace),remoteGrant.workspace);
  assert.equal(realpathSync.native(remoteGrant.home),remoteGrant.home);
  assert.equal(realpathSync.native(resolve(remoteGrant.path,'..')),resolve(remoteGrant.path,'..'));
 }
 const source=join(root,'native-launcher-source'),output=join(root,'native-launcher-bin');mkdirSync(source,{recursive:true});
 const selected=nativeLaunchEnvironment(environment),bridgePaths=Object.fromEntries(['HERDR_CORE_PATH','HERDR_APP_PATH'].flatMap(name=>{
  const path=selected[name];return path===null?[]:[[name,{path,sha256:hash(path!)}]];
 }));
 const sourcePaths=['memory/codebase-memory.ts','platform/native-launch-environment.ts','invocation-worker.ts','agents/herdr.ts','agents/codex-worker.ts',
  'guard/mvp-hook.ts','mvp-hook-cli.ts','guard/mvp-native-hooks.ts','guard/mvp-read-scope.ts','guard/mvp-read-shell.ts','checks/serialized-check.ts',
  ...(metadataOnly?['agents/codex-session.ts','agents/codex-ui.ts']:[])]
  .map(name=>fileURLToPath(new URL('../../src/'+name,import.meta.url)));
 if(remoteGrant?.sourceTool)sourcePaths.push(realpathSync.native(remoteGrant.sourceTool));
 const sourceFiles=sourcePaths.map(path=>({path,sha256:hash(path)}));
 let boundMemory:GuardedPublicCodex['codebaseMemory'];
 if(codebaseMemory){
  const workspace=realpathSync.native(codebaseMemory.workspace);
  const resolved={executable:realpathSync.native(codebaseMemory.executable),workspace,
   cache:resolve(codebaseMemory.cache),runtime:resolve(codebaseMemory.runtime),project:codebaseMemory.project??codebaseMemoryProjectId(workspace),
   tools:codebaseMemory.tools??[...CODEBASE_MEMORY_TOOLS]};
  assert.ok(isAbsolute(resolved.cache)&&isAbsolute(resolved.runtime),'Codebase Memory account roots must be absolute');
  assert.equal(resolved.project,codebaseMemoryProjectId(resolved.workspace),'Codebase Memory project id must be derived from the actual workspace');
  assert.deepEqual(resolved.tools,CODEBASE_MEMORY_TOOLS,'Codebase Memory native tools must use the scoped allowlist');
  assert.equal(realpathSync.native(native.executable),native.executable,'Guarded native executable must be canonical');
  boundMemory={...resolved,executableSha256:hash(resolved.executable)};
 }
 const manifest={testModel,executable:native.executable,executableHash:hash(native.executable),fixedArgs:native.args,catalog:policy.catalog,catalogHash:policy.sha256,metadataOnly,
  remoteGrant:remoteGrant?{...remoteGrant,configHash:hash(join(remoteGrant.home,'config.toml'))}:undefined,
  bridgePaths,sourceFiles,codebaseMemory:boundMemory,
  policyArgs:[...nativeTestPolicyArgs(policy.catalog),'-c',`model="${testModel.modelId}"`,'-c',`model_reasoning_effort="${testModel.reasoningEffort}"`]};
 if(process.platform==='linux'){
  // Linux has no .NET build step: the same launcher, ported to Node, reads its manifest beside it.
  const launcher=new URL(import.meta.url.endsWith('.ts')?'./codex-public-policy.mjs':'../../../test/live/codex-public-policy.mjs',import.meta.url);
  mkdirSync(output,{recursive:true});
  writeFileSync(join(output,'launcher.mjs'),readFileSync(launcher));
  writeFileSync(join(output,'manifest.json'),JSON.stringify(manifest));
  const quote=(value:string)=>`'${value.replaceAll("'","'\\''")}'`;
  writeFileSync(join(output,'codex'),`#!/bin/sh\nexec ${quote(process.execPath)} --no-warnings ${quote(join(output,'launcher.mjs'))} "$@"\n`,{mode:0o755});
 }else{
 const template=new URL(import.meta.url.endsWith('.ts')?'./codex-public-policy.cs':'../../../test/live/codex-public-policy.cs',import.meta.url);
 writeFileSync(join(source,'Program.cs'),readFileSync(template,'utf8').replace('__MANIFEST__',Buffer.from(JSON.stringify(manifest)).toString('base64')));
 const project=join(source,'codex.csproj');writeFileSync(project,'<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework><AssemblyName>codex</AssemblyName><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup></Project>');
 // The launcher needs only the local SDK. Feed discovery and workload checks make its build host-dependent.
 const restore=join(source,'NuGet.Config');
 writeFileSync(restore,'<configuration><packageSources><clear /></packageSources></configuration>');
 await promisify(execFile)('dotnet',['build',project,'--nologo','--verbosity','quiet','--disable-build-servers',
  '-p:RestoreConfigFile='+restore,'-p:DisableImplicitLibraryPacksFolder=true','-p:NuGetAudit=false','-o',output],{cwd:source,
  env:{...process.env,DOTNET_CLI_HOME:join(root,'dotnet-home'),NUGET_PACKAGES:join(root,'nuget-packages'),
   DOTNET_CLI_TELEMETRY_OPTOUT:'1',DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE:'true'},
  windowsHide:true,timeout:120000,maxBuffer:2*1024*1024});
 }
 const validator={executable:join(output,process.platform==='linux'?'codex':'codex.exe'),args:[]};
 const guarded={command:direct?{executable:native.executable,args:[...nativeTestPolicyArgs(policy.catalog)]}:validator,
  ...(direct?{validator}:{}),files:readdirSync(output).map(name=>({path:join(output,name),sha256:hash(join(output,name))})),
  native:{executable:native.executable,sha256:manifest.executableHash},catalog:{path:policy.catalog,sha256:policy.sha256},codebaseMemory:boundMemory,sourceFiles};
 assertGuardedPublicCodex(guarded);return guarded;
}

export function writeGuardedPublicCodex(directory:string,policy:{catalog:string;sha256:string},native:CliCommand,environment:NodeJS.ProcessEnv=process.env,
 codebaseMemory?:GuardedCodebaseMemory):Promise<GuardedPublicCodex>{
 return writeGuardedPublicCodexMode(directory,policy,native,environment,codebaseMemory,false);
}

export function writeGuardedCodexMetadataOnly(directory:string,policy:{catalog:string;sha256:string},native:CliCommand,remoteGrant?:CodexRemoteGrant){
 return writeGuardedPublicCodexMode(directory,policy,native,process.env,undefined,false,true,remoteGrant);
}

export function writeGuardedPublicCodexAdmission(directory:string,policy:{catalog:string;sha256:string},native:CliCommand,environment:NodeJS.ProcessEnv=process.env,
 codebaseMemory?:GuardedCodebaseMemory):Promise<GuardedPublicCodex>{
 assert.deepEqual(native.args,[],'Direct admission requires the raw native executable without fixed wrapper arguments');
 return writeGuardedPublicCodexMode(directory,policy,native,environment,codebaseMemory,true);
}

export function assertGuardedPublicCodex(guarded:GuardedPublicCodex){
 for(const file of guarded.files)assert.equal(hash(file.path),file.sha256,'Guarded public launcher changed');
 assert.equal(hash(guarded.native.executable),guarded.native.sha256,'Native Codex executable changed');
 assert.equal(hash(guarded.catalog.path),guarded.catalog.sha256,'Private test catalog changed');
 for(const source of guarded.sourceFiles)assert.equal(hash(source.path),source.sha256,'Bound Codebase Memory launch source changed');
 if(guarded.codebaseMemory)assert.equal(hash(guarded.codebaseMemory.executable),guarded.codebaseMemory.executableSha256,'Codebase Memory executable changed');
 if(guarded.validator){
  assert.ok(guarded.files.some(file=>file.path===guarded.validator!.executable),'Direct admission validator must be captured');
  assert.equal(guarded.command.executable,guarded.native.executable,'Direct admission must preserve the raw native executable');
  assert.deepEqual(guarded.command.args,nativeTestPolicyArgs(guarded.catalog.path),'Direct admission must carry the enforced private policy');
 }else{
  assert.deepEqual(guarded.command.args,[]);
  assert.ok(guarded.files.some(file=>file.path===guarded.command.executable),'Public command must be the captured native launcher');
 }
}
