import './require-harness.ts';
import assert from 'node:assert/strict';
import childProcess, {type ExecFileOptionsWithStringEncoding} from 'node:child_process';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {Context} from '@temporalio/activity';
import {HerdrAdapter,type Invocation} from '../src/agents/herdr.ts';
import {retainTemporalEvidenceReader} from '../src/checks/recovery-evidence.ts';
import {FactoryStore} from '../src/store.ts';
import {claudeSessionLookup,findClaudeSession,parseClaudeSessions,resolveClaudeSession} from '../src/agents/claude-sessions.ts';
import {chatMessage,chatMessageLimit,claudeChatSender} from '../src/superagent/superagent-chat.ts';
import {hashSuperagentToken,superagentDefaults} from '../src/superagent/superagent-queue.ts';
import {WatchDelivery} from '../src/superagent/watch-delivery.ts';
import {connectedChatTerminals} from '../src/runtime/chat-terminals.ts';
import {chatTerminal} from '../src/contracts/chat-cli.ts';
import {isConnectedSuperagentChat,readSuperagentSetup,WatchQueue} from '../src/superagent/watch-queue.ts';
import {cliDouble} from './superagent-fixture.ts';
import {exemptFixtureConsistency} from './suite-consistency.ts';
import {dashboardBanner} from '../src/superagent/watch-events.ts';

test('the built-in Claude sender streams a 60 KB hosted Developer brief and verifies its receipt',async t=>{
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
  let mismatch=false,cheap:boolean|undefined;
  t.mock.method(childProcess,'execFileSync',()=>process.execPath);
  t.mock.method(childProcess,'execFile',(_executable:string,args:string[],options:ExecFileOptionsWithStringEncoding,
    callback:(error:Error|null,stdout:string,stderr:string)=>void)=>{
    assert.ok(args.includes('-p'));
    cheap=args.includes('haiku');
    assert.ok(args.every(arg=>arg.length<100), 'The request must travel outside argv');
    return execute(process.execPath,[script,mismatch?'mismatch':'exact'],options,callback);
  });
  syncBuiltinESMExports();
  const brief='é'.repeat(30*1024-1)+'\r\n';
  assert.equal(Buffer.byteLength(brief),60*1024);
  const session='connected-chat';
  const request=chatMessage({name:'writer',tool:'claude',session,lease:'lease',generation:'generation',attempt:1,seq:1,
    event:{id:'fixture',time:new Date().toISOString(),kind:'remote-writer-request',project:'project',goal:'goal',ticket:'ticket',
      reason:'Write the ticket',remoteWriter:{brief,repositoryUrl:'https://example.test/repo',runBranch:'crucible/run/ticket'}}});
  const send=claudeChatSender({LOCALAPPDATA:root});
  assert.equal(await send(session,request,new AbortController().signal),undefined);
  mismatch=true;
  assert.equal(await send(session,request,new AbortController().signal),'Claude Code SendMessage text did not match the Crucible message.');
  assert.equal(cheap,true);
  // Haiku copies a long text inexactly, so that goes through the owner's default model (#1016).
  mismatch=false;
  assert.equal(await send(session,'x'.repeat(9*1024),new AbortController().signal),undefined);
  assert.equal(cheap,false);
});

