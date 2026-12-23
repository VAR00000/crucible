import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {FactoryStore} from '../src/store.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {codexDelegationObserver} from '../src/frontend/codex-delegation.ts';
import {relayDelegationReports} from '../src/work/workflow-reports.ts';

function fixture(family:{id:string;parentThreadId:string;status:{type:string}}[]=[],initial:Record<string,unknown[]>={}){
 const state=mkdtempSync(join(tmpdir(),'hf-codex-delegation-')),repo=join(state,'repo');mkdirSync(repo);
 execFileSync('git',['init','-b','main'],{cwd:repo,windowsHide:true,stdio:'ignore'});
 const store=new FactoryStore(join(state,'factory.sqlite'));store.registerProject({id:'p',repo,target:'main',checks:[]});
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session='root';
 const intake=store.createNativeIntake('p',{session,owner,backend:{cli:'codex',model:testModel.modelId,reasoning:'low'}}),binding=join(state,'binding.json');
 writeFileSync(binding,JSON.stringify({state,project:'p',intake:intake.id,session,...owner,backend:{cli:'codex',model:testModel.modelId,reasoning:'low'},bootstrap:'Load context.'}));
 const factory=openNativeFactory(binding),observer=codexDelegationObserver(factory,session,{async request<T>(method:string,params:Record<string,unknown>):Promise<T>{
  if(method==='thread/read'){const child=family.find(child=>child.id===params.threadId)!;return {thread:{...child,turns:initial[child.id]??[]}} as T;}
  return {data:params.archived?[]:family,nextCursor:null} as T;
 }});
 return {store,factory,observer,intake,binding,close(){observer.close();factory.close();store.close();}};
}
const turn=(threadId:string,id:string,status='inProgress',items:unknown[]=[])=>({method:status==='inProgress'?'turn/started':'turn/completed',params:{threadId,turn:{id,rootTurnId:'root-turn',status,items}}});
const spawn=(threadId:string,agentThreadId:string)=>({method:'item/completed',params:{threadId,turnId:threadId+'-turn',item:{id:'spawn-'+agentThreadId,type:'subAgentActivity',kind:'started',agentThreadId,agentPath:'/root/'+agentThreadId}}});

test('native nested lifecycle and outcomes reach existing factory context and workflow reports without human authority',async()=>{
 const f=fixture();try{
  await f.observer.ready;const before=f.store.intake(f.intake.id),seen=new Map<string,string>(),reports:string[]=[];
  await relayDelegationReports(before.native,seen,async message=>{reports.push(message);});
  f.observer.accept(turn('root','root-turn'));
  // Native child turn events can precede their parent's activity item.
  f.observer.accept(turn('lead','lead-turn'));f.observer.accept(spawn('root','lead'));
  f.observer.accept(turn('witness','witness-turn'));f.observer.accept(spawn('lead','witness'));
  const answer={type:'agentMessage',id:'answer',phase:'final_answer',text:'Observed test evidence'};
  f.observer.accept(turn('witness','witness-turn','completed',[answer]));
  f.observer.accept(turn('root','root-turn','completed',[]));
  const context=JSON.parse((await f.factory.tools.find(tool=>tool.name==='factory-context')!.handler({})).textResultForLlm);
  const tasks=context.intake.native.delegations;
  assert.equal(tasks?.length,2);assert.equal(tasks.find((task:any)=>task.agent==='lead').status,'running');
  const witness=tasks.find((task:any)=>task.agent==='witness');assert.equal(witness.parent,'lead');assert.equal(witness.status,'completed');assert.equal(witness.result,'Observed test evidence');
  await relayDelegationReports(f.store.intake(f.intake.id).native,seen,async message=>{reports.push(message);});
  assert.ok(reports.some(message=>message.includes('Observed test evidence')));
  assert.deepEqual(f.store.intake(f.intake.id).native?.input,before.native?.input);assert.deepEqual(f.store.intake(f.intake.id).messages,before.messages);assert.deepEqual(f.store.list(),[]);
 }finally{f.close();}
});

