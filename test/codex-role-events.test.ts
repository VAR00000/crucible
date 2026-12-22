import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CodexRoleEvents} from '../src/agents/codex-role-events.ts';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {roleResult} from '../src/checks/role-result.ts';

const answer={id:'answer',type:'agentMessage',phase:'final_answer',text:'{"candidate":"commit"}'};
const event=(method:string,params:unknown)=>({method,params});
const completed=(threadId='root',id='turn',items:unknown[]=[answer],status='completed')=>event('turn/completed',{threadId,turn:{id,status,items}});

test('owner progress observers are singular and detach without changing role completion',()=>{
 const events=new CodexRoleEvents('root',()=>{}),observed:string[]=[];
 const detach=events.observeProgress(turn=>observed.push(turn));
 assert.throws(()=>events.observeProgress(()=>{}),/already has an observer/);
 events.bindTurn('turn');
 const item=event('item/completed',{threadId:'root',turnId:'turn',item:{id:'read',type:'commandExecution'}});
 events.accept(item);assert.deepEqual(observed,['turn']);assert.equal(events.complete,false);
 detach();events.accept(item);assert.deepEqual(observed,['turn']);
 events.observeProgress(()=>{})();
});

test('verified child reports remain evidence and cannot replace the owning role result',()=>{
 const output:any[]=[],events=new CodexRoleEvents('root',value=>output.push(value));events.bindTurn('turn');events.accept(completed());
 const receipt={child:'child',parent:'root',turn:'child-turn',state:'collected',actor:'/root/standards',parentTurn:'turn',receivedAt:1,
  content:'{"candidate":"child-candidate"}',source:join(tmpdir(),'native-child.jsonl')};
 events.publish([receipt]);events.publish([receipt]);assert.equal(output.length,2);
 assert.equal(output[0].agentId,'child');assert.equal(output[0].data.content,receipt.content);assert.equal(output[0].data.nativeReceipt.source,receipt.source);
 assert.equal(output[1].agentId,undefined);
 const directory=mkdtempSync(join(tmpdir(),'hf-child-report-result-')),file=join(directory,'stdout.log');
 writeFileSync(file,output.map(value=>JSON.stringify(value)).join('\n'));assert.equal(roleResult(directory).candidate,'commit');
 writeFileSync(file,JSON.stringify(output[0]));assert.throws(()=>roleResult(directory),/no structured result/);
});

for(const fault of ['uncollected','missing-source','duplicate','owner-identity'])test(`child report publication rejects ${fault} before emitting any evidence`,()=>{
 const output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));events.bindTurn('turn');events.accept(completed());
 const receipt={child:'child',parent:'root',turn:'child-turn',state:fault==='uncollected'?'uncollected':'collected',actor:'/root/standards',parentTurn:'turn',receivedAt:1,
  content:'Actual child result',source:fault==='missing-source'?undefined:join(tmpdir(),'native-child.jsonl')};
 if(fault==='owner-identity')receipt.child='root';
 assert.throws(()=>events.publish(fault==='duplicate'?[receipt,receipt]:[receipt]),/collection|provenance/);assert.deepEqual(output,[]);
});

test('failed child turns do not become collected reports',()=>{
 const output:any[]=[],events=new CodexRoleEvents('root',value=>output.push(value));events.bindTurn('turn');events.accept(completed());
 events.publish([{child:'child',parent:'root',state:'no-result-failed',actor:'/root/failed',content:'Untrusted success claim'}]);
 assert.equal(output.length,1);assert.equal(output[0].agentId,undefined);
});

test('role completion is bound to the acknowledged root turn, including notifications before its RPC acknowledgment',()=>{
 const output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));
 events.accept(completed());assert.equal(events.complete,false);assert.deepEqual(output,[]);
 events.bindTurn('turn');assert.equal(events.complete,true);assert.deepEqual(output,[]);events.publish();
 assert.deepEqual(output,[{type:'assistant.message',provider:'codex',threadId:'root',turnId:'turn',data:{content:answer.text}}]);
 events.accept(completed());assert.equal(output.length,1);
});

test('foreign threads, unrelated turns, tools and commentary cannot supply a role result',()=>{
 const output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));events.bindTurn('turn');
 events.accept(completed('child'));events.accept(completed('root','old'));
 events.accept(completed('root','turn',[{...answer,type:'mcpToolCall'},{...answer,phase:'commentary'}]));
 assert.equal(events.complete,false);assert.deepEqual(output,[]);assert.match(events.error!,/without a final answer/);
});

