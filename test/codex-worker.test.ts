import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync,appendFileSync,renameSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {codexRoleEnd,collectCodexRole,runCodexWorker} from '../src/agents/codex-worker.ts';
import {ProviderWaits} from '../src/agents/claude-worker.ts';
import {CodexRoleEvents} from '../src/agents/codex-role-events.ts';
import {readCodexFamily} from '../src/agents/codex-family.ts';
import {receiptFixture} from './codex-receipt-fixture.ts';
import {codexInstructionBoundary,readCodexResumeRollout} from '../src/agents/codex-instructions.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {TicketCheckTokenBudget} from '../src/contracts/ticket-need-budget.ts';

test('a Codex probe aborts on the active thread’s token update before its answer',()=>{
 const events=new CodexRoleEvents('probe',()=>assert.fail('The probe exceeded its budget'),false,new TicketCheckTokenBudget(32));
 events.bindTurn('turn');
 const usage=(threadId:string,totalTokens:number)=>events.accept({method:'thread/tokenUsage/updated',params:{threadId,tokenUsage:{total:{totalTokens}}}});
 usage('other',50);usage('probe',16);usage('probe',20);
 assert.throws(()=>usage('probe',33),/token budget/);
 assert.equal(events.complete,false);
});

test('required Codex resume refuses a missing or changed rollout before starting the provider',async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'hf-required-codex-resume-')),id=randomUUID();
 const invocation={id,cwd,directory:cwd,executable:join(cwd,'must-not-launch'),args:[],stdin:'Continue the accepted assignment.',
  backend:{cli:'codex',model:testModel.modelId,reasoning:'low'} as const,
  nativeResume:{provider:'codex',session:randomUUID(),path:join(cwd,'missing.jsonl'),invocation:randomUUID(),directory:cwd,required:true} as const};
 await assert.rejects(runCodexWorker(invocation,1,2,()=>{}),/Required native Codex resume rollout is unavailable/);
 const {path,session}=invocation.nativeResume;
 writeFileSync(path,JSON.stringify({type:'session_meta',payload:{id:session,cli_version:'0.166.0',cwd}})+'\n');
 const codexRollout=readCodexResumeRollout(path,session,cwd);
 appendFileSync(path,JSON.stringify({type:'response_item',payload:{role:'assistant'}})+'\n');
 await assert.rejects(runCodexWorker({...invocation,nativeResume:{...invocation.nativeResume,codexRollout}},1,2,()=>{}),
  /Required native Codex resume rollout changed after the predecessor stopped/);
});

test('active owner progress records flushed instruction proof before the role finishes',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-active-guidance-')),file=join(root,'rollout.jsonl'),records=new Map<string,any>();
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id:'root',cli_version:'0.166.0'}})+'\n');
 const prompt='Active assignment. Private fixture marker.',events=new CodexRoleEvents('root',()=>{});
 const connection={async request<T>(method:string):Promise<T>{return (method==='thread/list'?{data:[],nextCursor:null}:{turn:{id:'active'}}) as T;}};
 const running=collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,(name,value)=>records.set(name,value),
  {id:'invocation',prompt,source:{session:'root',path:file,start:0,identity:codexInstructionBoundary(file).identity}});
 await new Promise(resolve=>setImmediate(resolve));
 try{
  assert.equal(records.get('native-instruction-evidence').status,'unavailable');
  appendFileSync(file,[
   {type:'response_item',payload:{type:'message',role:'developer',content:[{type:'input_text',text:prompt}],internal_chat_message_metadata_passthrough:{
    turn_id:'auto-compact-0',create_time:1793999456,content_item_kinds:['generic.developer_instructions'],content_item_metadata:[{provenance:{type:'developer_instructions',from_additional_requirements:false}}]}}},
   {type:'turn_context',payload:{turn_id:'active'}},
   {type:'response_item',payload:{type:'message',role:'assistant'},metadata:{client_authored:false,retained_source:{complete:true,id:{turn_id:'active',message_id:'response',role:'assistant'}}}},
  ].map(row=>JSON.stringify(row)).join('\n')+'\n');
  const progress=(threadId:string,turnId:string)=>({method:'item/completed',params:{threadId,turnId,item:{id:'command',type:'commandExecution'}}});
  events.accept(progress('child','active'));events.accept(progress('root','older'));
  assert.equal(records.get('native-instruction-evidence').status,'unavailable','Foreign or stale progress cannot refresh this owner');
  events.accept(progress('root','active'));
  assert.equal(events.complete,false);assert.equal(records.get('native-instruction-evidence').status,'observed');
  assert.equal(records.get('native-instruction-evidence').turn,'active');
  assert.doesNotMatch(JSON.stringify(records.get('native-instruction-evidence')),/Private fixture marker/);
  renameSync(file,file+'.held');
  try{
   events.accept(progress('root','active'));
   assert.equal(records.get('native-instruction-evidence').status,'unavailable');
   assert.equal(events.error,undefined,'A transient evidence read failure does not fail the native owner');
  }finally{renameSync(file+'.held',file);}
  events.accept(progress('root','active'));
  assert.equal(records.get('native-instruction-evidence').status,'observed');
 }finally{
  events.accept({method:'turn/completed',params:{threadId:'root',turn:{id:'active',status:'completed',items:[{id:'answer',type:'agentMessage',phase:'final_answer',text:'{"message":"done"}'}]}}});
  await running;
 }
});

