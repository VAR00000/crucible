import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {processIdentity} from '../src/process-identity.ts';
import {inspectTestLeftovers} from '../src/test-leftovers.ts';
import {reapStoppedSuites,reportLimit} from './suite-scratch.ts';

const later=()=>Date.now()+2*86400_000;
const absentPid=0x7fffffff;
const testIdentity=processIdentity(process.pid)!;

function fixture(t:TestContext,ownerless=false,liveWrapper=false){
 const base=fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(),'hf-reap-')));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const id=randomUUID(),root=join(base,id),tmp=join(root,'tmp'),owner=join(root,'owner.json');
 const start=join(root,'start'),receipt=join(tmp,'started.json'),binding=join(tmp,'check-owner.json'),output=join(root,'output.log');
 const reports=join(base,'reports'),report=join(reports,`${randomUUID()}.log`);
 fs.mkdirSync(tmp,{recursive:true});
 fs.mkdirSync(reports);
 if(!ownerless){
  const gate=id+'|'+absentPid+'|'+testIdentity;
  fs.writeFileSync(owner,JSON.stringify({version:1,id,pid:absentPid,identity:testIdentity}));
  fs.writeFileSync(start,gate);
  fs.writeFileSync(receipt,JSON.stringify({id:randomUUID(),wrapperPid:liveWrapper?process.pid:absentPid,wrapperIdentity:testIdentity}));
  fs.writeFileSync(binding,JSON.stringify({owner:gate}));
 }
 fs.writeFileSync(output,'suite output');
 fs.writeFileSync(report,'previous suite output');
 return {base,root,tmp,owner,start,receipt,binding,output,reports,report};
}

for(const [method,entry,ownerless] of [
 ['readdirSync','base'],
 ['lstatSync','root'],
 ['realpathSync.native','root'],
 ['lstatSync','owner'],
 ['readFileSync','owner'],
 ['statSync','root',true],
 ['lstatSync','tmp',true],
 ['readdirSync','tmp'],
 ['readdirSync','tmp',true],
 ['readFileSync','start'],
 ['readFileSync','receipt'],
 ['readFileSync','binding'],
 ['statSync','output'],
 ['lstatSync','reports'],
 ['copyFileSync','output'],
 ['readdirSync','reports'],
 ['statSync','report'],
 ['rmSync','report'],
 ['rmSync','root'],
 ['rmSync','root',true],
] as const)test(`reap tolerates ${entry} vanishing at ${method}${ownerless?' in ownerless scratch':''}`,async t=>{
 const files=fixture(t,ownerless,entry==='binding'),target=files[entry];
 if(method==='rmSync'&&entry==='report'){
  fs.utimesSync(target,0,0);
  for(let n=0;n<reportLimit;n++)fs.writeFileSync(join(files.reports,`${randomUUID()}.log`),'other suite output');
 }
 const remove=fs.rmSync;
 const original=method==='realpathSync.native'?fs.realpathSync.native:fs[method];
 let removed=false;
 const race=(path:unknown,...args:unknown[])=>{
  if(path===target&&!removed){
   removed=true;
   remove(target,{recursive:true});
   if(method==='rmSync')return remove(target,{recursive:true}); // Expose ENOENT from the losing removal.
  }
  return Reflect.apply(original,fs,[path,...args]);
 };
 const mock=method==='realpathSync.native'?t.mock.method(fs.realpathSync,'native',race):t.mock.method(fs,method,race);
 syncBuiltinESMExports();
 try{await reapStoppedSuites(files.base,later());}
 finally{mock.mock.restore();syncBuiltinESMExports();}
 assert.equal(removed,true,'The listed entry was removed just before the filesystem operation');
 if(entry==='binding')assert.equal(fs.existsSync(files.root),true,'Missing binding leaves the live wrapper unverified');
});

test('reap reports a permission error reading an existing owner file',async t=>{
 const {base,root,owner}=fixture(t),read=fs.readFileSync;
 const warnings=t.mock.method(console,'warn',()=>{});
 const mock=t.mock.method(fs,'readFileSync',(path:unknown,...args:unknown[])=>{
  if(path===owner)throw Object.assign(Error('Owner file access denied'),{code:'EACCES'});
  return Reflect.apply(read,fs,[path,...args]);
 });
 syncBuiltinESMExports();
 try{await reapStoppedSuites(base,later());}
 finally{mock.mock.restore();syncBuiltinESMExports();}
 assert.match(warnings.mock.calls.flatMap(call=>call.arguments).join('\n'),/Owner file access denied/);
 assert.equal(fs.existsSync(root),true);
});

test('reap reports an owner path the filesystem cannot read as a file',async t=>{
 const {base,root,owner}=fixture(t);
 const warnings=t.mock.method(console,'warn',()=>{});
 fs.unlinkSync(owner);
 fs.mkdirSync(owner);
 await reapStoppedSuites(base,later());
 assert.match(warnings.mock.calls.flatMap(call=>call.arguments).join('\n'),/owner\.json/);
 assert.equal(fs.existsSync(root),true);
});

test('reap reports malformed owner JSON',async t=>{
 const {base,root,owner}=fixture(t);
 const warnings=t.mock.method(console,'warn',()=>{});
 fs.writeFileSync(owner,'{');
 await reapStoppedSuites(base,later());
 assert.match(warnings.mock.calls.flatMap(call=>call.arguments).join('\n'),/owner\.json/);
 assert.equal(fs.existsSync(root),true);
});

test('reap reports an invalid owner record',async t=>{
 const {base,root,owner}=fixture(t);
 const warnings=t.mock.method(console,'warn',()=>{});
 fs.writeFileSync(owner,'{}');
 await reapStoppedSuites(base,later());
 assert.match(warnings.mock.calls.flatMap(call=>call.arguments).join('\n'),/owner\.json/);
 assert.equal(fs.existsSync(root),true);
});

test('doctor inspection reports a truncated owner and continues scanning',async t=>{
 const bad=fixture(t),next=fixture(t),notes:string[]=[];
 fs.writeFileSync(bad.owner,'{');
 fs.writeFileSync(next.owner,'{}');
 assert.deepEqual(await inspectTestLeftovers([bad.base,next.base],(note:string)=>notes.push(note)),[]);
 assert.ok(notes.some(note=>note.includes(bad.root)&&note.includes('owner.json')));
 assert.ok(notes.some(note=>note.includes(next.root)&&note.includes('owner.json')));
});
