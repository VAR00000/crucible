import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
const scriptModule:string='../scripts/migrate-state.mjs';
type Options=Record<string,unknown>;
const {runStateMigration}=await import(scriptModule) as {runStateMigration(options:Options):Promise<{state:string;dashboard?:string}>};

function home(t:TestContext,store:boolean){
 const localAppData=mkdtempSync(join(tmpdir(),'hf-migrate-state-'));
 t.after(()=>rmSync(localAppData,{recursive:true,force:true}));
 mkdirSync(join(localAppData,'crucible'));
 if(store)writeFileSync(join(localAppData,'crucible','factory.sqlite'),'');
 return localAppData;
}
const common=(localAppData:string,lines:string[])=>({localAppData,inspect:()=>[],stop:()=>'absent',print:(line:string)=>lines.push(line),
 migrate:async()=>({status:'current',state:join(localAppData,'crucible'),warnings:[]})});

test('migrate-state always leaves a verified dashboard for the selected store, also on a retry that stopped nothing',async t=>{
 const localAppData=home(t,true),lines:string[]=[],asked:unknown[]=[];
 const result=await runStateMigration({...common(localAppData,lines),ensure:async(state:string,options:Options)=>{asked.push([state,options]);return {url:'http://127.0.0.1:8240/'};}});
 assert.deepEqual(asked,[[join(localAppData,'crucible'),{force:true,expectedPort:8240}]]);
 assert.equal(result.dashboard,'http://127.0.0.1:8240/');
 assert.ok(lines.includes('Dashboard http://127.0.0.1:8240/'),lines.join('\n'));
});

test('migrate-state fails explicitly when the dashboard cannot be verified, never printing an undefined address',async t=>{
 for(const ensure of [async()=>undefined,async()=>{throw Error('Dashboard port 8240 is unavailable');}]){
  const localAppData=home(t,true),lines:string[]=[];
  await assert.rejects(runStateMigration({...common(localAppData,lines),ensure}),/dashboard for .*crucible could not be started and verified on port 8240/);
  assert.ok(!lines.some(line=>line.includes('undefined')),lines.join('\n'));
 }
});

test('migrate-state starts no dashboard for a home without a store',async t=>{
 const localAppData=home(t,false),lines:string[]=[];
 const result=await runStateMigration({...common(localAppData,lines),ensure:async()=>{throw Error('not asked');}});
 assert.equal(result.dashboard,undefined);
});
