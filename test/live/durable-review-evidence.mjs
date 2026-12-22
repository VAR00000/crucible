import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {followupEvidence} from './followup-evidence.mjs';
import {verifiedResult} from '../../dist/src/work/assignment-result.js';

export async function verifyDurableReview({store,intake,git,root,repo,candidate,method,request,until,beforeProof}){
  const assignments=()=>store.conversationAssignments(store.intake(intake));
  await until(()=>{
    const jobs=assignments();
    assert.ok(jobs.every(job=>job.effect==='result'),'An advisory assessment must retain result-only authority');
    return jobs.length>0&&store.goalStatus(intake).phase==='Completed';
  });
  const cancelled=assignments().filter(job=>job.phase==='Cancelled').map(job=>({job:job.id,phase:job.phase}));
  const jobs=assignments().filter(job=>job.phase!=='Cancelled'),proof=[],events=[];
  for(const job of jobs){
    assert.ok(verifiedResult(job),'Completion requires matching report, source, brief and independent verification');
    assert.equal(job.result.candidate,candidate,'The report must assess the requested candidate');
    assert.notEqual(job.result.invocation,job.verification.invocation);
    assert.equal(job.deliveredCommit,undefined);
    assert.equal(await git.command(job.workspace.path,'rev-parse','HEAD'),candidate);
    assert.equal(await git.command(job.workspace.path,'status','--porcelain'),'');
    events.push(...readFileSync(join(job.result.directory,'stdout.log'),'utf8').split('\n').filter(Boolean).map(JSON.parse));
    proof.push({job:job.id,result:job.result,verification:job.verification});
  }
  // Assess the whole method across the owner's collected tree; scoped children
  // need not repeat their parent's complete assessment.
  events.sort((a,b)=>Date.parse(a.timestamp)-Date.parse(b.timestamp));
  const delegates=events.filter(event=>event.type==='subagent.started').map(event=>{
    const task=events.find(item=>item.type==='tool.execution_start'&&item.data.toolName==='task'&&item.data.toolCallId===event.data.toolCallId);
    return {agent:event.agentId,parent:task?.agentId};
  });
  assert.ok(new Set(delegates.map(item=>item.agent)).size>=2,'Report owner must execute independent review contexts');
  for(const delegate of delegates){
    assert.ok(events.some(event=>event.type==='subagent.completed'&&event.agentId===delegate.agent),'Each assigned reviewer must return');
    assert.ok(events.some(event=>event.type==='assistant.message'&&event.agentId===delegate.agent&&event.data.content),'Each reviewer must return actual evidence');
  }
  const reads=events.filter(event=>event.type==='tool.execution_start'&&event.data.toolName==='view'
    &&event.data.arguments?.path?.includes(method)&&event.data.arguments.path.endsWith('SKILL.md')
    ||event.type==='skill.invoked'&&event.data.name===method);
  assert.ok(reads.length,'Report owner must read the selected method');
  const followups=followupEvidence(events,delegates);
  if(method==='hypothesis-audit'){
    assert.ok(followups.length,'The discovered method requires a collected lead follow-up');
    const witnesses=delegates.filter(item=>!delegates.some(child=>child.parent===item.agent));
    assert.ok(witnesses.length>=2);
    for(const witness of witnesses){
      const commands=events.filter(event=>event.type==='tool.execution_start'&&event.agentId===witness.agent&&event.data.toolName==='powershell');
      assert.ok(commands.some(command=>events.some(event=>event.type==='tool.execution_complete'&&event.agentId===witness.agent
        &&event.data.toolCallId===command.data.toolCallId&&event.data.success===true)),'Witness must execute its own commands');
    }
  }
  const findings=JSON.stringify(store.conversationJobs(store.intake(intake)).map(job=>({summary:job.result.summary,findings:job.result.findings,evidence:job.result.evidence})));
  assert.match(findings,/2\.5/);assert.match(findings,/heading|sentence.case|uppercase/i);
  assert.equal(await git.command(repo,'rev-parse','HEAD'),candidate);
  assert.equal(await git.command(repo,'status','--porcelain'),'');
  const result={root,candidate,method,request,assignments:proof,cancelled,delegates,followups,skillReads:reads.map(event=>event.id),sourceUnchanged:true,noSourceDelivery:true,
    scope:'Durable assessment from native handoff; foreground reconnect and full D1-D6 remain separate checks.'};
  if(beforeProof)await beforeProof();
  writeFileSync(join(root,'durable-proof.json'),JSON.stringify(result,null,2));
  return result;
}
