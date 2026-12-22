import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {appendFileSync,mkdirSync,mkdtempSync,renameSync,rmdirSync,rmSync,writeFileSync} from 'node:fs';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test,{type TestContext} from 'node:test';
import type {CodexConnection} from '../src/agents/codex-connection.ts';
import {sendCodexForeground} from '../src/frontend/codex-foreground-send.ts';
import {codexSessionNotifications} from '../src/agents/codex-session.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {FactoryStore} from '../src/store.ts';

const fixture=(t:TestContext)=>{
 const state=mkdtempSync(join(tmpdir(),'hf-send-')),session=randomUUID(),id='0beb9919-b2f0-4637-8c00-b3b2646c0ee8',turn=randomUUID();
 const store=new FactoryStore(join(state,'factory.sqlite'));
 t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
 store.registerProject({id:'p',repo:state,target:'main',checks:[]});
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID(),terminal:'private',inputReady:true};
 const backend={cli:'codex',model:'model-free',reasoning:'low'} as const;
 const intake=store.createNativeIntake('p',{session,owner,backend});
 const directory=join(state,'native',intake.id),journal=join(directory,'codex-events.jsonl');mkdirSync(directory,{recursive:true});
 const rollout=join(directory,'rollout.jsonl');
 const server={pid:owner.pid,identity:owner.identity,endpoint:'ws://127.0.0.1:12345',token:'fixture'};
 const native={...intake.native!,codexSession:{id:session,path:rollout},codexJournal:{intake:intake.id,session,owner:owner.token}};
 store.updateIntake(intake.id,intake.revision,{native});
 writeFileSync(join(directory,'binding.json'),JSON.stringify({...owner,session,intake:intake.id,state,project:'p',backend,codexServer:server}));
 writeFileSync(join(directory,'foreground-ready.json'),JSON.stringify({session,intake:intake.id,terminal:owner.terminal}));
 writeFileSync(journal,'');
 writeFileSync(rollout,JSON.stringify({type:'session_meta',payload:{id:session,cli_version:'0.166.0'}})+'\n');
 const text='First line\nSecond line',request={intake:intake.id,session,id,text};
 const writes:unknown[]=[];let activeFlags:string[]|undefined,lastTurn:string|undefined;
 const queuedItem={id:'native-queued',clientUserMessageId:id,input:[{type:'text',text}]};
 let readQueue=(cursor?:string):{data:unknown[];nextCursor?:string|null}=>({data:[]});
 let onAdd=()=>{};
 let onScreenRead=()=>{};
 let onThreadRead=()=>{};
 let onTurnsRead=()=>{};
 let goalStatus:string|undefined;
 let screen:string|undefined='Codex ready';
 const rpc={async request(method:string,args:unknown){
  if(method==='thread/read'){
   const status=activeFlags?{type:'active',activeFlags}:{type:'idle'};
   onThreadRead();
   return {thread:{id:session,status}};
  }
  if(method==='thread/goal/get')return {goal:goalStatus?{status:goalStatus}:null};
  if(method==='thread/turns/list'){
   const data=lastTurn?[{status:lastTurn}]:[];
   onTurnsRead();
   return {data};
  }
  if(method==='thread/queue/list')return readQueue((args as {cursor?:string}).cursor);
  assert.equal(method,'thread/queue/add');writes.push(args);onAdd();return {queuedSubmission:{id:'native-queued'}};
 },close(){}} as unknown as CodexConnection;
 const send=(input=request)=>sendCodexForeground(state,input,async()=>rpc,0,async terminal=>{
  assert.equal(terminal,owner.terminal);onScreenRead();return screen;
 });
 const observer=(changes:Record<string,unknown>={})=>appendFileSync(journal,JSON.stringify({method:'item/completed',params:{threadId:session,turnId:turn,
  item:{type:'userMessage',id:'native-message',clientId:id,content:[{type:'text',text}]},...changes}})+'\n');
 const receive=()=>appendFileSync(rollout,[{type:'event_msg',payload:{type:'task_started',turn_id:turn}},
  {type:'response_item',payload:{type:'message',role:'user',id:'native-message',content:[{type:'input_text',text}]},
   metadata:{retained_source:{id:{message_id:'native-message',turn_id:turn,role:'user'},complete:true}}},
  {type:'event_msg',payload:{type:'user_message',client_id:id,message:text}}].map(row=>JSON.stringify(row)+'\n').join(''));
 const notify=(method:string,params:Record<string,unknown>)=>
  appendFileSync(journal,JSON.stringify({method,params:{threadId:session,...params}})+'\n');
 return {send,receive,observer,notify,request,turn,writes,rollout,directory,journal,active:(flags?:string[])=>{activeFlags=flags;},onAdd:(action:()=>void)=>{onAdd=action;},
  onScreenRead:(action:()=>void)=>{onScreenRead=action;},
  onThreadRead:(action:()=>void)=>{onThreadRead=action;},
  onTurnsRead:(action:()=>void)=>{onTurnsRead=action;},
  screen:(text?:string)=>{screen=text;},
  lastTurn:(status:string)=>{lastTurn=status;},
  goal:(status?:string)=>{goalStatus=status;},
  queue:()=>{readQueue=()=>({data:[queuedItem]});},
  queueBehindOtherInputs:()=>{readQueue=cursor=>cursor==='next-page'
   ?{data:[queuedItem],nextCursor:null}
   :{data:Array.from({length:100},()=>({...queuedItem,clientUserMessageId:randomUUID()})),nextCursor:'next-page'};},
  pause:(paused=true)=>{const current=store.intake(intake.id);store.updateIntake(intake.id,current.revision,{native:{...current.native!,codexGoalPaused:paused}});}};
};

