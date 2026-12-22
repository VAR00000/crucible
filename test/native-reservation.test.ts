import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {FactoryStore} from '../src/store.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {randomUUID} from 'node:crypto';

test('simultaneous foreground startups reserve only one live owner through the SQLite boundary',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-native-reservation-')),file=join(root,'factory.sqlite');
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 const store=new FactoryStore(file);store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 const script=`import {FactoryStore} from ${JSON.stringify(new URL('../src/store.ts',import.meta.url).href)};
  import {processIdentity} from ${JSON.stringify(new URL('../src/platform/process-identity.ts',import.meta.url).href)};
  import {randomUUID} from 'node:crypto';import {createInterface} from 'node:readline';
  const store=new FactoryStore(${JSON.stringify(file)}),lines=createInterface({input:process.stdin});console.log(JSON.stringify({ready:true}));
  for await(const line of lines){try{const intake=store.reserveNativeIntake('p',{session:randomUUID(),owner:{pid:process.pid,identity:processIdentity(process.pid),token:randomUUID()}});console.log(JSON.stringify({reserved:intake.id}));}
   catch(error){console.log(JSON.stringify({error:String(error)}));}break;}
  process.stdin.resume();await new Promise(resolve=>process.stdin.once('end',resolve));store.close();`;
 const actors=[0,1].map(()=>{
  const child=spawn(process.execPath,['--input-type=module','-e',script],{windowsHide:true,stdio:'pipe'});
  const lines=createInterface({input:child.stdout}),messages:any[]=[];let ready!:()=>void,done!:(value:any)=>void;
  const initialized=new Promise<void>(resolve=>{ready=resolve;}),result=new Promise<any>(resolve=>{done=resolve;});
  lines.on('line',line=>{const value=JSON.parse(line);messages.push(value);value.ready?ready():done(value);});
  const closed=once(child,'exit');return {child,lines,initialized,result,closed};
 });
 const bounded=<T>(promise:Promise<T>)=>Promise.race([promise,new Promise<never>((_,reject)=>setTimeout(()=>reject(Error('Reservation actor did not respond')),5000).unref())]);
 try{
  await bounded(Promise.all(actors.map(actor=>actor.initialized)));
  for(const actor of actors)actor.child.stdin.write('reserve\n');
  const results=await bounded(Promise.all(actors.map(actor=>actor.result)));
  assert.equal(results.filter(result=>result.reserved).length,1);
  assert.equal(results.filter(result=>/native.*(owner|session|foreground)/i.test(result.error??'')).length,1);
  assert.equal(store.intakes('p').length,1);assert.equal(store.nativeFrontends('p').length,1);
 }finally{
  for(const actor of actors)actor.child.stdin.end();
  await bounded(Promise.all(actors.map(actor=>actor.closed)));store.close();
 }
});

test('a delayed launcher cannot reserve after a pending or committed newer startup, even with identical tuples',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-native-reservation-')),store=new FactoryStore(join(root,'factory.sqlite'));
 const project={id:'p',repo:root,target:'main',checks:[]},binding={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
 const backend={configuration:{version:1 as const,roles:{orchestrator:binding,developer:binding,verifier:binding}},commands:{codex:{executable:'qualified',args:[]}}};
 try{
  const first=store.requestSelection(project,backend);store.completeSelection(first.revision,project.id);
  const expected={backend,revision:store.selection().revision};
  const next=store.requestSelection(project,backend,true);
  const native={session:randomUUID(),backend:binding,owner:{pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()}};
  assert.throws(()=>store.reserveNativeIntake(project.id,native,undefined,expected),/selection|supersed/i);
  store.completeSelection(next.revision,project.id);
  assert.throws(()=>store.reserveNativeIntake(project.id,native,undefined,expected),/selection|supersed/i);
  assert.deepEqual(store.intakes(),[]);
 }finally{store.close();}
});

test('a second native goal keeps the project file of its foreground',t=>{
 const root=mkdtempSync(join(tmpdir(),'hf-native-admission-')),store=new FactoryStore(join(root,'factory.sqlite'));
 t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
 const project={id:'p',repo:root,target:'main',checks:[],configFile:join(root,'original.json')};
 store.registerProject(project);
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()};
 const foreground=store.reserveNativeIntake(project.id,{session:randomUUID(),owner,
  input:{id:randomUUID(),prompt:'Start a new goal',kind:'message',intentRevisions:{}}});
 assert.equal(foreground.projectConfigFile,project.configFile);
 store.registerProject({...project,configFile:join(root,'later.json')});
 const next=store.newNativeGoal(foreground.id,foreground.revision);
 assert.equal(next.projectConfigFile,project.configFile);
 assert.deepEqual(next.native?.owner,owner);
});