test('a banner event carries the dashboard warning text and key into the connected chat',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-chat-banner-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const line='Machine leases unavailable. Run crucible doctor on the machine that runs Crucible.';
  const worker='No Crucible worker is running for this state. Start it with crucible run.';
  const queue=new WatchQueue(state);
  try{
    // The worker is told once it was down for a minute, as the page's bell does.
    for(const age of [61_000,0])
      queue.observe({time:new Date(Date.now()-age).toISOString(),complete:true,active:[],uncertain:[],candidates:[line,worker].map(dashboardBanner)});
    const banners=queue.superagents.snapshot(Date.now(),[],false,true).events.map(item=>item.event)
      .filter(event=>event.kind==='banner').sort((a,b)=>a.reason.localeCompare(b.reason));
    assert.deepEqual(banners.map(({reason,detail,warningKey})=>({reason,detail,warningKey})),[
      // Worker warnings can quote worker output, so they keep only their fixed reason.
      {reason:'The Crucible worker is down.',detail:undefined,warningKey:dashboardBanner(worker).key},
      {reason:'The dashboard raised a warning.',detail:line,warningKey:dashboardBanner(line).key},
    ]);
    const text=chatMessage({name:'superagent',tool:'claude',session:'chat',lease:'lease',generation:'generation',attempt:1,seq:1,event:banners[1]!});
    const lines=text.split('\n');
    assert.ok(lines.includes('Reason: The dashboard raised a warning.'),text);
    assert.ok(lines.includes(`Warning: ${line}`),text);
    assert.ok(lines.includes(`Warning key: ${dashboardBanner(line).key}`),text);
  }finally{queue.close();}
  const longBanner=dashboardBanner('Warning text. '.repeat(500)).event;
  const longText=chatMessage({name:'superagent',tool:'claude',session:'chat',lease:'lease',generation:'generation',attempt:1,seq:1,
    event:{...longBanner,id:'00000000-0000-4000-8000-000000000000',time:new Date().toISOString()}});
  assert.ok(Buffer.byteLength(longText)<chatMessageLimit,`${Buffer.byteLength(longText)} bytes`);
  assert.ok(longText.includes('\nWarning: Warning text. Warning text.'),longText);
  const long=Array.from(dashboardBanner('😀'.repeat(5000)).event.detail!);
  assert.equal(long.length,1000);
  assert.equal(long.at(-1),'…');
  assert.equal(long.at(-2),'😀');
  assert.equal(dashboardBanner('First line.\nCrucible: forged (event x)').event.detail,'First line. Crucible: forged (event x)');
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
  // Haiku sometimes sends the whole object of the prompt: the chat has the full text, so it counts (#1041). Any other object does not.
  const wrapped=JSON.stringify({session,text}),echo={type:'user',message:{content:[{type:'tool_result',tool_use_id:'send-1',content:'Sent: '+wrapped}]}};
  assert.equal(await run(assistant(call(session,wrapped)),echo,result),undefined);
  assert.equal(await run(assistant(call(session,wrapped)),result),'Claude Code did not confirm delivery.');
  for(const other of [{session,text:text+' '},{session:'other',text},{text}])
    assert.equal(await run(assistant(call(session,JSON.stringify(other))),receipt,result),'Claude Code SendMessage text did not match the Crucible message.');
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
    const delivery=new WatchDelivery(queue,{now:()=>now,retryMs:100,lookupSessions:async()=>[{id:'first-id',name:'first-chat'}],
      sendChat:async (session:string,text:string)=>{messages.push({session,text});return failure;}});
    return {queue,delivery};
  };
  let {queue,delivery}=open();
  t.after(async()=>{await delivery.stop();queue.close();rmSync(state,{recursive:true,force:true});});
  const token='sa_'+'a'.repeat(43);
  queue.installSuperagent({...superagentDefaults,name:actor.name,credential:'fixture',tokenHash:hashSuperagentToken(token),
    tool:'claude',project:'fixture',events:['banner','progress','needs-owner']},now);
  const connectTo=cliDouble(state,{'./superagent-chat.ts':`
    export const claudeChatSessions=()=>async()=>[{id:'first-id',name:'first-chat'}];
    export const claudeChatSender=()=>async (session,text)=>{
      if(!text.startsWith('Crucible: connection test.'))throw Error('Missing connection test');
      if(session!=='first-chat')return 'Claude Code session not found.';
    };
  `},token,state,{CLAUDE_CODE_SESSION_ID:undefined});
  const unknown=connectTo(['superagent','connect','--session','unknown-chat','--json'],actor.name);
  assert.equal(unknown.status,1);
  assert.match(unknown.stderr,/unknown-chat.*session not found/);
  assert.equal(queue.chatRoute(actor.name,now),'fallback');
  // A session ID is accepted too; the listing turns it into the session's current name.
  const connect=connectTo(['superagent','connect','--session','first-id','--json'],actor.name);
  assert.equal(connect.status,0,connect.stderr);
  const receipt=JSON.parse(connect.stdout);
  assert.equal(receipt.name,actor.name);
  assert.equal(receipt.session,'first-chat');
  assert.equal(receipt.sessionId,'first-id');
  assert.ok(Number.isFinite(Date.parse(receipt.lastDelivery)));
  // Without --accept-messages, connect leaves Claude Code settings alone and says how to stop the approval prompts.
  assert.equal(receipt.inbound,'unset');
  assert.match(receipt.warning,/approve each Crucible message.*\/config/);
  assert.equal(existsSync(join(state,'claude-config','settings.json')),false);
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
  assert.ok(messages[0]!.text.includes('crucible superagent complete '+id+' --reason "<what you did>" --as lookout'));
  assert.doesNotMatch(messages[0]!.text,/superagent answer/,'a warning takes no answer');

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

// A fake claude executable: a node script that prints fixed stream-json. No real agent CLI starts.
function fakeClaude(t:import('node:test').TestContext,script:string){
  const root=mkdtempSync(join(tmpdir(),'hf-chat-fake-')),file=join(root,'fake-claude.cjs');
  const original=process.env.CRUCIBLE_CONFIG;
  process.env.CRUCIBLE_CONFIG=join(root,'missing.json');
  writeFileSync(file,script);
  const calls:{executable:string;args:string[]}[]=[];
  const execute=childProcess.execFile;
  t.mock.method(childProcess,'execFileSync',()=>process.execPath);
  t.mock.method(childProcess,'execFile',(executable:string,args:string[],options:ExecFileOptionsWithStringEncoding,
    callback:(error:Error|null,stdout:string,stderr:string)=>void)=>{
    calls.push({executable,args});
    return execute(process.execPath,[file,...args],options,callback);
  });
  syncBuiltinESMExports();
  t.after(()=>{
    t.mock.restoreAll();
    syncBuiltinESMExports();
    if(original===undefined)delete process.env.CRUCIBLE_CONFIG;
    else process.env.CRUCIBLE_CONFIG=original;
    rmSync(root,{recursive:true,force:true});
  });
  return {root,calls};
}

