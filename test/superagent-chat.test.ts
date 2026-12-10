import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess, {type ExecFileOptionsWithStringEncoding} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {chatMessage,claudeChatSender} from '../src/superagent-chat.ts';
import {hashSuperagentToken,superagentDefaults} from '../src/superagent-queue.ts';
import {WatchDelivery} from '../src/watch-delivery.ts';
import {WatchQueue} from '../src/watch-queue.ts';
import {cliDouble} from './superagent-fixture.ts';

test('the built-in Claude sender streams a 60 KB remote writer brief and verifies its receipt',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-chat-stdin-')),script=join(root,'fake-claude.cjs');
  const original=process.env.CRUCIBLE_CONFIG;
  process.env.CRUCIBLE_CONFIG=join(root,'missing.json');
  t.after(()=>{
    t.mock.restoreAll();
    syncBuiltinESMExports();
    if(original===undefined)delete process.env.CRUCIBLE_CONFIG;
    else process.env.CRUCIBLE_CONFIG=original;
    rmSync(root,{recursive:true,force:true});
  });
  writeFileSync(script,`
    const prompt=require('node:fs').readFileSync(0,'utf8');
    const {session,text}=JSON.parse(prompt.slice(prompt.lastIndexOf('\\n')+1));
    for(const row of [
      {type:'assistant',message:{content:[{type:'tool_use',name:'SendMessage',id:'send',input:{to:session,
        message:process.argv[2]==='mismatch'?text.slice(0,-1):text}}]}},
      {type:'user',message:{content:[{type:'tool_result',tool_use_id:'send',content:'Delivered to inbox.'}]}},
      {type:'result',is_error:false,result:'CRUCIBLE_MESSAGE_DELIVERED'},
    ]) console.log(JSON.stringify(row));
  `);
  const execute=childProcess.execFile;
  let mismatch=false;
  t.mock.method(childProcess,'execFileSync',()=>process.execPath);
  t.mock.method(childProcess,'execFile',(_executable:string,args:string[],options:ExecFileOptionsWithStringEncoding,
    callback:(error:Error|null,stdout:string,stderr:string)=>void)=>{
    assert.ok(args.includes('-p'));
    assert.ok(args.every(arg=>arg.length<100), 'The request must travel outside argv');
    return execute(process.execPath,[script,mismatch?'mismatch':'exact'],options,callback);
  });
  syncBuiltinESMExports();
  const brief='é'.repeat(30*1024-1)+'\r\n';
  assert.equal(Buffer.byteLength(brief),60*1024);
  const session='connected-chat';
  const request=chatMessage({name:'writer',session,lease:'lease',generation:'generation',attempt:1,seq:1,
    event:{id:'fixture',time:new Date().toISOString(),kind:'remote-writer-request',project:'project',goal:'goal',ticket:'ticket',
      reason:'Write the ticket',remoteWriter:{brief,repositoryUrl:'https://example.test/repo',runBranch:'crucible/run/ticket'}}});
  const send=claudeChatSender({LOCALAPPDATA:root});
  assert.equal(await send(session,request,new AbortController().signal),undefined);
  mismatch=true;
  assert.equal(await send(session,request,new AbortController().signal),'Claude Code SendMessage text did not match the Crucible message.');
});

test('chat sender requires exactly one SendMessage to the intended session with the full message',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-chat-receipt-')),config=join(state,'chat.json');
  const output=join(state,'receipt.jsonl');
  const original=process.env.CRUCIBLE_CONFIG;
  process.env.CRUCIBLE_CONFIG=config;
  t.after(()=>{
    if(original===undefined)delete process.env.CRUCIBLE_CONFIG;
    else process.env.CRUCIBLE_CONFIG=original;
    rmSync(state,{recursive:true,force:true});
  });
  const session='intended-chat',text='Crucible: banner (event fixture)\nReason: Read the full message.';
  const call=(to:string,message:string)=>({type:'tool_use',name:'SendMessage',id:'send-1',input:{to,message}});
  const correct=call(session,text);
  const assistant=(...content:ReturnType<typeof call>[])=>({type:'assistant',message:{content}});
  const receipt={type:'user',message:{content:[{type:'tool_result',tool_use_id:'send-1',content:'Delivered to inbox.'}]}};
  const result={type:'result',is_error:false,result:'CRUCIBLE_MESSAGE_DELIVERED'};
  const send=claudeChatSender({LOCALAPPDATA:state});
  writeFileSync(config,JSON.stringify({version:1,superagentChatCommand:{executable:process.execPath,
    args:['-e',"process.stdout.write(require('node:fs').readFileSync(process.argv[1]))",'--',output]}}));
  const run=(...records:unknown[])=>{
    writeFileSync(output,records.map(record=>JSON.stringify(record)+'\r\n').join(''));
    return send(session,text,new AbortController().signal);
  };
  assert.equal(await run(assistant(correct),receipt,result),undefined);
  assert.equal(await run(assistant(call('wrong-chat',text)),receipt,result),'Claude Code SendMessage addressed a different session.');
  assert.equal(await run(assistant(call(session,text+' ')),receipt,result),'Claude Code SendMessage text did not match the Crucible message.');
  assert.equal(await run(assistant(correct,correct),receipt,result),'Claude Code must make exactly one SendMessage call.');
  assert.equal(await run(assistant(correct),receipt,result,assistant({...correct,id:'send-2'})),
    'Claude Code must make exactly one SendMessage call.');
  assert.equal(await run(receipt,result),'Claude Code must make exactly one SendMessage call.');
  assert.equal(await run(assistant(correct),result),'Claude Code did not confirm delivery.');
});

