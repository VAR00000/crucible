import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

// A repaired report may retain independently collected reviews of the same source.
// Do not borrow evidence from another candidate, brief or unreferenced attempt.
export function reviewEvidence(completed,history,readTranscript=directory=>
  readFileSync(join(directory,'stdout.log'),'utf8').split('\n').filter(Boolean).map(JSON.parse)){
  const result=completed.result,verification=completed.verification;
  assert.equal(verification.resultFingerprint,result.fingerprint);
  const referenced=(evidence,id)=>evidence.some(line=>line.includes(id));
  const sources=new Map([[result.invocation,result.directory]]);
  for(const event of history){
    const d=event.details;
    if(event.type==='result-submitted'&&d.candidate===result.candidate&&d.briefRevision===result.briefRevision
      &&referenced(result.evidence,d.invocation)&&referenced(verification.evidence,d.invocation))
      sources.set(d.invocation,d.directory);
  }
  const events=[...sources].flatMap(([invocation,directory])=>readTranscript(directory).map(event=>({...event,invocation})));
  const started=events.filter(event=>event.type==='subagent.started');
  const returned=events.filter(event=>event.type==='subagent.completed'&&event.data?.cancelled!==true
    &&typeof event.data?.toolCallId==='string'&&event.data.toolCallId.length>0&&started.some(start=>
      start.invocation===event.invocation&&start.agentId===event.agentId&&start.data?.toolCallId===event.data.toolCallId));
  const reviews=returned.flatMap(event=>{
    const matching=events.filter(item=>item.invocation===event.invocation&&item.data?.toolCallId===event.data?.toolCallId);
    const assignment=matching.find(item=>item.type==='tool.execution_start'&&item.data.toolName==='task');
    const response=matching.find(item=>item.type==='tool.execution_complete'&&item.data.success===true);
    const content=response?.data.result?.content;
    if(!assignment||typeof content!=='string'||!content.trim())return [];
    return [{agent:event.agentId,assignment:JSON.stringify(assignment.data.arguments),content}];
  });
  // This fixture seeds a heading-standard defect and a wrong arithmetic result.
  const standards=reviews.filter(r=>/standards/i.test(r.assignment)&&/README\.md/.test(r.content)&&/heading|sentence.case/i.test(r.content));
  const spec=reviews.filter(r=>/\bspec(?:ification)?\b/i.test(r.assignment)&&/\bspec(?:\.md|ification)?\b/i.test(r.content)&&/2\.5/.test(r.content));
  assert.ok(standards.some(a=>spec.some(b=>a.agent!==b.agent)),
    'Report must retain successful distinct Standards and Spec task results with the seeded findings');
  return {started,returned,sources:[...sources.keys()]};
}