test('the Claude sender builds a headless SendMessage call and reads its tool result',async t=>{
  const outcome=join(tmpdir(),`hf-chat-outcome-${process.pid}-${Date.now()}.json`);
  t.after(()=>rmSync(outcome,{force:true}));
  const {root,calls}=fakeClaude(t,`
    const {toolResult,final,delayMs}=JSON.parse(require('node:fs').readFileSync(${JSON.stringify(outcome)},'utf8'));
    const prompt=require('node:fs').readFileSync(0,'utf8');
    const {session,text}=JSON.parse(prompt.slice(prompt.lastIndexOf('\\n')+1));
    if(toolResult==='signed out'){
      console.log(JSON.stringify({type:'result',is_error:true,result:'Not logged in \u00b7 Please run /login'}));
      process.exitCode=1;
    }else if(toolResult==='sent, then failed'){
      const message=text+' Not logged in, please run /login';
      console.log(JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'SendMessage',id:'send',input:{to:session,message}}]}}));
      process.exitCode=1;
    }else setTimeout(()=>{
      for(const row of [
        {type:'assistant',message:{content:[{type:'tool_use',name:'SendMessage',id:'send',input:{to:session,message:text}}]}},
        {type:'user',message:{content:[{type:'tool_result',tool_use_id:'send',content:toolResult}]}},
        {type:'result',is_error:false,result:final},
      ]) console.log(JSON.stringify(row));
    },delayMs);
  `);
  const send=claudeChatSender({LOCALAPPDATA:root});
  const session='Crucible SUPERAGENT',text='Crucible: banner (event fixture)\nReason: unique-message-marker';
  const run=(toolResult:unknown,final='CRUCIBLE_MESSAGE_DELIVERED',{delayMs=0,signal=new AbortController().signal}={})=>{
    writeFileSync(outcome,JSON.stringify({toolResult,final,delayMs}));
    return send(session,text,signal);
  };
  const json=(value:unknown)=>[{type:'text',text:JSON.stringify(value)}];

  assert.equal(await run(json({success:true,message:'Message delivered to inbox.'})),undefined);
  const call=calls.at(-1)!;
  assert.deepEqual(call.args,['-p','--model','haiku','--effort','low','--allowedTools','SendMessage','--tools','SendMessage','--output-format','stream-json','--verbose']);
  assert.ok(!call.args.some(arg=>arg.includes('unique-message-marker')||arg.includes(session)),'The session and message travel on stdin');

  assert.equal(await run(json({success:false,message:"No agent named 'Crucible SUPERAGENT' is reachable. Did you mean: crucible-superagent, Crucible SUPERAGENT 2?"})),
    'Claude Code session Crucible SUPERAGENT not found. Did you mean: crucible-superagent, Crucible SUPERAGENT 2?');
  assert.equal(await run(json({success:false,message:'Inbox closed.'})),'Claude Code SendMessage failed: Inbox closed.');
  // A JSON failure is final even if the model still claims delivery.
  assert.equal(await run(json({success:false})),'Claude Code SendMessage failed.');

  // Non-JSON tool results: known failure wording fails, anything else needs the model's confirmation.
  assert.equal(await run("No agent named 'Crucible SUPERAGENT' is reachable. Did you mean: crucible-chat?"),
    'Claude Code session Crucible SUPERAGENT not found. Did you mean: crucible-chat?');
  assert.equal(await run('Delivered to inbox.'),undefined);
  assert.equal(await run('Delivered to inbox.','The message could not be confirmed.'),'Claude Code did not confirm delivery.');

  // #1034: Haiku often explains itself after the confirmation; its words about a possible hold are not a failure of a send that succeeded.
  const explained='CRUCIBLE_MESSAGE_DELIVERED\n\nThe message is in the inbox. The session has not read it yet, and a delivery notice will follow if that session holds the message because of its permission mode.';
  assert.equal(await run(json({success:true,message:'Message delivered to inbox.'}),explained),undefined);
  assert.equal(await run(json({success:true}),'Message held by permission mode.\nCRUCIBLE_MESSAGE_DELIVERED'),'Message held by permission mode.');
  assert.equal(await run(json({success:true}),'CRUCIBLE_MESSAGE_DELIVERED was not reported.'),'Claude Code did not confirm delivery.');
  // Without a stated success, only the bare confirmation counts.
  assert.equal(await run('Delivered to inbox.',explained),'Message held by permission mode.');

  // #1016: a sender that is not signed in says so instead of only "exited with code 1".
  assert.match(await run('signed out')??'',/^Claude is signed out, so Crucible cannot send messages to the chat\. .*run claude auth login/);
  // A message about signing in that was sent before the CLI failed is not a sign-in failure: a retry could deliver it twice.
  assert.equal(await run('sent, then failed','unused'),'Chat send command exited with code 1.');

  assert.equal(await run(json({success:true}),'CRUCIBLE_MESSAGE_DELIVERED',{delayMs:5_000,signal:AbortSignal.timeout(200)}),
    'Chat send timed out or stopped.');
});

test('a 26 KB hosted Developer request becomes a chat message under 1 KB that names the brief command',()=>{
  const brief='Write the change. '.repeat(1500);
  assert.ok(Buffer.byteLength(brief)>26*1024);
  const long='x'.repeat(400),id='00000000-0000-4000-8000-000000000000',name='n'.repeat(80);
  for(const [project,ticket,runBranch,repositoryUrl] of [['fixture','ticket-1','crucible/run/ticket-1','https://example.test/repo'],[long,long,long,long]] as const){
    const text=chatMessage({name,tool:'claude',session:'chat',lease:'lease',generation:'generation',attempt:1,seq:1,
      event:{id,time:new Date().toISOString(),kind:'remote-writer-request',project,goal:long,ticket,reason:brief,
        remoteWriter:{brief,repositoryUrl,runBranch}}});
    assert.ok(Buffer.byteLength(text)<chatMessageLimit,`${Buffer.byteLength(text)} bytes`);
    assert.ok(!text.includes('Write the change.'));
    assert.ok(text.startsWith(`Crucible: remote-writer-request (event ${id})`));
    assert.ok(text.endsWith(`\ncrucible remote-run brief ${id} --as ${name}`));
    if(project==='fixture')for(const line of ['Project: fixture','Ticket: ticket-1','Run branch: crucible/run/ticket-1','Repository: https://example.test/repo'])
      assert.ok(text.includes(line),line);
  }
});