for(const kind of ['native','resumed','resumed-large','history-only','different-assignment','old-turn','missing-message-id'])test(`a native role records its own turn-bound assignment: ${kind}`,async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-role-guidance-')),file=join(root,'rollout.jsonl'),records=new Map<string,any>(),output:unknown[]=[];
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id:'root',cli_version:'0.166.0'}})+'\n');
 const resumed=kind.startsWith('resumed'),prompt=kind==='resumed-large'
  ?'Current assignment start.\n'+'Retained contract detail.\n'.repeat(800)+'CHANGED MIDDLE REQUIREMENT: preserve the amended target.\n'+'Current evidence reference.\n'.repeat(800)+'Current assignment end.'
  :'Independent verifier assignment: inspect the actual candidate. Private fixture marker.';
 const events=new CodexRoleEvents('root',value=>output.push(value));
 let injected=false;
 const connection={request:async<T>(method:string,params:Record<string,any>):Promise<T>=>{
  if(method==='thread/list')return {data:[],nextCursor:null} as T;
  if(method==='thread/inject_items'){
   assert.equal(injected,false,'The current assignment is appended once, not on collection turns');injected=true;
   assert.equal(params.threadId,'root');assert.equal(params.items[0].role,'developer');
   assert.ok(params.items[0].content[0].text.includes(prompt),'Full assignment, including changed middle requirements, must reach native context');
   appendFileSync(file,JSON.stringify({type:'response_item',payload:{type:'message',role:'developer',content:params.items[0].content,
    internal_chat_message_metadata_passthrough:{turn_id:'stopped-turn',create_time:1793999456,content_item_kinds:['unknown'],content_item_metadata:[{}]}}})+'\n');
   return {} as T;
  }
  assert.equal(method,'turn/start');
  if(resumed)assert.ok(injected,'Resumed roles must append the full assignment before starting inference');
  assert.equal(params.additionalContext,undefined,'Bounded additionalContext cannot carry full resumed assignments');
  const rows=[{type:'response_item',payload:{type:'message',role:'developer',content:[{type:'input_text',text:prompt}],internal_chat_message_metadata_passthrough:{
   turn_id:'auto-compact-0',create_time:1793999456,content_item_kinds:['generic.developer_instructions'],content_item_metadata:[{provenance:{type:'developer_instructions',from_additional_requirements:false}}]}}},
   {type:'turn_context',payload:{turn_id:'turn'}},
   {type:'response_item',payload:{type:'message',role:'assistant'},metadata:{client_authored:false,retained_source:{complete:true,id:{turn_id:'turn',message_id:'message',role:'assistant'}}}}];
  if(kind==='history-only')rows[0]!.payload.internal_chat_message_metadata_passthrough!.content_item_kinds=['unknown'];
  if(kind==='different-assignment')rows[0]!.payload.content![0]!.text='Another assignment, possibly from the foreground.';
  if(kind==='old-turn')rows[2]!.metadata!.retained_source.id.turn_id='older-turn';
  if(kind==='missing-message-id')rows[2]!.metadata!.retained_source.id.message_id='';
  if(resumed)rows.splice(0,1);
  appendFileSync(file,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
  events.accept({method:'turn/completed',params:{threadId:'root',turn:{id:'turn',status:'completed',items:[{id:'answer',type:'agentMessage',phase:'final_answer',text:'{"message":"verified"}'}]}}});
  return {turn:{id:'turn'}} as T;
 }};
 await collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,(name,value)=>records.set(name,value),
  {id:'invocation',prompt,resumed,source:{session:'root',path:file,start:0,identity:codexInstructionBoundary(file).identity}});
 const evidence=records.get('native-instruction-evidence');assert.equal(evidence?.status,['native','resumed','resumed-large'].includes(kind)?'observed':'unavailable');
 assert.equal(evidence.invocation,'invocation');assert.match(evidence.expectedSha256,/^[a-f0-9]{64}$/);
 if(['native','resumed','resumed-large'].includes(kind)){
 assert.equal(evidence.invocation,'invocation');assert.equal(evidence.session,'root');assert.equal(evidence.turn,'turn');
 assert.ok(evidence.source.proofOffset>evidence.source.offset);assert.equal(evidence.source.path,file);
 if(resumed){assert.equal(evidence.transport,'factoryInjection');assert.equal(evidence.source.sha256,records.get('native-guidance').sha256);}
 }
 assert.doesNotMatch(JSON.stringify(evidence),/Private fixture marker/);assert.equal(output.length,1);
});

