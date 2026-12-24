import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {nativeModelPlugin} from '../src/agents/native-worker-model.ts';
import {publishInvocationArtifact} from '../src/contracts/invocation-input.ts';

/** Runs a program and gives what `directory` holds at each flush to the disk. */
function flushes(root:string,directory:string,args:string[]){
  const log=join(root,'flushes.jsonl'),preload=join(root,'preload.mjs');
  writeFileSync(preload,`import fs from 'node:fs';const flush=fs.fsyncSync;
    fs.fsyncSync=fd=>{flush(fd);fs.appendFileSync(${JSON.stringify(log)},JSON.stringify(fs.readdirSync(${JSON.stringify(directory)}))+'\\n');};`);
  const {stderr}=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,...args],{encoding:'utf8',windowsHide:true,timeout:60000});
  return {stderr,flushed:existsSync(log)?readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line) as string[]):[]};
}

test('a worker has every record of its launch on the disk before the record gets its name (#1167)',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-invocation-records-')),directory=join(root,'check'),id=randomUUID();
  const manifest=join(directory,'invocation.json');
  mkdirSync(directory);
  publishInvocationArtifact(manifest,JSON.stringify({id,directory,cwd:root,executable:process.execPath,args:['-e','0'],timeoutMs:30000,checkName:'unit'}));
  const {stderr,flushed}=flushes(root,directory,[fileURLToPath(new URL('../src/invocation-worker.ts',import.meta.url)),manifest]);
  assert.equal(JSON.parse(readFileSync(join(directory,'result.json'),'utf8')).exitCode,0,stderr);
  for(const name of ['started','containment','invocation-startup','child','result'])
    assert.ok(flushed.some(files=>!files.includes(name+'.json')&&files.some(file=>file.startsWith(name+'.')&&file.endsWith('.tmp'))),name);
});

test('the model that Copilot chose is on the disk before its record gets its name (#1167)',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-model-record-')),directory=join(root,'worker'),sdk=join(directory,'node_modules/@github/copilot-sdk');
  mkdirSync(sdk,{recursive:true});
  writeFileSync(join(sdk,'package.json'),JSON.stringify({type:'module',exports:{'./extension':'./extension.mjs'}}));
  writeFileSync(join(sdk,'extension.mjs'),`let reads=0;
    export const joinSession=async()=>({sessionId:'owned',rpc:{model:{getCurrent:async()=>reads++?process.exit(0):{modelId:'chosen'}}}});`);
  const plugin=nativeModelPlugin(directory,'owned');
  const {stderr,flushed}=flushes(root,directory,[join(plugin,'com.github.copilot/extensions/model-observer/extension.mjs')]);
  assert.equal(JSON.parse(readFileSync(join(directory,'model-selection.json'),'utf8')).modelId,'chosen',stderr);
  assert.ok(flushed.some(files=>files.includes('model-selection.json.tmp')&&!files.includes('model-selection.json')));
});
