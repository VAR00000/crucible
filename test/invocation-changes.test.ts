import assert from 'node:assert/strict';
import {appendFileSync,mkdtempSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {InvocationChanges} from '../src/agents/invocation-changes.ts';

const waited=async(action:()=>Promise<void>)=>{const start=performance.now();await action();return performance.now()-start;};

test('a quiet invocation is looked at once a second, and a new record brings the next look at once',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-invocation-changes-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const signal=new AbortController().signal;
  using changes=new InvocationChanges(root);
  assert.ok(await waited(()=>changes.next(signal))<700,'the worker just started');
  await delay(1100);
  const log=setInterval(()=>appendFileSync(join(root,'stdout.log'),'line\n'),50);
  try{assert.ok(await waited(()=>changes.next(signal))>=900,'its log says nothing about its state');}
  finally{clearInterval(log);}
  const record=delay(100).then(()=>{writeFileSync(join(root,'result.tmp'),'{}');renameSync(join(root,'result.tmp'),join(root,'result.json'));});
  assert.ok(await waited(()=>changes.next(signal))<700,'the record ends the wait');
  await record;
  assert.ok(await waited(()=>changes.next(signal))<700,'more may follow a record');
  await delay(1100);
  assert.ok(await waited(()=>changes.next(signal,true))<700,'the caller follows a clock of its own');
});

test('a cancelled activity stops waiting, and a folder that cannot be watched keeps the short interval',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-invocation-changes-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const missing=join(root,'missing'),signal=new AbortController().signal;
  using changes=new InvocationChanges(missing);
  await delay(1100);
  assert.ok(await waited(()=>changes.next(signal))<700);
  using here=new InvocationChanges(root);
  await delay(1100);
  await assert.rejects(here.next(AbortSignal.timeout(50)),{name:'TimeoutError'});
});