test('an uncertain resumed assignment append cannot start inference or retry its write',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-role-append-')),file=join(root,'rollout.jsonl'),calls:string[]=[],records=new Map<string,any>();
 writeFileSync(file,JSON.stringify({type:'session_meta',payload:{id:'root',cli_version:'0.166.0'}})+'\n');
 const events=new CodexRoleEvents('root',()=>assert.fail('No result without an acknowledged assignment'));
 const connection={request:async<T>(method:string):Promise<T>=>{calls.push(method);throw Error('Uncertain native append acknowledgment');}};
 await assert.rejects(collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,(name,value)=>records.set(name,value),
  {id:'invocation',prompt:'Current changed assignment.',resumed:true,source:{session:'root',path:file,start:0,identity:codexInstructionBoundary(file).identity}}),/Uncertain native append/);
 assert.deepEqual(calls,['thread/inject_items']);assert.equal(records.get('native-guidance').status,'prepared');
 assert.notEqual(records.get('native-instruction-evidence')?.status,'observed');
 events.observeProgress(()=>{})(); // The failed collector released its observation subscription.
});

test('a Codex role cannot silently execute a noninteractive substitute when the native Herdr PTY is missing',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-codex-worker-')),manifest=join(root,'invocation.json'),id=randomUUID();
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 writeFileSync(manifest,JSON.stringify({id,cwd:root,directory:root,timeoutMs:0,
  instructions:captureInstructions(root),
  executable:process.execPath,args:['-e','process.stdout.write("unexpected-provider-launch")'],
  backend:{cli:'codex',model:testModel.modelId,reasoning:'low'},codebaseMemory:false,stdin:'Read-only result fixture.',
  agent:{role:'developer',name:'Fixture'}}));
 let code=0;
 try{execFileSync(process.execPath,[resolve('src/invocation-worker.ts'),manifest],{cwd:root,windowsHide:true,timeout:5000,stdio:'pipe'});}
 catch(error){code=(error as {status:number}).status;}
 assert.notEqual(code,0,'Missing native TUI cannot be a successful role invocation');
 const result=JSON.parse(readFileSync(join(root,'result.json'),'utf8'));
 assert.match(result.failure,/native Herdr PTY/);
 assert.doesNotMatch(readFileSync(join(root,'stdout.log'),'utf8'),/unexpected-provider-launch/);
});


test('native role collection keeps the same thread and waits for existing children before returning a result',async()=>{
 const output:unknown[]=[],requests:Record<string,unknown>[]=[],records:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
  if(method==='thread/list')return {data:[],nextCursor:null} as T;
  assert.equal(method,'turn/start');requests.push(params);assert.equal(params.threadId,'root');
  const first=requests.length===1,id=first?'initial':'collection',child={id:first?'spawn':'wait',type:'collabAgentToolCall',senderThreadId:'root',receiverThreadIds:['existing-child'],
   tool:first?'spawnAgent':'wait',status:'completed',agentsStates:{'existing-child':{status:first?'running':'completed',message:first?null:'Collected independent result'}}};
  events.accept({method:'turn/completed',params:{threadId:'root',turn:{id,status:'completed',items:[child,
   {id:'answer-'+id,type:'agentMessage',phase:'final_answer',text:first?'Still collecting.':'{"candidate":"collected"}'}]}}});
  return {turn:{id}} as T;
 }};
 await collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,(_name,value)=>records.push(value));
 assert.equal(requests.length,2);assert.equal(requests[0]!.model,testModel.modelId);assert.equal(requests[0]!.effort,'low');
 assert.equal(requests[1]!.model,undefined,'Collection preserves current native session settings');
 assert.match(JSON.stringify(requests[1]!.input),/existing-child/);
 assert.equal(output.length,1);assert.equal((output[0] as any).data.content,'{"candidate":"collected"}');assert.equal(events.complete,true);
 assert.equal(records.filter(value=>(value as any).children).length,1);
});


