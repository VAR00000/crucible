import './require-harness.ts';
import {testModel} from '../src/test-model.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {GitDelivery} from '../src/git.ts';
import {processIdentity} from '../src/process-identity.ts';
import {openNativeFactory} from '../src/native-tools.ts';
import {HerdrAdapter} from '../src/herdr.ts';

async function fixture(cli:'copilot'|'codex'='copilot'){
  const root=mkdtempSync(join(tmpdir(),'hf-delegation-')),repo=join(root,'repo');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Factory Test');await git.command(repo,'config','user.email','factory@example.invalid');
  writeFileSync(join(repo,'README.md'),'Review fixture\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
  const store=new FactoryStore(join(root,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'main',checks:[{name:'tests',kind:'test',executable:process.execPath,args:['--version']}]});
  const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()},session=randomUUID();
  const backend=cli==='codex'?{cli,model:testModel.modelId,reasoning:'low'}:undefined,path=join(root,'rollout.jsonl');
  if(backend)writeFileSync(path,JSON.stringify({type:'session_meta',payload:{id:session,cli_version:'0.167.0'}})+'\n');
  const intake=store.createNativeIntake('p',{session,owner,...(backend?{backend,codexSession:{id:session,path}}:{})}),binding=join(root,'binding.json');
  writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,backend,bootstrap:'Load context.'}));
  const factory=openNativeFactory(binding);
  const context=async()=>JSON.parse((await factory.tools.find(tool=>tool.name==='factory-context')!.handler({})).textResultForLlm);
  return {root,repo,git,store,owner,intake,binding,factory,context,path,session,close:()=>{factory.close();store.close();}};
}

test('a native Codex goal reaches the real dispatcher without requesting a repeated chat message',async()=>{
 const f=await fixture('codex');try{
  f.factory.capture({sessionId:f.session,cwd:f.repo,prompt:'Load context.'});
  appendFileSync(f.path,JSON.stringify({type:'response_item',metadata:{client_authored:false,user_input_order:0},payload:{type:'message',id:'goal-message',role:'user',
   content:[{type:'input_text',text:'<codex_internal_context source="user_goal">\nUser set the goal: "Implement the open GitHub issues in priority precedence"\nUser set goal status: "active".\n</codex_internal_context>'}],
   internal_chat_message_metadata_passthrough:{content_item_kinds:['user.goal'],content_item_metadata:[{provenance:{type:'harness',hook:false}}]}}})+'\n');
  const current=f.factory.context().intake;
  f.store.updateIntake(current.id,current.revision,{ready:true,pending:false,brief:{outcome:caseOutcome('Implement open issues in priority precedence','Each accepted issue is verified'),acceptance:['Each accepted issue is verified'],dependencies:[]}});
  // A project without checks cannot be delegated: the Orchestrator gets the configuration error to relay, nothing starts.
  const project=f.store.project('p');f.store.registerProject({...project,checks:[]});
  const refused=await f.factory.tools.find(tool=>tool.name==='factory-delegate')!.handler({});
  assert.equal(refused.resultType,'failure');assert.match(refused.textResultForLlm,/Declare at least one command under `checks`/);
  assert.equal(f.store.conversationJobs(f.store.intake(current.id)).length,0);
  f.store.registerProject(project);
  const result=await f.factory.tools.find(tool=>tool.name==='factory-delegate')!.handler({});
  assert.equal(result.resultType,'success',result.textResultForLlm);assert.equal(f.store.conversationJobs(f.store.intake(current.id)).length,1);
  assert.equal(f.store.intake(current.id).messages.filter(message=>message.role==='user').length,1);
 }finally{f.close();}
});