test('the bound terminal safety stop leaves the request pending until explicit recovery',async t=>{
 const f=fixture(t);f.lastTurn('completed');f.onAdd(f.receive);
 f.screen('Codex output\r\n  Goal stalled (/goal resume)\r\n');
 assert.deepEqual(await f.send(),{status:'pending',session:f.request.session,id:f.request.id,reason:'The native terminal reports Goal stalled.'});
 f.screen();
 assert.deepEqual(await f.send(),{status:'pending',session:f.request.session,id:f.request.id,reason:'Native terminal safety state is unavailable.'});
 assert.deepEqual(f.writes,[]);
 f.screen('Goal stalled (/goal resume)\r\nCodex ready');
 assert.equal((await f.send()).status,'accepted');
 assert.equal(f.writes.length,1);
});

test('a native approval or input hold that appears during the screen read leaves the request unsent',async t=>{
 const f=fixture(t);f.active([]);f.onAdd(f.receive);
 for(const flag of ['waitingOnApproval','waitingOnUserInput']){
  f.onScreenRead(()=>f.active([flag]));
  assert.deepEqual(await f.send(),{status:'pending',session:f.request.session,id:f.request.id,
   reason:'The native turn is waiting on an approval or user input.'});
  assert.deepEqual(f.writes,[]);
  f.active([]);
 }
 f.onScreenRead(()=>{});
 assert.equal((await f.send()).status,'accepted');
 assert.equal(f.writes.length,1);
});

test('a queue acknowledgment only becomes accepted when the exact native user item is journaled',async t=>{
 const f=fixture(t);f.active([]);f.onAdd(f.queue);
 assert.equal((await f.send()).status,'pending');
 f.observer({threadId:randomUUID()});
 f.observer({item:{type:'userMessage',id:'merged',clientId:f.request.id,content:[{type:'text',text:f.request.text+' with a draft'}]}});
 assert.equal((await f.send()).status,'pending');
 f.receive();
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.equal(f.writes.length,1);
});

test('an idle send accepts only after journal confirmation and rejects reuse with changed text',async t=>{
 const f=fixture(t);f.onAdd(()=>f.receive());
 assert.equal((await f.send()).status,'accepted');
 await assert.rejects(f.send({...f.request,text:'different'}),/bound to a different send/);
 assert.equal(f.writes.length,1);
});

test('a send crosses a successfully completed turn without an unsuccessful-turn hold',async t=>{
 const f=fixture(t);f.active([]);f.lastTurn('inProgress');f.onAdd(f.receive);
 f.onThreadRead(()=>{f.active();f.lastTurn('completed');});
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.deepEqual(f.writes,[{threadId:f.request.session,clientUserMessageId:f.request.id,input:[{type:'text',text:f.request.text}]}]);
});

test('a send can proceed when an unsettled idle turn is confirmed completed',async t=>{
 const f=fixture(t);f.lastTurn('inProgress');f.onAdd(f.receive);
 f.onTurnsRead(()=>f.lastTurn('completed'));
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.equal(f.writes.length,1);
});

