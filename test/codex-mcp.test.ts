import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer,type Socket} from 'node:net';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import {callCodexFactoryTool} from '../src/frontend/codex-tool-call.ts';
import {client} from './mcp-client.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {codexInputObserver} from '../src/frontend/codex-input.ts';
import {fromJsonSchema} from '@modelcontextprotocol/server';

function fixture(options:{parent?:{pid:number;identity:string;endpoint?:string;token?:string};legacyJournal?:boolean;initializing?:boolean}={}){
 const root=mkdtempSync(join(tmpdir(),'hf-codex-mcp-')),repo=join(root,'repo');mkdirSync(repo);
 execFileSync('git',['init','-b','main'],{cwd:repo,windowsHide:true,stdio:'ignore'});
 const store=new FactoryStore(join(root,'factory.sqlite'));store.registerProject({id:'p',repo,target:'main',checks:[]});
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
 const backend={cli:options.legacyJournal?'copilot':'codex',model:testModel.modelId,reasoning:'low'} as const;
 const intake=store.createNativeIntake('p',{owner,session,backend}),binding=join(root,'binding.json');
 writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,backend,
  codexServer:options.parent??{pid:process.pid,identity:owner.identity},initializing:options.initializing,bootstrap:'Load context.'}));
 const copilotHome=join(root,'copilot');
 if(options.legacyJournal){
  const journal=join(copilotHome,'session-state',session);mkdirSync(journal,{recursive:true});
  writeFileSync(join(journal,'events.jsonl'),JSON.stringify({id:randomUUID(),type:'user.message',data:{source:'user',content:'Discuss invoice export.'}})+'\n');
 }
 const child=spawn(process.execPath,[resolve('src/codex-mcp.ts'),binding],{cwd:repo,windowsHide:true,stdio:'pipe',env:{...process.env,COPILOT_HOME:copilotHome}});
 return {store,intake,session,binding,repo,child,protocol:client(child),close:async()=>{
  try{if(child.exitCode===null){const ended=once(child,'exit');let forced=false;
   const timer=setTimeout(()=>{forced=true;child.kill();},2000);child.stdin.end();
   try{await ended;assert.ok(!forced,'Bridge must shut down on stdio EOF');}finally{clearTimeout(timer);}
  }}finally{store.close();}
 }};
}

test('native startup can negotiate MCP while conversation publication is pending, but no tool can use the placeholder',async()=>{
 const f=fixture({initializing:true});try{
  await initialize(f);
  const result=await f.protocol.request('tools/call',{name:'factory-context',arguments:{},_meta:{threadId:f.session,sessionId:randomUUID()}});
  assert.equal(result.isError,true);assert.match(result.content[0].text,/initializing/);
  const binding=JSON.parse(readFileSync(f.binding,'utf8')),current=f.store.intake(f.intake.id),session=randomUUID();
  f.store.updateIntake(current.id,current.revision,{native:{...current.native!,session}});
  writeFileSync(f.binding,JSON.stringify({...binding,session,initializing:false}));
  const ready=await f.protocol.request('tools/call',{name:'factory-context',arguments:{},_meta:{threadId:session,sessionId:randomUUID()}});
  assert.ok(!ready.isError,JSON.stringify(ready));assert.equal(JSON.parse(ready.content[0].text).intake.native.session,session);
 }finally{await f.close();}
});

test('Codex model controls lazily use the bound local server instead of an unavailable model facade',async()=>{
 const f=fixture({parent:{pid:process.pid,identity:processIdentity(process.pid)!,endpoint:'ws://example.invalid:12345',token:'local-capability'}});
 try{
  await initialize(f);
  const response=await f.protocol.request('tools/call',{name:'factory-model',arguments:{},_meta:{threadId:f.session,sessionId:randomUUID()}});
  assert.equal(response.isError,true);assert.match(response.content[0].text,/explicit local loopback endpoint/);
 }finally{await f.close();}
});

test('an endpoint replacement cannot redirect an existing factory bridge',async()=>{
 const f=fixture();try{
  await initialize(f);const binding=JSON.parse(readFileSync(f.binding,'utf8'));
  writeFileSync(f.binding,JSON.stringify({...binding,codexServer:{...binding.codexServer,endpoint:'ws://127.0.0.1:12345',token:'replacement'}}));
  const response=await f.protocol.request('tools/call',{name:'factory-context',arguments:{},_meta:{threadId:f.session,sessionId:randomUUID()}});
  assert.equal(response.isError,true);assert.match(response.content[0].text,/server binding has changed/);
 }finally{await f.close();}
});

