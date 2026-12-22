import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdirSync,readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {promisify} from 'node:util';
import type {CliCommand} from '../../src/platform/cli-runtime.ts';
import {publicPolicyDigest} from './public-provider-policy.ts';

/** Test UI-launch hold. Native zero-inference proof also requires the production UI-ready fence and journal audit. */
export async function writeMetadataUiGate(directory:string,native:CliCommand){
 const root=resolve(directory),source=join(root,'source'),output=join(root,'bin'),receipts=join(root,'held');
 for(const path of [source,receipts])mkdirSync(path,{recursive:true});
 const digest=publicPolicyDigest;
 const manifest={testModel,native,sha256:digest(native.executable),receipts};
 if(process.platform==='linux'){
  // Linux has no .NET build step: the same hold, ported to Node, reads its manifest beside it.
  mkdirSync(output,{recursive:true});
  writeFileSync(join(output,'launcher.mjs'),readFileSync(new URL(import.meta.url.endsWith('.ts')?'./metadata-ui-gate.mjs':'../../../test/live/metadata-ui-gate.mjs',import.meta.url)));
  writeFileSync(join(output,'manifest.json'),JSON.stringify(manifest));
  const quote=(value:string)=>`'${value.replaceAll("'","'\\''")}'`;
  writeFileSync(join(output,'codex'),`#!/bin/sh\nexec ${quote(process.execPath)} --no-warnings ${quote(join(output,'launcher.mjs'))} "$@"\n`,{mode:0o755});
 }else{
 const template=readFileSync(new URL(import.meta.url.endsWith('.ts')?'./metadata-ui-gate.cs':'../../../test/live/metadata-ui-gate.cs',import.meta.url),'utf8');
 writeFileSync(join(source,'Program.cs'),template.replace('__MANIFEST__',Buffer.from(JSON.stringify(manifest)).toString('base64')));
 const project=join(source,'codex.csproj');
 writeFileSync(project,'<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework><AssemblyName>codex</AssemblyName><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup></Project>');
 await promisify(execFile)('dotnet',['build',project,'--nologo','--verbosity','quiet','--disable-build-servers','-o',output],{windowsHide:true,timeout:120000,maxBuffer:2*1024*1024});
 }
 const gate={command:{executable:join(output,process.platform==='linux'?'codex':'codex.exe'),args:[]},receipts,native,
  files:readdirSync(output).map(name=>({path:join(output,name),sha256:digest(join(output,name))}))};
 assert.ok(gate.files.some(file=>file.path===gate.command.executable));return gate;
}