test('connected chat remembers confirmed sends across restart and retries without consuming the fallback event',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-chat-'));
  const actor={name:'lookout'};
  let now=Date.now();
  const messages:{session:string;text:string}[]=[];
  let failure:string|undefined;
  const open=()=>{
    const queue=new WatchQueue(state,{autoOwnerWake:false});
    // Exercise the real queue, with only host ACL verification and the send transport stubbed.
    t.mock.method(queue,'verifyHooks',async()=>true);
    const delivery=new WatchDelivery(queue,{now:()=>now,retryMs:100,
      sendChat:async (session:string,text:string)=>{messages.push({session,text});return failure;}});
    return {queue,delivery};
  };
  let {queue,delivery}=open();
  t.after(async()=>{await delivery.stop();queue.close();rmSync(state,{recursive:true,force:true});});
  const token='sa_'+'a'.repeat(43);
  queue.installSuperagent({...superagentDefaults,name:actor.name,credential:'fixture',tokenHash:hashSuperagentToken(token),
    tool:'claude',project:'fixture',events:['banner','progress','needs-owner']},now);
  const connectTo=cliDouble(state,{'./superagent-chat.ts':`
    export const claudeChatSender=()=>async (session,text)=>{
      if(text!=='Crucible: connection test')throw Error('Missing connection test');
      if(session!=='first-chat')return 'Claude Code session not found.';
    };
  `},token,state);
  const unknown=connectTo(['superagent','connect','--session','unknown-chat','--json'],actor.name);
  assert.equal(unknown.status,1);
  assert.match(unknown.stderr,/unknown-chat.*session not found/);
  assert.equal(queue.chatRoute(actor.name,now),'fallback');
  const connect=connectTo(['superagent','connect','--session','first-chat','--json'],actor.name);
  assert.equal(connect.status,0,connect.stderr);
  const receipt=JSON.parse(connect.stdout);
  assert.equal(receipt.name,actor.name);
  assert.equal(receipt.session,'first-chat');
  assert.ok(Number.isFinite(Date.parse(receipt.lastDelivery)));
  const rejected=connectTo(['superagent','connect','--session','unknown-chat','--json'],actor.name);
  assert.equal(rejected.status,1);
  const observe=(reason:string,kind:'banner'|'progress'='banner',project='fixture')=>{
    queue.observe({time:new Date(++now).toISOString(),complete:true,active:[],uncertain:[],candidates:[{
      key:reason,event:{kind,project,goal:'goal',ticket:'ticket',reason},
    }]});
    return queue.superagents.snapshot(now).events.find(item=>item.event.reason===reason)!.event.id;
  };
  const id=observe('First event');
  observe('Outside registration','banner','other-project');
  await Promise.all([delivery.pump(),delivery.pump()]);
  assert.equal(messages.length,1);
  assert.equal(messages[0]!.session,'first-chat');
  assert.match(messages[0]!.text,/^Crucible: banner \(event [^)]+\)\nProject: fixture\nGoal: goal\nTicket: ticket\nReason: First event/);
  assert.ok(messages[0]!.text.includes(`event ${id}`));
  assert.ok(messages[0]!.text.includes('crucible superagent claim '+id+' --as lookout'));
  assert.ok(messages[0]!.text.includes('crucible superagent answer '+id+' <decision.json> --as lookout'));

  await delivery.stop();
  queue.close();
  ({queue,delivery}=open());
  await delivery.pump();
  assert.equal(messages.length,1);

  queue.connectSuperagentChat(actor,'second-chat');
  queue.connectSuperagentChat(actor,'second-chat');
  await delivery.pump();
  await delivery.pump();
  assert.equal(messages.length,2);
  assert.equal(messages[1]!.session,'first-chat');
  assert.match(messages[1]!.text,/^Crucible: .*replaced.*\(event [^)]+\)/);

  assert.equal((await queue.wait(actor.name,{actor,timeoutMs:0}))?.id,id);
  const retry=observe('Retry event');
  failure='Message held by permission mode.';
  await delivery.pump();
  assert.equal(messages.length,3);
  assert.equal(messages[2]!.session,'second-chat');
  assert.equal((await queue.wait(actor.name,{actor,timeoutMs:0}))?.id,retry);
  assert.equal(queue.superagents.snapshot(now).events.find(item=>item.event.id===retry)?.status,'pending');
  await delivery.pump();
  assert.equal(messages.length,3);
  now+=100;
  failure=undefined;
  await delivery.pump();
  await delivery.pump();
  assert.equal(messages.length,4);
  assert.deepEqual(messages[3],messages[2]);

  observe('Progress event','progress');
  await delivery.pump();
  assert.equal(messages.length,5);
  assert.match(messages[4]!.text,/^Crucible: progress/);

  queue.register({name:'other-listener'});
  queue.observe({time:new Date(++now).toISOString(),complete:true,active:[],uncertain:[],candidates:[{
    key:'resolved-hold',hold:'resolved-hold',event:{kind:'needs-owner',project:'fixture',goal:'goal',ticket:'ticket',reason:'Open hold'},
  }]});
  assert.equal(queue.chatRoute(actor.name,now),'send');
  assert.equal(queue.acknowledge('other-listener','resolved-hold'),true);
  await delivery.pump();
  assert.equal(messages.length,5);
});