test('native delegation supports concurrent and nested expertise with retained identities and results',async()=>{
  const f=await fixture();try{
    const before=f.store.intake(f.intake.id),head=await f.git.command(f.repo,'rev-parse','HEAD');
    for(let index=0;index<5;index++){
      const agentId='reviewer-'+index,toolCallId='call-'+index;
      const args={agent_type:'general-purpose',name:agentId,prompt:'Review the fixture',mode:'background'};
      assert.notEqual(f.factory.hooks.onPreToolUse({toolName:'task',toolArgs:args})?.permissionDecision,'deny');
      f.factory.observeDelegation({type:'tool.execution_start',data:{toolName:'task',toolCallId,arguments:args}});
      f.factory.observeDelegation({type:'subagent.started',agentId,data:{toolCallId,agentName:'general-purpose'}});
    }
    for(const toolName of ['powershell','configured-mcp-tool','task','write_agent'])
      assert.notEqual(f.factory.hooks.onPreToolUse({agentId:'reviewer-0',toolName})?.permissionDecision,'deny');
    f.factory.observeDelegation({type:'tool.execution_start',agentId:'reviewer-0',data:{toolName:'task',toolCallId:'nested',arguments:{prompt:'Check one edge case'}}});
    f.factory.observeDelegation({type:'subagent.started',agentId:'specialist',data:{toolCallId:'nested',agentName:'edge-case-expert'}});
    f.factory.observeDelegation({type:'tool.execution_complete',data:{toolCallId:'call-1',success:true,result:{content:'Agent started'}}});
    let delegates=(await f.context()).intake.native.delegations;
    assert.equal(delegates.length,6);
    assert.equal(delegates.find((item:any)=>item.agent==='specialist').parent,'reviewer-0');
    assert.equal(delegates.find((item:any)=>item.agent==='reviewer-1').status,'running','A task receipt is not a completed review');
    f.factory.observeDelegation({type:'subagent.failed',agentId:'reviewer-1',data:{toolCallId:'call-1',error:'Provider disconnected'}});
    f.factory.observeDelegation({type:'subagent.completed',agentId:'specialist',data:{toolCallId:'nested'}});
    delegates=(await f.context()).intake.native.delegations;
    assert.equal(delegates.find((item:any)=>item.agent==='reviewer-1').error,'Provider disconnected');
    assert.equal(delegates.find((item:any)=>item.agent==='specialist').status,'completed');
    assert.equal(delegates.filter((item:any)=>item.status==='running').length,4);
    assert.deepEqual(f.store.intake(f.intake.id).messages,before.messages);
    assert.equal(await f.git.command(f.repo,'rev-parse','HEAD'),head);
    assert.equal(await f.git.command(f.repo,'status','--porcelain'),'');
    assert.equal(f.store.list().length,0,'A native advisory review does not create a coding job');
  }finally{f.close();}
});

test('native task handoffs deliver contribution ownership to the child through supported tool arguments',async()=>{
  const f=await fixture();try{
    const args={agent_type:'general-purpose',name:'arithmetic-witness',prompt:'Inspect README arithmetic and return the mismatch with SPEC.',mode:'background'};
    const before=f.store.intake(f.intake.id);
    const decision=f.factory.hooks.onPreToolUse({toolName:'task',toolArgs:args});
    const delivered=decision?.modifiedArgs as typeof args|undefined;
    assert.ok(delivered,'The child needs scoped guidance in its actual prompt, not only a parent-side hook message');
    assert.ok(delivered.prompt.startsWith(args.prompt));
    assert.match(delivered.prompt,/parent retains the surrounding workflow/);
    assert.equal(delivered.name,args.name);assert.equal(delivered.mode,args.mode);assert.equal(delivered.agent_type,args.agent_type);
    const retry=f.factory.hooks.onPreToolUse({toolName:'task',toolArgs:delivered});
    assert.deepEqual(retry?.modifiedArgs??delivered,delivered,'Retry does not accumulate guidance copies');
    assert.deepEqual(f.store.intake(f.intake.id),before,'A tool handoff does not manufacture an observed agent or consume a human turn');
    assert.equal(args.prompt,'Inspect README arithmetic and return the mismatch with SPEC.');
  }finally{f.close();}
});

