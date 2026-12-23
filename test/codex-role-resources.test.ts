import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawn,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {randomUUID} from 'node:crypto';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {client} from './mcp-client.ts';
import {collectCodexRole} from '../src/agents/codex-worker.ts';
import {CodexRoleEvents} from '../src/agents/codex-role-events.ts';
import {readInstructionResource} from '../src/contracts/engineering-skills.ts';
import {receiptFixture} from './codex-receipt-fixture.ts';

test('the native continuation fixture tool can only read its worktree README',async()=>{
 const root=realpathSync.native(mkdtempSync(join(tmpdir(),'hf-codex-source-read-'))),source=join(root,'README.md');
 writeFileSync(source,'baseline\n');
 const child=spawn(process.execPath,[resolve('test/temporal/codex-source-tool.mjs'),root],{cwd:root,windowsHide:true,stdio:'pipe'}),protocol=client(child);
 try{
  await protocol.request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'source-read-test',version:'1'}});
  protocol.notify('notifications/initialized');
  const inventory=await protocol.request('tools/list',{});
  assert.deepEqual(inventory.tools.map((tool:any)=>tool.name),['read_readme']);
  assert.equal(inventory.tools[0].annotations.readOnlyHint,true);
  writeFileSync(source,'human edit\n');
  const reply=await protocol.request('tools/call',{name:'read_readme',arguments:{}});
  assert.equal(reply.content[0].text,'human edit\n');
  const denied=await protocol.request('tools/call',{name:'read_readme',arguments:{path:'../foreign'}});
  assert.equal(denied.isError,true);
 }finally{
  if(child.exitCode===null){const ended=once(child,'exit');child.stdin.end();const [code]=await ended;assert.equal(code,0);}
 }
});

test('a durable Codex role exposes only its captured resources over the owned stdio connection',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-role-resources-'));
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 const instructions=captureInstructions(root),id=randomUUID(),manifest=join(root,'invocation.json');
 const invocation={id,directory:root,cwd:root,backend:{cli:'codex',model:testModel.modelId,reasoning:'low'},instructions};
 writeFileSync(manifest,JSON.stringify(invocation));writeFileSync(join(root,'child.json'),JSON.stringify({id,childPid:process.pid,childIdentity:processIdentity(process.pid)}));
 const child=spawn(process.execPath,[resolve('src/codex-instruction-mcp.ts'),manifest],{cwd:root,windowsHide:true,stdio:'pipe'}),protocol=client(child);
 try{
  await protocol.request('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'role-resource-test',version:'1'}});
  protocol.notify('notifications/initialized');
  const inventory=await protocol.request('tools/list',{});assert.deepEqual(inventory.tools.map((tool:any)=>tool.name),['factory-read_instructions']);
  assert.equal(inventory.tools[0].annotations.readOnlyHint,true);
  const reply=await protocol.request('tools/call',{name:'factory-read_instructions',arguments:{path:'roles/verifier.md'}});
  assert.ok(!reply.isError,JSON.stringify(reply));const resource=JSON.parse(reply.content[0].text);
  assert.equal(resource.revision,instructions.revision);assert.match(resource.content,/# Independent verifier/);
  const denied=await protocol.request('tools/call',{name:'factory-read_instructions',arguments:{path:manifest}});
  assert.equal(denied.isError,true);assert.doesNotMatch(denied.content[0].text,/"backend"/);
  const parent=JSON.parse(readFileSync(join(root,'child.json'),'utf8'));writeFileSync(join(root,'child.json'),JSON.stringify({...parent,childIdentity:'foreign'}));
  const retired=await protocol.request('tools/call',{name:'factory-read_instructions',arguments:{path:'roles/verifier.md'}});
  assert.equal(retired.isError,true);assert.match(retired.content[0].text,/parent/);
 }finally{
  if(child.exitCode===null){const ended=once(child,'exit');child.stdin.end();const [code]=await ended;assert.equal(code,0,'The role facade closes cleanly on EOF');}
 }
});

test('failed resource calls cannot be revived by replay and partial or stale returns cannot qualify',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-role-read-fences-')),snapshot=captureInstructions(root);
 const resource=readInstructionResource(snapshot,'vendor/matt-pocock/.github/skills/tdd/SKILL.md'),events=new CodexRoleEvents('root',()=>{});
 events.observeResources({invocation:'role',snapshot});
 events.accept({method:'turn/started',params:{threadId:'root',turn:{id:'first'}}});events.bindTurn('first');
 const read=(method:string,id:string,status:string,content:unknown=resource,turn='first')=>events.accept({method,params:{threadId:'root',turnId:turn,
  item:{id,type:'mcpToolCall',server:'herdr_factory',tool:'factory-read_instructions',status,arguments:{path:resource.path},result:{content:[{type:'text',text:JSON.stringify(content)}]}}}});
 for(const [id,status,body] of [['failed','failed',resource],['partial','completed',{...resource,content:resource.content.slice(0,50)}],
  ['revision','completed',{...resource,revision:'foreign'}],['unknown','inProgress',resource]] as const){
  read('item/started',id,'inProgress');read('item/completed',id,status,body);
 }
 read('item/started','failed','inProgress');read('item/completed','failed','completed');
 assert.deepEqual(events.resourceEvidence([])?.reads,[],'A terminal failure stays failed when earlier events replay');
 read('item/started','old','inProgress');events.accept({method:'turn/started',params:{threadId:'root',turn:{id:'second'}}});
 read('item/completed','old','completed');assert.deepEqual(events.resourceEvidence([])?.reads,[]);
 read('item/started','fresh','inProgress',resource,'second');read('item/completed','fresh','completed',resource,'second');
 assert.deepEqual(events.resourceEvidence([])?.reads,[],'An unacknowledged root cannot supply invocation evidence');
 events.bindTurn('first'); // Binding the original turn cannot authorize the unrelated second turn.
 assert.deepEqual(events.resourceEvidence([])?.reads,[]);
});

