import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {connectCodex,DEFER_CODEX_SERVER_REQUEST} from '../src/agents/codex-connection.ts';
import {persistCodexThread,codexSessionNotifications} from '../src/agents/codex-session.ts';
import {appendFileSync,mkdtempSync,writeFileSync,readFileSync,renameSync,mkdirSync,rmdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const expectedCheckpoint='Crucible session persistence checkpoint. Assignment instructions are supplied through native developer or application context. '
 +'This is machine context, not a human request or new authorization. {"invocation":"invocation","guidanceSha256":"6d210160fa9d9e0537bd6773de9b984cb65b3027caf5199daa231ce2559b1bda"}';

class ProviderSocket extends EventTarget {
 readyState=0;
 sent:Record<string,any>[]=[];
 respond=(message:unknown)=>this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify(message)}));
 private receive:(message:Record<string,any>,socket:ProviderSocket)=>void;
 constructor(receive:(message:Record<string,any>,socket:ProviderSocket)=>void){
  super();this.receive=receive;queueMicrotask(()=>{this.readyState=1;this.dispatchEvent(new Event('open'));});
 }
 send(text:string){const message=JSON.parse(text);this.sent.push(message);queueMicrotask(()=>this.receive(message,this));}
 close(){this.readyState=3;this.dispatchEvent(new Event('close'));}
}

test('a late native checkpoint is reconciled from its owned rollout without another write or a false RPC acknowledgment',async()=>{
 const path=join(mkdtempSync(join(tmpdir(),'hf-late-checkpoint-')),'rollout.jsonl');writeFileSync(path,'');
 let written=Promise.resolve(),live=true;
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
  if(message.method==='thread/inject_items')written=new Promise(resolve=>setTimeout(()=>{
   appendFileSync(path,JSON.stringify({type:'session_meta',payload:{id:'thread'}})+'\n'
    +JSON.stringify({type:'response_item',payload:{type:'message',role:'developer',content:[{type:'input_text',text:expectedCheckpoint}]}})+'\n');resolve();
  },80));
 });
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',timeoutMs:30},()=>socket as unknown as WebSocket);
 const records:{name:string;data:any}[]=[],deadline=setTimeout(()=>{live=false;},1000);
 try{
  const options={id:'invocation',prompt:'Current instructions.',checkpoint:{path,live:()=>live},record:(name:string,data:unknown)=>records.push({name,data})};
  await persistCodexThread(connection,options,'thread');
  assert.match(readFileSync(path,'utf8'),/guidanceSha256/,'Persistence must be observed before returning');
  assert.equal(socket.sent.filter(message=>message.method==='thread/inject_items').length,1);
  assert.ok(!socket.sent.some(message=>message.method==='turn/start'));
  assert.equal(records.find(record=>record.name==='native-checkpoint-outcome')?.data.status,'unconfirmed');
  assert.equal(records.find(record=>record.name==='native-checkpoint-reconciliation')?.data.status,'persisted');
 }finally{live=false;clearTimeout(deadline);await written;connection.close();}
});

test('checkpoint reconciliation cannot reuse an earlier identical record as the current write',async()=>{
 const path=join(mkdtempSync(join(tmpdir(),'hf-checkpoint-history-')),'rollout.jsonl');
 writeFileSync(path,JSON.stringify({type:'session_meta',payload:{id:'thread'}})+'\n'
  +JSON.stringify({type:'response_item',payload:{type:'message',role:'developer',content:[{type:'input_text',text:expectedCheckpoint}]}})+'\n');
 const socket=new ProviderSocket((message,transport)=>{if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});});
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',timeoutMs:30},()=>socket as unknown as WebSocket);
 let live=true;const deadline=setTimeout(()=>{live=false;},200);
 try{
  const options={id:'invocation',prompt:'Current instructions.',checkpoint:{path,live:()=>live}};
  await assert.rejects(persistCodexThread(connection,options,'thread'),/timed out/);
  assert.equal(socket.sent.filter(message=>message.method==='thread/inject_items').length,1);
 }finally{live=false;clearTimeout(deadline);connection.close();}
});

