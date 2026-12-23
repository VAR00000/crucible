import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test,type TestContext} from 'node:test';
import {chatMarked,chatSessionIds} from '../src/contracts/chat-cli.ts';
import {codexChatSender,codexQueueReceipt} from '../src/superagent/codex-chat.ts';
import {allowCopilotChat,copilotChatExtension,copilotChatRoot,copilotChatSender,copilotLiveSessions,deliverCopilotInbox,drainCopilotInbox,
  installCopilotChatExtension} from '../src/superagent/copilot-chat.ts';
import {chatSessionRun} from '../src/superagent/superagent-cli.ts';
import {hashSuperagentToken,superagentDefaults,type SuperagentTool} from '../src/superagent/superagent-queue.ts';
import {WatchDelivery} from '../src/superagent/watch-delivery.ts';
import {isConnectedSuperagentChat,WatchQueue} from '../src/superagent/watch-queue.ts';
import {cliDouble,insideClaudeCode} from './superagent-fixture.ts';

// Cleanups run before the scratch folder is removed, newest first: Windows refuses to delete a folder with an open
// database or a running process in it.
const cleanups=new WeakMap<TestContext,(()=>unknown)[]>();
const defer=(t:TestContext,cleanup:()=>unknown)=>{
  const list=cleanups.get(t);
  if(list)list.push(cleanup);else t.after(cleanup);
};
const scratch=(t:TestContext,prefix:string)=>{
  const root=mkdtempSync(join(tmpdir(),prefix)),list:(()=>unknown)[]=[];
  cleanups.set(t,list);
  t.after(async()=>{
    try{for(const cleanup of list.reverse())await cleanup();}
    finally{rmSync(root,{recursive:true,force:true,maxRetries:5});}
  });
  return root;
};