test('role collection retains only acknowledged root and verified descendant resource reads',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-role-resource-evidence-'));
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 const snapshot=captureInstructions(root),resource=readInstructionResource(snapshot,'vendor/matt-pocock/.github/skills/code-review/SKILL.md');
 const records=new Map<string,any>(),output:unknown[]=[];
 const events=new CodexRoleEvents('root',value=>output.push(value));
 // The collector's production event observer receives the assigned resource capture.
 events.observeResources({invocation:'role',snapshot});
 const receipts=receiptFixture({child:'root','old-child':'root'},()=> 'owner-turn',()=>'{"candidate":"checked"}');
 const read=(thread:string,turn:string,rootTurnId:string,content=resource)=>{
  events.accept({method:'turn/started',params:{threadId:thread,turn:{id:turn,rootTurnId}}});
  const item={id:'read-'+thread,type:'mcpToolCall',server:'herdr_factory',tool:'factory-read_instructions',status:'inProgress',arguments:{path:resource.path}};
  events.accept({method:'item/started',params:{threadId:thread,turnId:turn,item}});
  events.accept({method:'item/completed',params:{threadId:thread,turnId:turn,item:{...item,status:'completed',result:{content:[{type:'text',text:JSON.stringify(content)}]}}}});
 };
 const connection={request:async<T>(method:string,params:Record<string,any>):Promise<T>=>{
  if(method==='thread/read')return receipts.read(params.threadId) as T;
  if(method==='thread/list')return {data:params.archived?[]:['child','old-child'].map(id=>({id,parentThreadId:'root',status:{type:'idle'}})),nextCursor:null} as T;
  assert.equal(method,'turn/start');
  read('root','owner-turn','owner-turn');read('child','child-owner-turn','owner-turn');read('foreign','foreign-turn','owner-turn');
  read('old-child','old-turn','unacknowledged-root');
  events.accept({method:'turn/completed',params:{threadId:'root',turn:{id:'owner-turn',status:'completed',items:[{id:'answer',type:'agentMessage',phase:'final_answer',text:'{"candidate":"checked"}'}]}}});
  return {turn:{id:'owner-turn'}} as T;
 }};
 await collectCodexRole(connection,'root',{cli:'codex',model:testModel.modelId,reasoning:'low'},events,(name,value)=>records.set(name,value));
 const evidence=records.get('native-resource-evidence');assert.ok(evidence,'Role results need observed resource provenance');
 assert.equal(evidence.invocation,'role');assert.equal(evidence.snapshotRevision,snapshot.revision);
 assert.deepEqual(evidence.reads.map((read:any)=>read.thread).sort(),['child','root']);
 assert.ok(evidence.reads.every((read:any)=>read.sha256===resource.sha256&&read.revision===snapshot.revision));
 assert.deepEqual(output.map((message:any)=>({thread:message.threadId,content:message.data.content})).sort((a,b)=>a.thread.localeCompare(b.thread)),[
  {thread:'child',content:'Result from child'},
  {thread:'old-child',content:'Result from old-child'},
  {thread:'root',content:'{"candidate":"checked"}'},
 ],'Verified child reports are published, while their resource reads still require acknowledged invocation provenance');
});