test('a terminal safety stop during an unsettled idle history read leaves the send pending until recovery',async t=>{
 const f=fixture(t);f.lastTurn('inProgress');f.onAdd(f.receive);
 f.onTurnsRead(()=>{
  f.lastTurn('completed');
  f.screen('Codex output\r\n  Goal stalled (/goal resume)\r\n');
 });
 assert.deepEqual({result:await f.send(),writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
  reason:'The native terminal reports Goal stalled.'},writes:[]});
 f.onTurnsRead(()=>{});
 f.screen('Codex ready');
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.deepEqual(f.writes,[{threadId:f.request.session,clientUserMessageId:f.request.id,input:[{type:'text',text:f.request.text}]}]);
});

test('a terminal safety stop during the completed-history read leaves the send pending until recovery',async t=>{
 const f=fixture(t);f.lastTurn('completed');f.onAdd(f.receive);
 f.onTurnsRead(()=>f.screen('Codex output\r\n  Goal stalled (/goal resume)\r\n'));
 assert.deepEqual({result:await f.send(),writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
  reason:'The native terminal reports Goal stalled.'},writes:[]});
 f.onTurnsRead(()=>{});f.screen('Codex ready');
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.equal(f.writes.length,1);
});

test('a native input hold during a terminal refresh leaves the send pending until recovery',async t=>{
 const f=fixture(t);f.onAdd(f.receive);
 for(const [refresh,flag] of [[5,'waitingOnApproval'],[5,'waitingOnUserInput'],[2,'waitingOnApproval'],[3,'waitingOnUserInput'],[4,'waitingOnApproval'],[4,'waitingOnUserInput']] as const){
  f.active([]);f.lastTurn('inProgress');
  f.onThreadRead(()=>{f.onThreadRead(()=>{});f.active();f.lastTurn('completed');});
  let reads=0;
  f.onScreenRead(()=>{if(++reads===refresh)f.active([flag]);});
  assert.deepEqual({result:await f.send(),writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
   reason:'The native turn is waiting on an approval or user input.'},writes:[]});
 }
 f.onScreenRead(()=>{});f.active();
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.equal(f.writes.length,1);
});

test('a safety stop that first becomes visible during a refreshed idle history read prevents dispatch',async t=>{
 const f=fixture(t);f.lastTurn('completed');f.onAdd(f.receive);
 for(const historyRead of [2,3,4,5]){
  let reads=0;
  f.screen('Codex ready');
  f.onTurnsRead(()=>{if(++reads===historyRead)f.screen('Codex output\r\n  Goal stalled (/goal resume)\r\n');});
  assert.deepEqual({result:await f.send(),writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
   reason:'The native terminal reports Goal stalled.'},writes:[]});
 }
 f.onTurnsRead(()=>{});f.screen('Codex ready');
 assert.equal((await f.send()).status,'accepted');
 assert.equal(f.writes.length,1);
});

for(const flag of ['waitingOnApproval','waitingOnUserInput']){
 test(`a final screen read preserves ${flag} from the bound native journal`,async t=>{
  const f=fixture(t);f.lastTurn('completed');f.onAdd(f.receive);
  let reads=0;
  f.onScreenRead(()=>{
   if(++reads!==6)return;
   f.active([flag]);
   f.notify('thread/status/changed',{status:{type:'active',activeFlags:[flag]}});
  });
  assert.deepEqual({result:await f.send(),writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
   reason:'The native turn is waiting on an approval or user input.'},writes:[]});
  f.onScreenRead(()=>f.notify('thread/status/changed',{threadId:randomUUID(),status:{type:'active',activeFlags:[flag]}}));
  f.active([]);
  assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
  assert.equal(f.writes.length,1);
 });
}

test('a final screen read preserves an interruption from the bound native journal',async t=>{
 const f=fixture(t);f.lastTurn('completed');f.onAdd(f.receive);
 let reads=0;
 f.onScreenRead(()=>{
  if(++reads!==6)return;
  f.lastTurn('interrupted');
  f.notify('turn/completed',{turn:{id:f.turn,status:'interrupted'}});
 });
 assert.deepEqual({result:await f.send(),writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
  reason:'The last native turn did not complete successfully.'},writes:[]});
 f.onScreenRead(()=>{});f.lastTurn('completed');
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.equal(f.writes.length,1);
});