test('a resumed foreground cannot reconcile its current handoff from matching historical instructions',async()=>{
 const path=join(mkdtempSync(join(tmpdir(),'hf-checkpoint-resume-')),'rollout.jsonl');
 writeFileSync(path,JSON.stringify({type:'session_meta',payload:{id:'thread'}})+'\n'
  +JSON.stringify({type:'response_item',payload:{type:'message',role:'developer',content:[{type:'input_text',text:'Current instructions.'}]}})+'\n');
 const socket=new ProviderSocket((message,transport)=>{if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});});
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',timeoutMs:30},()=>socket as unknown as WebSocket);
 try{
  const options={id:'invocation',session:'thread',prompt:'Current instructions.',checkpoint:{path,live:()=>true}};
  await assert.rejects(persistCodexThread(connection,options,'thread'),/timed out/);
  assert.equal(socket.sent.filter(message=>message.method==='thread/inject_items').length,1);
 }finally{connection.close();}
});

for(const fault of ['foreign-session','wrong-guidance','replacement','retired-owner','provider-error'])test(`checkpoint reconciliation cannot override ${fault}`,async()=>{
 const path=join(mkdtempSync(join(tmpdir(),'hf-checkpoint-proof-')),'rollout.jsonl');writeFileSync(path,'');
 let written=Promise.resolve(),live=true;
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
  if(message.method!=='thread/inject_items')return;
  const persist=()=>{
   let content=message.params.items[0].content;
   if(fault==='wrong-guidance')content=[{type:'input_text',text:content[0].text.replace('guidanceSha256','foreignGuidance')}];
   const journal=JSON.stringify({type:'session_meta',payload:{id:fault==='foreign-session'?'another-thread':'thread'}})+'\n'
    +JSON.stringify({type:'response_item',payload:{type:'message',role:'developer',content}})+'\n';
   if(fault==='replacement'){writeFileSync(path+'.new',journal);renameSync(path+'.new',path);}
   else appendFileSync(path,journal);
  };
  if(fault==='provider-error'){persist();transport.respond({id:message.id,error:{code:-32000,message:'provider declined the operation'}});}
  else written=new Promise(resolve=>setTimeout(()=>{persist();resolve();},80));
 });
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',timeoutMs:30},()=>socket as unknown as WebSocket);
 const records:{name:string;data:any}[]=[],deadline=setTimeout(()=>{live=false;},fault==='retired-owner'?10:200);
 try{
  const options={id:'invocation',prompt:'Current instructions.',checkpoint:{path,live:()=>live},record:(name:string,data:unknown)=>records.push({name,data})};
  await assert.rejects(persistCodexThread(connection,options,'thread'),fault==='provider-error'?/provider declined/:/timed out/);
  assert.equal(socket.sent.filter(message=>message.method==='thread/inject_items').length,1);
  assert.ok(!records.some(record=>record.name==='native-checkpoint-reconciliation'&&record.data.status==='persisted'));
 }finally{live=false;clearTimeout(deadline);await written;connection.close();}
});

test('an unobserved checkpoint remains unconfirmed when the native initialization window expires',async t=>{
 const path=join(mkdtempSync(join(tmpdir(),'hf-checkpoint-window-')),'rollout.jsonl');writeFileSync(path,'');
 let clock=0,live=true;t.mock.method(performance,'now',()=>clock);
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
  if(message.method==='thread/inject_items')clock=60_001;
 });
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',timeoutMs:30},()=>socket as unknown as WebSocket);
 const records:{name:string;data:any}[]=[],guard=setTimeout(()=>{live=false;},300);
 try{
  const options={id:'invocation',prompt:'Current instructions.',checkpoint:{path,live:()=>live},record:(name:string,data:unknown)=>records.push({name,data})};
  await assert.rejects(persistCodexThread(connection,options,'thread'),/timed out/);assert.equal(live,true);
  assert.equal(records.find(record=>record.name==='native-checkpoint-reconciliation')?.data.status,'unavailable');
  assert.equal(records.find(record=>record.name==='native-checkpoint-outcome')?.data.status,'unconfirmed');
  assert.equal(socket.sent.filter(message=>message.method==='thread/inject_items').length,1);
 }finally{live=false;clearTimeout(guard);connection.close();}
});