for(const finish of ['completed','interrupted','failed','rpc-timeout'])test(`native collection preserves ownership across repeated turns and ${finish}`,async()=>{
 const output:unknown[]=[],requests:Record<string,unknown>[]=[],events=new CodexRoleEvents('root',value=>output.push(value));
 const connection={request:async<T>(_method:string,params:Record<string,unknown>):Promise<T>=>{
  if(_method==='thread/list')return {data:[],nextCursor:null} as T;
  requests.push(params);const number=requests.length,id='turn-'+number;
  if(number===3&&finish==='rpc-timeout')throw Error('Native acknowledgment timed out');
  const terminal=number===3,status=terminal&&finish!=='completed'?finish:'completed';
  // Old and foreign completions cannot satisfy the new root request, even before its acknowledgment.
  if(number>1){
   events.accept({method:'turn/completed',params:{threadId:'child',turn:{id,status:'completed',items:[{id:'foreign',type:'agentMessage',phase:'final_answer',text:'Foreign result'}]}}});
   events.accept({method:'turn/completed',params:{threadId:'root',turn:{id:'turn-1',status:'completed',items:[]}}});
  }
  const child={id:'child-'+number,type:'collabAgentToolCall',senderThreadId:'root',receiverThreadIds:['existing-child'],tool:number===1?'spawnAgent':number===2?'followupTask':'wait',
   status:'completed',agentsStates:{'existing-child':{status:terminal?'completed':'running'}}};
  events.accept({method:'turn/completed',params:{threadId:'root',turn:{id,status,items:[child,{id:'answer-'+number,type:'agentMessage',phase:'final_answer',text:terminal?'Collected root result':'Premature result'}]}}});
  return {turn:{id}} as T;
 }};
 const running=collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,()=>{});
 if(finish==='completed'){
  await running;assert.equal(output.length,1);assert.equal((output[0] as any).data.content,'Collected root result');
 }else{await assert.rejects(running,finish==='rpc-timeout'?/acknowledgment timed out/:new RegExp(finish));assert.deepEqual(output,[]);}
 assert.equal(requests.length,3,'Collection follows current native evidence without restarting or retrying an uncertain write');
 assert.equal(events.complete,finish==='completed');
});


test('a nested active grandchild prevents publication until its native family is quiescent',async()=>{
 const output:unknown[]=[],requests:Record<string,unknown>[]=[],records:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));let turns=0;
 const native=receiptFixture({lead:'root',witness:'lead'},()=>`turn-${turns}`,()=>turns===1?'Premature root answer':'Collected nested result');
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
  requests.push({method,...params});
  if(method==='thread/read')return native.read(params.threadId as string) as T;
  if(method==='thread/list'){
   assert.equal(params.ancestorThreadId,'root');assert.ok((params.sourceKinds as string[]).includes('subAgentThreadSpawn'));
   const allProviders=Array.isArray(params.modelProviders)&&params.modelProviders.length===0;
   return {data:params.archived?[]:[{id:'lead',parentThreadId:'root',status:{type:'idle'}},...(allProviders?[{id:'witness',parentThreadId:'lead',status:{type:turns===1?'active':'idle'}}]:[])],nextCursor:null} as T;
  }
  assert.equal(method,'turn/start');turns++;const id='turn-'+turns;
  events.accept({method:'turn/completed',params:{threadId:'root',turn:{id,status:'completed',items:[
   {id:'answer-'+turns,type:'agentMessage',phase:'final_answer',text:turns===1?'Premature root answer':'Collected nested result'}]}}});
  return {turn:{id}} as T;
 }};
 await collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,(_name,value)=>records.push(value));
 const roots=(output as any[]).filter(event=>!event.agentId);
 assert.equal(turns,2,'An idle lead cannot hide its active witness');assert.equal(roots.length,1);assert.equal(roots[0].data.content,'Collected nested result');
 const next=requests.filter(item=>item.method==='turn/start')[1]!;assert.match(JSON.stringify(next.input),/witness/);assert.match(JSON.stringify(next.input),/lead/);
 assert.ok(records.some(value=>JSON.stringify(value).includes('witness')));
});