test('a dropped native hold during the final screen read leaves the send unsent',async t=>{
 const f=fixture(t);f.lastTurn('completed');f.onAdd(f.receive);
 const errors:unknown[]=[];
 const notify=codexSessionNotifications({directory:f.directory,continueAfterNotificationError:true,record:(name,value)=>{
  errors.push(value);
  const path=join(f.directory,name+'.json');
  writeFileSync(path+'.tmp',JSON.stringify(value));renameSync(path+'.tmp',path);
 }});
 const dropHold=()=>{
  const backup=f.journal+'.saved';
  renameSync(f.journal,backup);mkdirSync(f.journal);
  try{
   notify({method:'thread/status/changed',params:{threadId:f.request.session,status:{type:'active',activeFlags:['waitingOnApproval']}}});
  }finally{rmdirSync(f.journal);renameSync(backup,f.journal);}
 };
 // A prior identical diagnostic can exist when the next admission begins.
 dropHold();
 let reads=0;
 f.onScreenRead(()=>{if(++reads===6){f.active(['waitingOnApproval']);dropHold();}});
 const result=await f.send();
 const diagnostic={method:'thread/status/changed',source:'journal',cause:'EISDIR'};
 assert.deepEqual(errors,[diagnostic,diagnostic]);
 assert.deepEqual({result,writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
  reason:'Native approval and pause state is unavailable.'},writes:[]});
 f.onScreenRead(()=>{});f.active([]);
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.equal(f.writes.length,1);
});

test('a native hold recorded during the rollout check leaves the send unsent',async t=>{
 const f=fixture(t);f.lastTurn('completed');f.onAdd(f.receive);
 const open=fs.openSync;
 const hook=t.mock.method(fs,'openSync',(...args:Parameters<typeof open>)=>{
  const fd=open(...args);
  if(args[0]===f.rollout){
   f.active(['waitingOnApproval']);
   f.notify('thread/status/changed',{status:{type:'active',activeFlags:['waitingOnApproval']}});
  }
  return fd;
 });
 let result;
 try{syncBuiltinESMExports();result=await f.send();}
 finally{hook.mock.restore();syncBuiltinESMExports();}
 assert.deepEqual({result,writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
  reason:'The native turn is waiting on an approval or user input.'},writes:[]});
 f.active([]);
 f.notify('thread/status/changed',{status:{type:'active',activeFlags:[]}});
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.equal(f.writes.length,1);
});

test('a Factory pause committed during the rollout check leaves the send unsent',async t=>{
 const f=fixture(t);f.lastTurn('completed');f.onAdd(f.receive);
 const open=fs.openSync;
 const hook=t.mock.method(fs,'openSync',(...args:Parameters<typeof open>)=>{
  const fd=open(...args);
  if(args[0]===f.rollout)f.pause();
  return fd;
 });
 let result;
 try{syncBuiltinESMExports();result=await f.send();}
 finally{hook.mock.restore();syncBuiltinESMExports();}
 assert.deepEqual({result,writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
  reason:'The requested foreground changed or is on hold.'},writes:[]});
 f.pause(false);
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.equal(f.writes.length,1);
});

test('a terminal safety stop during the final Windows identity checks leaves the send unsent',async t=>{
 const f=fixture(t);f.lastTurn('completed');f.onAdd(f.receive);
 let checks=0;
 const checked=()=>{if(++checks===4)f.screen('Codex output\r\n  Goal stalled (/goal resume)\r\n');};
 // Windows reads identity through the native helper; Linux reads it from /proc.
 const hook=process.platform==='win32'?(()=>{
  const exec=childProcess.execFileSync;
  return t.mock.method(childProcess,'execFileSync',(file:string,args:string[],options:childProcess.ExecFileSyncOptions)=>{
   const result=exec(file,args,options);
   if(args[0]==='identity'&&args[1]===String(process.pid))checked();
   return result;
  });
 })():(()=>{
  const read=fs.readFileSync,own=`/proc/${process.pid}/stat`;
  return t.mock.method(fs,'readFileSync',(...args:Parameters<typeof fs.readFileSync>)=>{
   const result=read(...args);
   if(args[0]===own)checked();
   return result;
  });
 })();
 let result;
 try{syncBuiltinESMExports();result=await f.send();}
 finally{hook.mock.restore();syncBuiltinESMExports();}
 assert.equal(checks,4);
 assert.deepEqual({result,writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
  reason:'The native terminal reports Goal stalled.'},writes:[]});
 f.screen('Codex ready');
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.equal(f.writes.length,1);
});

test('an interruption during a late terminal refresh invalidates earlier completed history',async t=>{
 const f=fixture(t);f.lastTurn('completed');f.onAdd(f.receive);
 for(const refresh of [5,3,4]){
  let screens=0;
  f.lastTurn('completed');
  f.onScreenRead(()=>{if(++screens===refresh)f.lastTurn('interrupted');});
  assert.deepEqual({result:await f.send(),writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
   reason:'The last native turn did not complete successfully.'},writes:[]});
 }
 f.onScreenRead(()=>{});f.lastTurn('completed');
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.equal(f.writes.length,1);
});