test('stdio EOF stops a bridge with an observer connection still awaiting the native handshake',async()=>{
 const sockets=new Set<Socket>(),server=createServer(socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();assert.ok(address&&typeof address!=='string');
 const f=fixture({parent:{pid:process.pid,identity:processIdentity(process.pid)!,endpoint:`ws://127.0.0.1:${address.port}`,token:'local-capability'}});
 try{
  await initialize(f);
  const accepted=once(server,'connection',{signal:AbortSignal.timeout(5000)});
  const request=f.protocol.request('tools/call',{name:'factory-model',arguments:{},_meta:{threadId:f.session,sessionId:randomUUID()}}).catch(error=>error);
  await accepted;await f.close();await request;
 }finally{
  if(f.child.exitCode===null)await f.close();
  for(const socket of sockets)socket.destroy();await new Promise<void>(resolve=>server.close(()=>resolve()));
 }
});

async function initialize(f:ReturnType<typeof fixture>){
 const result=await f.protocol.request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'factory-protocol-test',version:'1'}});
 assert.equal(result.protocolVersion,'2025-11-25');f.protocol.notify('notifications/initialized');
}

test('a retained Temporal follow-on request reaches new-goal authority unchanged through Codex MCP',async()=>{
 const f=fixture(),factory=openNativeFactory(f.binding);
 try{
  assert.deepEqual(f.store.fenceDrainedRepository(f.repo,'p'),[]);
  assert.deepEqual(f.store.selectTemporalRoute(f.repo,'p'),[]);
  const ready=f.store.updateIntake(f.intake.id,f.intake.revision,{ready:true,pending:false,
   brief:{outcome:'Existing assignment',acceptance:['Retain its outcome'],dependencies:[]}});
  const admission=f.store.recordTemporalAdmission(f.intake.id,{revision:ready.revision,namespace:'default',
   taskQueue:'fixture',fingerprint:'fixture',workflowType:'goalWorkflow'});
  const observer=codexInputObserver(factory,f.session,new Set(['machine-input']));
  observer.accept({method:'item/started',params:{threadId:f.session,turnId:'next-turn',
   item:{id:'next-request',clientId:'native-human',type:'userMessage',content:[{type:'text',text:'Continue the settled bug list in parallel.'}]}}});
  const current=f.store.intake(f.intake.id),input=current.native!.input!;
  assert.equal(input.kind,'message');assert.equal(input.human,true);assert.equal(input.completed,false);
  await initialize(f);
  const args={intake:current.id,turn:input.id,revision:current.revision};
  const result=await f.protocol.request('tools/call',{name:'factory-new_goal',arguments:args,
   _meta:{threadId:f.session,sessionId:randomUUID()}});
  assert.ok(!result.isError,JSON.stringify(result));
  const next=f.store.intake(JSON.parse(result.content[0].text).intake);
  assert.notEqual(next.id,current.id);assert.equal(next.messages[0]!.content,input.prompt);
  assert.equal(f.store.intake(current.id).native!.input!.completed,true);
  assert.deepEqual(f.store.intake(current.id).temporalAdmission,admission);
  assert.equal(next.temporalAdmission,undefined);
  assert.equal(next.native!.input!.newGoalConsumed,true);assert.equal(f.store.list().length,0);
  const repeated=await f.protocol.request('tools/call',{name:'factory-new_goal',arguments:args,
   _meta:{threadId:f.session,sessionId:randomUUID()}});
  assert.equal(repeated.isError,true);assert.equal(f.store.intakes().length,2);
 }finally{factory.close();await f.close();}
});

