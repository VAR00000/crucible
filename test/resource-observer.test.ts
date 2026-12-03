import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {observeTestResources} from './live/resource-observer.ts';

test('test-driver resource sampling starts immediately and stops without a detached watcher',async t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-resource-observer-')),file=join(root,'samples.jsonl');
 t.after(()=>{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});});
 const observer=observeTestResources(file,()=>({ownedLifetime:'deterministic-test'}),20);t.after(()=>observer.stop());
 assert.equal(readFileSync(file,'utf8').trim().split('\n').length,1,'Observation must begin before any driver work');
 await delay(55);const result=observer.stop(),bytes=readFileSync(file);await delay(40);
 assert.ok(result.samples>=3);assert.deepEqual(result.errors,[]);assert.deepEqual(readFileSync(file),bytes);
 const rows=bytes.toString('utf8').trim().split('\n').map(line=>JSON.parse(line));assert.equal(rows.at(-1).final,true);
 assert.ok(rows.some(row=>row.intervalMs>=10&&typeof row.systemCpuPct==='number'));
 for(const row of rows){assert.ok(row.systemCpuPct===null||row.systemCpuPct>=0&&row.systemCpuPct<=100);
  assert.ok(row.availableMemoryPct>=0&&row.availableMemoryPct<=100);assert.equal(row.owned.ownedLifetime,'deterministic-test');}
});

test('an unavailable resource observation does not terminate the active test driver',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-resource-observer-')),file=join(root,'samples.jsonl');
 try{
  const observer=observeTestResources(file,()=>{throw Error('unavailable');});const result=observer.stop();
  assert.equal(result.samples,0);assert.equal(result.errors.length,2);
  assert.ok(readFileSync(file,'utf8').split('\n').filter(Boolean).every(line=>JSON.parse(line).observationUnavailable==='Error'));
 }finally{assert.equal(dirname(resolve(root)),resolve(tmpdir()));rmSync(root,{recursive:true,force:true});}
});
