import './require-harness.ts';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join,parse,relative,toNamespacedPath} from 'node:path';
import {test,type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {processIdentity} from '../src/process-identity.ts';
import {inspectTestLeftovers,testScratchRegistries} from '../src/test-leftovers.ts';
import {formatScratchCleanup,pruneTestScratch} from '../src/test-scratch.ts';
import {finishSuiteScratch,reapStoppedSuites,reportLimit} from './suite-scratch.ts';

const later=()=>Date.now()+2*86400_000;
const absentPid=0x7fffffff;
// Scratch pruning and shutdown inspection use the native Windows helper.
const windowsReaper=process.platform!=='win32'&&'Windows scratch reaper';
const testIdentity=processIdentity(process.pid)!;

function fixture(t:TestContext,liveWrapper=false){
 const base=fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(),'hf-reap-')));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const id=randomUUID(),root=join(base,id),tmp=join(root,'tmp'),owner=join(root,'owner.json');
 const start=join(root,'start'),receipt=join(tmp,'started.json'),binding=join(tmp,'check-owner.json'),output=join(root,'output.log');
 const reports=join(base,'reports'),report=join(reports,`${randomUUID()}.log`);
 fs.mkdirSync(tmp,{recursive:true});
 fs.mkdirSync(reports);
 const run={version:1 as const,id,pid:absentPid,identity:testIdentity};
 const gate=id+'|'+absentPid+'|'+testIdentity;
 fs.writeFileSync(owner,JSON.stringify(run));
 fs.writeFileSync(start,gate);
 fs.writeFileSync(receipt,JSON.stringify({id:randomUUID(),wrapperPid:liveWrapper?process.pid:absentPid,wrapperIdentity:testIdentity}));
 fs.writeFileSync(binding,JSON.stringify({owner:gate}));
 fs.writeFileSync(output,'suite output');
 fs.writeFileSync(report,'previous suite output');
 return {base,root,tmp,owner,start,receipt,binding,output,reports,report,run};
}

for(const [method,entry] of [
 ['readdirSync','base'],
 ['lstatSync','root'],
 ['realpathSync.native','root'],
 ['lstatSync','owner'],
 ['readFileSync','owner'],
 ['readdirSync','tmp'],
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
] as const)test(`suite cleanup tolerates ${entry} vanishing at ${method}`,
 {skip:['base','tmp','start','receipt','binding'].includes(entry)&&windowsReaper},async t=>{
 const files=fixture(t,entry==='binding'),target=files[entry];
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
 try{
  if(entry==='base')await reapStoppedSuites(files.base,later());
  else await finishSuiteScratch(files.base,files.run.id,true,files.run);
 }
 finally{mock.mock.restore();syncBuiltinESMExports();}
 assert.equal(removed,true,'The listed entry was removed just before the filesystem operation');
 if(entry==='binding')assert.equal(fs.existsSync(files.root),true,'Missing binding leaves the live wrapper unverified');
});

