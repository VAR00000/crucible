import './require-harness.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test,type TestContext} from 'node:test';
import {toolUpdates,updateTools,type ToolHost,type ToolUpdate} from '../src/install/update-tools.ts';
import {codebaseMemoryBinary} from '../src/memory/codebase-memory.ts';
import {imageReference,readUpstreamPins} from '../src/platform/upstream-pins.ts';
import type {Installation} from '../src/platform/installation-profile.ts';

const pins=readUpstreamPins(),repository=fileURLToPath(new URL('..',import.meta.url));
const [major,minor]=pins.images.temporalServer.tag.split('.').map(Number) as [number,number];
const current={temporal:imageReference(pins.images.temporalServer),postgres:imageReference(pins.images.postgres),ui:imageReference(pins.images.ui)};

/** An installation whose Docker, Herdr and Codebase Memory report the given versions. */
function installation(t:TestContext,{containers={},herdr=pins.herdrCore.version,memory,mode='bundled',project='crucible-temporal-1',docker=true}:{
 containers?:Record<string,string>;herdr?:string;memory?:string;mode?:'bundled'|'existing';project?:string|null;docker?:boolean}={}){
 const root=mkdtempSync(join(tmpdir(),'hf-update-tools-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 cpSync(join(repository,'deploy'),join(root,'deploy'),{recursive:true});
 const state=join(root,'state'),local=join(root,'local');mkdirSync(join(state,'temporal'),{recursive:true});
 if(memory){
  const folder=join(local,'Programs','codebase-memory-mcp'),executable=join(folder,memory,codebaseMemoryBinary());
  mkdirSync(join(folder,memory),{recursive:true});writeFileSync(executable,'memory');
  writeFileSync(join(folder,'installed.json'),JSON.stringify({version:memory,executable,sha256:createHash('sha256').update('memory').digest('hex')}));
 }
 const profile={version:1,root,state,answers:{Q3:{mode,address:'127.0.0.1:7233',namespace:'default'}},...(project?{temporalProject:project}:{})} as unknown as Installation;
 const calls:string[]=[];
 const system={env:{LOCALAPPDATA:local},run:(command:string,args:string[])=>{
  calls.push(command);
  if(command==='git')return {ok:true,text:readFileSync(join(repository,'upstream.json'),'utf8')};
  if(command==='hc')return {ok:true,text:`hc ${herdr}`};
  if(!docker)return {ok:false,text:'',error:'Cannot connect to the Docker daemon.'};
  return {ok:true,text:Object.entries(containers).map(([service,image])=>`${service} ${image} `).join('\n')};
 }};
 return {profile,system,calls,state,plan:()=>toolUpdates(system,profile,'HEAD')};
}

test('tools at the tested versions, or newer, are left alone',async t=>{
 assert.deepEqual(await installation(t,{containers:current,memory:pins.codebaseMemory.version}).plan(),[]);
 assert.deepEqual(await installation(t,{containers:{...current,temporal:`temporalio/server:${major}.${minor+1}.0`},herdr:'99.0.0',memory:'99.0.0'}).plan(),[]);
});

test('older tools are listed, and a missing one is never installed',async t=>{
 const old=`temporalio/server:${major}.${minor-1}.0`;
 const updates=await installation(t,{containers:{...current,temporal:old,schema:'temporalio/admin-tools:1'},herdr:'0.1.2',memory:'0.0.1'}).plan();
 assert.deepEqual(updates.map(({name,from,to,refused})=>({name,from,to,refused})),[
  {name:'Codebase Memory',from:'0.0.1',to:pins.codebaseMemory.version,refused:undefined},
  {name:'Herdr',from:'0.1.2',to:pins.herdrCore.version,refused:undefined},
  {name:'Temporal',from:`${major}.${minor-1}.0`,to:pins.images.temporalServer.tag,refused:undefined}]);
 assert.equal(updates[2]!.images!.length,4);
 assert.deepEqual(await installation(t).plan(),[]);
 // Only the database moves: the text names what changes.
 const server=pins.images.temporalServer.tag,[database]=await installation(t,{containers:{...current,postgres:'postgres:16.1-alpine'}}).plan();
 assert.deepEqual([database?.from,database?.to],[`${server} (postgres 16.1-alpine)`,`${server} (postgres ${pins.images.postgres.tag})`]);
});

test('a Temporal that setup did not create is never touched, nor looked at',async t=>{
 const containers={...current,temporal:`temporalio/server:${major}.${minor-1}.0`};
 for(const options of [{containers,mode:'existing' as const},{containers,project:null}]){
  const f=installation(t,options);
  assert.deepEqual(await f.plan(),[]);
  assert.ok(!f.calls.includes('docker'));
 }
});

test('a Temporal that cannot move says why before anything stops',async t=>{
 const skipped=await installation(t,{containers:{...current,temporal:`temporalio/server:${major}.${minor-2}.0`}}).plan();
 assert.match(skipped[0]!.refused!,/one minor version at a time/);
 const oldPostgres=await installation(t,{containers:{...current,postgres:'postgres:15.4-alpine'}}).plan();
 assert.match(oldPostgres[0]!.refused!,/manual data migration/);
 assert.match((await installation(t,{docker:false}).plan())[0]!.refused!,/Docker did not answer.*Docker daemon/);
});

test('an update of Temporal that was cut off is finished, also when its containers are gone',async t=>{
 const f=installation(t);
 writeFileSync(join(f.state,'temporal','temporal-update.json'),'{"pid":1}');
 assert.deepEqual((await f.plan()).map(tool=>[tool.name,tool.images]),[['Temporal',undefined]],'no failed download may stop it');
});

const memory:ToolUpdate={name:'Codebase Memory',from:'1',to:'2'},herdr:ToolUpdate={name:'Herdr',from:'1',to:'2'},temporal:ToolUpdate={name:'Temporal',from:'1',to:'2',images:['image']};
function host(overrides:Partial<ToolHost>={}){
 const steps:string[]=[],lines:string[]=[];
 const value:ToolHost={print:line=>lines.push(line),move:tool=>{steps.push(tool.name);return {ok:true,text:''};},download:image=>{steps.push(image);return {ok:true,text:''};},
  working:()=>true,pause:async()=>{steps.push('pause');},resume:async()=>{steps.push('resume');},temporalAnswers:async()=>true,...overrides};
 return {value,steps,lines};
}

test('Crucible pauses once around Herdr and Temporal, after everything is downloaded',async()=>{
 const f=host();
 const outcomes=await updateTools(f.value,[memory,herdr,temporal]);
 assert.deepEqual(f.steps,['Codebase Memory','image','pause','Herdr','Temporal','resume']);
 assert.deepEqual(outcomes.map(item=>item.status),['updated','updated','updated']);
 const told=f.lines.findIndex(line=>/Herdr is older/.test(line)),moved=f.lines.findIndex(line=>/^Herdr 1 -> 2/.test(line));
 assert.ok(told>=0&&told<moved,'the owner reads about Herdr before it changes');
 const quiet=host();
 await updateTools(quiet.value,[memory]);
 assert.deepEqual(quiet.steps,['Codebase Memory'],'an update that restarts nothing pauses nothing');
 const idle=host({working:()=>false});
 await updateTools(idle.value,[temporal]);
 assert.deepEqual(idle.steps,['image','Temporal']);
});

test('a tool that cannot be updated leaves the others and the goals going',async()=>{
 const offline=host({download:()=>({ok:false,text:'',error:'no route'})});
 assert.match((await updateTools(offline.value,[temporal]))[0]!.detail!,/nothing was stopped\. no route/);
 assert.deepEqual(offline.steps,[]);
 const busy=host({pause:async()=>{throw Error('Still running after 300 s: joint merge.');}});
 const left=await updateTools(busy.value,[herdr,temporal]);
 assert.deepEqual(left.map(item=>item.status),['left','left']);
 assert.deepEqual(busy.steps,['image','resume']);
 const failing=host({move:()=>({ok:false,text:'',error:'broken'})});
 assert.deepEqual((await updateTools(failing.value,[memory,herdr,temporal])).map(item=>[item.status,item.detail]),[['left','broken'],['left','broken'],['left','broken']]);
 assert.equal(failing.steps.at(-1),'resume');
});

test('a Temporal that is down is updated without a pause, which would need it',async()=>{
 let up=false;const f=host({temporalAnswers:async()=>up,move:()=>{up=true;return {ok:true,text:''};}});
 assert.equal((await updateTools(f.value,[temporal]))[0]!.status,'updated');
 assert.deepEqual(f.steps,['image']);
});

test('Crucible stays paused when Temporal does not come back',async()=>{
 let up=true;const f=host({move:()=>{up=false;return {ok:false,text:'',error:'its data is safe'};},temporalAnswers:async()=>up});
 assert.equal((await updateTools(f.value,[temporal]))[0]!.status,'down');
 assert.ok(!f.steps.includes('resume'));
});
