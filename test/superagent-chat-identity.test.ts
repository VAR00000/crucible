import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {readSetupStatus} from '../src/install/setup-status.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {chatIdentities,isConnectedSuperagentChat} from '../src/superagent/watch-queue.ts';
import {cliDouble,fixture,insideClaudeCode,limits} from './superagent-fixture.ts';

// A chat's name is a label the owner gives and changes; the superagent identity is the name Crucible registered (#1043).

/** Two Claude identities, and a chat whose session Claude Code lists as `sessions` says. */
function chats(t:TestContext,sessions:{id:string;name:string}[]|undefined){
  const f=fixture(t),{state,queue}=f,sends=join(state,'sends.jsonl'),tokens:Record<string,string>={};
  for(const name of ['factory','lookout']){
    tokens[name]='sa_'+randomBytes(32).toString('base64url');
    queue.installSuperagent({name,tool:'claude',credential:randomUUID(),tokenHash:hashSuperagentToken(tokens[name]),...limits});
  }
  const modules={'./superagent-chat.ts':`import {appendFileSync} from 'node:fs';
    export const claudeChatSessions=()=>async()=>${JSON.stringify(sessions)};
    export const claudeChatSender=()=>async session=>{appendFileSync(${JSON.stringify(sends)},JSON.stringify(session)+'\\n');};`};
  const chat=(sessionId:string|undefined,identity?:string)=>
    cliDouble(state,modules,identity&&tokens[identity],state,{CLAUDECODE:sessionId&&'1',CLAUDE_CODE_SESSION_ID:sessionId,CRUCIBLE_SUPERAGENT_RUN:undefined});
  const connection=(name:string)=>queue.superagents.registrations().find(item=>item.name===name)!.chat;
  return {...f,tokens,chat,connection,sent:()=>existsSync(sends)?readFileSync(sends,'utf8').trim().split('\n').map(line=>JSON.parse(line)):[]};
}

test('connect finds the chat by its session ID, whatever name it is given (#1043)',t=>{
  const here=randomUUID(),other=randomUUID(),f=chats(t,[{id:other,name:'Old name'},{id:here,name:'Nightwatch'}]);
  const connect=(...args:string[])=>f.chat(here,'factory')(['superagent','connect',...args,'--json'],'factory');
  // No name is needed. The name the chat had before, which another chat has now, and a name copied with Claude Code's ref reach this chat too.
  for(const args of [[],['--session','Old name'],['--session','Nightwatch [72f997]']]){
    const connected=connect(...args);
    assert.equal(connected.status,0,connected.stderr);
    const {name,session,sessionId}=JSON.parse(connected.stdout);
    assert.deepEqual({name,session,sessionId},{name:'factory',session:'Nightwatch',sessionId:here},args.join(' '));
  }
  assert.deepEqual(f.sent(),['Nightwatch','Nightwatch','Nightwatch'],'the connection test never goes to another chat');
});