test('unknown message phase remains compatible only at successful root turn completion',()=>{
 const output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));events.bindTurn('turn');
 events.accept(event('item/completed',{threadId:'root',turnId:'turn',item:{...answer,phase:null}}));
 assert.equal(events.complete,false);assert.deepEqual(output,[]);
 events.accept(completed('root','turn',[{...answer,phase:null}]));assert.equal(events.complete,true);
});

test('interrupted and failed turns preserve native failure and cannot emit a candidate',()=>{
 for(const status of ['interrupted','failed']){
  const output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));events.bindTurn('turn');
  events.accept(event('turn/completed',{threadId:'root',turn:{id:'turn',status,items:[answer],error:{message:'native failure'}}}));
  assert.equal(events.complete,false);assert.match(events.error!,/native failure/);assert.deepEqual(output,[]);
 }
});

test('root completion cannot abandon an observed running native child',()=>{
 const output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));events.bindTurn('turn');
 const child={id:'spawn',type:'collabAgentToolCall',senderThreadId:'root',receiverThreadIds:['child'],
  tool:'spawnAgent',status:'completed',agentsStates:{child:{status:'running'}}};
 events.accept(event('item/completed',{threadId:'root',turnId:'turn',item:child}));
 events.accept(completed());assert.equal(events.complete,false);assert.deepEqual(output,[]);
 assert.equal(events.error,undefined);assert.deepEqual(events.collectionNeeded,['child']);
});

test('a resumed child must finish before the owner can complete its role',()=>{
 const output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));events.bindTurn('turn');
 for(const [tool,status] of [['spawnAgent','completed'],['sendInput','running']]){
  events.accept(event('item/completed',{threadId:'root',turnId:'turn',item:{id:tool,type:'collabAgentToolCall',
   senderThreadId:'root',receiverThreadIds:['child'],tool,status:'completed',agentsStates:{child:{status}}}}));
 }
 events.accept(completed());assert.equal(events.complete,false);assert.equal(events.error,undefined);assert.deepEqual(events.collectionNeeded,['child']);
 assert.deepEqual(output,[]);
});

test('collected terminal child states permit the root final result',()=>{
 const output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));events.bindTurn('turn');
 const child=(tool:string,status:string)=>({id:tool,type:'collabAgentToolCall',senderThreadId:'root',receiverThreadIds:['child'],tool,
  status:'completed',agentsStates:{child:{status}}});
 events.accept(completed('root','turn',[child('spawnAgent','running'),child('wait','completed'),answer]));
 assert.equal(events.complete,true);events.publish();assert.equal(output.length,1);
});


test('the same owner collects existing children across native turns before emitting its final role result',async()=>{
 const output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));events.bindTurn('turn');
 events.accept(event('item/completed',{threadId:'root',turnId:'turn',item:{id:'spawn',type:'collabAgentToolCall',senderThreadId:'root',receiverThreadIds:['child'],
  tool:'spawnAgent',status:'completed',agentsStates:{child:{status:'running'}}}}));
 events.accept(completed());
 assert.equal(events.error,undefined,'An unfinished child retains the same native owner instead of failing its invocation');
 assert.deepEqual(events.collectionNeeded,['child']);assert.deepEqual(output,[]);
 const children=events.beginCollection();assert.deepEqual(children,['child']);
 const final={...answer,text:'{"candidate":"collected-commit"}'};
 events.accept(completed('root','collection',[{id:'wait',type:'collabAgentToolCall',senderThreadId:'root',receiverThreadIds:['child'],tool:'wait',
  status:'completed',agentsStates:{child:{status:'completed',message:'Collected child result'}}},final]));
 assert.equal(events.complete,false,'A response cannot be used before its native turn acknowledgment');
 events.bindTurn('collection');assert.equal(events.complete,true);assert.equal(events.error,undefined);assert.deepEqual(output,[]);events.publish();
 assert.deepEqual(output,[{type:'assistant.message',provider:'codex',threadId:'root',turnId:'collection',data:{content:final.text}}]);
});


test('collection rejects reusing an old native turn identity and cannot be started before an owner yields',()=>{
 const output:unknown[]=[],events=new CodexRoleEvents('root',value=>output.push(value));events.bindTurn('turn');
 assert.throws(()=>events.beginCollection(),/no pending child collection/);
 const child={id:'spawn',type:'collabAgentToolCall',senderThreadId:'root',receiverThreadIds:['child'],tool:'spawnAgent',status:'completed',agentsStates:{child:{status:'running'}}};
 events.accept(completed('root','turn',[child,answer]));events.accept(completed('root','turn',[answer]));
 assert.deepEqual(events.beginCollection(),['child']);assert.throws(()=>events.bindTurn('turn'),/identity has changed/);assert.deepEqual(output,[]);
});