test('hook and event ordering preserve one identity, failure evidence and frontend ownership',async()=>{
  const f=await fixture();try{
    f.factory.observeDelegation({type:'tool.execution_start',data:{toolName:'task',toolCallId:'first',arguments:{prompt:'Inspect standards'}}});
    f.factory.hooks.onSubagentStart({agentId:'reviewer',agentName:'reviewer'});
    f.factory.observeDelegation({type:'subagent.started',agentId:'reviewer',data:{toolCallId:'first'}});
    assert.equal((await f.context()).intake.native.delegations.length,1,'The hook and runtime event describe the same delegate');
    f.factory.observeDelegation({type:'subagent.failed',agentId:'reviewer',data:{toolCallId:'first',error:'Model unavailable'}});
    f.factory.hooks.onSubagentStop({agentId:'reviewer'});
    f.factory.observeDelegation({type:'subagent.started',agentId:'reviewer',data:{toolCallId:'first'}});
    assert.equal((await f.context()).intake.native.delegations[0].status,'failed');
    assert.equal((await f.context()).intake.native.delegations[0].error,'Model unavailable','A replayed uncorrelated start preserves failure evidence');
    f.factory.observeDelegation({type:'tool.execution_start',data:{toolName:'task',toolCallId:'unstarted',arguments:{prompt:'Inspect spec'}}});
    f.factory.observeDelegation({type:'tool.execution_complete',data:{toolCallId:'unstarted',success:false,error:{message:'Launch failed'}}});
    const tasks=(await f.context()).intake.native.delegations;
    assert.equal(tasks[1].status,'failed');assert.equal(tasks[1].error,'Launch failed');
    const before=f.store.intake(f.intake.id);
    f.factory.capture({sessionId:randomUUID(),cwd:f.repo,prompt:'Child task',agentId:'reviewer'});
    f.factory.stop('end_turn','reviewer');
    assert.deepEqual(f.store.intake(f.intake.id),before,'Child activity cannot consume a human turn');
    f.store.updateIntake(before.id,before.revision,{native:{...before.native!,owner:{...f.owner,token:randomUUID()}}});
    assert.equal(f.factory.hooks.onPreToolUse({toolName:'task'})?.permissionDecision,'deny');
    assert.throws(()=>f.factory.observeDelegation({type:'subagent.completed',agentId:'reviewer',data:{toolCallId:'first'}}),/ownership/);
    const reopened=openNativeFactory(f.binding);
    try{assert.deepEqual(reopened.store.intake(f.intake.id).native!.delegations,tasks,'Reopening the store retains actual outcomes');}
    finally{reopened.close();}
  }finally{f.close();}
});

test('a new human goal preserves the current session team and its parent context',async()=>{
  const f=await fixture();try{
    f.factory.observeDelegation({type:'tool.execution_start',agentId:'parent',data:{toolName:'task',toolCallId:'pending-review',arguments:{prompt:'Inspect the export'}}});
    f.factory.observeDelegation({type:'subagent.started',agentId:'reviewer',data:{toolCallId:'pending-review'}});
    f.factory.capture({sessionId:randomUUID(),cwd:f.repo,prompt:'Plan a different goal'});
    let tasks=(await f.context()).intake.native.delegations;
    assert.equal(tasks.length,1);assert.equal(tasks[0].parent,'parent');assert.equal(tasks[0].prompt,'Inspect the export');
    assert.equal(f.store.nativeModelSlots('p'),2);
    f.factory.observeDelegation({type:'subagent.completed',agentId:'reviewer',data:{toolCallId:'pending-review'}});
    tasks=(await f.context()).intake.native.delegations;
    assert.equal(tasks[0].status,'completed');assert.equal(tasks[0].parent,'parent');
  }finally{f.close();}
});