test('Claude Code session listing is read in one place and tolerates a format change',async t=>{
  assert.deepEqual(parseClaudeSessions(JSON.stringify([{sessionId:'a1',name:'First'},{id:'b2',title:'Second'},{id:'c3'}])),
    [{id:'a1',name:'First'},{id:'b2',name:'Second'}]);
  assert.deepEqual(parseClaudeSessions('[]'),[]);
  assert.equal(parseClaudeSessions('[{"pid":1}]'),undefined);
  assert.equal(parseClaudeSessions('not json'),undefined);
  assert.equal(findClaudeSession([{id:'a',name:'same'},{id:'b',name:'same'}],'same'),undefined);
  assert.deepEqual(findClaudeSession([{id:'a',name:'one'},{id:'b',name:'two'}],'b'),{id:'b',name:'two'});

  const {root,calls}=fakeClaude(t,`console.log(JSON.stringify([{sessionId:'s-1',name:'Renamed chat',kind:'interactive'}]));`);
  assert.deepEqual(await claudeSessionLookup({LOCALAPPDATA:root})(new AbortController().signal),[{id:'s-1',name:'Renamed chat'}]);
  assert.deepEqual(calls.at(-1)!.args,['agents','--json']);
  const lookup=async()=>[{id:'s-1',name:'Renamed chat'}];
  const signal=new AbortController().signal;
  assert.deepEqual(await resolveClaudeSession(lookup,{session:'Old name',sessionId:'s-1'},signal),{name:'Renamed chat'});
  assert.deepEqual(await resolveClaudeSession(lookup,{session:'Old name',sessionId:'gone'},signal),
    {failure:'Claude Code session Old name not found. Ask the superagent to reconnect its chat.'});
  assert.deepEqual(await resolveClaudeSession(async()=>undefined,{session:'Old name',sessionId:'s-1'},signal),{name:'Old name'});
  assert.deepEqual(await resolveClaudeSession(lookup,{session:'Old name',sessionId:null},signal),{name:'Old name'});
});

test('a renamed chat is reached by its session ID, and a vanished one asks for a reconnect',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-chat-rename-'));
  const actor={name:'lookout'};
  let now=Date.now();
  const messages:{session:string;text:string}[]=[];
  let sessions:{id:string;name:string}[]|undefined=[{id:'stable-id',name:'Crucible SUPERAGENT'}];
  let budget:number|undefined;
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.mock.method(queue,'verifyHooks',async()=>true);
  const delivery=new WatchDelivery(queue,{now:()=>now,retryMs:100,budgetMs:10,
    lookupSessions:async()=>sessions,
    sendChat:async (session:string,text:string,signal:AbortSignal)=>{
      messages.push({session,text});
      const started=performance.now();
      await new Promise(resolve=>setTimeout(resolve,50));
      budget=signal.aborted?undefined:performance.now()-started;
    }});
  t.after(async()=>{await delivery.stop();queue.close();rmSync(state,{recursive:true,force:true});});
  queue.installSuperagent({...superagentDefaults,name:actor.name,credential:'fixture',tokenHash:hashSuperagentToken('sa_'+'c'.repeat(43)),
    tool:'claude',project:'fixture',events:['banner']},now);
  assert.deepEqual(queue.connectSuperagentChat(actor,'crucible-superagent',undefined,'stable-id'),
    {name:actor.name,session:'crucible-superagent',sessionId:'stable-id'});
  const observe=(reason:string)=>queue.observe({time:new Date(++now).toISOString(),complete:true,active:[],uncertain:[],candidates:[{
    key:reason,event:{kind:'banner',project:'fixture',goal:'goal',ticket:'ticket',reason},
  }]});
  const log=()=>readFileSync(join(state,'watcher.log'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
    .filter(record=>String(record.event).startsWith('chat-'));

  observe('After rename');
  await delivery.pump();
  assert.equal(messages.length,1);
  assert.equal(messages[0]!.session,'Crucible SUPERAGENT');
  assert.ok(budget!==undefined,'The chat budget is separate from the 10 ms hook budget');
  assert.deepEqual(log().map(({event,session,sessionId})=>({event,session,sessionId})),
    [{event:'chat-delivered',session:'Crucible SUPERAGENT',sessionId:'stable-id'}]);
  // Reconnecting by the new name keeps the same chat instead of replacing it.
  assert.deepEqual(queue.connectSuperagentChat(actor,'Crucible SUPERAGENT',undefined,'stable-id'),
    {name:actor.name,session:'Crucible SUPERAGENT',sessionId:'stable-id'});
  await delivery.pump();
  assert.equal(messages.length,1);

  sessions=[{id:'other-id',name:'Crucible SUPERAGENT'}];
  observe('After the chat closed');
  await delivery.pump();
  assert.equal(messages.length,1);
  const failure=readSuperagentSetup(state,'fixture',['goal']).chatFailures?.get(actor.name);
  assert.equal(failure,'Claude Code session Crucible SUPERAGENT not found. Ask the superagent to reconnect its chat.');
  assert.equal(queue.chatRoute(actor.name,now),'fallback');
  assert.equal(log().at(-1)?.event,'chat-send-failed');
});

test('connect accepts Crucible messages in Claude Code user settings and retries a test message held before the reload',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-chat-inbound-'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const token='sa_'+'c'.repeat(43),config=join(state,'claude-config');
  queue.installSuperagent({...superagentDefaults,name:'lookout',credential:'fixture',tokenHash:hashSuperagentToken(token),
    tool:'claude',project:'fixture'});
  const sends=join(state,'sends.txt');
  writeFileSync(sends,'');
  const connect=(env:NodeJS.ProcessEnv)=>cliDouble(state,{'./superagent-chat.ts':`
    import {appendFileSync,readFileSync} from 'node:fs';
    export const claudeChatSessions=()=>async()=>undefined;
    export const claudeChatSender=()=>async ()=>{
      appendFileSync(${JSON.stringify(sends)},'send\\n');
      if(readFileSync(${JSON.stringify(sends)},'utf8').split('\\n').length===2)return 'Message held by permission mode.';
    };
  `},token,state,{CLAUDE_CODE_SESSION_ID:undefined,...env})(['superagent','connect','--session','chat','--accept-messages','--json'],'lookout');

  mkdirSync(config);
  writeFileSync(join(config,'settings.json'),JSON.stringify({theme:'dark',permissions:{allow:['Bash(git status)']}}));
  const first=connect({});
  assert.equal(first.status,0,first.stderr);
  assert.equal(JSON.parse(first.stdout).inbound,'accept');
  assert.equal(JSON.parse(first.stdout).warning,undefined);
  assert.deepEqual(JSON.parse(readFileSync(join(config,'settings.json'),'utf8')),
    {theme:'dark',permissions:{allow:['Bash(git status)']},crossSessionInbound:'accept'},'other settings are kept');
  assert.equal(readFileSync(sends,'utf8'),'send\nsend\n','a test message held before the reload is sent once more');
  if(process.platform!=='win32'){
    // Private settings stay private, and a symlinked settings file is updated through its link.
    const dotfiles=join(state,'dotfiles.json');
    writeFileSync(dotfiles,JSON.stringify({env:{TOKEN:'x'}}),{mode:0o600});
    rmSync(join(config,'settings.json'));
    symlinkSync(dotfiles,join(config,'settings.json'));
    assert.equal(connect({}).status,0);
    assert.deepEqual(JSON.parse(readFileSync(dotfiles,'utf8')),{env:{TOKEN:'x'},crossSessionInbound:'accept'});
    assert.equal(statSync(dotfiles).mode&0o777,0o600);
    rmSync(join(config,'settings.json'));
  }

  // The owner's explicit choice stays; connect only reports how to accept the messages.
  writeFileSync(join(config,'settings.json'),JSON.stringify({crossSessionInbound:'hold'}));
  const held=connect({});
  assert.equal(held.status,0,held.stderr);
  assert.equal(JSON.parse(held.stdout).inbound,'hold');
  assert.match(JSON.parse(held.stdout).warning,/crossSessionInbound to "hold".*\/config/);
  assert.deepEqual(JSON.parse(readFileSync(join(config,'settings.json'),'utf8')),{crossSessionInbound:'hold'});
  writeFileSync(join(config,'settings.json'),'{ "theme": ');
  const unreadable=connect({});
  assert.equal(unreadable.status,0,unreadable.stderr);
  assert.equal(JSON.parse(unreadable.stdout).inbound,'unreadable');
  assert.equal(readFileSync(join(config,'settings.json'),'utf8'),'{ "theme": ','an unreadable file is never rewritten');
});