test('each chat CLI marks its shell commands and names its session (#779)',()=>{
  assert.deepEqual(chatSessionIds({}),[]);
  assert.equal(chatMarked({}),false);
  assert.deepEqual(chatSessionIds({CODEX_THREAD_ID:'thread'}),['thread']);
  assert.deepEqual(chatSessionIds({COPILOT_AGENT_SESSION_ID:'copilot',CLAUDE_CODE_SESSION_ID:'claude'}),['claude','copilot']);
  // Copilot CLI IDs are compared in lowercase, as connect stores them; other CLIs' IDs keep their case.
  assert.deepEqual(chatSessionIds({COPILOT_AGENT_SESSION_ID:'ABC-1',CODEX_THREAD_ID:'Thread'}),['Thread','abc-1']);
  for(const marker of ['CLAUDECODE','CLAUDE_CODE_SESSION_ID','CODEX_THREAD_ID','COPILOT_CLI','COPILOT_AGENT_SESSION_ID'])
    assert.equal(chatMarked({[marker]:'1'}),true,marker);
  // Each chat's retries reuse one run derived from its own session ID, whichever CLI it is.
  const codex=chatSessionRun('lookout',undefined,{CODEX_THREAD_ID:'thread-a'}),copilot=chatSessionRun('lookout',undefined,{COPILOT_AGENT_SESSION_ID:'thread-a'});
  assert.match(codex!,/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(codex,copilot,'the run depends on the session ID only');
  assert.notEqual(codex,chatSessionRun('lookout',undefined,{CODEX_THREAD_ID:'thread-b'}));
  assert.equal(chatSessionRun('lookout','explicit',{CODEX_THREAD_ID:'thread-a'}),'explicit');
  // A Codex chat started inside a Claude Code shell inherits its session ID; the identity's own CLI decides the run.
  const nested={CLAUDE_CODE_SESSION_ID:'outer',CODEX_THREAD_ID:'thread-a'};
  assert.equal(chatSessionRun('lookout',undefined,nested,'codex'),codex);
  assert.equal(chatSessionRun('lookout',undefined,nested,'claude'),chatSessionRun('lookout',undefined,{CLAUDE_CODE_SESSION_ID:'outer'}));
  assert.equal(chatSessionRun('lookout',undefined,{CODEX_THREAD_ID:'thread-a'},'copilot'),undefined);
});

test('the Codex sender queues the full message for the chat thread and checks the receipt (#779)',async t=>{
  const root=scratch(t,'crucible-codex-chat-'),script=join(root,'codex.mjs'),calls=join(root,'calls.jsonl');
  const thread=randomUUID();
  writeFileSync(script,`import {appendFileSync} from 'node:fs';
const [mode,...args]=process.argv.slice(2);
appendFileSync(${JSON.stringify(calls)},JSON.stringify(args)+'\\n');
const thread=args[args.indexOf('--thread')+1];
if(mode==='missing'){process.stderr.write('Error: failed to queue session message: thread/queue/add failed: failed to read thread: no rollout found for thread id '+thread+'\\n');process.exit(1);}
if(mode==='broken'){process.stderr.write('Error: database is locked\\n');process.exit(1);}
// Codex resolves a session name to its thread ID.
const resolved=/^[0-9a-f-]{36}$/.test(thread)?thread:'11111111-1111-1111-1111-111111111111';
process.stdout.write('Queued message 01a2-msg for thread '+(mode==='other'?'00000000-0000-0000-0000-000000000000':resolved)+'.\\n');`);
  // The sender passes only the launcher environment (superagentEnvironment), so the stand-in takes its mode as an argument.
  const send=(mode:string)=>codexChatSender({PATH:process.env.PATH},{executable:process.execPath,args:[script,mode]});
  const text='Crucible: banner (event 1)\nReason: two "quoted" lines';
  assert.equal(await send('ok')('owner chat',text,AbortSignal.timeout(10_000),thread),undefined);
  const [args]=readFileSync(calls,'utf8').trim().split('\n').map(line=>JSON.parse(line) as string[]);
  assert.deepEqual(args,['queue','--thread',thread,'--message',text]);
  assert.equal(await send('other')('owner chat',text,AbortSignal.timeout(10_000),thread),'Codex queued the message for a different thread.');
  assert.equal(await send('missing')('owner chat',text,AbortSignal.timeout(10_000),thread),'Codex session owner chat not found.');
  assert.equal(await send('broken')('owner chat',text,AbortSignal.timeout(10_000),thread),'Codex could not queue the message: database is locked');
  // Without a recorded thread ID, the session name is the thread Codex matches.
  assert.equal(await send('ok')('owner chat',text,AbortSignal.timeout(10_000)),undefined);
  assert.equal(readFileSync(calls,'utf8').trim().split('\n').map(line=>JSON.parse(line) as string[]).at(-1)![2],'owner chat');
  assert.equal(codexQueueReceipt('Queued message m for thread T.\n','t'),undefined,'thread IDs compare case-insensitively');
  assert.match(codexQueueReceipt('Done.\n',thread)!,/did not confirm/);
  assert.equal(await codexChatSender({},{executable:join(root,'missing-codex'),args:[]})('chat',text,AbortSignal.timeout(5_000),thread),'Codex CLI is unavailable.');
});

test('a Copilot chat retry waits for the request the extension already took instead of writing another (#779)',async t=>{
  const home=scratch(t,'crucible-copilot-retry-'),session=randomUUID(),env={COPILOT_HOME:home};
  const live=join(copilotChatRoot(env),'live'),inbox=join(copilotChatRoot(env),'inbox',session);
  mkdirSync(live,{recursive:true});
  writeFileSync(join(live,session+'.json'),JSON.stringify({session,pid:process.pid,at:Date.now()}));
  const send=copilotChatSender(env,10),text='Crucible: banner (event 9)';
  const first=send('chat',text,AbortSignal.timeout(300),session);
  let request:string|undefined;
  while(!(request=readdirSync(inbox).find(name=>name.endsWith('.json'))))await delay(10);
  const id=request.slice(0,-'.json'.length);
  // The extension takes the request but has not answered when the sender gives up.
  renameSync(join(inbox,request),join(inbox,id+'.taken'));
  assert.equal(await first,'Chat send timed out or stopped.');
  const second=send('chat',text,AbortSignal.timeout(5_000),session);
  await delay(100);
  assert.deepEqual(readdirSync(inbox),[id+'.taken'],'no second request');
  writeFileSync(join(inbox,id+'.result.json'),JSON.stringify({sent:true,message:'message-1'}));
  rmSync(join(inbox,id+'.taken'));
  assert.equal(await second,undefined);
  assert.deepEqual(readdirSync(inbox),[]);
});

test('a Copilot inbox request is sent once, answered, and cancelled when nobody takes it (#779, #786)',async t=>{
  const inbox=join(scratch(t,'crucible-copilot-inbox-'),'inbox');
  const sent:unknown[]=[];
  const id=randomUUID(),pending=deliverCopilotInbox(inbox,id,'hello',AbortSignal.timeout(5_000),10);
  await delay(50);
  await drainCopilotInbox(inbox,async request=>{sent.push(request);return 'message-1';});
  await drainCopilotInbox(inbox,async request=>{sent.push(request);return 'message-2';});
  assert.deepEqual(await pending,{sent:true,message:'message-1'});
  assert.deepEqual(sent,[{id,text:'hello'}]);
  const refused=deliverCopilotInbox(inbox,randomUUID(),'hello',AbortSignal.timeout(5_000),10);
  await delay(50);
  await drainCopilotInbox(inbox,async()=>{throw Error('Session is busy');});
  assert.deepEqual(await refused,{sent:false,error:'Session is busy'});
  // A request nobody took before the sender gave up is withdrawn, so it can never arrive later.
  assert.deepEqual(await deliverCopilotInbox(inbox,randomUUID(),'late',AbortSignal.timeout(100),10),{cancelled:true});
  await drainCopilotInbox(inbox,async()=>{throw Error('A withdrawn request was sent');});
  assert.deepEqual(readdirSync(inbox),[]);
});

/** Runs the generated user-level extension under a stand-in Copilot SDK whose session records what it is sent. */
function runCopilotExtension(t:TestContext,home:string,session:string){
  const extension=installCopilotChatExtension({COPILOT_HOME:home});
  assert.equal(extension.path,copilotChatExtension({COPILOT_HOME:home}));
  assert.deepEqual(installCopilotChatExtension({COPILOT_HOME:home}),{path:extension.path,changed:false});
  const sdk=join(extension.path,'..','node_modules','@github','copilot-sdk'),sent=join(home,'sent.jsonl');
  mkdirSync(sdk,{recursive:true});
  writeFileSync(join(sdk,'package.json'),JSON.stringify({name:'@github/copilot-sdk',type:'module',exports:{'./extension':'./extension.js'}}));
  writeFileSync(join(sdk,'extension.js'),`import {appendFileSync} from 'node:fs';
export async function joinSession(){return {sessionId:${JSON.stringify(session.toUpperCase())},
  async send(options){appendFileSync(${JSON.stringify(sent)},JSON.stringify(options)+'\\n');return 'message-'+options.clientTurnId;}};}`);
  const child=spawn(process.execPath,[extension.path],{stdio:['ignore','ignore','pipe'],windowsHide:true});
  let stderr='';
  child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
  const exited=new Promise(resolve=>child.once('exit',resolve));
  defer(t,async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill();await exited;}});
  return {sent,stderr:()=>stderr};
}