for(const problem of ['foreign-parent','cycle','conflicting-source','missing-cursor','repeated-cursor','unknown-status','rpc-failure'])test(`native family ${problem} evidence cannot publish a root result`,async()=>{
 const output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));let pages=0;
 const connection={request:async<T>(method:string,_params:Record<string,unknown>):Promise<T>=>{
  if(method==='turn/start'){
   events.accept({method:'turn/completed',params:{threadId:'root',turn:{id:'turn',status:'completed',items:[{id:'answer',type:'agentMessage',phase:'final_answer',text:'Unverified root result'}]}}});return {turn:{id:'turn'}} as T;
  }
  assert.equal(method,'thread/list');pages++;
  if(problem==='rpc-failure')throw Error('Native family query unavailable');
  if(problem==='missing-cursor')return {data:[]} as T;
  if(problem==='repeated-cursor')return {data:[],nextCursor:'stalled'} as T;
  const child={id:'child',parentThreadId:problem==='foreign-parent'?'foreign':problem==='cycle'?'grandchild':'root',status:{type:problem==='unknown-status'?'systemError':'idle'},
   ...(problem==='conflicting-source'?{source:{subAgent:{thread_spawn:{parent_thread_id:'foreign'}}}}:{})};
  return {data:problem==='cycle'?[child,{id:'grandchild',parentThreadId:'child',status:{type:'idle'}}]:[child],nextCursor:null} as T;
 }};
 await assert.rejects(collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,()=>{}),/native|Native/);
 assert.deepEqual(output,[]);assert.ok(pages<=2,'Invalid or stalled metadata cannot cause an unbounded polling loop');
});

test('family enumeration covers pagination, archived work and arbitrary nesting before publication',async()=>{
 const output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));let turns=0,queries=0;
 const parents=Object.fromEntries(Array.from({length:40},(_,n)=>['node-'+n,n?'node-'+(n-1):'root']));parents['archived-leaf']='node-39';
 const native=receiptFixture(parents,()=>`turn-${turns}`,()=>`Root result ${turns}`);
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
  if(method==='turn/start'){
   turns++;const id='turn-'+turns;events.accept({method:'turn/completed',params:{threadId:'root',turn:{id,status:'completed',items:[{id:'answer-'+turns,type:'agentMessage',phase:'final_answer',text:'Root result '+turns}]}}});return {turn:{id}} as T;
  }
  if(method==='thread/read')return native.read(params.threadId as string) as T;
  assert.equal(method,'thread/list');queries++;
  if(params.archived)return {data:[{id:'archived-leaf',parentThreadId:'node-39',status:{type:turns===1?'active':'idle'}}],nextCursor:null} as T;
  if(!params.cursor)return {data:Array.from({length:20},(_,n)=>({id:'node-'+(n+20),parentThreadId:'node-'+(n+19),status:{type:'idle'}})),nextCursor:'parents'} as T;
  assert.equal(params.cursor,'parents');return {data:Array.from({length:20},(_,n)=>({id:'node-'+n,parentThreadId:n?'node-'+(n-1):'root',status:{type:'idle'}})),nextCursor:null} as T;
 }};
 await collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,()=>{});
 const roots=(output as any[]).filter(event=>!event.agentId);
 assert.equal(turns,2);assert.equal(queries,6);assert.equal(roots.length,1);assert.equal(roots[0].data.content,'Root result 2');
});


test('native family evidence retains actual child model, effort and rollout provenance',async()=>{
 const connection={request:async<T>(_method:string,params:Record<string,unknown>):Promise<T>=>({data:params.archived?[]:[{
  id:'child',parentThreadId:'root',source:{subAgent:{thread_spawn:{parent_thread_id:'root',agent_path:'/root/native-child'}}},status:{type:'idle'},model:testModel.modelId,reasoningEffort:'low',path:'C:/owned/native-child-rollout.jsonl'}],nextCursor:null}) as T};
 const family=await readCodexFamily(connection,'root');
 assert.deepEqual(family.threads,[{id:'child',parent:'root',active:false,model:testModel.modelId,reasoning:'low',path:'C:/owned/native-child-rollout.jsonl',agentPath:'/root/native-child'}]);
});


test('an idle nested result still needs its parent receipt before worker publication',async()=>{
 const submitted:Record<string,unknown>[]=[],output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));let turns=0;
 const native=receiptFixture({lead:'root',witness:'lead'},()=>`turn-${turns}`,()=>`Root result ${turns}`);
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
  if(method==='thread/read')return native.read(params.threadId as string) as T;
  if(method==='thread/list')return {data:params.archived?[]:[{id:'lead',parentThreadId:'root',status:{type:'idle'}},{id:'witness',parentThreadId:'lead',status:{type:'idle'}}],nextCursor:null} as T;
  submitted.push(params);turns++;if(turns===1)native.uncollected.add('witness');else native.uncollected.clear();const id=`turn-${turns}`;
  events.accept({method:'turn/completed',params:{threadId:'root',turn:{id,status:'completed',items:[{id:'answer',type:'agentMessage',phase:'final_answer',text:`Root result ${turns}`}]}}});return {turn:{id}} as T;
 }};
 await collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,()=>{});
 assert.equal(turns,2,'Idle status cannot substitute for actual result delivery to the parent');
 const reports=(output as any[]).filter(event=>event.agentId);
 assert.deepEqual(reports.map(event=>({child:event.agentId,parent:event.parentThreadId,content:event.data.content})),[
  {child:'lead',parent:'root',content:'Result from lead'},{child:'witness',parent:'lead',content:'Result from witness'}],
 'Independent verification must receive the actual collected child reports in the normalized transcript');
 assert.equal(output.length,3);assert.equal((output.at(-1) as any).data.content,'Root result 2');
 assert.match(JSON.stringify(submitted[1]!.input),/\/root\/lead/,'Native follow-up tools need the existing conversation path');
});