test('a reconnect keeps the chat\'s live Claude Code process and an owner command below it is refused (#772)',t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-chat-process-')),queue=new WatchQueue(state),actor={name:'lookout'};
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  queue.installSuperagent({...superagentDefaults,name:actor.name,credential:'fixture',tokenHash:hashSuperagentToken('sa_'+'d'.repeat(43)),tool:'claude'});
  const chat={pid:100,identity:'1000'},stand={pid:200,identity:'2000'},other={pid:300,identity:'3000'};
  const entry=(item:{pid:number;identity:string})=>`${item.pid} ${item.identity}`;
  queue.connectSuperagentChat(actor,'chat',undefined,'chat-id',{ancestors:[entry(chat)]});
  // A reconnect from a detached process, or under a short-lived stand-in, records no process or another one.
  queue.connectSuperagentChat(actor,'chat',undefined,'fake-id',{ancestors:[],live:()=>true});
  queue.connectSuperagentChat(actor,'chat',undefined,'fake-id',{ancestors:[entry(stand)],live:item=>item===entry(chat)});
  assert.equal(isConnectedSuperagentChat(state,['another-id'],true,[chat]),true,'the chat itself, with a changed session ID');
  assert.equal(isConnectedSuperagentChat(state,[],false,[stand,chat]),true,'below a stand-in, markers unset');
  assert.equal(isConnectedSuperagentChat(state,['another-id'],true,[other]),false,'another Claude Code chat with its own ID');
  assert.equal(isConnectedSuperagentChat(state,[],true,[other]),true,'a Claude Code process with its session ID unset');
  assert.equal(isConnectedSuperagentChat(state,[],false,[other]),true,'a Claude Code process with both markers unset');
  assert.equal(isConnectedSuperagentChat(state,[],false,[]),false,'a terminal');
  // Connecting a new chat keeps the previous chat's process while it lives; that chat stays refused.
  const next={pid:400,identity:'4000'};
  queue.connectSuperagentChat(actor,'new-chat',undefined,'new-id',{ancestors:[entry(next)],live:()=>true});
  assert.equal(isConnectedSuperagentChat(state,['chat-id-renewed'],true,[chat]),true,'the previous chat');
  assert.equal(isConnectedSuperagentChat(state,['another-id'],true,[next]),true,'the new chat');
  // Once the chat's process has exited, the next connection drops it.
  queue.connectSuperagentChat(actor,'new-chat',undefined,'new-id',{ancestors:[],live:item=>item!==entry(chat)});
  assert.equal(isConnectedSuperagentChat(state,['another-id'],true,[chat]),false);
  assert.equal(isConnectedSuperagentChat(state,['another-id'],true,[next]),true);
});

