import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {spawn,execFile,type ChildProcess} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {controlGateSource} from './live/control-gate-source.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {launchContainedProcess,inspectWorkerJob} from '../src/platform/windows-job.ts';

test('a controlled witness survives a Windows heartbeat sharing hold and resumes publication',{skip:process.platform!=='win32'&&'Only Windows sharing modes can hold a file against replacement'},async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-control-sharing-')),ready=join(root,'ready.json'),beat=join(root,'heartbeat.json');
 const held=join(root,'held'),release=join(root,'release'),source=join(root,'hold.cs'),executable=join(root,'hold.exe');
 writeFileSync(source,'using System;using System.IO;using System.Threading;class Hold{static void Main(string[] a){while(!File.Exists(a[0]))Thread.Sleep(5);using(var f=new FileStream(a[0],FileMode.Open,FileAccess.Read,FileShare.ReadWrite)){File.WriteAllText(a[1],"held");while(!File.Exists(a[2]))Thread.Sleep(10);}}}');
 await promisify(execFile)(join(process.env.WINDIR!,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),['/nologo','/out:'+executable,source],{windowsHide:true,timeout:15000});
 const children:{id:string;pid:number;identity:string;log:string}[]=[];
 const start=(file:string,args:string[],name:string)=>{
  const id=crypto.randomUUID(),log=join(root,name+'.log');
  const record={id,log,...launchContainedProcess(id,file,args,root,log,join(root,name+'.launch.json'))};
  children.push(record);return record;
 };
 const until=async(predicate:()=>boolean)=>{const end=Date.now()+8000;while(!predicate()){assert.ok(Date.now()<end,'Sharing-test checkpoint not observed');await delay(20);}};
 try{
  const holder=start(executable,[beat,held,release],'holder'),script=join(root,'gate.mjs');writeFileSync(script,controlGateSource(ready,beat));
  const gate=start(process.execPath,[script,'1',root],'controller');await until(()=>existsSync(held));
  const witness=readFileSync(ready),heartbeat=readFileSync(beat),initial=JSON.parse(heartbeat.toString()).sequence;
  await until(()=>readFileSync(gate.log,'utf8').includes('EPERM'));
  assert.equal(processIdentity(holder.pid),holder.identity,'The real sharing hold must remain active');
  assert.equal(processIdentity(gate.pid),gate.identity,'The controller must remain live during sharing: '+readFileSync(gate.log,'utf8'));
  assert.deepEqual(readFileSync(beat),heartbeat,'Failed replacement must preserve the complete published heartbeat');
  writeFileSync(release,'release');await until(()=>processIdentity(holder.pid)!==holder.identity);
  await until(()=>JSON.parse(readFileSync(beat,'utf8')).sequence>initial);
  assert.deepEqual(readFileSync(ready),witness,'Heartbeat retry cannot replace the controller identity');
 }finally{
  writeFileSync(release,'release');
  for(const record of children){if(inspectWorkerJob(record.id)>0)inspectWorkerJob(record.id,true);await until(()=>processIdentity(record.pid)!==record.identity&&inspectWorkerJob(record.id)<=0);}
 }
});

test('a resumed controlled gate fences a live witness and retains the stopped witness bytes',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-control-gate-')),ready=join(root,'ready.json'),beat=join(root,'heartbeat.json'),script=join(root,'gate.mjs');
 writeFileSync(script,controlGateSource(ready,beat));
 const children:{child:ChildProcess;identity:string|undefined;done:Promise<number|null>}[]=[];
 const start=()=>{const child=spawn(process.execPath,[script,'1',root],{windowsHide:true,stdio:'ignore'});
  const record={child,identity:processIdentity(child.pid!),done:new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);})};children.push(record);return record;};
 const until=async(predicate:()=>boolean)=>{const deadline=Date.now()+5000;while(!predicate()){assert.ok(Date.now()<deadline,'Gate checkpoint not observed');await delay(20);}};
 const json=(file:string)=>JSON.parse(readFileSync(file,'utf8'));
 try{
  const first=start();await until(()=>existsSync(ready)&&existsSync(beat));const previous=readFileSync(ready),owner=json(ready);
  assert.equal(owner.pid,first.child.pid);assert.equal(owner.identity,first.identity);
  const duplicate=start();assert.equal(await duplicate.done,1);assert.deepEqual(readFileSync(ready),previous);
  const sequence=json(beat).sequence;await until(()=>json(beat).sequence>sequence);
  assert.equal(processIdentity(first.child.pid!),first.identity);first.child.kill();await first.done;
  assert.notEqual(processIdentity(first.child.pid!),first.identity);
  const resumed=start();
  // The new heartbeat follows readiness publication. Opening ready during startup can block its replacement on Windows.
  await until(()=>json(beat).identity===resumed.identity);
  assert.equal(json(ready).identity,resumed.identity);
  assert.deepEqual(readFileSync(ready+'.prior-'+owner.identity),previous);assert.notEqual(json(ready).identity,owner.identity);
 }finally{
  for(const record of children)if(record.child.pid&&record.identity&&processIdentity(record.child.pid)===record.identity){record.child.kill();await record.done;}
 }
});