for(const notification of [false,true])test(`a new native owner turn during receipt reads cannot publish the staged result (${notification?'notified':'fresh read'})`,async()=>{
 const output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value)),native=receiptFixture({child:'root'},()=> 'turn',()=> 'Staged result');let changed=false;
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
  if(method==='turn/start'){
   events.accept({method:'turn/completed',params:{threadId:'root',turn:{id:'turn',status:'completed',items:[{id:'answer',type:'agentMessage',phase:'final_answer',text:'Staged result'}]}}});return {turn:{id:'turn'}} as T;
  }
  if(method==='thread/list')return {data:params.archived?[]:[{id:'child',parentThreadId:'root',status:{type:'idle'}}],nextCursor:null} as T;
  const result=native.read(params.threadId as string);
  if(params.threadId==='child'){
   await new Promise(resolve=>setImmediate(resolve));changed=true;
   if(notification)events.accept({method:'turn/started',params:{threadId:'root',turn:{id:'new-human-turn'}}});
  }else if(changed&&!notification){result.thread.status.type='active';result.thread.turns[0]!.id='new-human-turn';result.thread.turns[0]!.status='inProgress';}
  return result as T;
 }};
 await assert.rejects(collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,()=>{}),/Native|native|activity/);assert.deepEqual(output,[]);
});

for(const spawned of [false,true])test(`native family activity during a sibling read is collected before publication (${spawned?'new descendant':'resumed child'})`,async()=>{
 const output:any[]=[],events=new CodexRoleEvents('root',value=>output.push(value));let starts=0,changed=false;
 const parents:Record<string,string>=spawned?{child:'root',sibling:'root',newChild:'child'}:{child:'root',sibling:'root'};
 const native=receiptFixture(parents,()=>`turn-${starts}`,()=>starts===1?'Staged result':'Collected result');
 const connection={request:async<T>(method:string,params:Record<string,unknown>):Promise<T>=>{
  if(method==='turn/start'){
   starts++;assert.ok(starts<=2,'Collection must reuse the same owner without spinning');
   events.accept({method:'turn/completed',params:{threadId:'root',turn:{id:`turn-${starts}`,status:'completed',items:[{id:'answer',type:'agentMessage',phase:'final_answer',text:starts===1?'Staged result':'Collected result'}]}}});
   return {turn:{id:`turn-${starts}`}} as T;
  }
  if(method==='thread/list')return {data:params.archived?[]:Object.entries(parents).filter(([id])=>id!=='newChild'||changed).map(([id,parentThreadId])=>({id,parentThreadId,status:{type:changed&&starts===1&&id===(spawned?'newChild':'child')?'active':'idle'}})),nextCursor:null} as T;
  const result=native.read(params.threadId as string);
  if(params.threadId==='sibling'&&!changed){
   await new Promise(resolve=>setImmediate(resolve));changed=true;
   if(spawned)events.accept({method:'thread/started',params:{thread:{id:'newChild',parentThreadId:'child'}}});
   events.accept({method:'turn/started',params:{threadId:spawned?'newChild':'child',turn:{id:'fresh-child-turn'}}});
  }
  return result as T;
 }};
 await collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,()=>{});
 const roots=output.filter(event=>!event.agentId);
 assert.equal(starts,2);assert.equal(roots.length,1);assert.equal(roots[0].data.content,'Collected result');
});