/** A connected chat on a fake sender and listing, so a rename is a change of what the listing and the sender accept. */
function renameFixture(t:import('node:test').TestContext,{listing,accepts,fails,refuse=session=>`Claude Code session ${session} not found.`}:
  {listing:()=>{id:string;name?:string;names?:string[]}[]|undefined;accepts:()=>string[];fails?:()=>string|undefined;refuse?:(session:string)=>string}){
  const state=mkdtempSync(join(tmpdir(),'hf-chat-rename-'));
  const actor={name:'lookout'};
  let now=Date.now();
  const sent:string[]=[];
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.mock.method(queue,'verifyHooks',async()=>true);
  const delivery=new WatchDelivery(queue,{now:()=>now,retryMs:100,lookupSessions:async()=>listing(),
    sendChat:async session=>{sent.push(session);return accepts().includes(session)?fails?.():refuse(session);}});
  t.after(async()=>{await delivery.stop();queue.close();rmSync(state,{recursive:true,force:true});});
  queue.installSuperagent({...superagentDefaults,name:actor.name,credential:'fixture',tokenHash:hashSuperagentToken('sa_'+'d'.repeat(43)),
    tool:'claude',project:'fixture',events:['banner']},now);
  const emit=(reason:string)=>queue.observe({time:new Date(++now).toISOString(),complete:true,active:[],uncertain:[],candidates:[{
    key:reason,event:{kind:'banner',project:'fixture',goal:'goal',ticket:'ticket',reason},
  }]});
  const log=()=>readFileSync(join(state,'watcher.log'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  return {queue,delivery,actor,emit,sent,log,tick:(ms:number)=>{now+=ms;return now;},now:()=>now};
}

test('a chat renamed under its session ID is reached under the current name, with one retry when the listing lags',async t=>{
  let current='Old name';
  // The listing's first name field lags the rename; its title field already has the new name.
  const f=renameFixture(t,{listing:()=>parseClaudeSessions(JSON.stringify([{id:'short',sessionId:'stable-id',name:'Old name',
    title:current}])),accepts:()=>[current]});
  f.queue.connectSuperagentChat(f.actor,'Old name',undefined,'stable-id');
  current='New name';
  f.emit('after rename');
  await f.delivery.pump();
  assert.deepEqual(f.sent,['Old name','New name']);
  const records=f.log().filter(record=>String(record.event).startsWith('chat-'));
  assert.deepEqual(records.map(({event,session})=>({event,session})),[{event:'chat-delivered',session:'New name'}]);
  assert.equal(f.queue.chatUnreachableLines().length,0);
  const registration=f.queue.superagents.registrations()[0]!;
  assert.deepEqual({session:registration.chat!.session,failure:registration.chat!.failure},{session:'New name',failure:null});
  // The next event goes straight to the stored current name, without a retry.
  f.emit('second');
  f.tick(1000);
  await f.delivery.pump();
  assert.deepEqual(f.sent.slice(2),['New name']);
});

test('one message without a receipt does not call the chat unreachable, a second one does (portal fault 219)',async t=>{
  let failure:string|undefined='Claude Code did not confirm delivery.';
  const f=renameFixture(t,{listing:()=>[{id:'stable-id',name:'day'}],accepts:()=>['day'],fails:()=>failure});
  f.queue.connectSuperagentChat(f.actor,'day',undefined,'stable-id');
  const reach=()=>f.queue.superagents.registrations(f.now())[0]!.chat!.failure;
  f.emit('first');
  await f.delivery.pump();
  assert.deepEqual([f.sent.length,reach()],[1,null]);
  f.tick(61_000);
  await f.delivery.pump();
  assert.deepEqual([f.sent.length,reach()],[2,failure],'nothing got through for a minute');
  // Any other failure says at once that the chat cannot be reached, and a delivery ends it.
  failure=undefined;f.tick(121_000);
  await f.delivery.pump();
  assert.equal(reach(),null);
  failure='Claude Code SendMessage failed.';f.emit('second');f.tick(1000);
  await f.delivery.pump();
  assert.equal(reach(),failure);
});

test('a listing that already names the renamed chat sends once under the new name',async t=>{
  const f=renameFixture(t,{listing:()=>[{id:'stable-id',name:'New name'}],accepts:()=>['New name']});
  f.queue.connectSuperagentChat(f.actor,'Old name',undefined,'stable-id');
  f.emit('after rename');
  await f.delivery.pump();
  assert.deepEqual(f.sent,['New name']);
  assert.equal(f.queue.superagents.registrations()[0]!.chat!.session,'New name');
});

test('a session the listing no longer knows raises one chat-unreachable banner with the reconnect command and no pick-up escalation',async t=>{
  const f=renameFixture(t,{listing:()=>[{id:'other-id',name:'Other chat'}],accepts:()=>[]});
  f.queue.connectSuperagentChat(f.actor,'Old name',undefined,'unknown-id');
  for(const reason of ['one','two','three'])f.emit(reason);
  for(let attempt=0;attempt<4;attempt++){await f.delivery.pump();f.tick(60*60_000);}
  assert.equal(f.sent.length,0,'The unresolved session is never addressed by its old name');
  const lines=f.queue.chatUnreachableLines();
  assert.equal(lines.length,1);
  assert.match(lines[0]!,/Claude Code session Old name not found\./);
  assert.ok(lines[0]!.includes('crucible superagent connect --as lookout'));
  // The detector turns the line into exactly one banner, however many events missed their pick-up deadline.
  const view={time:new Date(f.now()).toISOString(),complete:true,active:[],uncertain:[],candidates:[dashboardBanner(lines[0]!)]};
  f.queue.observe(view);
  f.queue.observe({...view,time:new Date(f.tick(1000)).toISOString()});
  f.queue.tickSuperagent(f.tick(24*60*60_000));
  const events=f.queue.superagents.snapshot(f.now()).events.map(item=>item.event);
  assert.equal(events.filter(event=>event.kind==='banner'&&event.warningKey==='chat-unreachable:lookout').length,1);
  assert.equal(events.filter(event=>event.kind==='escalation').length,0,'Pick-up deadlines fold into the banner');
});

test('connecting again retargets a notice queued for the chat under its old name',async t=>{
  const f=renameFixture(t,{listing:()=>undefined,accepts:()=>['Third renamed']});
  // The earlier connection recorded no ID, so the reconnect looks like a different chat and queues a replacement notice.
  f.queue.connectSuperagentChat(f.actor,'Old name');
  f.queue.connectSuperagentChat(f.actor,'Third name',undefined,'third-id');
  f.queue.connectSuperagentChat(f.actor,'Third renamed',undefined,'third-id');
  await f.delivery.pump();
  assert.ok(!f.sent.includes('Third name'),'No notice is sent to the name the connected chat has left');
  // The notice for a chat that is gone is dropped after one refusal, not retried against the old name for ever.
  for(let attempt=0;attempt<4;attempt++){f.tick(60*60_000);await f.delivery.pump();}
  assert.equal(f.sent.filter(session=>session==='Old name').length,1);
  assert.equal(f.queue.chatRoute(f.actor.name,f.now()),'connected');
});

test('a chat that becomes reachable again without a reconnect gets a fresh pick-up window instead of a burst of escalations',async t=>{
  let listing=[{id:'other-id',name:'Other chat'}];
  const f=renameFixture(t,{listing:()=>listing,accepts:()=>['New name']});
  f.queue.connectSuperagentChat(f.actor,'Old name',undefined,'stable-id');
  for(const reason of ['one','two','three'])f.emit(reason);
  await f.delivery.pump();
  assert.equal(f.queue.chatUnreachableLines().length,1);
  f.queue.tickSuperagent(f.tick(60*60_000));
  const escalations=()=>f.queue.superagents.snapshot(f.now()).events.filter(item=>item.event.kind==='escalation').length;
  assert.equal(escalations(),0);
  // Claude Code lists the session again under its new name, so the next attempt reaches it without the owner reconnecting.
  listing=[{id:'stable-id',name:'New name'}];
  await f.delivery.pump();
  assert.ok(f.sent.includes('New name'));
  assert.equal(f.queue.chatUnreachableLines().length,0);
  f.queue.tickSuperagent(f.tick(1000));
  assert.equal(escalations(),0,'Events the chat could not receive get a new pick-up window once it is reachable');
});

test('an unreachable chat does not hide a missed pick-up by another superagent that got the same event',async t=>{
  const f=renameFixture(t,{listing:()=>[{id:'other-id',name:'Other chat'}],accepts:()=>[]});
  f.queue.installSuperagent({...superagentDefaults,pickupMs:superagentDefaults.pickupMs*2,name:'helper',credential:'helper',
    tokenHash:hashSuperagentToken('sa_'+'e'.repeat(43)),tool:'claude',project:'fixture',events:['banner']},f.now());
  f.queue.connectSuperagentChat(f.actor,'Old name',undefined,'unknown-id');
  f.emit('shared');
  await f.delivery.pump();
  assert.equal(f.queue.chatUnreachableLines().length,1);
  f.queue.tickSuperagent(f.tick(60*60_000));
  const escalations=f.queue.superagents.snapshot(f.now()).events.map(item=>item.event).filter(event=>event.kind==='escalation');
  assert.deepEqual(escalations.map(event=>event.superagent),['helper']);
});

test('a goal finds the Herdr terminals of the chats that listen to it, and a resumed chat moves with its session',t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-chat-terminal-'));
  assert.deepEqual(connectedChatTerminals(state,'one','goal'),[]);
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  t.after(()=>{queue.close();rmSync(state,{recursive:true,force:true});});
  const install=(name:string,project:string|undefined,fill:string)=>queue.installSuperagent({...superagentDefaults,name,credential:name,
    tokenHash:hashSuperagentToken('sa_'+fill.repeat(43)),tool:'claude',project});
  install('everything',undefined,'a');install('first','one','b');install('second','two','c');
  const connect=(name:string,terminal?:string)=>queue.connectSuperagentChat({name},name+'-chat',undefined,name+'-id',{ancestors:[],terminal});
  connect('everything','t1');connect('first','t2');connect('second');
  assert.deepEqual(connectedChatTerminals(state,'one','goal'),['t2','t1'],'The chat of the project comes before one for all projects');
  assert.deepEqual(connectedChatTerminals(state,'two','goal'),['t1'],'A chat outside Herdr has no terminal');
  queue.noteChatTerminal('first','another-id','t8');
  assert.deepEqual(connectedChatTerminals(state,'one','goal'),['t2','t1'],'Another session never moves the chat');
  queue.noteChatTerminal('first','first-id','t9');
  assert.deepEqual(connectedChatTerminals(state,'one','goal'),['t9','t1']);
  connect('first');
  assert.deepEqual(connectedChatTerminals(state,'one','goal'),['t1'],'A chat reconnected outside Herdr lists nothing');
  assert.equal(chatTerminal({HC_TERMINAL_ID:'t5'}),'t5');
  for(const HC_TERMINAL_ID of [undefined,'','box/t5','--name'])assert.equal(chatTerminal({HC_TERMINAL_ID}),undefined);
});

test('a role worker starts listed under the chat connected to its goal, and starts anyway when the queue cannot be read',async t=>{
  const state=mkdtempSync(join(tmpdir(),'hf-chat-listed-')),store=new FactoryStore(join(state,'factory.sqlite'));
  const queue=new WatchQueue(state,{autoOwnerWake:false});
  let open=true;
  t.after(()=>{if(open)queue.close();store.close();rmSync(state,{recursive:true,force:true});});
  store.registerProject({id:'one',repo:state,target:'main',checks:[]});
  const intake=store.createIntake('one','Build it');
  queue.installSuperagent({...superagentDefaults,name:'lookout',credential:'fixture',tokenHash:hashSuperagentToken('sa_'+'d'.repeat(43)),tool:'claude',project:'one'});
  queue.connectSuperagentChat({name:'lookout'},'chat',undefined,'chat-id',{ancestors:[],terminal:'t7'});
  t.mock.method(Context,'current',()=>({info:{workflowType:'invocationProof'},cancellationSignal:t.signal,heartbeat(){}}));
  const listed:unknown[]=[];
  t.mock.method(HerdrAdapter.prototype,'launch',async(...args:unknown[])=>{listed.push(args[4]);throw Error('launch observed');});
  const {executeInvocation}=await import(new URL('../src/temporal/activities.mjs',import.meta.url).href) as {executeInvocation(invocation:Invocation):Promise<unknown>};
  const start=(project:string)=>{
    const id=randomUUID(),directory=join(state,id);
    mkdirSync(directory);
    const mvpEvidenceReader=retainTemporalEvidenceReader(directory,{state:store.filename,intake:intake.id,project,routeAttempt:'1',address:'127.0.0.1:1'});
    return assert.rejects(executeInvocation({id,directory,cwd:state,executable:process.execPath,args:[],mvpEvidenceReader,
      agent:{role:'developer',name:'Developer · task',task:'task'}}),/launch observed/);
  };
  await start('one');
  await start('two');
  queue.close();open=false;
  writeFileSync(join(state,'watcher','queue.sqlite'),'not a database');
  exemptFixtureConsistency(state,'The fixture deliberately plants a non-database queue.sqlite to prove a worker starts when the queue is unreadable.');
  await start('one');
  assert.deepEqual(listed,[['t7'],[],[]]);
});

const sharedName='Claude Code session lookout not found. 2 open sessions have that name, so no message can pick this chat. Rename one of them with /rename.';

test('a send refused because several chats have the name says how to get out of it (#1043)',async t=>{
  const {root}=fakeClaude(t,`
    const prompt=require('node:fs').readFileSync(0,'utf8'),{session,text}=JSON.parse(prompt.slice(prompt.lastIndexOf('\\n')+1));
    const refusal={success:false,message:"2 agents are named '"+session+"'. Re-send with the ref of the one you mean:\\n  lookout [d58583]\\n  lookout [fcd908]"};
    for(const row of [
      {type:'assistant',message:{content:[{type:'tool_use',name:'SendMessage',id:'send',input:{to:session,message:text}}]}},
      {type:'user',message:{content:[{type:'tool_result',tool_use_id:'send',content:[{type:'text',text:JSON.stringify(refusal)}]}]}},
      {type:'result',is_error:false,result:'The message was not sent.'},
    ])console.log(JSON.stringify(row));`);
  const send=claudeChatSender({LOCALAPPDATA:root});
  assert.equal(await send('lookout','Crucible: test',AbortSignal.timeout(20_000)),sharedName);
});

test('two chats with one name are reported as unreachable with the way out, until one is renamed (#1043)',async t=>{
  const listing=[{id:'stable-id',name:'lookout'},{id:'other-id',name:'lookout'}],unique=(name:string)=>listing.filter(item=>item.name===name).length===1;
  let reads=0;
  const f=renameFixture(t,{listing:()=>{reads++;return listing;},accepts:()=>listing.map(item=>item.name).filter(unique),refuse:()=>sharedName});
  f.queue.connectSuperagentChat(f.actor,'lookout',undefined,'stable-id');
  f.emit('while both have the name');
  await f.delivery.pump();
  assert.equal(reads,1,'no second look for another name: a failed one would count the chat as gone and drop what waits for it');
  assert.match(f.queue.chatUnreachableLines()[0]!,/Superagent lookout chat is unreachable\. .*Rename one of them with \/rename\./);
  listing[0]!.name='Nightwatch';
  f.tick(60*60_000);
  await f.delivery.pump();
  assert.deepEqual(f.queue.chatUnreachableLines(),[]);
  assert.equal(f.queue.superagents.registrations()[0]!.chat!.session,'Nightwatch');
});

test('each chat message names only the commands its event takes, and every question names the list with titles',()=>{
  const text=(event:Record<string,unknown>)=>{
    const message=chatMessage({name:'lookout',tool:'claude',session:'chat',lease:'lease',generation:'generation',attempt:1,seq:1,
      event:{id:'e'.repeat(36),time:'2026-01-15T12:00:00Z',project:'sample',goal:'g'.repeat(36),ticket:'#217',reason:'r'.repeat(400),...event} as never});
    assert.ok(Buffer.byteLength(message)<=1024,`${event.kind}: ${Buffer.byteLength(message)}`);
    return message;
  };
  const list=/Now run crucible superagent resume --as lookout \(it only reads\)\. Then tell the owner the title, question and choices of this event in full, never only an ID\./;
  for(const event of [{kind:'needs-owner'},{kind:'escalation',superagent:'lookout',relatedEvent:'s'.repeat(36)},{kind:'escalation',superagent:'other',relatedEvent:'s'.repeat(36)},
    {kind:'escalation',superagent:'lookout',relatedEvent:'s'.repeat(36),reason:'Pick-up deadline missed.'}])assert.match(text(event),list,JSON.stringify(event));
  // Portal fault 197: a cancelled goal asks nothing.
  assert.doesNotMatch(text({kind:'goal-ended',state:'cancelled',reason:'Goal cancelled.'}),/superagent (?:claim|answer|complete)/);
  // Portal fault 180: the end of a goal that did not deliver leads to Run again.
  const blocked=text({kind:'goal-ended',state:'blocked',reason:'Goal blocked.'});
  assert.match(blocked,/superagent brief .*command for Run again/);
  assert.doesNotMatch(blocked,/superagent answer/);
  assert.match(text({kind:'goal-ended',state:'delivered',reason:'Goal delivered.',commit:'d22e311',verified:true}),/Commit: d22e311\nBuilt, checked and verified[^]*crucible superagent brief e+ --as lookout/);
  assert.doesNotMatch(text({kind:'goal-ended',state:'delivered',reason:'Goal delivered.'}),/verified/);
  assert.match(text({kind:'goal-ended',state:'delivered',reason:'Goal delivered.',asked:'Add names(cart). Then open a pull request.'}),
    /The owner's request was: "Add names\(cart\)\. Then open a pull request\."\nIf the request itself asks for something after its delivery/);
  // Portal fault 119: a budget warning speaks of the request and names the command with its title.
  const line='Cost budget [2026-12-23/abc] Goal 2b105e9c-1 verifier budget reached 80% of its limit. Goal 2b105e9c-1 is held. Goal 2b105e9c-1 verifier budget reached its limit.';
  const budget=text(dashboardBanner(line).event);
  assert.match(budget,/Reason: The request’s verifier budget reached 80% of its limit\./);
  assert.match(budget,/A request is held\./);
  assert.doesNotMatch(budget,/Goal 2b105e9c/);
  assert.match(budget,/for the owner: crucible status --intake 2b105e9c-1 --as lookout/);
});