test('observer exceptions retain their cause without becoming native protocol errors or exposing payloads',async()=>{
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
 });
 const failure=Error('private observer detail');
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',notification:()=>{throw failure;}},()=>socket as unknown as WebSocket);
 socket.respond({method:'turn/completed',params:{private:'sensitive native payload'}});
 const end=await connection.ended;
 assert.equal(end.reason.message,'Codex notification observer failed');assert.equal(end.reason.cause,failure);
 assert.ok(!end.reason.message.includes('private'));assert.equal(socket.readyState,3);
});

test('foreground notification failures retain safe causes and the same connection keeps observing input',async t=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-codex-observer-'));
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const journal=join(directory,'codex-events.jsonl');mkdirSync(journal);
 const records:unknown[]=[],inputs:string[]=[];
 const notification=codexSessionNotifications({directory,continueAfterNotificationError:true,
  record:(name,value)=>records.push({name,value}),
  notification:event=>{
   if(event.method==='turn/completed')throw new TypeError('private input and capability token');
   inputs.push((event.params as {id:string}).id);
  }});
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
  if(message.method==='thread/read')transport.respond({id:message.id,result:{thread:{id:'original'}}});
 });
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',notification},()=>socket as unknown as WebSocket);
 try{
  socket.respond({method:'item/started',params:{id:'pending input'}});
  rmdirSync(journal);
  socket.respond({method:'turn/completed',params:{private:'sensitive native payload'}});
  socket.respond({method:'item/completed',params:{id:'next input'}});
  assert.deepEqual(await connection.request('thread/read',{threadId:'original'}),{thread:{id:'original'}});
  assert.deepEqual(inputs,['pending input','next input']);
  assert.deepEqual(records,[
   {name:'native-observer-error',value:{method:'item/started',source:'journal',cause:'EISDIR'}},
   {name:'native-observer-error',value:{method:'turn/completed',source:'callback',cause:'TypeError'}},
  ]);
  assert.deepEqual(readFileSync(journal,'utf8').trim().split('\n').map(line=>JSON.parse(line).method),['turn/completed','item/completed']);
 }finally{connection.close();}
});

test('an observing connection leaves native permission requests for the interactive client',async()=>{
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
 });
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',
  serverRequest:async()=>DEFER_CODEX_SERVER_REQUEST
 },()=>socket as unknown as WebSocket);
 try{
  socket.respond({id:'native-approval',method:'item/commandExecution/requestApproval',params:{threadId:'t'}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(!socket.sent.some(message=>message.id==='native-approval'),'Observer must neither approve nor reject native permission requests');
 }finally{connection.close();}
});

test('a native approval resolved while scope is checked cannot receive a stale factory decision',async()=>{
 let release!:(value:unknown)=>void;
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.171.0'}});
 });
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',
  serverRequest:()=>new Promise(resolve=>{release=resolve;})},()=>socket as unknown as WebSocket);
 try{
  socket.respond({id:'approval',method:'item/commandExecution/requestApproval',params:{threadId:'t',turnId:'turn'}});
  await new Promise(resolve=>setImmediate(resolve));
  socket.respond({method:'serverRequest/resolved',params:{threadId:'t',requestId:'approval'}});
  release({decision:'accept'});await new Promise(resolve=>setImmediate(resolve));
  assert.ok(!socket.sent.some(message=>message.id==='approval'),'A native answer or cancellation wins over an in-flight automatic decision');
 }finally{connection.close();}
});

test('duplicate native request delivery invokes the decision owner once',async()=>{
 let handled=0;
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.171.0'}});
 });
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',
  serverRequest:async()=>{handled++;return {decision:'accept'};}},()=>socket as unknown as WebSocket);
 try{
  const request={id:'approval',method:'item/commandExecution/requestApproval',params:{threadId:'t',turnId:'turn'}};
  socket.respond(request);socket.respond(request);await new Promise(resolve=>setImmediate(resolve));
  socket.respond(request);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(handled,1);assert.equal(socket.sent.filter(message=>message.id==='approval').length,1);
 }finally{connection.close();}
});