test('the native goal can stall during the turn check after the last terminal refresh',async t=>{
 const f=fixture(t);f.lastTurn('completed');f.onAdd(f.receive);
 let screens=0;
 f.onScreenRead(()=>{if(++screens===5)f.onTurnsRead(()=>f.goal('blocked'));});
 assert.deepEqual({result:await f.send(),writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
  reason:'The native goal is on hold.'},writes:[]});
 f.onScreenRead(()=>{});f.onTurnsRead(()=>{});f.goal('active');
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.equal(f.writes.length,1);
});

test('an unavailable rollout before dispatch returns pending and permits an explicit retry',async t=>{
 const f=fixture(t);
 rmSync(f.rollout);
 assert.deepEqual({result:await f.send(),writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
  reason:'The native rollout is unavailable.'},writes:[]});
 writeFileSync(f.rollout,JSON.stringify({type:'session_meta',payload:{id:f.request.session,cli_version:'0.166.0'}})+'\n');
 f.onAdd(f.receive);
 assert.equal((await f.send()).status,'accepted');
 assert.equal(f.writes.length,1);
});

test('a send stays pending when the turn is interrupted before the thread becomes idle',async t=>{
 const f=fixture(t);f.active([]);f.lastTurn('inProgress');f.onAdd(f.receive);
 f.onThreadRead(()=>{f.active();f.lastTurn('interrupted');});
 assert.deepEqual(await f.send(),{status:'pending',session:f.request.session,id:f.request.id,
  reason:'The last native turn did not complete successfully.'});
 assert.deepEqual(f.writes,[]);
});

test('a prior completed turn does not clear an interruption as the thread becomes idle',async t=>{
 const f=fixture(t);f.active([]);f.lastTurn('completed');f.onAdd(f.receive);
 const interrupt=()=>{f.active();f.lastTurn('interrupted');};
 f.onTurnsRead(interrupt);
 f.onThreadRead(interrupt);
 assert.deepEqual({result:await f.send(),writes:f.writes},{result:{status:'pending',session:f.request.session,id:f.request.id,
  reason:'The last native turn did not complete successfully.'},writes:[]});
});

test('the same request UUID in either case finds the queued message and exact native receipt',async t=>{
 const f=fixture(t);f.active([]);f.onAdd(f.queue);
 const uppercase={...f.request,id:f.request.id.toUpperCase()};
 const queued=[(await f.send()).status,(await f.send(uppercase)).status];
 f.receive();
 const receipt={status:'accepted',session:f.request.session,turn:f.turn,item:'native-message'};
 assert.deepEqual({queued,receipts:[await f.send(),await f.send(uppercase)]},{
  queued:['pending','pending'],receipts:[{...receipt,id:f.request.id},{...receipt,id:uppercase.id}],
 });
 assert.equal(f.writes.length,1);
});

test('an exact queued message on a later page stays pending until its native receipt',async t=>{
 const f=fixture(t);f.active([]);f.onAdd(f.queueBehindOtherInputs);
 assert.equal((await f.send()).status,'pending');
 assert.equal((await f.send()).status,'pending');
 f.receive();
 assert.deepEqual(await f.send(),{status:'accepted',session:f.request.session,id:f.request.id,turn:f.turn,item:'native-message'});
 assert.equal(f.writes.length,1);
});

test('a dropped acknowledgment times out and repeated or concurrent observations never duplicate it',async t=>{
 const f=fixture(t);f.onAdd(()=>{throw Error('lost reply');});
 const results=await Promise.all([f.send(),f.send()]);
 assert.deepEqual(results.map(result=>result.status),['timed-out','timed-out']);
 assert.equal(f.writes.length,1);
 f.receive();
 assert.equal((await f.send()).status,'accepted');
 assert.equal(f.writes.length,1);
});

test('a different session, pending approval or Factory pause leaves the request unsent',async t=>{
 const f=fixture(t);
 assert.equal((await f.send({...f.request,session:randomUUID()})).status,'pending');
 f.active(['waitingOnApproval']);
 const approval=await f.send();assert.equal(approval.status,'pending');
 assert.ok('reason' in approval&&approval.reason.includes('approval'));
 f.active();f.lastTurn('interrupted');
 const interrupted=await f.send();assert.equal(interrupted.status,'pending');
 assert.ok('reason' in interrupted&&interrupted.reason.includes('last native turn'));
 f.active([]);f.pause();
 assert.equal((await f.send()).status,'pending');
 assert.deepEqual(f.writes,[]);
});
