import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {nativeDiscussionEvidence,nativeSendLifetimeEvidence} from './live/codex-foreground-evidence.ts';
import {nativeWorkflowReportEvidence} from './live/codex-foreground-evidence.ts';
import {codexComposerContains} from './live/codex-ui-proof.ts';

test('a send audit rejects a late rollout turn even if shutdown cut off its journal notification',()=>{
 const backend={model:testModel.modelId,reasoning:'low'},journal=events();
 const context=(id:string)=>({type:'turn_context',payload:{turn_id:id,model:testModel.modelId,effort:'low'}});
 const task=(type:string,id:string)=>({type:'event_msg',payload:{type,turn_id:id}});
 const rollout=[task('task_started','turn'),context('turn'),task('task_complete','turn')];
 assert.deepEqual(nativeSendLifetimeEvidence(journal,rollout,'root',['turn'],backend),['turn']);
 assert.throws(()=>nativeSendLifetimeEvidence(journal,[...rollout,task('task_started','late'),context('late')],
  'root',['turn'],backend),/durable turn starts/);
});

function events(){
 const item=(method:string,value:unknown)=>({method,params:{threadId:'root',turnId:'turn',item:value}});
 return [
  {method:'turn/started',params:{threadId:'root',turn:{id:'turn'}}},
  item('item/started',{type:'userMessage',id:'human',clientId:'native-client'}),
  ...['factory-context','factory-answer'].map(tool=>item('item/completed',{type:'mcpToolCall',server:'herdr_factory',tool,status:'completed',result:{}})),
  item('item/completed',{type:'agentMessage',phase:'final_answer',text:'Done'}),
  {method:'turn/completed',params:{threadId:'root',turn:{id:'turn',status:'completed'}}},
 ];
}
test('native foreground qualification requires the actual root tool, human and completed final turn',()=>{
 assert.equal(nativeDiscussionEvidence(events(),'root','root:human'),'turn');
 for(const index of [1,2,3,4,5])assert.throws(()=>nativeDiscussionEvidence(events().filter((_,i)=>i!==index),'root','root:human'));
});

test('a retained native paste can be submitted from an idle composer without the active-turn queue hint',()=>{
 const prompt='Read-only transport check. Preserve every pause.';
 assert.equal(codexComposerContains(`› Read-only transport check.\n  Preserve every pause.\n\n  ${testModel.modelId.toUpperCase()} low`,prompt),true);
 assert.equal(codexComposerContains('› '+prompt+'\n  tab to queue message',prompt),true);
 assert.equal(codexComposerContains('› '+prompt+'\n\n• Saved reply.\n\n› Ask Codex to do anything',prompt),false);
 assert.equal(codexComposerContains('Hooks need review\n› '+prompt,prompt),false);
 assert.equal(codexComposerContains('› '+prompt+'\n\nAllow tool?\n  › 1. Allow\n    2. Cancel',prompt),false);
 assert.equal(codexComposerContains('› A different pending message.',prompt),false);
});

function reportEvents(){
 const item=(method:string,value:unknown)=>({method,params:{threadId:'root',turnId:'turn',item:value}});
 return [
  {method:'turn/started',params:{threadId:'root',turn:{id:'turn'}}},
  item('item/started',{type:'userMessage',id:'report',clientId:'factory',content:[{type:'text',text:'Factory workflow observations: Developer 12345678 → Orchestrator: Paused.'}]}),
  item('item/started',{type:'agentMessage',id:'answer'}),
  item('item/completed',{type:'agentMessage',id:'answer',phase:'final_answer',text:'Developer 12345678 remains paused.'}),
  {method:'turn/completed',params:{threadId:'root',turn:{id:'turn',status:'completed'}}},
 ];
}
test('native report proof requires factory provenance, subsequent assistant output and assistant rendering',()=>{
 const inputs=[{session:'root',clientId:'factory'}],screen='› Factory workflow observations\n\n• Developer 12345678 remains paused.\n\n›';
 assert.equal(nativeWorkflowReportEvidence(reportEvents(),'root',inputs,'12345678-job',screen).turn,'turn');
 for(const index of [1,2,3,4])assert.throws(()=>nativeWorkflowReportEvidence(reportEvents().filter((_,i)=>i!==index),'root',inputs,'12345678-job',screen));
 assert.throws(()=>nativeWorkflowReportEvidence(reportEvents(),'root',[],'12345678-job',screen));
 assert.throws(()=>nativeWorkflowReportEvidence(reportEvents(),'root',inputs,'12345678-job','› Developer 12345678 remains paused.'));
 const interrupted=reportEvents();(interrupted[4]!.params as any).turn.status='interrupted';
 assert.throws(()=>nativeWorkflowReportEvidence(interrupted,'root',inputs,'12345678-job',screen));
 const reordered=reportEvents();[reordered[1],reordered[2]]=[reordered[2]!,reordered[1]!];
 assert.throws(()=>nativeWorkflowReportEvidence(reordered,'root',inputs,'12345678-job',screen));
});

for(const suffix of ['',' No work was started.'])test(`an earlier assistant answer with suffix '${suffix}' cannot prove the newer factory report rendered`,()=>{
 const observed=reportEvents(),prior={method:'item/completed',params:{threadId:'root',turnId:'earlier',item:{type:'agentMessage',id:'earlier-answer',text:'Developer 12345678 remains paused.'+suffix}}};
 observed.splice(1,0,prior);
 const inputs=[{session:'root',clientId:'factory'}],oldScreen='• Developer 12345678 remains paused.'+suffix+'\n\n›';
 assert.throws(()=>nativeWorkflowReportEvidence(observed,'root',inputs,'12345678-job',oldScreen));
 const newScreen='• Developer 12345678 remains paused.\n\n› Factory workflow observations\n\n• Developer 12345678 remains paused.\n\n›';
 assert.equal(nativeWorkflowReportEvidence(observed,'root',inputs,'12345678-job',newScreen).item,'answer');
});
for(const index of [1,2,3,4])for(const field of ['threadId','turnId'])test(`foreign ${field} item ${index} cannot establish native foreground evidence`,()=>{
 const observed=events();(observed[index]!.params as any)[field]='foreign';
 assert.throws(()=>nativeDiscussionEvidence(observed,'root','root:human'));
});