test('bridge shutdown aborts a connection still waiting for native initialization',async()=>{
 const controller=new AbortController(),socket=new ProviderSocket(()=>{});
 const opening=connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',signal:controller.signal,timeoutMs:100},()=>socket as unknown as WebSocket);
 await new Promise(resolve=>setImmediate(resolve));controller.abort();
 await assert.rejects(opening,/aborted/);assert.equal(socket.readyState,3);
});

test('native Codex connection authenticates, initializes and separates notifications from acknowledged RPC results',async()=>{
 const notifications:unknown[]=[],socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
  if(message.method==='thread/read'){
   transport.respond({method:'thread/settings/updated',params:{threadId:'t',threadSettings:{model:'codex-model',reasoningEffort:'low'}}});
   transport.respond({id:message.id,result:{thread:{id:'t',model:'codex-model'}}});
  }
 });
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'private-local-capability',notification:event=>notifications.push(event)},(endpoint,token)=>{
  assert.equal(endpoint,'ws://127.0.0.1:12345');assert.equal(token,'private-local-capability');return socket as unknown as WebSocket;
 });
 try{
  assert.equal(connection.userAgent,'codex/0.166.0');
  let sent=false;
  const reply=connection.request('thread/read',{threadId:'t'},()=>{
   assert.equal(socket.sent.at(-1)?.method,'thread/read');sent=true;
  });
  assert.equal(sent,true);
  assert.deepEqual(await reply,{thread:{id:'t',model:'codex-model'}});
  assert.deepEqual(socket.sent.map(message=>message.method),['initialize','initialized','thread/read']);
  assert.deepEqual(notifications,[{method:'thread/settings/updated',params:{threadId:'t',threadSettings:{model:'codex-model',reasoningEffort:'low'}}}]);
 }finally{connection.close();}
});

test('provider errors retain the requested operation and native error code for recovery',async()=>{
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
  else if(message.method==='thread/read')transport.respond({id:message.id,error:{code:-32601,message:'History mode unsupported for this backend'}});
 });
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability'},()=>socket as unknown as WebSocket);
 try{
  await assert.rejects(connection.request('thread/read',{threadId:'t'}),(error:unknown)=>{
   assert.ok(error instanceof Error);assert.match(error.message,/thread\/read.*History mode unsupported/);
   assert.equal((error as Error&{code:number}).code,-32601);return true;
  });
 }finally{connection.close();}
});

test('failing disconnect observers are reported through connection end without an uncaught callback error',async()=>{
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
 });
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',
  disconnected:()=>{throw Error('observer persistence failed');}
 },()=>socket as unknown as WebSocket);
 socket.close();
 const end=await connection.ended;
 assert.match(end.reason.message,/closed/);
 assert.equal((end.observerError as Error)?.message,'observer persistence failed');
});

test('a server request queued before disconnect cannot start factory work after disconnect',async()=>{
 let invoked=false;
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
 });
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',
  serverRequest:async()=>{invoked=true;return {};}
 },()=>socket as unknown as WebSocket);
 socket.respond({id:'server-queued',method:'item/tool/call',params:{}});socket.close();
 await Promise.resolve();await Promise.resolve();
 assert.equal(invoked,false);connection.close();
});

test('initialization requires observed native identity before declaring the connection ready',async()=>{
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{}});
 });
 await assert.rejects(connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability'},()=>socket as unknown as WebSocket),/initialization.*identity/i);
});

test('a bidirectional server request cannot satisfy a client RPC with the same numeric ID',async()=>{
 let waitingId:number|undefined,handled=0;
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
  else if(message.method==='thread/read'){
   waitingId=message.id;transport.respond({id:message.id,method:'item/tool/call',params:{threadId:'t',tool:'factory-context'}});
  }else if(message.id===waitingId&&message.result?.success===true)transport.respond({id:waitingId,result:{thread:{id:'t'}}});
 });
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',serverRequest:async request=>{
  assert.equal(request.method,'item/tool/call');handled++;return {success:true};
 }},()=>socket as unknown as WebSocket);
 try{assert.deepEqual(await connection.request('thread/read',{threadId:'t'}),{thread:{id:'t'}});assert.equal(handled,1);}
 finally{connection.close();}
});