test('the Copilot chat extension carries a message into its session with an automation source (#779)',async t=>{
  const home=scratch(t,'crucible-copilot-home-'),session=randomUUID(),env={COPILOT_HOME:home};
  const send=copilotChatSender(env,20);
  assert.match((await send('chat','before',AbortSignal.timeout(5_000),session))!,/not running with the Crucible chat extension/);
  assert.match((await send('chat','no id',AbortSignal.timeout(5_000)))!,/has no session ID/);
  const extension=runCopilotExtension(t,home,session);
  // Every Copilot CLI session loads the extension; it stays idle until its session is a connected chat.
  await delay(2500);
  assert.deepEqual(copilotLiveSessions(env),[],'an unconnected session carries no messages');
  allowCopilotChat(env,session);
  const deadline=Date.now()+20_000;
  while(!copilotLiveSessions(env).includes(session)){
    assert.ok(Date.now()<deadline,'The extension never reported its session. '+extension.stderr());
    await delay(50);
  }
  const text='Crucible: banner (event 7)\nReason: a held ticket';
  assert.equal(await send('chat',text,AbortSignal.timeout(10_000),session),undefined,extension.stderr());
  const [options]=readFileSync(extension.sent,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(options.prompt,text);
  assert.equal(options.source,'automation-crucible','Crucible messages carry no human authority');
  assert.equal(options.mode,'enqueue');
  assert.match(options.clientTurnId,/^[0-9a-f-]{36}$/);
  // Another session's ID is not live, so nothing is sent there.
  assert.match((await send('chat',text,AbortSignal.timeout(5_000),randomUUID()))!,/not running/);
  assert.equal(readdirSync(join(copilotChatRoot(env),'inbox',session)).length,0);
});

const install=(queue:WatchQueue,name:string,tool:SuperagentTool,token:string)=>queue.installSuperagent({...superagentDefaults,name,credential:'fixture',
  tokenHash:hashSuperagentToken(token),tool,project:'fixture',events:['banner']});

test('a Codex chat connects by its thread ID, receives holds and is refused owner commands (#779)',async t=>{
  const state=scratch(t,'crucible-codex-connect-'),queue=new WatchQueue(state,{autoOwnerWake:false}),token='sa_'+'c'.repeat(43);
  defer(t,()=>queue.close());
  install(queue,'lookout','codex',token);
  const thread=randomUUID(),calls=join(state,'codex-calls.jsonl');
  const run=cliDouble(state,{'./codex-chat.ts':`import {appendFileSync} from 'node:fs';
    export const codexChatSender=()=>async(session,text,signal,id)=>{appendFileSync(${JSON.stringify(calls)},JSON.stringify({session,text,id})+'\\n');};`},
  token,state,{CODEX_THREAD_ID:thread,CLAUDECODE:undefined,CLAUDE_CODE_SESSION_ID:undefined});
  const [connected]=insideClaudeCode(state,[run.command(['superagent','connect','--session','codex chat','--json'],'lookout')],{cli:'codex'});
  assert.equal(connected!.status,0,connected!.stderr);
  const receipt=JSON.parse(connected!.stdout);
  assert.deepEqual([receipt.tool,receipt.session,receipt.sessionId],['codex','codex chat',thread]);
  assert.match(connected!.stderr+connected!.stdout,/./);
  assert.deepEqual(JSON.parse(readFileSync(calls,'utf8').trim()),{session:'codex chat',text:'Crucible: connection test. Nothing to do; do not reply, because the sender has already ended.',id:thread});
  // The chat's own Codex process and its thread ID both mark it as the connected chat.
  assert.equal(isConnectedSuperagentChat(state,[thread],true,[]),true);
  assert.equal(isConnectedSuperagentChat(state,[randomUUID()],true,[]),false,'another Codex chat with its own thread');
  const owner=cliDouble(state,{},undefined,state,{CODEX_THREAD_ID:thread,CLAUDECODE:undefined,CLAUDE_CODE_SESSION_ID:undefined});
  const refused=owner(['pause','--intake','goal','0',randomUUID()]);
  assert.equal(refused.status,1,refused.stderr);
  assert.match(refused.stderr,/without --as would act as owner/);
  // Delivery addresses the thread ID through the identity's CLI.
  const messages:{session:string;id?:string}[]=[];
  const delivery=new WatchDelivery(queue,{retryMs:10,sendChat:async(session,_text,_signal,id)=>{messages.push({session,id});return undefined;}});
  defer(t,()=>delivery.stop());
  queue.observe({time:new Date().toISOString(),complete:true,active:[],uncertain:[],candidates:[{
    key:'codex-hold',event:{kind:'banner',project:'fixture',goal:'goal',ticket:'ticket',reason:'Codex hold'}}]});
  await delivery.pump();
  assert.deepEqual(messages,[{session:'codex chat',id:thread}]);
});

test('a Copilot CLI chat connects through its extension and holds reach it by session ID (#779)',async t=>{
  const state=scratch(t,'crucible-copilot-connect-'),home=join(state,'copilot-home'),queue=new WatchQueue(state,{autoOwnerWake:false});
  const token='sa_'+'p'.repeat(43),session=randomUUID();
  defer(t,()=>queue.close());
  install(queue,'lookout','copilot',token);
  // Copilot CLI session IDs are stored in lowercase whatever case the environment uses.
  const env={COPILOT_HOME:home,COPILOT_CLI:'1',COPILOT_AGENT_SESSION_ID:session.toUpperCase(),CLAUDECODE:undefined,CLAUDE_CODE_SESSION_ID:undefined};
  const run=cliDouble(state,{},token,state,env);
  // Before the session loads the extension, connect installs it and says how to load it.
  const early=await run.async(['superagent','connect','--session','copilot chat','--json'],'lookout');
  assert.equal(early.status,1,early.stdout);
  assert.match(early.stderr,/not running with the Crucible chat extension.*copilot --experimental --resume .*Launch extension crucible-chat/s);
  assert.ok(existsSync(copilotChatExtension({COPILOT_HOME:home})));
  const extension=runCopilotExtension(t,home,session);
  const connected=await run.async(['superagent','connect','--session','copilot chat','--json'],'lookout');
  assert.equal(connected.status,0,connected.stderr);
  const receipt=JSON.parse(connected.stdout);
  assert.deepEqual([receipt.tool,receipt.session,receipt.sessionId],['copilot','copilot chat',session]);
  assert.ok(existsSync(join(copilotChatRoot({COPILOT_HOME:home}),'chats',session)),'connect marked the session as a connected chat');
  assert.match(connected.stdout,/Connected|copilot/);
  assert.equal(JSON.parse(readFileSync(extension.sent,'utf8').trim().split('\n')[0]!).prompt,'Crucible: connection test. Nothing to do; do not reply, because the sender has already ended.');
  // Delivery goes through the same extension.
  const delivery=new WatchDelivery(queue,{retryMs:10,env:{...process.env,COPILOT_HOME:home}});
  defer(t,()=>delivery.stop());
  queue.observe({time:new Date().toISOString(),complete:true,active:[],uncertain:[],candidates:[{
    key:'copilot-hold',event:{kind:'banner',project:'fixture',goal:'goal',ticket:'ticket',reason:'Copilot hold'}}]});
  await delivery.pump();
  const prompts=readFileSync(extension.sent,'utf8').trim().split('\n').map(line=>JSON.parse(line).prompt as string);
  assert.equal(prompts.length,2,extension.stderr());
  assert.match(prompts[1]!,/^Crucible: banner \(event [^)]+\)\nProject: fixture[\s\S]*Reason: Copilot hold[\s\S]*--as lookout/);
  // The chat's commands, marked by Copilot CLI, cannot act as owner.
  const refused=cliDouble(state,{},undefined,state,env)(['pause','--intake','goal','0',randomUUID()]);
  assert.equal(refused.status,1,refused.stderr);
  assert.match(refused.stderr,/without --as would act as owner/);
});
