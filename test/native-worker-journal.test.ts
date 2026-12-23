import './require-harness.ts';
import assert from 'node:assert/strict';
import {appendFileSync,closeSync,mkdirSync,mkdtempSync,openSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {NativeWorkerJournal} from '../src/agents/native-worker.ts';
import {TicketCheckTokenBudget} from '../src/contracts/ticket-need-budget.ts';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

test('the Copilot probe journal enforces cumulative usage before accepting a final answer',()=>{
  const home=mkdtempSync(join(tmpdir(),'hf-probe-journal-')),previous=process.env.COPILOT_HOME,session='probe';
  const directory=join(home,'session-state',session);mkdirSync(directory,{recursive:true});
  const output=openSync(join(home,'captured.jsonl'),'w');process.env.COPILOT_HOME=home;
  const journal=new NativeWorkerJournal(session,output,{budget:new TicketCheckTokenBudget(32)});
  const event=(type:string,data:Record<string,unknown>={})=>{
    appendFileSync(join(directory,'events.jsonl'),JSON.stringify({type,data})+'\n');journal.capture();
  };
  const usage=(id:string)=>event('session.usage_record',{usage:{apiCallId:id,inputTokens:10,cacheReadTokens:3,outputTokens:4}});
  try{
    event('session.start',{sessionId:session});event('user.message',{content:'Check the ticket'});
    usage('one');usage('one');
    assert.throws(()=>usage('two'),/token budget/);
    assert.equal(journal.complete,false);
  }finally{
    closeSync(output);if(previous===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=previous;
  }
});

for(const directParent of [false,true])test(`resumed and nested delegates retain the worker with ${directParent?'native parent identity':'tool-call parent correlation'}`,()=>{
  const home=mkdtempSync(join(tmpdir(),'hf-worker-journal-')),previous=process.env.COPILOT_HOME;
  const session='test-session',directory=join(home,'session-state',session);mkdirSync(directory,{recursive:true});
  const output=openSync(join(home,'captured.jsonl'),'w');process.env.COPILOT_HOME=home;
  const journal=new NativeWorkerJournal(session,output);
  const event=(type:string,data:Record<string,unknown>={},agentId?:string)=>{
    appendFileSync(join(directory,'events.jsonl'),JSON.stringify({type,data,agentId})+'\n');journal.capture();
  };
  const answer=(content:string,agentId?:string)=>{
    event('assistant.message',{content},agentId);event('assistant.turn_end',{},agentId);
  };
  try{
    event('session.start',{sessionId:session});event('user.message',{content:'Complete the assignment'});
    event('subagent.started',{},'lead');event('subagent.started',{},'witness');
    answer('Waiting for the witness','lead');
    answer('Waiting for the lead');assert.equal(journal.complete,false);
    answer('Witness result','witness');event('subagent.completed',{},'witness');
    answer('Waiting for the lead to collect its witness');
    assert.equal(journal.complete,false,'A lead waiting on a descendant still owns its result');
    answer('Lead result','lead');event('subagent.completed',{},'lead');
    assert.equal(journal.complete,false,'Only the owner can complete its assignment');
    // The native registry proof established resumed agents can omit a new
    // subagent.started event. Their new turn must still protect the session.
    event('user.message',{content:'Follow up'},'lead');
    answer('Waiting for the accepted follow-up');assert.equal(journal.complete,false);
    event('assistant.turn_start',{},'lead');
    event('assistant.message',{content:'Checking follow-up',toolRequests:[{id:'check'}]},'lead');
    event('assistant.turn_end',{},'lead');
    answer('Waiting for follow-up');assert.equal(journal.complete,false);
    if(!directParent)event('tool.execution_start',{toolName:'task',toolCallId:'followup-witness'},'lead');
    event('subagent.started',directParent?{parentId:'lead'}:{toolCallId:'followup-witness'},'second-witness');
    answer('Waiting for the follow-up witness','lead');
    answer('Follow-up witness result','second-witness');event('subagent.completed',{},'second-witness');
    answer('Waiting for the lead to collect its follow-up');
    assert.equal(journal.complete,false,'Resumed leads retain their nested collection responsibility');
    answer('Follow-up result','lead');assert.equal(journal.complete,false);
    event('assistant.turn_start');answer('{"summary":"Collected both results"}');
    assert.equal(journal.complete,true);
    const replay=new NativeWorkerJournal(session,output);replay.capture();assert.equal(replay.complete,true);
  }finally{
    closeSync(output);if(previous===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=previous;
  }
});

test('a resumed native worker excludes old answers and requires its new assignment prompt before completing',()=>{
 const home=mkdtempSync(join(tmpdir(),'hf-worker-resume-')),previous=process.env.COPILOT_HOME;
 const session='resumed-session',directory=join(home,'session-state',session);mkdirSync(directory,{recursive:true});process.env.COPILOT_HOME=home;
 const file=join(directory,'events.jsonl'),captured=join(home,'captured.jsonl'),output=openSync(captured,'w');
 const append=(type:string,data:Record<string,unknown>={})=>appendFileSync(file,JSON.stringify({type,data})+'\n');
 try{
  append('session.start',{sessionId:session});append('user.message',{content:'Old assignment'});append('assistant.message',{content:'Old final result'});append('assistant.turn_end');
  const journal=new NativeWorkerJournal(session,output,{resume:true,expectedPrompt:'Execute the new retained assignment'});journal.capture();
  assert.equal(journal.complete,false);assert.equal(readFileSync(captured,'utf8'),'');
  append('assistant.message',{content:'Late old final result'});append('assistant.turn_end');journal.capture();assert.equal(journal.complete,false);
  append('user.message',{content:'Execute the new retained assignment'});append('assistant.message',{content:'New final result'});append('assistant.turn_end');journal.capture();
  assert.equal(journal.complete,true);assert.doesNotMatch(readFileSync(captured,'utf8'),/Old final result|Old assignment/);
 }finally{closeSync(output);if(previous===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=previous;}
});

test('a journal disappearing during resumed attachment fails instead of spinning',async()=>{
 const home=mkdtempSync(join(tmpdir(),'hf-worker-attachment-')),directory=join(home,'session-state/owned');mkdirSync(directory,{recursive:true});
 const file=join(directory,'events.jsonl');writeFileSync(file,JSON.stringify({type:'session.start',data:{sessionId:'owned'}})+'\n');
 const script=join(home,'probe.mjs');writeFileSync(script,`
 import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';import assert from 'node:assert/strict';
 import {NativeWorkerJournal} from ${JSON.stringify(new URL('../src/agents/native-worker.ts',import.meta.url).href)};
 const original=fs.statSync;fs.statSync=(path,...args)=>{const value=original(path,...args);fs.unlinkSync(path);return value;};syncBuiltinESMExports();
 const output=fs.openSync(${JSON.stringify(join(home,'output.jsonl'))},'w');
 try{assert.throws(()=>new NativeWorkerJournal('owned',output,{resume:true}),/progress|unavailable|incomplete/);}finally{fs.closeSync(output);}
 `);
 await promisify(execFile)(process.execPath,[script],{windowsHide:true,timeout:2000,env:{...process.env,COPILOT_HOME:home}});
});