test('connect asks for a session name only when it cannot find the chat itself (#1043)',t=>{
  const here=randomUUID(),f=chats(t,undefined);
  const unnamed=f.chat(here,'factory')(['superagent','connect'],'factory');
  assert.equal(unnamed.status,1,unnamed.stdout);
  assert.match(unnamed.stderr,/Claude Code's session list could not be read.*--session "<this chat's name>"/s);
  const outside=f.chat(undefined,'factory')(['superagent','connect'],'factory');
  assert.equal(outside.status,1,outside.stdout);
  assert.match(outside.stderr,/from inside the Claude Code chat.*--session "<its name>"/s);
  assert.deepEqual(f.sent(),[]);
  const named=f.chat(here,'factory')(['superagent','connect','--session','Crucible boss','--json'],'factory');
  assert.equal(named.status,0,named.stderr);
  assert.deepEqual([JSON.parse(named.stdout).session,JSON.parse(named.stdout).sessionId],['Crucible boss',here]);
  // The stored name may be an old one that another chat has by now, so reconnecting asks again instead of testing that chat.
  assert.match(f.chat(here,'factory')(['superagent','connect'],'factory').stderr,/could not be read.*--session "<this chat's name>"/s);
  assert.deepEqual(f.sent(),['Crucible boss']);
});

test('a chat reads which identity it is from the list, from setup status and from a refused --as (#1043)',async t=>{
  const here=randomUUID(),f=chats(t,[{id:here,name:'lookout'}]);
  f.queue.connectSuperagentChat({name:'factory'},'lookout',Date.now(),here);
  const list=(sessionId:string|undefined,...args:string[])=>f.chat(sessionId)(['superagent','list',...args]);
  const marked=JSON.parse(list(here,'--json').stdout) as {name:string;chatHere?:boolean}[];
  assert.deepEqual(marked.map(item=>[item.name,item.chatHere]),[['factory',true],['lookout',undefined]]);
  assert.match(list(here).stdout,/^This chat is superagent factory: use --as factory\. A chat's own name is only a label\.\n/);
  assert.doesNotMatch(list(randomUUID()).stdout,/This chat is/);

  // A name that is no identity, and one that is another identity but does not match the credential in use.
  const absent=f.chat(here,'factory')(['superagent','heartbeat'],'Nightwatch');
  assert.equal(absent.status,1);
  assert.match(absent.stderr,/Superagent "Nightwatch" is not installed in the selected state\. This chat is superagent factory: use --as factory\./);
  const mismatched=f.chat(here,'factory')(['superagent','heartbeat'],'lookout');
  assert.equal(mismatched.status,1);
  assert.match(mismatched.stderr,/does not match the registration.*This chat is superagent factory: use --as factory\./s);
  const elsewhere=f.chat(randomUUID(),'factory')(['superagent','heartbeat'],'Nightwatch');
  assert.match(elsewhere.stderr,/is not installed in the selected state\. Installed: factory, lookout\. A chat's own name is not a superagent name\./);

  const status=async(identity?:string,sessionId=here)=>(await readSetupStatus(f.state,undefined,{localAppData:f.state,identity,sessionIds:[sessionId]})).superagent.chat;
  assert.match((await status()).reason,/This chat is superagent factory: use --as factory\./);
  const wrong=await status('lookout');
  assert.equal(wrong.status,'missing');
  assert.match(wrong.reason,/^This chat is superagent factory: use --as factory\./);
  assert.doesNotMatch((await status('lookout',randomUUID())).reason,/This chat is superagent/);
});

test('after /clear the chat is still the identity its process connected as (#1043)',t=>{
  const before=randomUUID(),cleared=randomUUID(),f=chats(t,[{id:before,name:'lookout'},{id:cleared,name:'lookout-2'}]);
  const [connected,listed,refused,again]=insideClaudeCode(f.state,[
    f.chat(before,'factory').command(['superagent','connect','--json'],'factory'),
    f.chat(cleared).command(['superagent','list']),
    f.chat(cleared,'lookout').command(['superagent','connect'],'lookout'),
    f.chat(cleared,'factory').command(['superagent','connect','--json'],'factory')]);
  assert.equal(connected!.status,0,connected!.stderr);
  assert.match(listed!.stdout,/^This chat is superagent factory: use --as factory\./,listed!.stderr);
  assert.match(refused!.stderr,/This chat is superagent factory: use --as factory\..*--confirm lookout/s);
  assert.equal(again!.status,0,again!.stderr);
  assert.deepEqual([f.connection('factory')!.session,f.connection('lookout')],['lookout-2',undefined]);
});

test('an outer, a nested or an earlier chat is not the connected one, though the owner-only guard counts it (#1043)',t=>{
  const {state,queue}=chats(t,undefined),outer={pid:10,identity:'1'},inner={pid:20,identity:'2'},next={pid:30,identity:'3'};
  const entry=({pid,identity}:typeof outer)=>`${pid} ${identity}`,first=randomUUID(),second=randomUUID(),other=randomUUID();
  const guarded=(id:string,...above:typeof outer[])=>isConnectedSuperagentChat(state,[id],true,above);
  // The chat runs below another chat's shell, so both processes are recorded.
  queue.connectSuperagentChat({name:'factory'},'Nightwatch',Date.now(),first,{ancestors:[inner,outer].map(entry),own:entry(inner),live:()=>true});
  assert.deepEqual(chatIdentities(state,[other],[inner,outer]),['factory'],'the same chat after /clear');
  assert.deepEqual(chatIdentities(state,[other],[outer]),[],'the outer chat');
  assert.deepEqual(chatIdentities(state,[other],[next,inner]),[],'a chat nested below it');
  assert.ok(guarded(other,outer)&&guarded(other,next,inner));
  // The nested chat reconnects it with the inherited session ID: it is still the chat above.
  queue.connectSuperagentChat({name:'factory'},'Nightwatch',Date.now(),first,{ancestors:[next,inner,outer].map(entry),own:entry(next),live:()=>true});
  assert.deepEqual(chatIdentities(state,[other],[inner,outer]),['factory']);
  // The owner moves the identity to a new chat while the earlier one stays open.
  queue.connectSuperagentChat({name:'factory'},'Day shift',Date.now(),second,{ancestors:[entry(next)],own:entry(next),live:()=>true});
  assert.deepEqual(chatIdentities(state,[second],[next]),['factory']);
  assert.deepEqual(chatIdentities(state,[first],[inner,outer]),[],'the earlier chat');
  assert.ok(guarded(first,inner,outer));
  // A connection that could not name its process (made from a terminal) leaves no earlier chat in its place.
  queue.connectSuperagentChat({name:'factory'},'Third',Date.now(),other,{ancestors:[],live:()=>true});
  assert.deepEqual(chatIdentities(state,[second],[next]),[]);
});

test('a chat CLI started inside another chat is not that chat, and connects its own identity without asking (#1043)',t=>{
  const here=randomUUID(),thread=randomUUID(),f=chats(t,[{id:here,name:'Nightwatch'}]),token='sa_'+randomBytes(32).toString('base64url');
  f.queue.installSuperagent({name:'codexer',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  f.queue.connectSuperagentChat({name:'factory'},'Nightwatch',Date.now(),here);
  // The nested Codex inherits the Claude Code session ID.
  const nested=cliDouble(f.state,{'./codex-chat.ts':'export const codexChatSender=()=>async()=>undefined;'},token,f.state,
    {CLAUDECODE:'1',CLAUDE_CODE_SESSION_ID:here,CODEX_THREAD_ID:thread,CRUCIBLE_SUPERAGENT_RUN:undefined});
  const [listed,connected,named]=insideClaudeCode(f.state,[nested.command(['superagent','list']),nested.command(['superagent','connect','--json'],'codexer'),
    nested.command(['superagent','list'])],{cli:'codex'});
  assert.doesNotMatch(listed!.stdout,/This chat is/);
  assert.equal(connected!.status,0,connected!.stderr);
  assert.equal(JSON.parse(connected!.stdout).session,thread);
  assert.match(named!.stdout,/^This chat is superagent codexer: use --as codexer\./);
});

test('two Codex chats that share one background process keep their own identities (#1043)',t=>{
  const {state,queue}=fixture(t),threads=[randomUUID(),randomUUID()],sender={'./codex-chat.ts':'export const codexChatSender=()=>async()=>undefined;'};
  const [first,second]=['factory','lookout'].map((name,index)=>{
    const token='sa_'+randomBytes(32).toString('base64url');
    queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
    const run=cliDouble(state,sender,token,state,{CODEX_THREAD_ID:threads[index],CLAUDECODE:undefined,CLAUDE_CODE_SESSION_ID:undefined,CRUCIBLE_SUPERAGENT_RUN:undefined});
    return {connect:run.command(['superagent','connect'],name),list:run.command(['superagent','list'])};
  });
  const [connected,unconnected,joined,...lists]=insideClaudeCode(state,[first!.connect,second!.list,second!.connect,first!.list,second!.list],{cli:'codex'});
  assert.equal(connected!.status,0,connected!.stderr);
  assert.doesNotMatch(unconnected!.stdout,/This chat is/);
  assert.equal(joined!.status,0,joined!.stderr);
  assert.deepEqual(lists.map(list=>list.stdout.split(':')[0]),['This chat is superagent factory','This chat is superagent lookout']);
});

test('both identities of one chat stay known after /clear (#1043)',t=>{
  const before=randomUUID(),cleared=randomUUID(),f=chats(t,[{id:before,name:'Nightwatch'},{id:cleared,name:'Nightwatch'}]);
  const connect=(id:string,name:string,...args:string[])=>f.chat(id,name).command(['superagent','connect',...args],name);
  const results=insideClaudeCode(f.state,[connect(before,'factory'),connect(before,'lookout','--confirm','lookout'),
    connect(cleared,'factory'),f.chat(cleared).command(['superagent','list']),connect(cleared,'lookout')]);
  assert.deepEqual(results.map(result=>result.status),[0,0,0,0,0],results.map(result=>result.stderr).join('\n'));
  assert.match(results[3]!.stdout,/^This chat is superagents factory and lookout:/);
});

test('a chat takes a second identity only on purpose (#1043)',t=>{
  const here=randomUUID(),f=chats(t,[{id:here,name:'lookout'}]);
  const connect=(name:string,...args:string[])=>f.chat(here,name)(['superagent','connect',...args,'--json'],name);
  assert.equal(connect('factory').status,0);
  const refused=connect('lookout');
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/This chat is superagent factory: use --as factory\..*--confirm lookout/s);
  assert.equal(f.connection('lookout'),undefined);
  assert.equal(f.sent().length,1,'nothing is sent for a refused connection');
  assert.match(connect('lookout','--confirm','factory').stderr,/--confirm lookout/,'the confirmation names the identity to add');
  const both=connect('lookout','--confirm','lookout');
  assert.equal(both.status,0,both.stderr);
  // Each identity it already has reconnects without asking again.
  for(const name of ['factory','lookout'])assert.equal(connect(name).status,0);
  assert.match(f.chat(here)(['superagent','list']).stdout,/^This chat is superagents factory and lookout: use --as with the one the work belongs to\./);
});

test('a Codex chat connects without a name and keeps the label it was given (#1043)',t=>{
  const {state,queue}=fixture(t),token='sa_'+randomBytes(32).toString('base64url'),thread=randomUUID();
  queue.installSuperagent({name:'factory',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  const run=cliDouble(state,{'./codex-chat.ts':'export const codexChatSender=()=>async()=>undefined;'},token,state,
    {CODEX_THREAD_ID:thread,CLAUDECODE:undefined,CLAUDE_CODE_SESSION_ID:undefined,CRUCIBLE_SUPERAGENT_RUN:undefined});
  const connect=(...args:string[])=>{
    const result=run(['superagent','connect',...args,'--json'],'factory');
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual([connect().session,connect('--session','Owner chat').session,connect().session],[thread,'Owner chat','Owner chat']);
});