test('Codex new-goal refusals identify stale, completed, consumed and control inputs without changing authority',async()=>{
 const f=fixture(),factory=openNativeFactory(f.binding);
 try{
  await initialize(f);
  const observer=codexInputObserver(factory,f.session,new Set(['machine-input']));
  const capture=(text:string,id:string,clientId='native-human')=>observer.accept({method:'item/started',
   params:{threadId:f.session,turnId:'turn',item:{id,clientId,type:'userMessage',content:[{type:'text',text}]}}});
  const call=(args:Record<string,unknown>)=>f.protocol.request('tools/call',{name:'factory-new_goal',arguments:args,
   _meta:{threadId:f.session,sessionId:randomUUID()}});
  capture('Start separate work.','machine','machine-input');
  const absent=f.store.intake(f.intake.id);
  const missing=await call({});assert.equal(missing.isError,true);assert.match(missing.content[0].text,/no captured human request/i);
  assert.deepEqual(f.store.intake(f.intake.id),absent);
  for(const [kind,prompt,diagnosis] of [['message','Continue the settled bug list.','completed'],
   ['message','Take another item.','already started a separate intake'],['control','pause','execution control'],
   ['delegate','implement','factory-delegate']] as const){
   capture(prompt,diagnosis);
   let current=f.store.intake(f.intake.id);
   assert.equal(current.native!.input!.kind,kind);
   if(diagnosis==='completed'||diagnosis==='already started a separate intake')current=f.store.updateIntake(current.id,current.revision,
    {native:{...current.native!,input:{...current.native!.input!,...(diagnosis==='completed'?{completed:true}:{newGoalConsumed:true})}}});
   const result=await call({intake:current.id,turn:current.native!.input!.id,revision:current.revision});
   assert.equal(result.isError,true);assert.match(result.content[0].text,new RegExp(diagnosis,'i'));
   assert.deepEqual(f.store.intake(f.intake.id),current);assert.equal(f.store.intakes().length,1);
  }
  capture('Continue with the remaining backlog.','current');
  const current=f.store.intake(f.intake.id),args={intake:current.id,turn:current.native!.input!.id,revision:current.revision};
  const stale=await call({...args,revision:args.revision-1});
  assert.equal(stale.isError,true);assert.match(stale.content[0].text,/stale.*revision.*factory-context/i);
  assert.deepEqual(f.store.intake(f.intake.id),current);
  const accepted=await call(args);assert.ok(!accepted.isError,JSON.stringify(accepted));
 }finally{factory.close();await f.close();}
});

test('a native nested child can use inherited factory context through verified server ancestry',async()=>{
 const f=fixture(),factory=openNativeFactory(f.binding);try{
  const tool=factory.tools.find(tool=>tool.name==='factory-context')!,before=f.store.intake(f.intake.id);
  const reads:string[]=[],connection={async request<T>(method:string,params:Record<string,unknown>):Promise<T>{
   assert.equal(method,'thread/read');assert.equal(params.includeTurns,false);
   const id=params.threadId as string;reads.push(id);
   return {thread:{id,parentThreadId:id==='child'?'lead':id==='lead'?f.session:null,status:{type:'active'}}} as T;
  }};
  const result=await callCodexFactoryTool(tool,{}, {threadId:'child',sessionId:'native-session'},()=>factory.context().binding,()=>connection);
  assert.equal(result.resultType,'success');assert.equal(JSON.parse(result.textResultForLlm).intake.id,f.intake.id);
  assert.deepEqual(reads,['child','lead',f.session]);assert.deepEqual(f.store.intake(f.intake.id),before,'An inherited context read cannot create captured human authority');
 }finally{factory.close();await f.close();}
});

test('native descendant validation rejects foreign, inconsistent and uncertain ancestry before shared factory effects',async()=>{
 const f=fixture(),factory=openNativeFactory(f.binding);try{
  const tool=factory.tools.find(tool=>tool.name==='factory-delegate')!,before=f.store.intake(f.intake.id);
  for(const problem of ['foreign','cycle','source-conflict','wrong-thread','invalid-status','read-failed','argument-forged']){
   const connection={async request<T>(_method:string,params:Record<string,unknown>):Promise<T>{
    if(problem==='read-failed')throw Error('Native read unavailable');
    const id=params.threadId as string;
    return {thread:{id:problem==='wrong-thread'?'different':id,parentThreadId:problem==='foreign'?null:problem==='cycle'?'child':f.session,
     status:{type:problem==='invalid-status'?'unknown':'active'},...(problem==='source-conflict'?{source:{subAgent:{thread_spawn:{parent_thread_id:'foreign'}}}}:{})}} as T;
   }};
   await assert.rejects(callCodexFactoryTool(tool,problem==='argument-forged'?{actor:f.session}:{},
    {threadId:'child',sessionId:'native-session'},()=>factory.context().binding,()=>connection));
   assert.deepEqual(f.store.intake(f.intake.id),before,problem+' must not create or consume authority');
  }
  // Inherited tools retain the same captured-human requirement as their parent.
  const result=await callCodexFactoryTool(tool,{}, {threadId:'child',sessionId:'native-session'},()=>factory.context().binding,
   ()=>({async request<T>(_method:string,params:Record<string,unknown>):Promise<T>{return {thread:{id:params.threadId,parentThreadId:f.session,status:{type:'active'}}} as T;}}));
  assert.equal(result.resultType,'failure');assert.match(result.textResultForLlm,/captured human goal/);assert.deepEqual(f.store.intake(f.intake.id),before);
 }finally{factory.close();await f.close();}
});