test('reap reports a permission error reading an existing owner file',{skip:windowsReaper},async t=>{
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

test('reap reports an owner path the filesystem cannot read as a file',{skip:windowsReaper},async t=>{
 const {base,root,owner}=fixture(t);
 const warnings=t.mock.method(console,'warn',()=>{});
 fs.unlinkSync(owner);
 fs.mkdirSync(owner);
 await reapStoppedSuites(base,later());
 assert.match(warnings.mock.calls.flatMap(call=>call.arguments).join('\n'),/owner\.json/);
 assert.equal(fs.existsSync(root),true);
});

test('reap reports malformed owner JSON',{skip:windowsReaper},async t=>{
 const {base,root,owner}=fixture(t);
 const warnings=t.mock.method(console,'warn',()=>{});
 fs.writeFileSync(owner,'{');
 await reapStoppedSuites(base,later());
 assert.match(warnings.mock.calls.flatMap(call=>call.arguments).join('\n'),/owner\.json/);
 assert.equal(fs.existsSync(root),true);
});

test('reap reports an invalid owner record',{skip:windowsReaper},async t=>{
 const {base,root,owner}=fixture(t);
 const warnings=t.mock.method(console,'warn',()=>{});
 fs.writeFileSync(owner,'{}');
 await reapStoppedSuites(base,later());
 assert.match(warnings.mock.calls.flatMap(call=>call.arguments).join('\n'),/owner\.json/);
 assert.equal(fs.existsSync(root),true);
});

test('doctor inspection reports a truncated owner and continues scanning',{skip:windowsReaper},async t=>{
 const bad=fixture(t),next=fixture(t),notes:string[]=[];
 fs.writeFileSync(bad.owner,'{');
 fs.writeFileSync(next.owner,'{}');
 assert.deepEqual(await inspectTestLeftovers([bad.base,next.base],(note:string)=>notes.push(note)),[]);
 assert.ok(notes.some(note=>note.includes(bad.root)&&note.includes('owner.json')));
 assert.ok(notes.some(note=>note.includes(next.root)&&note.includes('owner.json')));
});

for(const stage of ['registry inspection','run inspection'])test(
 `pruning reports a junction introduced after ${stage}`,{skip:windowsReaper},async t=>{
  const {path,remove}=fs.mkdtempDisposableSync(join(tmpdir(),'hf-swap-'));
  t.after(remove);
  const {base:source,run}=fixture(t),ancestor=join(path,'Temp','2'),outside=join(path,'outside');
  const base=join(ancestor,'herdr-factory-tests'),root=join(base,run.id);
  fs.mkdirSync(ancestor,{recursive:true});
  fs.renameSync(source,base);
  const method=stage==='registry inspection'?'readdirSync':'readFileSync';
  const original=fs[method];
  let ownerReads=0,swapped=false;
  const mock=t.mock.method(fs,method,(target:unknown,...args:unknown[])=>{
   if(!swapped&&(method==='readdirSync'?target===base:target===join(root,'owner.json')&&++ownerReads===2)){
    fs.renameSync(ancestor,outside);
    fs.symlinkSync(outside,ancestor,'junction');
    swapped=true;
   }
   return Reflect.apply(original,fs,[target,...args]);
  });
  syncBuiltinESMExports();
  const notes:string[]=[];
  try{
   const result=await pruneTestScratch([base],{now:later(),report:note=>notes.push(note)});
   assert.equal(swapped,true);
   assert.deepEqual(result,{removed:[],bytes:0n});
   assert.ok(notes.some(note=>note.includes(root)&&note.includes('reparse point')),notes.join('\n'));
   assert.equal(fs.readFileSync(join(outside,'herdr-factory-tests',run.id,'output.log'),'utf8'),'suite output');
  }finally{mock.mock.restore();syncBuiltinESMExports();}
 });

test('native inventory keeps measuring the registry when a listed child disappears',{skip:windowsReaper},t=>{
 const {path,remove}=fs.mkdtempDisposableSync(join(tmpdir(),'hf-inventory-'));
 t.after(remove);
 const registry=join(path,'registry'),vanishing=join(registry,'vanishing');
 fs.mkdirSync(registry);
 fs.writeFileSync(vanishing,'do not count');
 fs.writeFileSync(join(registry,'surviving'),'count');
 // Delete the child after the native helper has captured its enumeration.
 const source=fs.readFileSync(new URL('../scripts/windows-job.cs',import.meta.url),'utf8');
 const hook='return children;';
 assert.equal(source.split(hook).length,2);
 const copy=join(path,'job.cs'),helper=join(path,'job.exe');
 fs.writeFileSync(copy,source.replace(hook,'File.Delete(Environment.GetEnvironmentVariable("VANISHING_CHILD")); '+hook));
 const compiler=join(process.env.SystemRoot??'C:/Windows','Microsoft.NET','Framework64','v4.0.30319','csc.exe');
 const env={...process.env,TEMP:path,TMP:path,VANISHING_CHILD:vanishing};
 execFileSync(compiler,['/nologo','/out:'+helper,copy],{env,windowsHide:true,timeout:15_000});
 const volume=parse(registry).root;
 const receipt=execFileSync(helper,['inspect-test-scratch',relative(volume,registry),'tree',toNamespacedPath(volume),''],
  {env,encoding:'utf8',windowsHide:true,timeout:5_000});
 assert.equal(fs.existsSync(vanishing),false);
 assert.match(receipt.trim(),/^\S+ \S+ 5 \d+ 0$/);
});

test('pruning counts hard-linked bytes only when it removes the last link',{skip:windowsReaper},async t=>{
 const {base,root,tmp}=fixture(t),outside=join(base,'outside');
 fs.writeFileSync(outside,'retained bytes');
 fs.linkSync(outside,join(tmp,'external-link'));
 const payload='freed bytes';
 fs.writeFileSync(join(tmp,'original'),payload);
 fs.linkSync(join(tmp,'original'),join(tmp,'last-link'));
 const ordinaryBytes=[join(root,'owner.json'),join(root,'start'),join(root,'output.log'),
  join(tmp,'started.json'),join(tmp,'check-owner.json')].reduce((sum,path)=>sum+fs.statSync(path).size,0);
 const notes:string[]=[];
 const result=await pruneTestScratch([base],{now:later(),report:note=>notes.push(note)});
 assert.deepEqual(result,{removed:[root],bytes:BigInt(ordinaryBytes+Buffer.byteLength(payload))},notes.join('\n'));
 assert.equal(fs.readFileSync(outside,'utf8'),'retained bytes');
 assert.equal(fs.statSync(outside).nlink,1);
});

test('pruning removes only old, ended, owned scratch in Temp and worktree registries',{skip:windowsReaper},async t=>{
 const {path,remove}=fs.mkdtempDisposableSync(join(tmpdir(),'hf-prune-'));
 t.after(remove);
 const temporary=join(path,'Temp','2'),workspace=join(path,'checkout');
 fs.mkdirSync(temporary,{recursive:true});
 const registries=testScratchRegistries(temporary,path,workspace);
 assert.deepEqual(registries,[join(temporary,'herdr-factory-tests'),join(path,'Temp','herdr-factory-tests'),
  join(workspace,'.factory','test-scratch')]);
 const make=(base:string,age:number,own=true,live=false)=>{
  const id=randomUUID(),root=join(base,id),tmp=join(root,'tmp');
  fs.mkdirSync(tmp,{recursive:true});
  if(own){
   fs.writeFileSync(join(root,'owner.json'),JSON.stringify({version:1,id,pid:live?process.pid:absentPid,identity:testIdentity}));
   fs.writeFileSync(join(root,'start'),id+'|'+absentPid+'|'+testIdentity);
  }
  fs.writeFileSync(join(tmp,'payload'),'scratch bytes');
  return {root,tmp,age};
 };
 const [base]=registries as [string];
 const stale=registries.map(registry=>make(registry,3));
 const recent=make(base,1),ownerless=make(base,3,false),active=make(base,3,true,true);
 const linked=make(base,3),worktree=make(base,3),paused=make(base,3);
 const outside=join(path,'keep');
 fs.mkdirSync(outside);
 fs.writeFileSync(join(outside,'user-file'),'keep me');
 fs.symlinkSync(outside,join(linked.tmp,'junction'),'junction');
 const repo=join(path,'repo'),checkout=join(worktree.tmp,'checkout');
 fs.mkdirSync(repo);
 const git=(...args:string[])=>execFileSync('git',['-C',repo,...args],{stdio:'pipe',windowsHide:true});
 git('init');
 git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','Initial');
 git('worktree','add','--detach',checkout);
 fs.writeFileSync(join(paused.root,'retain-scratch'),'');
 const redirect=join(path,'redirect');
 fs.symlinkSync(join(path,'Temp'),redirect,'junction');
 const now=Date.now();
 const setAge=(path:string,touched:Date)=>{
  const entry=fs.lstatSync(path);
  if(entry.isSymbolicLink())return;
  if(entry.isDirectory())for(const name of fs.readdirSync(path))setAge(join(path,name),touched);
  fs.utimesSync(path,touched,touched);
 };
 for(const entry of [...stale,recent,ownerless,active,linked,worktree,paused]){
  setAge(entry.root,new Date(now-entry.age*3600_000));
 }
 const notes:string[]=[];
 const {removed,bytes}=await pruneTestScratch([...registries,join(redirect,'herdr-factory-tests')],
  {now,minimumAgeMs:2*3600_000,report:note=>notes.push(note)});
 assert.deepEqual(removed,stale.map(entry=>entry.root),notes.join('\n'));
 assert.ok(bytes>3n*BigInt('scratch bytes'.length));
 assert.match(formatScratchCleanup({removed,bytes}),/3 test scratch directories.*freed/i);
 assert.ok(notes.some(note=>note.includes(redirect)));
 for(const {root} of [recent,ownerless,active,linked,worktree,paused])assert.ok(fs.existsSync(root),root);
 for(const {root} of stale)assert.equal(fs.existsSync(root),false,root);
 assert.equal(fs.readFileSync(join(outside,'user-file'),'utf8'),'keep me');
 assert.equal(git('worktree','list','--porcelain').toString().match(/^worktree /gm)?.length,2);
});

test('harness startup, --reap and cleanup --scratch use the configured scratch age',{skip:windowsReaper},t=>{
 const {path,remove}=fs.mkdtempDisposableSync(join(tmpdir(),'hf-prune-command-'));
 t.after(remove);
 const temporary=join(path,'Temp','2');
 const base=join(temporary,'herdr-factory-tests');
 fs.mkdirSync(base,{recursive:true});
 const run=fixture(t);
 const addScratch=(registry=base)=>{
  const id=randomUUID(),root=join(registry,id);
  fs.cpSync(run.root,root,{recursive:true});
  fs.writeFileSync(join(root,'owner.json'),JSON.stringify({...run.run,id}));
  fs.writeFileSync(join(root,'start'),id+'|'+absentPid+'|'+testIdentity);
  return root;
 };
 const harness=fileURLToPath(new URL('./run-tests.ts',import.meta.url));
 const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
 const entry=join(path,'fixture.test.mjs');
 fs.writeFileSync(entry,"import {test} from 'node:test'; test('contained fixture',()=>{});");
 const invoke=(args:string[],age?:string)=>{
  const env={...process.env,TEMP:temporary,TMP:temporary,TMPDIR:temporary,LOCALAPPDATA:path,
   NODE_TEST_CONTEXT:undefined,CRUCIBLE_TEST_SCRATCH_MAX_AGE_HOURS:age,
   CRUCIBLE_TEST_SCRATCH_WORKTREE:args[0]===cli?'1':'0'};
  return execFileSync(process.execPath,args,{cwd:path,env,encoding:'utf8',windowsHide:true,timeout:15_000});
 };
 const startup=addScratch();
 assert.match(invoke([harness,'--reap']),/Removed 0 test scratch directories/);
 assert.ok(fs.existsSync(startup));
 assert.match(invoke([harness,entry],'0'),/Removed 1 test scratch directory/);
 assert.equal(fs.existsSync(startup),false);
 const workspaceRegistry=join(path,'.factory','test-scratch');
 for(const [args,registry] of [[[harness,'--reap'],base],[[cli,'cleanup','--scratch'],workspaceRegistry]] as const){
  const root=addScratch(registry);
  const output=invoke([...args],'0');
  assert.ok(output.includes('Removed '+root),output);
  assert.match(output,/freed [\d,]+ bytes/);
  assert.equal(fs.existsSync(root),false);
 }
});