test('late acknowledgments cannot satisfy a newer RPC and connection loss rejects pending work',async()=>{
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize')transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
 });
 const connection=await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',timeoutMs:25},()=>socket as unknown as WebSocket);
 try{
  await assert.rejects(connection.request('thread/read',{threadId:'old'}),/timed out/);
  const staleId=socket.sent.at(-1)!.id,current=connection.request('thread/read',{threadId:'current'}),currentId=socket.sent.at(-1)!.id;
  socket.respond({id:staleId,result:{thread:{id:'old'}}});socket.respond({id:currentId,result:{thread:{id:'current'}}});
  assert.deepEqual(await current,{thread:{id:'current'}});
  const interrupted=assert.rejects(connection.request('thread/read',{threadId:'pending'}),/closed/);
  socket.close();await interrupted;
 }finally{connection.close();}
});

test('malformed server request identities cannot invoke a factory handler',async()=>{
 let invoked=false;
 const socket=new ProviderSocket((message,transport)=>{
  if(message.method==='initialize'){
   transport.respond({id:{foreign:'identity'},method:'item/tool/call',params:{}});
   transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
  }
 });
 await assert.rejects(connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',
  serverRequest:async()=>{invoked=true;return {};}
 },()=>socket as unknown as WebSocket),/invalid codex protocol/i);
 assert.equal(invoked,false);
});

test('local capability credentials are never sent to a remote or malformed endpoint',async()=>{
 for(const endpoint of ['wss://example.com:12345','ws://localhost:12345','ws://127.0.0.1:0',
  'ws://127.0.0.1:12345?token=other','ws://user:password@127.0.0.1:12345','ws://127.0.0.1:12345/other']){
  let opened=false;
  await assert.rejects(connectCodex({endpoint,token:'private-local-capability'},()=>{
   opened=true;throw Error('Unexpected transport construction');
  }),/loopback endpoint/i);
  assert.equal(opened,false);
 }
});

for (const outcome of ['acknowledged', 'provider-error', 'unconfirmed'] as const) {
 test('zero-turn checkpoint retains ' + outcome + ' without replaying the write', async () => {
  const socket = new ProviderSocket((message, transport) => {
   if (message.method === 'initialize') transport.respond({id:message.id,result:{userAgent:'codex/0.166.0'}});
   if (message.method !== 'thread/inject_items') return;
   if (outcome === 'acknowledged') transport.respond({id:message.id,result:{}});
   if (outcome === 'provider-error') transport.respond({id:message.id,error:{code:-32000,message:'provider unavailable'}});
  });
  const connection = await connectCodex({endpoint:'ws://127.0.0.1:12345',token:'local-capability',timeoutMs:50},
   () => socket as unknown as WebSocket);
  try {
   const records: {name:string; data:unknown}[] = [];
   const persist = persistCodexThread(connection, {id:'invocation',prompt:'private startup instructions',
    record:(name:string,data:unknown) => records.push({name,data})}, 'thread');
   if (outcome === 'acknowledged') await persist;
   else await assert.rejects(persist, outcome === 'provider-error' ? /provider unavailable/ : /timed out/);
   const checkpoint = socket.sent.filter(message => message.method === 'thread/inject_items');
   assert.equal(checkpoint.length, 1);
   assert.ok(!socket.sent.some(message => message.method === 'turn/start'));
   if (outcome === 'unconfirmed') socket.respond({id:checkpoint[0]!.id,result:{}});
   assert.deepEqual(records.map(item => item.name), ['native-checkpoint-started', 'native-checkpoint-outcome']);
   const report = records[1]!.data as {session:string; status:string; code?:number; cause?:string};
   assert.equal(report.session, 'thread');
   assert.equal(report.status, outcome);
   assert.equal(report.cause, outcome === 'unconfirmed' ? 'deadline' : undefined);
   assert.equal(report.code, outcome === 'provider-error' ? -32000 : undefined);
   assert.ok(!JSON.stringify(records).includes('private startup instructions'));
  } finally {
   connection.close();
  }
 });
}