test('replacement of the bound conversation during native child validation fences its factory call',async()=>{
 const f=fixture(),factory=openNativeFactory(f.binding);try{
  const tool=factory.tools.find(tool=>tool.name==='factory-context')!;
  const connection={async request<T>():Promise<T>{
   const binding=JSON.parse(readFileSync(f.binding,'utf8')),current=f.store.intake(f.intake.id),session=randomUUID();
   f.store.updateIntake(current.id,current.revision,{native:{...current.native!,session}});writeFileSync(f.binding,JSON.stringify({...binding,session}));
   return {thread:{id:'child',parentThreadId:f.session,status:{type:'active'}}} as T;
  }};
  await assert.rejects(callCodexFactoryTool(tool,{}, {threadId:'child',sessionId:'native-session'},()=>factory.context().binding,()=>connection),/conversation has changed/);
 }finally{factory.close();await f.close();}
});

test('cancellation during a native ancestry read cannot dispatch the factory handler',async()=>{
 const f=fixture(),factory=openNativeFactory(f.binding),controller=new AbortController();try{
  let dispatched=false;
  const tool={...factory.tools.find(tool=>tool.name==='factory-context')!,handler:async()=>{dispatched=true;return {resultType:'success' as const,textResultForLlm:'unexpected'};}};
  const connection={async request<T>(_method:string,params:Record<string,unknown>):Promise<T>{
   await new Promise(resolve=>setImmediate(resolve));controller.abort(Error('Native request cancelled'));
   return {thread:{id:params.threadId,parentThreadId:f.session,status:{type:'active'}}} as T;
  }};
  await assert.rejects(callCodexFactoryTool(tool,{}, {threadId:'child',sessionId:'native-session'},()=>factory.context().binding,()=>connection,controller.signal),/cancelled/);
  assert.equal(dispatched,false,'Cancelled native requests must never enqueue shared factory effects');
 }finally{factory.close();await f.close();}
});

