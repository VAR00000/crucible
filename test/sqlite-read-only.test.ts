import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {nativeOwnerTokens} from '../src/platform/report-output.ts';
import {FactoryStore} from '../src/store.ts';

test('a reader waits for a connection that holds the database (#1230)',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-read-wait-')),file=join(state,'factory.sqlite');
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  new FactoryStore(file).close();
  // The first connection after a hard stop repairs the write-ahead log under the same exclusive lock.
  const holder=spawn(process.execPath,['-e',`const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(process.argv[1]);
    db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN IMMEDIATE; CREATE TABLE held(id); COMMIT');process.stdout.write('held');
    setTimeout(()=>db.close(),1000)`,file],{stdio:['ignore','pipe','inherit'],windowsHide:true}),exited=once(holder,'exit');
  await once(holder.stdout,'data');
  assert.deepEqual(nativeOwnerTokens(state),[]);
  assert.equal((await exited)[0],0);
});