test('follow-up messages retain their target without inventing another agent and findings replace no receipt',async()=>{
  const f=await fixture();try{
    f.factory.observeDelegation({id:'start',timestamp:'2026-11-04T10:00:00Z',type:'subagent.started',agentId:'reviewer',data:{toolCallId:'task'}});
    f.factory.observeDelegation({type:'tool.execution_complete',data:{toolCallId:'task',success:true,result:{content:'Agent started'}}});
    f.factory.observeDelegation({type:'tool.execution_start',data:{toolName:'write_agent',toolCallId:'message',arguments:{agent_id:'reviewer',message:'Also check empty results'}}});
    f.factory.observeDelegation({type:'tool.execution_complete',data:{toolCallId:'message',success:true,result:{content:'Message delivered'}}});
    assert.equal(f.store.nativeModelSlots('p'),2,'A message is not another active agent');
    f.factory.observeDelegation({type:'assistant.message',agentId:'reviewer',data:{content:'Spec finding: empty results throw instead of returning an empty export.'}});
    f.factory.observeDelegation({id:'complete',timestamp:'2026-11-04T10:01:00Z',type:'subagent.completed',agentId:'reviewer',data:{toolCallId:'task'}});
    let tasks=(await f.context()).intake.native.delegations;
    assert.equal(tasks.find((item:any)=>item.toolCallId==='message').agent,'reviewer');
    assert.equal(tasks.find((item:any)=>item.toolCallId==='task').result,'Spec finding: empty results throw instead of returning an empty export.');
    assert.equal(tasks.find((item:any)=>item.toolCallId==='task').receipt,'Agent started');
    assert.equal(f.store.nativeModelSlots('p'),1);
    f.factory.observeDelegation({id:'restart',timestamp:'2026-11-04T10:02:00Z',type:'subagent.started',agentId:'reviewer',data:{toolCallId:'task'}});
    f.factory.observeDelegation({id:'complete',timestamp:'2026-11-04T10:01:00Z',type:'subagent.completed',agentId:'reviewer',data:{toolCallId:'task'}});
    f.factory.hooks.onSubagentStop({agentId:'reviewer'});
    tasks=(await f.context()).intake.native.delegations;
    assert.equal(tasks.find((item:any)=>item.toolCallId==='task').status,'running','Stale terminal evidence cannot complete a restarted task');
    f.factory.observeDelegation({id:'complete-again',timestamp:'2026-11-04T10:03:00Z',type:'subagent.completed',agentId:'reviewer',data:{toolCallId:'task'}});
    assert.equal(f.store.nativeModelSlots('p'),1);
  }finally{f.close();}
});

test('distinct same-tick lifecycle events survive and older messages cannot replace current findings',async()=>{
  const f=await fixture();try{
    const timestamp='2026-11-04T10:00:00.123Z';
    const started={id:'start',timestamp,type:'subagent.started',agentId:'reviewer',data:{toolCallId:'task'}};
    f.factory.observeDelegation(started);
    f.factory.observeDelegation({id:'failed',timestamp,type:'subagent.failed',agentId:'reviewer',data:{toolCallId:'task',error:'Launch unavailable'}});
    f.factory.observeDelegation(started);
    let task=(await f.context()).intake.native.delegations[0];
    assert.equal(task.status,'failed');assert.equal(task.error,'Launch unavailable');
    f.factory.observeDelegation({id:'retry',timestamp:'2026-11-04T10:01:00Z',type:'subagent.started',agentId:'reviewer',data:{toolCallId:'task'}});
    f.factory.observeDelegation({id:'new-message',timestamp:'2026-11-04T10:02:00Z',type:'assistant.message',agentId:'reviewer',data:{content:'Current verified findings'}});
    f.factory.observeDelegation({id:'old-message',timestamp,type:'assistant.message',agentId:'reviewer',data:{content:'Obsolete findings'}});
    task=(await f.context()).intake.native.delegations[0];
    assert.equal(task.result,'Current verified findings');
  }finally{f.close();}
});
