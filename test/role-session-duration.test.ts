import './require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from './fixture-prerequisites.ts';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {test} from 'node:test';
import {invocationTimeouts} from '../src/platform/timeouts.ts';
import {HerdrAdapter} from '../src/agents/herdr.ts';

test('role sessions have no default elapsed-time cutoff while explicit limits and command bounds remain available',()=>{
 const defaults=invocationTimeouts({});
 assert.equal(defaults.developer,0);assert.equal(defaults.verifier,0);assert.ok(defaults.check>0);
 assert.equal(invocationTimeouts({timeouts:{developer:1234}}).developer,1234);
});

test('a native role without a deadline runs to completion',{skip: herdrCoreSkip},async()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-unbounded-role-')),execution=new HerdrAdapter();
 const handle=await execution.launch({id:randomUUID(),directory,cwd:directory,executable:process.execPath,
  args:['-e','setTimeout(()=>console.log("finished"),1200)'],timeoutMs:invocationTimeouts({}).developer});
 try{
  let state=await execution.observe(handle);const end=Date.now()+15000;
  while(state.state==='running'&&Date.now()<end){await setTimeout(100);state=await execution.observe(handle);}
  assert.equal(state.state,'completed');assert.equal(state.exitCode,0,'Zero means no timer, never an immediate timeout');
 }finally{await execution.stop(handle);}
});