test('attachment during a native child turn retains its later result without a repeated start event',async()=>{
 const f=fixture([{id:'lead',parentThreadId:'root',status:{type:'active'}}],{lead:[{id:'before-attach',status:'inProgress',items:[]}]});try{
  await f.observer.ready;
  let task=f.store.intake(f.intake.id).native?.delegations?.find(task=>task.agent==='lead');assert.equal(task?.status,'running');
  f.observer.accept(turn('lead','before-attach','completed',[{type:'agentMessage',id:'answer',phase:'final_answer',text:'Finished after attachment'}]));
  task=f.store.intake(f.intake.id).native?.delegations?.find(task=>task.agent==='lead');assert.equal(task?.status,'completed');assert.equal(task?.result,'Finished after attachment');
 }finally{f.close();}
});

test('attachment retains authoritative completed and failed tool snapshots without inventing a tool start',async()=>{
 const f=fixture([{id:'lead',parentThreadId:'root',status:{type:'idle'}}],{lead:[{id:'retained-turn',status:'completed',items:[
  {type:'mcpToolCall',id:'context',server:'herdr_factory',tool:'factory-context',status:'completed',result:{content:[]}},
  {type:'commandExecution',id:'check',command:'project-check',status:'completed',exitCode:2},
  {type:'agentMessage',id:'answer',phase:'final_answer',text:'Retained findings'}]}]});try{
  await f.observer.ready;
  const task=f.store.intake(f.intake.id).native!.delegations!.find(task=>task.agent==='lead')!;
  assert.equal(task.status,'completed');assert.equal(task.result,'Retained findings');assert.equal(task.operations?.length,2);
  assert.equal(task.operations![0]!.status,'returned');assert.equal(task.operations![1]!.status,'failed');assert.equal(task.operations![1]!.error,'Exit 2');
 }finally{f.close();}
});

test('native delegation retains resumed turns, tool outcomes and startup events while rejecting stale or unrelated results',async()=>{
 const f=fixture([{id:'lead',parentThreadId:'root',status:{type:'idle'}}]);try{
  f.observer.accept(turn('lead','first'));
  await f.observer.ready;
  f.observer.accept(turn('foreign','unrelated'));f.observer.accept(spawn('foreign','forged'));
  const item={type:'mcpToolCall',id:'tool',server:'herdr_factory',tool:'factory-context',status:'inProgress',arguments:{}};
  f.observer.accept({method:'item/started',params:{threadId:'lead',turnId:'first',item}});
  f.observer.accept({method:'item/completed',params:{threadId:'lead',turnId:'first',item:{...item,status:'failed',error:{message:'Unavailable tool'}}}});
  let task=f.store.intake(f.intake.id).native!.delegations!.find(task=>task.agent==='lead')!;
  assert.equal(task.operations?.[0]?.status,'failed');assert.equal(task.operations?.[0]?.error,'Unavailable tool');
  f.observer.accept(turn('lead','first','failed',[]));
  f.observer.accept(turn('lead','second'));
  f.observer.accept(turn('lead','first'));f.observer.accept(turn('lead','first','completed',[{type:'agentMessage',id:'old',phase:'final_answer',text:'Stale result'}]));
  task=f.store.intake(f.intake.id).native!.delegations!.find(task=>task.agent==='lead')!;
  assert.equal(task.status,'running');assert.equal(task.result,undefined);assert.equal(task.operations,undefined);
  f.observer.accept(turn('lead','second','interrupted',[]));
  task=f.store.intake(f.intake.id).native!.delegations!.find(task=>task.agent==='lead')!;
  assert.equal(task.status,'failed');assert.match(task.error!,/interrupted/);assert.equal(f.store.intake(f.intake.id).native!.delegations!.length,1);
 }finally{f.close();}
});

test('closing observation or replacing its owner prevents further retained delegation updates',async()=>{
 for(const mode of ['close','replace']){
  const f=fixture();try{
   await f.observer.ready;
   if(mode==='close')f.observer.close();
   else{const current=f.store.intake(f.intake.id);f.store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,token:'replacement'}}});}
   const before=f.store.intake(f.intake.id);
   if(mode==='replace')assert.throws(()=>f.observer.accept(turn('root','root-turn')),/ownership/);
   else {f.observer.accept(turn('root','root-turn'));f.observer.accept(spawn('root','lead'));f.observer.accept(turn('lead','lead-turn'));}
   assert.deepEqual(f.store.intake(f.intake.id),before);
  }finally{f.close();}
 }
});