test('a Codex role gets one reminder each for missing JSON and missing invariants, in the same thread',async()=>{
 const input='GUIDE\n\nAssignment:\n'+JSON.stringify({role:'verifier',architecture:{invariants:[{index:1,rule:'Cents only.'}]}})+"\n\nBefore returning the role's JSON result, evidence.";
 const answers=['Looks good to me.','{"candidate":"abc1234","pass":true}','{"candidate":"abc1234","pass":true,"invariants":[{"index":1,"status":"held","evidence":"cents"}]}'];
 const output:any[]=[],texts:string[]=[],records=new Map<string,any>(),events=new CodexRoleEvents('root',value=>output.push(value));
 const connection={request:async<T>(method:string,params:Record<string,any>):Promise<T>=>{
  if(method==='thread/list')return {data:[],nextCursor:null} as T;
  assert.equal(params.threadId,'root');texts.push(params.input[0].text);const id='turn-'+texts.length;
  events.accept({method:'turn/completed',params:{threadId:'root',turn:{id,status:'completed',items:[{id:'a'+id,type:'agentMessage',phase:'final_answer',text:answers[texts.length-1]}]}}});
  return {turn:{id}} as T;
 }};
 await collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,(name,value)=>records.set(name,value),undefined,{input});
 assert.equal(texts.length,3);assert.match(texts[1]!,/only that JSON object/);assert.match(texts[2]!,/every supplied architecture invariant/);
 assert.equal(output.length,1);assert.match(output[0].data.content,/"invariants"/);
 assert.ok(records.has('codex-format-retry'));
});

test('a Codex format reminder waits for spend admission after the first turn',async()=>{
 const events=new CodexRoleEvents('root',()=>{});
 let starts=0,admissions=0;
 const rpc={request:async<T>(method:string):Promise<T>=>{
  if(method==='thread/list')return {data:[],nextCursor:null} as T;
  assert.equal(method,'turn/start');starts++;
  events.accept({method:'turn/completed',params:{threadId:'root',turn:{id:'first',status:'completed',
   items:[{id:'answer',type:'agentMessage',phase:'final_answer',text:'Done.'}]}}});
  return {turn:{id:'first'}} as T;
 }};
 await assert.rejects(collectCodexRole(rpc,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,()=>{},undefined,{
  input:'GUIDE\n\nAssignment:\n{"role":"verifier"}'+"\n\nBefore returning the role's JSON result, evidence.",
  admitFollowUp:()=>{admissions++;throw Error('Budget limit reached');},
 }),/Budget limit reached/);
 assert.equal(starts,1);
 assert.equal(admissions,1);
});

test('a Codex usage limit waits for the stated reset and continues the same thread',async()=>{
 const texts:string[]=[],records=new Map<string,any>(),waited:number[]=[],output:any[]=[],events=new CodexRoleEvents('root',value=>output.push(value));
 const connection={request:async<T>(method:string,params:Record<string,any>):Promise<T>=>{
  if(method==='thread/list')return {data:[],nextCursor:null} as T;
  texts.push(params.input[0].text);const id='turn-'+texts.length;
  events.accept({method:'turn/completed',params:{threadId:'root',turn:texts.length===1
   ?{id,status:'failed',items:[],error:{message:"You've hit your usage limit. Upgrade to Pro or try again in 2 hours 5 minutes."}}
   :{id,status:'completed',items:[{id:'a',type:'agentMessage',phase:'final_answer',text:'{"candidate":"abc1234","summary":"done"}'}]}}});
  return {turn:{id}} as T;
 }};
 await collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,(name,value)=>records.set(name,value),undefined,
  {sleep:async ms=>{waited.push(ms);}});
 assert.equal(texts.length,2);assert.match(texts[1]!,/usage limit has reset/);
 assert.equal(waited.length,1);assert.ok(Math.abs(waited[0]!-(2*3600_000+5*60_000+60_000))<5000,'waits until the stated reset plus a minute');
 assert.match(records.get('provider-wait').reason,/usage limit/);assert.equal(records.get('provider-wait').provider,'codex');
 assert.equal(output.length,1);
});

test('a Codex ticket role that loses the connection tries again in the same thread (#1109)',async()=>{
 const texts:string[]=[],records=new Map<string,any>(),waited:number[]=[],events=new CodexRoleEvents('root',()=>{});
 const connection={request:async<T>(method:string,params:Record<string,any>):Promise<T>=>{
  if(method==='thread/list')return {data:[],nextCursor:null} as T;
  texts.push(params.input[0].text);const id='turn-'+texts.length;
  events.accept({method:'turn/completed',params:{threadId:'root',turn:texts.length===1
   ?{id,status:'failed',items:[],error:{message:'stream disconnected before completion: error sending request for url (https://example.invalid/responses)'}}
   :{id,status:'completed',items:[{id:'a',type:'agentMessage',phase:'final_answer',text:'{"candidate":"abc1234","summary":"done"}'}]}}});
  return {turn:{id}} as T;
 }};
 await collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,(name,value)=>records.set(name,value),undefined,
  {waits:new ProviderWaits({waitsForConnection:true}),sleep:async ms=>{waited.push(ms);}});
 assert.equal(texts.length,2);assert.match(texts[1]!,/^The connection to the provider is back/);
 assert.deepEqual(waited,[60_000]);
 assert.equal(records.get('provider-wait').offline,true);
});

