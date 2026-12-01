import assert from 'node:assert/strict';
import test from 'node:test';
import {followupEvidence} from './followup-evidence.mjs';

const delegates=[{agent:'lead'},{agent:'witness',parent:'lead'}];
const event=(id,type,data,agentId)=>({id,type,data,agentId});
const request=event('request','tool.execution_start',{toolName:'write_agent',toolCallId:'write-call',arguments:{agent_id:'lead'}});
const previous=event('previous','subagent.completed',{},'lead');
const sent=event('sent','tool.execution_complete',{toolCallId:'write-call',success:true});
const answer=event('answer','assistant.message',{content:'Rechecked candidate: README line 3 is wrong.'},'lead');
const read=event('read','tool.execution_start',{toolName:'read_agent',toolCallId:'read-call',arguments:{agent_id:'lead'}});
const collected=event('collected','tool.execution_complete',{toolCallId:'read-call',success:true,result:{content:'[Turn 1]\n[Response]\n'+answer.data.content,detailedContent:'<agent lead idle>'}});

test('collects a resumed lead answer without a second subagent lifecycle event',()=>{
  assert.deepEqual(followupEvidence([previous,request,read,answer,sent,collected],delegates),[
    {agent:'lead',request:'request',result:'answer',collection:'collected'}]);
});
test('collects the final answer after a progress message',()=>{
  assert.equal(followupEvidence([previous,request,sent,event('progress','assistant.message',{content:'Checking.'},'lead'),answer,read,collected],delegates).length,1);
});
test('rejects delivery receipts, stale answers and uncollected or unrelated responses',()=>{
  for(const events of [
    [request,event('receipt','tool.execution_complete',{result:{content:'Message delivered'}})],
    [answer,request,read,collected],
    [request,answer],
    [request,answer,{...read,data:{...read.data,arguments:{agent_id:'someone-else'}}},collected],
    [request,answer,read,{...collected,data:{...collected.data,success:false}}],
    [request,answer,read,{...collected,data:{toolCallId:'read-call',result:collected.data.result}}],
    [request,answer,read,{...collected,data:{...collected.data,result:{content:'Old response'}}}],
  ])assert.deepEqual(followupEvidence([previous,...events,sent],delegates),[]);
  for(const receipt of [{...sent,data:{...sent.data,success:false}},{...sent,data:{toolCallId:'write-call'}}])
    assert.deepEqual(followupEvidence([previous,request,receipt,answer,read,collected],delegates),[]);
  assert.deepEqual(followupEvidence([request,sent,answer,read,collected],delegates),[]);
  assert.deepEqual(followupEvidence([event('progress','assistant.message',{content:'Checking'},'lead'),request,sent,answer,read,collected],delegates),[]);
  assert.deepEqual(followupEvidence([previous,request,sent,answer,read,collected],[{agent:'lead'}]),[]);
  for(const result of [
    {content:'[Turn 1]\n[Message]\n'+answer.data.content,detailedContent:'<agent lead idle>'},
    {...collected.data.result,detailedContent:'<agent lead running>'},
    {content:'[Turn 0]\n[Response]\n'+answer.data.content+'\n[Turn 1]\n[Response]\nStill checking',detailedContent:'<agent lead idle>'},
  ])assert.deepEqual(followupEvidence([previous,request,sent,answer,read,{...collected,data:{...collected.data,result}}],delegates),[]);
});
