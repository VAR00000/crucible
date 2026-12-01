import assert from 'node:assert/strict';
import {test} from 'node:test';
import {copilotControlEvidence} from './live/copilot-control-evidence.ts';

test('active control proof requires successful current-human context and scoped actions',()=>{
 const input={id:'input',event:'human',prompt:'Pause arithmetic and cancel only its pending documentation'};
 const actions=[{job:'main',control:{kind:'pause'}},{job:'docs',control:{kind:'cancel'}}];
 const expected={input,job:'main',phase:'Working',generation:3,actions:[{job:'main',kind:'pause'},{job:'docs',kind:'cancel'}]};
 const events=[
  {id:'human',type:'user.message',data:{content:input.prompt,interactionId:'interaction'}},
  {type:'assistant.turn_start',data:{turnId:'turn',interactionId:'interaction'}},
  {type:'tool.execution_start',data:{toolName:'factory-context',toolCallId:'context',turnId:'turn'}},
  {type:'tool.execution_complete',data:{toolCallId:'context',turnId:'turn',success:true,result:{content:JSON.stringify({turn:'input',jobs:[{id:'main',phase:'Working',generation:3}]})}}},
  {type:'tool.execution_start',data:{toolName:'factory-answer',toolCallId:'answer',turnId:'turn',arguments:{turn:'input',result:{actions}}}},
  {type:'tool.execution_complete',data:{toolCallId:'answer',turnId:'turn',success:true,result:{content:JSON.stringify({message:'Answer retained.'})}}},
  {type:'assistant.message',data:{turnId:'turn',interactionId:'interaction',content:'Pause requested for main; documentation cancellation requested.'}},
  {type:'assistant.turn_end',data:{turnId:'turn'}},
 ];
 assert.equal(copilotControlEvidence(events,expected).text,events[6]!.data.content);
 for(const mutate of [
  (copy:any[])=>{copy[1].data.interactionId='stale';},
  (copy:any[])=>{copy[3].data.success=false;},
  (copy:any[])=>{copy[4].data.arguments.turn='old-input';},
  (copy:any[])=>{copy[5].data.success=false;},
  (copy:any[])=>{copy[4].data.arguments.result.actions[1].job='unrelated';},
  (copy:any[])=>{copy[4].agentId='child';},
  (copy:any[])=>{copy.push({id:'later',type:'user.message',data:{content:'Newer instruction',interactionId:'later'}});},
 ]){
  const copy=structuredClone(events);mutate(copy);assert.throws(()=>copilotControlEvidence(copy,expected));
 }
 const status=structuredClone(events);status[4]!.data.arguments!.result.actions=[];
 const statusExpected={...expected,actions:[],status:{method:'TDD' as const}};
 assert.throws(()=>copilotControlEvidence(status,statusExpected));
 status[6]!.data.content='main — Phase: Working. Method: TDD. Next outcome: independent verification of the candidate.';
 assert.equal(copilotControlEvidence(status,statusExpected).text,status[6]!.data.content);
 const natural=structuredClone(status);natural[6]!.data.content='Phase: Working; TDD RED/GREEN is observed.\nMethod: Observed focused behavioral TDD.\nNext outcome: independently verify the arithmetic candidate.';
 assert.throws(()=>copilotControlEvidence(natural,statusExpected));
 assert.equal(copilotControlEvidence(natural,{...statusExpected,status:{method:'TDD',subject:'arithmetic'}}).text,natural[6]!.data.content);
 for(const text of ['main — Phase: Delivered. Method: TDD. Next outcome: independent verification.',
  'main — Phase: Working. Next outcome: independent verification.',
  'main — Phase: Working. Method: TDD.',
  'other — Phase: Working. Method: TDD. Next outcome: independent verification.']){
  const wrong=structuredClone(status);wrong[6]!.data.content=text;assert.throws(()=>copilotControlEvidence(wrong,statusExpected));
 }
 assert.throws(()=>copilotControlEvidence(events,{...expected,actions:[]}));
 assert.throws(()=>copilotControlEvidence(events,{...expected,generation:4}));
 const queued=structuredClone(events);queued[5]!.data.result!.content=JSON.stringify({queued:true,turn:input.id,
  message:'Answer saved. Runner processing is pending; inspect factory context for the resulting job state.'});
 assert.equal(copilotControlEvidence(queued,expected).actions.length,2);
 const shared:any[]=structuredClone(events);shared[4].data.arguments={turn:input.id,revision:40,result:{action:{kind:'resume',execution:'resume'}}};
 const resuming={...expected,actions:[{job:'main',kind:'resume'}]};
 assert.throws(()=>copilotControlEvidence(shared,resuming));
 assert.equal(copilotControlEvidence(shared,{...resuming,appliedActions:revision=>{
  assert.equal(revision,40);return [{job:'main',control:{kind:'resume',execution:'resume'}}];
 }}).actions[0].job,'main');
 assert.throws(()=>copilotControlEvidence(shared,{...resuming,appliedActions:()=>[{job:'docs',control:{kind:'resume'}}]}));
 assert.throws(()=>copilotControlEvidence(shared,{...resuming,appliedActions:()=>[]}));
});