test('the owned Codex stdio bridge negotiates MCP and exposes the actual bound factory context',async()=>{
 const f=fixture();try{
  const snapshot=captureInstructions(f.repo),before=f.store.intake(f.intake.id);
  f.store.updateIntake(before.id,before.revision,{native:{...before.native!,suppliedInstructions:snapshot}});
  await initialize(f);
  const inventory=await f.protocol.request('tools/list',{});
  assert.deepEqual(inventory.tools.map((t:any)=>t.name).sort(),['factory-answer','factory-clear_goal','factory-context','factory-delegate','factory-model','factory-new_goal','factory-open_workers','factory-read_instructions','factory-read_sources','factory-review','factory-review_feedback']);
  assert.equal(inventory.tools.find((tool:any)=>tool.name==='factory-read_instructions').annotations.readOnlyHint,true);
  assert.ok(!inventory.tools.some((t:any)=>/capture/i.test(t.name)),'A model tool must never forge captured human input');
  const result=await f.protocol.request('tools/call',{name:'factory-context',arguments:{},_meta:{threadId:f.session,sessionId:randomUUID()}});
  assert.ok(!result.isError,JSON.stringify(result));
  const context=JSON.parse(result.content[0].text);assert.equal(context.intake.id,f.intake.id);assert.equal(context.intake.native.backend.cli,'codex');
  assert.equal(context.status.phase,'Intake');assert.equal(f.store.list().length,0);
  const resource=await f.protocol.request('tools/call',{name:'factory-read_instructions',arguments:{path:'roles/verifier.md'},_meta:{threadId:f.session,sessionId:randomUUID()}});
  assert.ok(!resource.isError,JSON.stringify(resource));const supplied=JSON.parse(resource.content[0].text);
  assert.equal(supplied.revision,snapshot.revision);assert.match(supplied.content,/# Independent verifier/);
  assert.deepEqual(f.store.intake(f.intake.id).native?.skills??[] ,[],'A handler response is supplied data, not proof of native loading');
 }finally{await f.close();}
});

test('missing, foreign or argument-forged actor identity cannot save a human reply through the bridge',async()=>{
 const f=fixture();try{
  const capture=openNativeFactory(f.binding);try{capture.capture({sessionId:f.session,cwd:f.repo,prompt:'Discuss invoice export.'});}finally{capture.close();}
  await initialize(f);const before=f.store.intake(f.intake.id);
  const args={turn:before.native!.input!.id,revision:before.revision,result:{message:'Retain discussion',notes:'Scoped notes',ready:false}};
  for(const request of [
   {arguments:args},
   {arguments:args,_meta:{threadId:randomUUID(),sessionId:randomUUID()}},
   {arguments:args,_meta:{threadId:f.session}},
   {arguments:{...args,threadId:f.session},_meta:{threadId:f.session,sessionId:randomUUID()}},
   {arguments:{...args,_meta:{threadId:f.session,sessionId:randomUUID()}},_meta:{threadId:f.session,sessionId:randomUUID()}},
  ]){
   const result=await f.protocol.request('tools/call',{name:'factory-answer',...request});
   assert.equal(result.isError,true,JSON.stringify(result));assert.match(result.content[0].text,/identity/i);
   assert.deepEqual(f.store.intake(f.intake.id),before,'Rejected native actor must not consume or save the human turn');
  }
  const draft={...args,result:{...args.result,brief:{outcome:'',acceptance:[],dependencies:[]}}};
  const accepted=await f.protocol.request('tools/call',{name:'factory-answer',arguments:draft,_meta:{threadId:f.session,sessionId:randomUUID()}});
  assert.equal(accepted.isError,false,JSON.stringify(accepted));
  assert.equal(f.store.intake(f.intake.id).native?.response?.input,before.native!.input!.id);
  assert.equal(f.store.list().length,0,'A saved discussion is not an implementation assignment');
  assert.equal(execFileSync('git',['status','--porcelain'],{cwd:f.repo,windowsHide:true,encoding:'utf8'}),'');
 }finally{await f.close();}
});

test('Codex discovers the brief and both plan locations while Factory validates the captured reply',async()=>{
 const f=fixture();try{
  const capture=openNativeFactory(f.binding);
  try{capture.capture({sessionId:f.session,cwd:f.repo,prompt:'Add a CSV invoice export.'});}finally{capture.close();}
  await initialize(f);
  const before=f.store.intake(f.intake.id);
  const inventory=await f.protocol.request('tools/list',{});
  const schema=inventory.tools.find((tool:any)=>tool.name==='factory-answer').inputSchema;
  const replySchema=schema.properties.result;
  const {brief:briefSchema,plan:planSchema}=replySchema.properties;
  assert.deepEqual(briefSchema.properties.plan,planSchema);
  assert.deepEqual(new Set(planSchema.items.required),new Set(['key','outcome','acceptance','dependencies','covers']));

  const brief={outcome:'Export invoices as CSV',acceptance:['Downloaded CSV contains invoice dates and totals'],dependencies:[]};
  const item={key:'export',outcome:caseOutcome(brief.outcome,brief.acceptance[0]!),acceptance:brief.acceptance,dependencies:[],covers:[0]};
  const args={turn:before.native!.input!.id,revision:before.revision,
   result:{ready:true,message:'The export requirements are settled.',notes:'Export invoice dates and totals.',discussionOnly:true,brief,plan:[item]}};
  const validate=fromJsonSchema(schema)['~standard'].validate;
  assert.equal((await validate(args)).issues,undefined);
  for(const example of [
   {...args.result,brief:briefSchema.examples[0],plan:undefined},
   {...args.result,plan:planSchema.examples[0]},
  ])assert.equal((await validate({...args,result:example})).issues,undefined);
  const call=(result:Record<string,unknown>)=>f.protocol.request('tools/call',{
   name:'factory-answer',arguments:{...args,result,revision:f.store.intake(f.intake.id).revision},_meta:{threadId:f.session,sessionId:randomUUID()},
  });
  for(const [index,{result,error,shapeInvalid}] of [
   {result:{...args.result,brief:undefined},error:/Settled intake needs/,shapeInvalid:true},
   {result:{...args.result,brief:{...brief,acceptance:['  ']}},error:/Settled intake needs/,shapeInvalid:true},
   {result:{...args.result,plan:[{...item,covers:[]}]},error:/valid goal criterion indices/,shapeInvalid:true},
   {result:{...args.result,plan:[{...item,covers:[1]}]},error:/valid goal criterion indices/,shapeInvalid:false},
   {result:{...args.result,plan:[{...item,dependencies:[{on:'missing',reason:'Imports the invoice module'}]}]},error:/Ticket "[^"]+" depends on "missing", which is no ticket of this plan/,shapeInvalid:false},
   {result:{...args.result,plan:{item}},error:/independently verifiable outcomes/,shapeInvalid:true},
   {result:{...args.result,brief:{...brief,plan:[{...item,key:'other'}]}},error:/conflicting plans/,shapeInvalid:false},
  ].entries()){
   if(index%2===0){
    const factory=openNativeFactory(f.binding);
    try{factory.capture({sessionId:f.session,cwd:f.repo,prompt:'Discuss export shape '+index+'.'});}finally{factory.close();}
    args.turn=f.store.intake(f.intake.id).native!.input!.id;
   }
   assert.equal(!!(await validate({...args,result})).issues,shapeInvalid);
   const rejected=await call(result);
   assert.equal(rejected.isError,true);assert.match(rejected.content[0].text,error);
   assert.match(rejected.content[0].text,/Correct the same planning turn/);
   const retained=f.store.intake(f.intake.id);
   assert.equal(retained.native!.input!.id,args.turn);
   assert.equal(retained.native!.input!.completed,false);
   assert.equal(retained.native!.response,undefined);
  }
  const accepted=await call({...args.result,brief:{...brief,plan:[item],legacyMetadata:'retained caller'},plan:undefined});
  assert.equal(accepted.isError,false,JSON.stringify(accepted));
  assert.equal(f.store.intake(f.intake.id).native?.response?.input,args.turn);
  assert.equal(f.store.list().length,0);
 }finally{await f.close();}
});

test('an unrelated or reused parent identity cannot initialize a factory MCP bridge',async()=>{
 for(const parent of [
  {pid:process.ppid,identity:processIdentity(process.ppid)!},
  {pid:process.pid,identity:'stale-creation-identity'},
 ]){
  const f=fixture({parent});try{
   await assert.rejects(initialize(f),/bound native parent process/);
   assert.equal(f.store.list().length,0);assert.equal(f.store.intake(f.intake.id).native?.input,undefined);
  }finally{await f.close();}
 }
});

test('a rejected bridge startup cannot consume a Copilot conversation journal',async()=>{
 const f=fixture({legacyJournal:true});try{
  await assert.rejects(initialize(f),/Codex factory bridge/);
  assert.deepEqual(f.store.intake(f.intake.id),f.intake,'Backend rejection must happen before journal synchronization');
 }finally{await f.close();}
});

test('a replaced factory owner fences an already connected MCP process',async()=>{
 const f=fixture();try{
  await initialize(f);const current=f.store.intake(f.intake.id);
  f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,token:randomUUID()}}});
  const before=f.store.intake(f.intake.id);
  const result=await f.protocol.request('tools/call',{name:'factory-context',arguments:{},_meta:{threadId:f.session,sessionId:randomUUID()}});
  assert.equal(result.isError,true);assert.match(result.content[0].text,/ownership/i);assert.deepEqual(f.store.intake(f.intake.id),before);
 }finally{await f.close();}
});

test('a store-only native session replacement fences the old MCP caller even while its parent and owner remain live',async()=>{
 const f=fixture();try{
  await initialize(f);const current=f.store.intake(f.intake.id);
  f.store.updateIntake(current.id,current.revision,{native:{...current.native!,session:randomUUID()}});
  const before=f.store.intake(f.intake.id);
  const result=await f.protocol.request('tools/call',{name:'factory-context',arguments:{},_meta:{threadId:f.session,sessionId:randomUUID()}});
  assert.equal(result.isError,true,'The binding file is not authoritative over a replaced native session');
  assert.match(result.content[0].text,/session.*changed/i);assert.deepEqual(f.store.intake(f.intake.id),before);
 }finally{await f.close();}
});
