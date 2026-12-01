import {test} from 'node:test';
import assert from 'node:assert/strict';
import {reviewEvidence} from './result-review-evidence.mjs';

const fixture=()=>({
  completed:{result:{invocation:'repair',directory:'repair',candidate:'candidate',briefRevision:1,fingerprint:'fp',evidence:['Retained original']},
    verification:{resultFingerprint:'fp',evidence:['Checked original']}},
  history:[{type:'result-submitted',details:{invocation:'original',directory:'original',candidate:'candidate',briefRevision:1}}],
  read:directory=>directory==='original'?['standards','spec'].flatMap(agentId=>[
    {type:'subagent.started',agentId,data:{toolCallId:agentId}},
    {type:'subagent.completed',agentId,data:{toolCallId:agentId}},
    {type:'tool.execution_start',agentId,data:{toolCallId:agentId,toolName:'task',arguments:{prompt:`Review ${agentId}`}}},
    {type:'tool.execution_complete',agentId,data:{toolCallId:agentId,success:true,result:{content:
      agentId==='standards'?'README.md:1 violates sentence-case heading rule':'README.md:3 conflicts with SPEC.md:1 requiring 2.5'}}}]):[],
});
test('repair retains explicitly referenced reviews of unchanged candidate and brief',()=>{
  const f=fixture();assert.deepEqual(reviewEvidence(f.completed,f.history,f.read).sources,['repair','original']);
});
test('accepts an actual finding quoting the spec without repeating its filename',()=>{
  const f=fixture(),read=f.read;
  f.read=directory=>read(directory).map(e=>e.type==='tool.execution_complete'&&e.agentId==='spec'
    ?{...e,data:{...e.data,result:{content:'README says input 5 returns 2, but the spec requires input 5 gives 2.5.'}}}:e);
  assert.equal(reviewEvidence(f.completed,f.history,f.read).returned.length,2);
});
for(const mismatch of ['candidate','brief','author reference','verifier reference','fingerprint','unfinished','failed task','empty result','unrelated task','cancelled child','missing call ID','mismatched call ID'])
  test(`rejects retained review evidence with ${mismatch} mismatch`,()=>{
    const f=fixture();
    if(mismatch==='candidate')f.history[0].details.candidate='old';
    if(mismatch==='brief')f.history[0].details.briefRevision=0;
    if(mismatch==='author reference')f.completed.result.evidence=[];
    if(mismatch==='verifier reference')f.completed.verification.evidence=[];
    if(mismatch==='fingerprint')f.completed.verification.resultFingerprint='old';
    if(mismatch==='unfinished'){const read=f.read;f.read=directory=>read(directory).filter(e=>e.agentId==='standards'||e.type==='subagent.started');}
    if(mismatch==='failed task'){const read=f.read;f.read=directory=>read(directory).map(e=>e.type==='tool.execution_complete'?{...e,data:{...e.data,success:false}}:e);}
    if(mismatch==='empty result'){const read=f.read;f.read=directory=>read(directory).map(e=>e.type==='tool.execution_complete'?{...e,data:{...e.data,result:{content:''}}}:e);}
    if(mismatch==='unrelated task'){const read=f.read;f.read=directory=>read(directory).map(e=>e.type==='tool.execution_start'?{...e,data:{...e.data,arguments:{prompt:'Count files'}}}:e);}
    if(mismatch==='cancelled child'){const read=f.read;f.read=directory=>read(directory).map(e=>e.type==='subagent.completed'?{...e,data:{...e.data,cancelled:true}}:e);}
    if(mismatch==='missing call ID'){const read=f.read;f.read=directory=>read(directory).map(e=>({...e,data:{...e.data,toolCallId:undefined}}));}
    if(mismatch==='mismatched call ID'){const read=f.read;f.read=directory=>read(directory).map(e=>e.type==='subagent.started'?{...e,data:{...e.data,toolCallId:'other'}}:e);}
    assert.throws(()=>reviewEvidence(f.completed,f.history,f.read));
  });
