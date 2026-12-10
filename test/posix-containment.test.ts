import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {processIdentity} from '../src/process-identity.ts';

const execute=promisify(execFile);
const linux={skip:process.platform!=='linux'&&'Linux process-group containment'};

async function harness(source:string){
 const root=mkdtempSync(join(tmpdir(),'hf-posix-'));
 const fixture=join(root,'fixture.test.mjs');
 writeFileSync(fixture,source.replaceAll('ROOT',JSON.stringify(root)));
 const env:NodeJS.ProcessEnv={...process.env,TEMP:root,TMP:root,TMPDIR:root};
 delete env.NODE_TEST_CONTEXT;
 try{
  await execute(process.execPath,['test/run-tests.ts',fixture],{env,timeout:60_000});
  return {root,code:0,output:''};
 }catch(error){
  const failure=error as {code:number;stdout:string;stderr:string};
  return {root,code:failure.code,output:failure.stdout+failure.stderr};
 }
}

test('a Linux test run that leaves no processes keeps its verdict',linux,async t=>{
 const {root,code}=await harness(`import {test} from 'node:test';test('clean',()=>{});`);
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 assert.equal(code,0);
});

test('a Linux test process that outlives its worker fails the run and is stopped',linux,async t=>{
 const {root,code,output}=await harness(`import {test} from 'node:test';import {spawn} from 'node:child_process';
 import {writeFileSync} from 'node:fs';import {join} from 'node:path';
 test('leaks a process',()=>{
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  child.unref();
  writeFileSync(join(ROOT,'leaked.pid'),String(child.pid));
 });`);
 const pid=Number(readFileSync(join(root,'leaked.pid'),'utf8'));
 t.after(()=>{
  try{process.kill(pid,'SIGKILL');}catch{/* Already stopped by the harness. */}
  rmSync(root,{recursive:true,force:true});
 });
 assert.equal(code,1);
 assert.match(output,new RegExp(`outlived the test worker and were stopped \\(PIDs [^)]*\\b${pid}\\b`));
 assert.equal(processIdentity(pid),undefined);
});
