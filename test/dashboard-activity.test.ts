import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {appendFileSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {codexLog,describeTool,replyProse,roleLog,toolCommand} from '../src/dashboard/dashboard-activity.ts';

test('tool requests read as plain actions with worktree-relative paths',()=>{
  assert.equal(describeTool({name:'Bash',arguments:{command:'npm test -- test/a.test.ts\nsecond line'}}),'Running tests');
  assert.equal(describeTool({name:'Bash',arguments:{command:'git status',description:'Show working tree status'}}),'Show working tree status');
  assert.equal(describeTool({name:'Bash',arguments:{command:'cd "c:/users/me/worktrees/id/work" && git diff --stat'}}),'Git diff');
  assert.equal(describeTool({name:'Edit',arguments:{file_path:'c:\\users\\me\\worktrees\\id\\work\\src\\store.ts'}}),'Editing src/store.ts');
  assert.equal(describeTool({name:'Read',arguments:{file_path:'/a/b/c/d.ts'}}),'Reading b/c/d.ts');
  assert.equal(describeTool({name:'Grep',arguments:{pattern:'roleResult'}}),'Searching for roleResult');
  assert.equal(describeTool({name:'mcp__codebase-memory__search_graph',arguments:{}}),'Using search_graph');
  assert.equal(describeTool({}),'Using a tool');
});

test('a reply keeps its prose and drops the trailing JSON result',()=>{
  const verdict=JSON.stringify({candidate:'031eda5',pass:true,findings:[],evidence:['x']});
  assert.equal(replyProse('I passed candidate `031eda5` with no blocking findings.\n\n'+verdict),'I passed candidate `031eda5` with no blocking findings.');
  assert.equal(replyProse('Summary first.\n\n```json\n'+verdict+'\n```'),'Summary first.');
  assert.equal(replyProse(verdict),'Returned a passing verdict');
  assert.equal(replyProse(String.raw`{"candidate":"abc","pass":true,"summary":"it\'s ok"}`),'Returned a passing verdict');
  assert.equal(replyProse(JSON.stringify({candidate:'abc',pass:false,findings:['a','b'],evidence:[]})),'Returned a rejecting verdict with 2 findings');
  assert.equal(replyProse(JSON.stringify({candidate:'0123456789'})),'Submitted candidate 0123456');
  assert.equal(replyProse('Plain status update.'),'Plain status update.');
});

test('the role log reports the latest action and final summary, and rereads only when the log changes',()=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-role-log-'));
  try{
    const log=join(directory,'stdout.log');
    const line=(value:unknown)=>JSON.stringify(value)+'\n';
    assert.equal(roleLog(directory),undefined);
    writeFileSync(log,line({type:'session.start',data:{}})+
      line({type:'assistant.message',data:{content:'',toolRequests:[{name:'Bash',arguments:{command:'npm run check'}}]}})+
      'not json\n'+
      line({type:'assistant.message',agentId:'sub',data:{content:'Subagent chatter',toolRequests:[]}}));
    const first=roleLog(directory)!;
    assert.equal(first.now,'Checking the build');
    assert.equal(first.command,'npm run check');
    assert.equal(first.final,undefined);
    assert.ok(first.at);
    appendFileSync(log,line({type:'assistant.message',data:{content:'Checks pass.\n{"candidate":"abc","pass":true,"findings":[],"evidence":["ok"]}',toolRequests:[]}}));
    const second=roleLog(directory)!;
    assert.equal(second.final,'Checks pass.');
    assert.equal(second.now,'Said: Checks pass.');
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test('stdout and the Codex journal retain substantive work across a skill announcement',t=>{
  const directory=mkdtempSync(join(tmpdir(),'hf-dashboard-activity-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const noise="I'll use the Factory implement, TDD, diagnosing-bugs, and codebase-memory skills to work through this.";
  const stdout=join(directory,'stdout.log'), journal=join(directory,'codex-events.jsonl');
  const reply=(content:string)=>JSON.stringify({type:'assistant.message',data:{content}})+'\n';
  const record=(item:object)=>JSON.stringify({method:'item/completed',params:{item}})+'\n';
  writeFileSync(stdout,reply('The failing test pins the scope to one ticket.')+reply(noise));
  writeFileSync(journal,record({type:'commandExecution',command:'npm test'})+record({type:'agentMessage',text:noise}));
  assert.equal(roleLog(directory)?.now,'Said: The failing test pins the scope to one ticket.');
  assert.deepEqual([codexLog(directory)?.now,codexLog(directory)?.command],['Running tests','npm test']);
  appendFileSync(stdout,reply(noise+' The third test reproduces the issue.'));
  appendFileSync(journal,record({type:'commandExecution',command:'npm test',exitCode:1}));
  assert.equal(roleLog(directory)?.now,'Said: The third test reproduces the issue.');
  assert.equal(codexLog(directory)?.now,'Ran tests · exit 1');
});

test('a long Codex command stays the tail after its output pushes item/started beyond one read window, and growth is read incrementally',async()=>{
  const {mkdtempSync,writeFileSync,appendFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');const {join}=await import('node:path');
  const {codexLog}=await import('../src/dashboard/dashboard-activity.ts');
  const directory=mkdtempSync(join(tmpdir(),'hf-codex-journal-'));
  try{
    const journal=join(directory,'codex-events.jsonl'),delta=JSON.stringify({method:'item/commandExecution/outputDelta',params:{threadId:'t',itemId:'b',delta:'x'.repeat(900)}})+'\n';
    writeFileSync(journal,JSON.stringify({method:'item/started',params:{threadId:'t',item:{type:'commandExecution',command:'npm run build'}}})+'\n');
    assert.equal(codexLog(directory)?.now,'Building');
    // More than 512 KiB of output arrives over several refreshes, the last line half written.
    for(let refresh=0;refresh<3;refresh++){appendFileSync(journal,delta.repeat(250));assert.equal(codexLog(directory)?.now,'Building',`refresh ${refresh}`);}
    appendFileSync(journal,delta.repeat(700)+'{"method":"item/started","params":{"threadId":"t","item":{"type":"commandExe');
    assert.equal(codexLog(directory)?.now,'Building','one large delta-only read keeps the activity');
    appendFileSync(journal,'cution","command":"npm test"}}}\n');
    assert.equal(codexLog(directory)?.now,'Running tests','the partial line completes on the next read');
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test('an unterminated journal record is never kept beyond its cap, and the next record still reads',async()=>{
  const {codexLog,journalPartialBytes,JOURNAL_PARTIAL_LIMIT}=await import('../src/dashboard/dashboard-activity.ts');
  const directory=mkdtempSync(join(tmpdir(),'hf-codex-partial-'));
  try{
    const journal=join(directory,'codex-events.jsonl');
    writeFileSync(journal,JSON.stringify({method:'item/started',params:{threadId:'t',item:{type:'commandExecution',command:'npm run build'}}})+'\n');
    assert.equal(codexLog(directory)?.now,'Building');
    // A record that never ends grows over many refreshes.
    for(let refresh=0;refresh<12;refresh++){
      appendFileSync(journal,(refresh?'':'{"method":"item/commandExecution/outputDelta","params":{"delta":"')+'y'.repeat(200_000));
      codexLog(directory);
      assert.ok(journalPartialBytes(directory)<=JOURNAL_PARTIAL_LIMIT,`refresh ${refresh}: ${journalPartialBytes(directory)} bytes kept`);
    }
    appendFileSync(journal,'"}}\n'+JSON.stringify({method:'item/started',params:{threadId:'t',item:{type:'commandExecution',command:'npm test'}}})+'\n');
    for(let refresh=0;refresh<8&&codexLog(directory)?.now!=='Running tests';refresh++);
    assert.equal(codexLog(directory)?.now,'Running tests','the record after the dropped one reads');
  }finally{rmSync(directory,{recursive:true,force:true});}
});

test('the tools of every CLI read the same on the dashboard, whatever name and argument each uses (#1216)',()=>{
  const read=(name:string,args:object)=>[describeTool({name,arguments:args}),toolCommand({name,arguments:args})];
  for(const name of ['Bash','PowerShell','shell','bash','powershell'])assert.deepEqual(read(name,{command:'npm test'}),['Running tests','npm test'],name);
  const path='/state/worktrees/a/work/src/a.ts';
  assert.deepEqual(read('view',{path}),read('Read',{file_path:path}));
  assert.deepEqual(read('str_replace_editor',{command:'view',path}),read('Read',{file_path:path}));
  for(const name of ['edit','create','str_replace_editor'])assert.deepEqual(read(name,{path}),['Editing src/a.ts',undefined],name);
  assert.deepEqual(read('grep',{pattern:'total'}),['Searching for total',undefined]);
  assert.deepEqual(read('glob',{pattern:'**/*.ts'}),['Finding files matching **/*.ts',undefined]);
  assert.deepEqual(read('web_fetch',{url:'https://example.com'}),['Looking up https://example.com',undefined]);
  assert.deepEqual(read('report_intent',{}),['Using report_intent',undefined]);
});
