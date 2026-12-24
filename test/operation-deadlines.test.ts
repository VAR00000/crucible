import './require-harness.ts';
import assert from 'node:assert/strict';
import {herdrCoreSkip} from './fixture-prerequisites.ts';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import { HerdrAdapter, INVOCATION_DEADLINE } from '../src/agents/herdr.ts';

import { processIdentity } from '../src/platform/process-identity.ts';
import { loadProject, projectCheckInvocations } from '../src/project/project.ts';
import { verificationPolicyHash } from '../src/checks/verification-policy.ts';
import { invocationTimeouts } from '../src/platform/timeouts.ts';

test('project check plans retain per-command budgets and the configured fallback', () => {
  const author = {id:'author', directory:'artifacts', cwd:'workspace'};
  const command = {name:'check', kind:'test' as const, executable:process.execPath, args:[]};
  const checks = [{...command, name:'short', timeoutMs:3000}, {...command, name:'long', timeoutMs:900000}, command];
  assert.deepEqual(projectCheckInvocations(author, checks, invocationTimeouts({timeouts:{check:6000}}).check)
    .map(check=>check.timeoutMs), [3000,900000,6000]);
  assert.equal(projectCheckInvocations(author,[command],invocationTimeouts({}).check)[0]!.timeoutMs,3600000,
    'Required checks default to a one-hour deadline so ordinary load does not end a delivery');
  assert.deepEqual(projectCheckInvocations(author,[command,{...command,timeoutMs:0}],invocationTimeouts({timeouts:{check:0}}).check)
    .map(check=>check.timeoutMs),[0,0],'Zero records no check deadline at project and command level');
});

test('project configuration accepts an explicit unlimited check deadline', () => {
  const root=mkdtempSync(join(tmpdir(),'hf-check-unlimited-')),file=join(root,'project.json');
  writeFileSync(file,JSON.stringify({id:'p',repo:root,target:'main',timeouts:{check:0},
    checks:[{name:'tests',kind:'test',executable:process.execPath,args:[],timeoutMs:0}]}));
  const project=loadProject(file);
  assert.equal(invocationTimeouts(project).check,0);
  assert.equal(projectCheckInvocations({id:'a',directory:'d',cwd:'w'},project.checks,invocationTimeouts(project).check)[0]!.timeoutMs,0);
});

test('required command deadlines retain owned cleanup and distinguish an ordinary failure', {skip: herdrCoreSkip}, async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-check-budgets-'));
  const adapter=new HerdrAdapter(),pidFile=join(root,'pid');
  const owner={id:'budget-'+crypto.randomUUID(),directory:root,cwd:root};
  const command={name:'check',kind:'test' as const,executable:process.execPath};
  const checks=projectCheckInvocations(owner,[
    {...command,timeoutMs:3500,args:['-e',`console.log('fixture reached');require('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));setInterval(()=>{},100)`]},
    {...command,timeoutMs:10000,args:['-e','setTimeout(()=>console.log("legitimate long check"),4200)']},
    {...command,args:['-e','process.exit(4)']},
  ],4000);
  const run=async(index:number)=>{
    const spec=checks[index]!,handle=await adapter.launch(spec);
    try{
      const end=Date.now()+18000;
      for(let observed=await adapter.observe(handle);Date.now()<end;observed=await adapter.observe(handle)){
        if(observed.state!=='running')return observed;
        await setTimeout(100);
      }
      assert.fail('The owned command never settled');
    }finally{await adapter.stop(handle);}
  };
  const stuck=await run(0);
  assert.equal(stuck.failureCode,INVOCATION_DEADLINE);
  assert.match(stuck.failure!,/3500 ms/);
  assert.match(stuck.failure!,/stdout.log/);
  assert.equal(processIdentity(Number(readFileSync(pidFile,'utf8'))),undefined);
  assert.deepEqual(await run(1),{state:'completed',exitCode:0});
  assert.deepEqual(await run(2),{state:'completed',exitCode:4});
});

test('project deadlines reject timer overflow and removed quality limits, and invalidate old evidence', () => {
  const root=mkdtempSync(join(tmpdir(),'hf-timeout-config-')),file=join(root,'project.json');
  const configuration={id:'p',repo:root,target:'main',checks:[{name:'tests',kind:'test',executable:process.execPath,args:[]}],
    timeouts:{developer:2**31}};
  writeFileSync(file,JSON.stringify(configuration));
  assert.throws(()=>loadProject(file),/timeout/i,'An overflowing Node timer would fire immediately rather than apply the configured bound');
  writeFileSync(file,JSON.stringify({...configuration,timeouts:{developer:1800001,verifier:1200001,check:900001}}));
  const first=loadProject(file);assert.equal(first.timeouts!.check,900001);
  assert.notEqual(verificationPolicyHash(first),verificationPolicyHash({...first,timeouts:{...first.timeouts,check:900002}}));
  writeFileSync(file,JSON.stringify({...configuration,timeouts:{quality:7200000}}));
  assert.throws(()=>loadProject(file),/developer, verifier and check/);
});

test('a role never runs out of time while it waits, and gets back what it waited (#1137)',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-deadline-wait-')),adapter=new HerdrAdapter(),handle={id:'waiting-role',address:'fixture',directory};
  const minutes=(value:number)=>Date.now()+value*60_000,write=(name:string,value:object)=>writeFileSync(join(directory,name+'.json'),JSON.stringify({id:handle.id,...value}));
  // Core shows the role's terminal open; nothing real is stopped.
  t.mock.method(adapter as unknown as {terminal():Promise<object>},'terminal',async()=>({state:'live',address:'fixture'}));
  const stop=t.mock.method(adapter,'stop',async()=>{});
  const observed=async()=>{const {state,failureCode}=await adapter.observe(handle);return failureCode??state;};
  write('invocation',{directory,cwd:directory,executable:process.execPath,args:[],timeoutMs:20*60_000,agent:{role:'verifier',name:'Final review'}});
  write('started',{startedAt:new Date(minutes(-90)).toISOString(),timeoutMs:20*60_000,deadlineAt:minutes(-70)});
  // A usage limit reached after some minutes of work resets an hour later.
  write('provider-wait',{attempt:1});
  assert.equal(await observed(),'running');
  write('provider-wait-ended',{attempt:1,deadlineAt:minutes(5)});
  assert.equal(await observed(),'running','the limit moved by the wait');
  write('cost-wait',{waiting:true});
  assert.equal(await observed(),'running');
  write('cost-wait',{waiting:false,deadlineAt:minutes(-1)});
  write('provider-wait',{attempt:2});
  assert.equal(await observed(),'running','a second wait');
  assert.equal(stop.mock.callCount(),0);
  write('provider-wait-ended',{attempt:2,deadlineAt:minutes(-2)});
  assert.equal(await observed(),INVOCATION_DEADLINE,'its own time still ends');
  assert.equal(stop.mock.callCount(),1);
});
