import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,posix} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {configuredCheckCommand,serializedCheckShell} from '../src/checks/serialized-check.ts';
import {writeNativeLaunch} from '../src/platform/native-launch-environment.ts';
import {builtFromSource,programFiles,stampBuild} from '../src/platform/program-file.ts';

test('a build runs in place of the source only while it was made from exactly that source',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-program-file-'));
  const write=(file:string,text:string)=>{mkdirSync(dirname(join(root,file)),{recursive:true});writeFileSync(join(root,file),text);};
  try{
    write('tsconfig.json','{}');write('src/a.ts','export const a=1;');write('src/temporal/w.ts','export {};');write('dist/src/mvp-hook-cli.js','');
    assert.equal(builtFromSource(root),false,'a build without a stamp is not trusted');
    stampBuild(root);
    assert.equal(builtFromSource(root),true);
    write('src/temporal/w.ts','export const other=1;');
    assert.equal(builtFromSource(root),true,'the build leaves src/temporal/ out');
    write('src/a.ts','export const a=2;');
    assert.equal(builtFromSource(root),false,'a changed file');
    write('src/a.ts','export const a=1;');
    assert.equal(builtFromSource(root),true);
    write('src/b.ts','');
    assert.equal(builtFromSource(root),false,'an added file');
    rmSync(join(root,'src/b.ts'));write('dist/build.json','{damaged');
    assert.equal(builtFromSource(root),false,'a damaged stamp');
    stampBuild(root);utimesSync(join(root,'dist/src/mvp-hook-cli.js'),new Date(),new Date(Date.now()+5000));
    assert.equal(builtFromSource(root),false,'an older release compiled over the build and left the stamp');
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('a launcher that names the other file of the same program is the same launch',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-program-launch-')),file=join(root,'launch.mjs');
  const [source,compiled]=programFiles('invocation-worker'),environment={CODEX_HOME:root};
  try{
    writeNativeLaunch(file,source,['manifest'],environment);
    const retained=readFileSync(file,'utf8');
    assert.equal(writeNativeLaunch(file,compiled,['manifest'],environment,false,[source,compiled]),file);
    assert.equal(readFileSync(file,'utf8'),retained);
    assert.throws(()=>writeNativeLaunch(file,compiled,['manifest'],environment),/Retained native launch environment changed/);
    assert.throws(()=>writeNativeLaunch(file,compiled,['other'],environment,false,[source,compiled]),/Retained native launch environment changed/);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('the guard knows a project check by either file of its program',()=>{
  const command=serializedCheckShell('/work',{executable:'npm',args:['test']}),[source,compiled]=programFiles('serialized-check-cli');
  const spelled=(path:string)=>path.replaceAll("'",process.platform==='win32'?"''":"'\\''");
  assert.deepEqual(configuredCheckCommand(command),{executable:'npm',args:['test']});
  assert.deepEqual(configuredCheckCommand(command.replace(spelled(source),spelled(compiled))),{executable:'npm',args:['test']});
  assert.equal(configuredCheckCommand(command.replace(spelled(source),spelled(programFiles('other-cli')[1]))),undefined);
});

// Each of these starts again and again: the guard for every tool call, the worker for every role and check.
for(const {entry,without} of [
  {entry:'mvp-hook-cli.ts',without:['project/project.ts','store.ts','agents/backend-config.ts','memory/codebase-memory-refresh.ts']},
  {entry:'invocation-worker.ts',without:['project/project.ts','store.ts','agents/backend-config.ts','agents/copilot.ts','agents/codex-worker.ts','superagent/watch-queue.ts']},
  {entry:'linux-job-cli.ts',without:['platform/windows-job.ts','project/project.ts','store.ts']},
])test(`${entry} starts without modules it does not need`,()=>{
  const from=new Map<string,string|undefined>([[entry,undefined]]);
  for(const file of from.keys()){
    const text=readFileSync(fileURLToPath(new URL('../src/'+file,import.meta.url)),'utf8');
    for(const match of text.matchAll(/^\s*(?:import|export)\b(?!\s+type\b)(?:[^'";]*?\bfrom)?\s*['"](\.{1,2}\/[^'"\n]+)['"]/gm)){
      const target=posix.normalize(posix.join(posix.dirname(file),match[1]!));
      if(!from.has(target))from.set(target,file);
    }
  }
  assert.ok(from.size>2);
  for(const unwanted of without){
    const chain:string[]=[];
    if(from.has(unwanted))for(let step:string|undefined=unwanted;step;step=from.get(step))chain.unshift(step);
    assert.deepEqual(chain,[],`${entry} loads ${unwanted}`);
  }
});