test('a Codex ticket role whose sign-in has run out waits in the same thread',async()=>{
 const texts:string[]=[],records=new Map<string,any>(),waited:number[]=[],events=new CodexRoleEvents('root',()=>{});
 const connection={request:async<T>(method:string,params:Record<string,any>):Promise<T>=>{
  if(method==='thread/list')return {data:[],nextCursor:null} as T;
  texts.push(params.input[0].text);const id='turn-'+texts.length;
  events.accept({method:'turn/completed',params:{threadId:'root',turn:texts.length===1
   ?{id,status:'failed',items:[],error:{message:'Your access token could not be refreshed. Please log out and sign in again.',codexErrorInfo:'unauthorized'}}
   :{id,status:'completed',items:[{id:'a',type:'agentMessage',phase:'final_answer',text:'{"candidate":"abc1234","summary":"done"}'}]}}});
  return {turn:{id}} as T;
 }};
 await collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,(name,value)=>records.set(name,value),undefined,
  {sleep:async ms=>{waited.push(ms);}});
 assert.match(texts[1]!,/^The sign-in to the provider works again/);
 assert.deepEqual(waited,[60_000]);
 assert.deepEqual([records.get('provider-wait').provider,records.get('provider-wait').signedOut],['codex',true]);
});

test('a Codex provider wait checks controls before starting a second turn',async()=>{
 const events=new CodexRoleEvents('root',()=>{});
 let starts=0;
 const connection={request:async<T>(method:string):Promise<T>=>{
  assert.equal(method,'turn/start');assert.equal(++starts,1,'no second provider turn');
  events.accept({method:'turn/completed',params:{threadId:'root',turn:{id:'limited',status:'failed',items:[],error:{message:'Usage limit reached'}}}});
  return {turn:{id:'limited'}} as T;
 }};
 const options={sleep:async()=>{},authorizeRetry:async()=>{throw Error('Invocation stopped during a provider wait');}};
 await assert.rejects(collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,()=>{},undefined,options),
  /stopped during a provider wait/);
 assert.equal(starts,1);
});

test('an ordinary Codex turn failure still fails the role',async()=>{
 const events=new CodexRoleEvents('root',()=>{});
 const connection={request:async<T>(method:string):Promise<T>=>{
  if(method==='thread/list')return {data:[],nextCursor:null} as T;
  events.accept({method:'turn/completed',params:{threadId:'root',turn:{id:'t',status:'failed',items:[],error:{message:'stream disconnected'}}}});
  return {turn:{id:'t'}} as T;
 }};
 await assert.rejects(collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,()=>{},undefined,{sleep:async()=>assert.fail('no wait')}),/stream disconnected/);
});

test('a killed Codex server counts as a vanished role, although its connection is lost first (#1115)',async()=>{
 const agent={agent:{role:'developer' as const,name:'Developer'}},never=new Promise<never>(()=>{}),lost=Promise.resolve({reason:Error('Codex connection closed')});
 const later=<T>(value:T)=>new Promise<T>(resolve=>setTimeout(resolve,20,value));
 await assert.rejects(codexRoleEnd(agent,later({component:'child',code:null,signal:'SIGKILL' as const}),lost),{code:'ROLE_PROCESS_KILLED',message:/Codex was ended from outside .*SIGKILL/});
 await assert.rejects(codexRoleEnd(agent,Promise.resolve({component:'child',code:0xC0000005,signal:null}),never),{code:'ROLE_PROCESS_KILLED',message:/0xC0000005/});
 // A server that ends by itself and a connection lost while the server lives keep their failure.
 await assert.rejects(codexRoleEnd(agent,Promise.resolve({component:'child',code:1,signal:null}),never),/exited before role completion \(1\)/);
 await assert.rejects(codexRoleEnd(agent,never,lost,20),/^Error: Codex connection closed$/);
 // A Verifier only reads: once its server is gone without a verdict it runs again, whatever the code. A connection lost while the server lives is still that.
 const verifier={agent:{role:'verifier' as const,name:'Verifier'}};
 for(const code of [1,143])
  await assert.rejects(codexRoleEnd(verifier,later({component:'child',code,signal:null}),lost),{code:'ROLE_PROCESS_KILLED',message:`Codex ended before it gave a result (exit code ${code})`});
 await assert.rejects(codexRoleEnd(verifier,never,lost,20),/^Error: Codex connection closed$/);
});
