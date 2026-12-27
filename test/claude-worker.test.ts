import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {closeSync,existsSync,mkdirSync,mkdtempSync,openSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {inspectWorkerJob} from '../src/platform/windows-job.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {authorizeProviderRetry,ClaudeStream,ClaudeTranscript,claudeModelMatches,claudeTranscriptPath,prepareClaudePlugin,ProviderWaits,providerLimit,runClaudeWorker,waitsForConnection} from '../src/agents/claude-worker.ts';
import {roleResult} from '../src/checks/role-result.ts';
import {ROLE_ASSIGNMENT,ROLE_EVIDENCE} from '../src/checks/invariant-verdict.ts';
import {requestWorkerModelRead} from '../src/agents/worker-model-observation.ts';
import {readNativeRoleCheckpoint} from '../src/agents/native-role-resume.ts';
import type {Invocation} from '../src/agents/herdr.ts';
import {ProviderUsage} from '../src/agents/provider-usage.ts';

const fake=fileURLToPath(new URL('./fixtures/fake-claude.mjs',import.meta.url));
const state=mkdtempSync(join(tmpdir(),'hf-claude-worker-state-')),snapshot=captureInstructions(state);

function fixture(role:'developer'|'verifier'='developer',extra:Partial<Invocation>={},shared?:{cwd:string;config:string}){
 const root=mkdtempSync(join(tmpdir(),'hf-claude-worker-')),cwd=shared?.cwd??join(root,'worktree'),directory=join(root,'invocation'),config=shared?.config??join(root,'claude-home');
 mkdirSync(cwd,{recursive:true});mkdirSync(directory);
 const invocation={id:randomUUID(),directory,cwd,executable:process.execPath,
  args:[fake,'--model','claude-haiku-5-5','--effort','low','--permission-mode','bypassPermissions'],
  stdin:'ROLE PROMPT',backend:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'},instructions:snapshot,
  agent:{role,name:'Dev "one"'},mvpMode:role==='developer'?'change':'review',...extra} as Invocation;
 const records=new Map<string,unknown>();
 return {invocation,records,config,argsFile:join(root,'args.json'),record:(name:string,value:unknown)=>{records.set(name,value);writeFileSync(join(directory,name+'.json'),JSON.stringify(value));}};
}

async function withClaudeHome<T>(config:string,action:()=>T|Promise<T>,extra:Record<string,string>={}):Promise<T>{
 const keys=['CLAUDE_CONFIG_DIR','FAKE_CLAUDE_SCENARIO','FAKE_CLAUDE_ARGS'],saved=keys.map(key=>process.env[key]);
 Object.assign(process.env,{CLAUDE_CONFIG_DIR:config,...extra});
 try{return await action();}
 finally{keys.forEach((key,index)=>{if(saved[index]===undefined)delete process.env[key];else process.env[key]=saved[index];});}
}

async function run(f:ReturnType<typeof fixture>,scenario='complete',sleep?:(ms:number)=>Promise<void>,admitFollowUp?:()=>void,usage?:ProviderUsage){
 const stdout=openSync(join(f.invocation.directory,'stdout.log'),'w'),stderr=openSync(join(f.invocation.directory,'stderr.log'),'w');
 try{await withClaudeHome(f.config,()=>runClaudeWorker(f.invocation,stdout,stderr,f.record,{sleep,admitFollowUp,usage}),{FAKE_CLAUDE_SCENARIO:scenario,FAKE_CLAUDE_ARGS:f.argsFile});}
 finally{closeSync(stdout);closeSync(stderr);}
}

test('a ticket probe stops the Claude process while it is still generating past the token budget',async()=>{
 const f=fixture('verifier');
 const invocation={...f.invocation,readOnlyTicketCheck:true as const,ticketCheckTokenLimit:32};
 await assert.rejects(run({...f,invocation},'probe-budget'),/token budget/i);
 assert.equal(existsSync(f.argsFile+'.continued'),false);
 assert.equal(f.records.has('claude-completion'),false);
});

test('a Claude worker completes only on the final result after background tasks settle and keeps the role contract',async()=>{
 const f=fixture();
 await run(f);
 const launched=JSON.parse(readFileSync(f.argsFile,'utf8'));
 assert.equal(launched.stdin,'ROLE PROMPT');
 assert.equal(launched.cwd.toLowerCase(),f.invocation.cwd.toLowerCase());
 const plugin=join(f.invocation.directory,'claude-plugin');
 assert.deepEqual(launched.args,['--model','claude-haiku-5-5','--effort','low','--permission-mode','bypassPermissions','-p','--output-format','stream-json','--verbose',
  '--session-id',f.invocation.id,'--plugin-dir',plugin,'--add-dir',f.invocation.directory,'--strict-mcp-config','--name','Dev one']);
 assert.deepEqual(roleResult(f.invocation.directory),{candidate:'abc123',summary:'done'},'the interim waiting result is not the role answer');
 const events=readFileSync(join(f.invocation.directory,'stdout.log'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.ok(events.some(event=>event.agentId==='toolu_bg'&&event.data.content==='child report'),'subagent output keeps its parent tool identity');
 assert.deepEqual(f.records.get('native-session'),{id:f.invocation.id,provider:'claude',session:f.invocation.id,version:'2.1.332'});
 const checkpoint=f.records.get('native-checkpoint') as {path:string};
 assert.equal(checkpoint.path,claudeTranscriptPath(f.invocation.id,f.invocation.cwd,{CLAUDE_CONFIG_DIR:f.config}));
 assert.deepEqual({...(f.records.get('claude-completion') as object),completedAt:undefined},
  {version:1,id:f.invocation.id,session:f.invocation.id,provider:'claude',model:'claude-haiku-5-5',effort:'low',completedAt:undefined});
 assert.ok(existsSync(join(f.invocation.directory,'claude-stream.jsonl')),'raw provider evidence is retained separately');
});

test('an admitted sandboxed Claude worker still runs print mode with bypassed prompts under the guard and rejects any other mode',async()=>{
 const f=fixture('developer',{backendAdmitted:true,backendCommand:{executable:process.execPath,args:[]}});
 await run(f);
 assert.equal((roleResult(f.invocation.directory) as {candidate:string}).candidate,'abc123');
 const prompting=fixture('developer',{backendAdmitted:true,backendCommand:{executable:process.execPath,args:[]}});
 prompting.invocation.args[prompting.invocation.args.indexOf('--permission-mode')+1]='default';
 await assert.rejects(run(prompting),/permission mode is default/);
});

test('the factory plugin carries pinned skills and the Claude guard hook bound to this invocation policy',()=>{
 for(const role of ['developer','verifier'] as const){
  const f=fixture(role),plugin=prepareClaudePlugin(f.invocation);
  assert.equal(JSON.parse(readFileSync(join(plugin,'.claude-plugin','plugin.json'),'utf8')).name,'herdr-factory-worker');
  assert.ok(existsSync(join(plugin,'skills','tdd','SKILL.md')));
  const hooks=JSON.parse(readFileSync(join(plugin,'hooks','hooks.json'),'utf8')).hooks;
  const command:string=hooks.PreToolUse[0].hooks[0].command;
  assert.equal(hooks.PreToolUse[0].matcher,'*');
  assert.match(command,/mvp-hook-cli\.(ts|js)" "claude" ".*mvp-guard\/policy\.json"$/);
  assert.ok(!command.includes('\\'),'shell-neutral forward-slash paths');
  const policy=JSON.parse(readFileSync(join(f.invocation.directory,'mvp-guard','policy.json'),'utf8'));
  assert.equal(policy.codeOnlyReview,role==='verifier'?true:undefined);
 }
});

test('a command that a Verifier leaves running cannot hold its verdict; a Developer keeps background commands',async()=>{
 for(const [role,background] of [['verifier','1'],['developer',undefined]] as const){
  const f=fixture(role);await run(f);
  assert.equal(JSON.parse(readFileSync(f.argsFile,'utf8')).background,background,role);
 }
});

test('a transcript that Claude Code shortened is read again, and one of another session is still refused (504)',()=>{
 const session=randomUUID(),path=join(mkdtempSync(join(tmpdir(),'hf-claude-transcript-')),session+'.jsonl');
 const row=(model:string,sessionId=session)=>JSON.stringify({type:'assistant',sessionId,isSidechain:false,effort:'low',message:{model}})+'\n';
 const transcript=new ClaudeTranscript(path,session);
 writeFileSync(path,row('claude-haiku-5-5')+JSON.stringify({type:'user',sessionId:session,message:{content:'a malformed tool call '+'x'.repeat(400)}})+'\n{"type":"assist');
 transcript.capture();assert.equal(transcript.model,'claude-haiku-5-5');
 writeFileSync(path,row('claude-haiku-5-5')+row('claude-sonnet-5-6'));
 transcript.capture();assert.equal(transcript.model,'claude-sonnet-5-6');
 writeFileSync(path,row('claude-haiku-5-5',randomUUID()));
 assert.throws(()=>transcript.capture(),/another session/);
});

test('a Verifier cannot delegate and a same-provider restart resumes the retained transcript',async()=>{
 const first=fixture();await run(first);
 const resume=await withClaudeHome(first.config,()=>readNativeRoleCheckpoint(first.invocation,first.invocation.cwd,'claude'));
 assert.equal(resume?.provider,'claude');assert.equal(resume?.session,first.invocation.id);
 const second=fixture('verifier',{nativeResume:resume},{cwd:first.invocation.cwd,config:first.config});
 await run(second);
 const args=JSON.parse(readFileSync(second.argsFile,'utf8')).args as string[];
 assert.equal(args[args.indexOf('--resume')+1],first.invocation.id);
 assert.ok(!args.includes('--session-id'));
 assert.deepEqual(args.slice(args.indexOf('--disallowedTools'),args.indexOf('--disallowedTools')+2),['--disallowedTools','Agent']);
 assert.equal((second.records.get('native-session') as {session:string}).session,first.invocation.id);
});

test('model observation answers the Runner read request with the configured selection once evidence proves it',async()=>{
 const f=fixture();
 f.invocation.backend={cli:'claude',model:'haiku',reasoning:'low'};
 requestWorkerModelRead(f.invocation.directory,f.invocation.id,'7');
 await run(f);
 const selection=f.records.get('model-selection') as Record<string,unknown>;
 assert.equal(selection.modelId,'haiku');assert.equal(selection.reasoningEffort,'low');
 assert.equal(selection.resolvedModel,'claude-haiku-5-5');assert.equal(selection.request,'7');
});

for(const [scenario,expected] of [
 ['orphaned-task',/background tasks outstanding/],
 ['failed',/turn failed \(error_during_execution\)/],
 ['wrong-model',/started claude-sonnet-5-5, not the configured claude-haiku-5-5/],
 ['wrong-effort',/effort high, not the configured low/],
 ['prompting',/permission mode is default/],
] as const)test(`a Claude worker never completes on ${scenario}`,async()=>{
 const f=fixture();
 await assert.rejects(run(f,scenario),expected);
 assert.equal(f.records.has('claude-completion'),false);
});

test('an answer given while a background task runs is not the final one',()=>{
 const session=randomUUID(),stream=new ClaudeStream(session),accept=(event:object)=>stream.accept(JSON.stringify({session_id:session,...event}));
 const result=(text:string)=>accept({type:'result',subtype:'success',result:text}),tasks=(...ids:string[])=>accept({type:'system',subtype:'background_tasks_changed',tasks:ids.map(task_id=>({task_id}))});
 accept({type:'system',subtype:'init',cwd:'x',model:'m',claude_code_version:'2.1.332',permissionMode:'bypassPermissions'});
 result('interim');tasks('child');
 assert.throws(()=>stream.completion(),/background tasks outstanding: child/);
 tasks();
 assert.throws(()=>stream.completion(),/before completing its assigned turn/,'the interim answer does not come back when the task ends');
 result('final');assert.equal(stream.completion(),'final');
});

test('stream normalization rejects foreign sessions and alias matching never crosses families',()=>{
 const stream=new ClaudeStream(randomUUID());
 stream.accept(JSON.stringify({type:'system',subtype:'init',session_id:randomUUID(),cwd:'x',model:'m',claude_code_version:'2.1.332',permissionMode:'bypassPermissions'}));
 assert.match(stream.error!,/another session/);
 assert.equal(claudeModelMatches('opus','claude-opus-5-5'),true);
 assert.equal(claudeModelMatches('opus','claude-sonnet-5-5'),false);
 assert.equal(claudeModelMatches('claude-opus-5-5','claude-opus-5-5'),true);
 assert.equal(claudeModelMatches(testModel.modelId,`claude-${testModel.modelId}-x`),false);
});

test('a final answer without the JSON result gets one reminder in the same session',async()=>{
 const f=fixture();
 await run(f,'prose');
 assert.deepEqual(roleResult(f.invocation.directory),{candidate:'abc123',summary:'done'});
 assert.ok(f.records.has('claude-format-retry'));
 const second=JSON.parse(readFileSync(f.argsFile,'utf8'));
 assert.equal(second.args[second.args.indexOf('--resume')+1],f.invocation.id,'the reminder resumes the role session');
 assert.match(second.stdin,/only that JSON object/);
});

test('a Claude format reminder waits for spend admission before spawning a second process',async()=>{
 const f=fixture();
 let admissions=0;
 await assert.rejects(run(f,'prose',undefined,()=>{
  admissions++;throw Error('Budget limit reached');
 }),/Budget limit reached/);
 const launched=JSON.parse(readFileSync(f.argsFile,'utf8'));
 assert.equal(launched.args.includes('--resume'),false);
 assert.equal(admissions,1);
});

test('a verdict that skips a supplied invariant gets one reminder for the complete invariants list',async()=>{
 const stdin='GUIDE'+ROLE_ASSIGNMENT+JSON.stringify({role:'verifier',architecture:{invariants:[{index:1,rule:'Amounts are integer cents.'}]}})+ROLE_EVIDENCE+', evidence.';
 const f=fixture('verifier',{stdin});
 await run(f,'invariants');
 assert.deepEqual(roleResult(f.invocation.directory).invariants,[{index:1,status:'held',evidence:'cents only'}]);
 assert.match((f.records.get('claude-format-retry') as {reminder:string}).reminder,/every supplied architecture invariant/);
 const g=fixture('verifier',{stdin:'GUIDE'+ROLE_ASSIGNMENT+JSON.stringify({role:'verifier'})+ROLE_EVIDENCE});
 await run(g,'invariants');
 assert.equal(g.records.has('claude-format-retry'),false,'no invariants supplied, no reminder');
});

test('after its wait a decision turn without a permit ends on its own time; a Verifier waits for its worker (#1137)',{timeout:120_000},async()=>{
 // The real wrapper with nobody to answer it: its activity gave up. The preload shortens the wait for the limit, not the role's time.
 const launch=async(extra:Partial<Invocation>)=>{
  const f=fixture('verifier',{codebaseMemory:false,timeoutMs:15_000,...extra}),{directory,id}=f.invocation,at=(name:string)=>join(directory,name+'.json');
  const preload=join(f.config,'..','short-wait.mjs'),manifest=at('invocation');
  writeFileSync(preload,'const real=setTimeout;globalThis.setTimeout=(run,ms,...rest)=>real(run,ms>=30_000?17_000:ms,...rest);');
  writeFileSync(manifest,JSON.stringify(f.invocation));writeFileSync(at('provider-wait-control'),JSON.stringify({id}));
  const wrapper=spawn(process.execPath,['--import',pathToFileURL(preload).href,fileURLToPath(new URL('../src/invocation-worker.ts',import.meta.url)),manifest],
   {env:{...process.env,CLAUDE_CONFIG_DIR:f.config,FAKE_CLAUDE_SCENARIO:'limit',FAKE_CLAUDE_ARGS:f.argsFile},windowsHide:true,stdio:'ignore'});
  const exited=new Promise<void>(resolve=>wrapper.once('exit',()=>resolve()));
  const ended=()=>Promise.race([exited,delay(60_000,undefined,{ref:false}).then(()=>assert.fail('the wrapper still runs'))]);
  const waitFor=async(name:string)=>{for(const end=Date.now()+60_000;!existsSync(at(name));await delay(50))assert.ok(Date.now()<end,`no ${name}`);};
  return {id,at,ended,waitFor,wrapper};
 };
 const decision=await launch({agent:undefined,decisionRole:'triage'}),verifier=await launch({});
 try{
  await decision.waitFor('provider-wait-ready');
  assert.ok(!existsSync(decision.at('deadline')),'the wait itself, longer than the limit, used none of it');
  await verifier.waitFor('provider-wait-ready');
  await decision.ended();
  assert.ok(existsSync(decision.at('deadline')));
  assert.ok(!existsSync(verifier.at('deadline')));
  writeFileSync(verifier.at('provider-wait-control'),JSON.stringify({id:verifier.id,attempt:1,decision:'resume',expiresAt:Date.now()+60_000}));
  await verifier.ended();
  assert.equal(JSON.parse(readFileSync(verifier.at('result'),'utf8')).exitCode,0);
 }finally{
  for(const {id,at,wrapper} of [decision,verifier])if(wrapper.exitCode===null&&wrapper.signalCode===null){if(existsSync(at('containment')))inspectWorkerJob(id,true);else wrapper.kill();}
 }
});

test('a usage limit waits for the stated reset and continues the same session instead of failing',async()=>{
 const f=fixture(),waited:number[]=[];
 await run(f,'limit',async ms=>{waited.push(ms);assert.ok(f.records.has('provider-wait'),'the wait is recorded before it starts');});
 assert.deepEqual(roleResult(f.invocation.directory),{candidate:'abc123',summary:'done'});
 const wait=f.records.get('provider-wait') as {reason:string;resumeAt:string;attempt:number};
 assert.match(wait.reason,/hit your 5-hour limit/);
 assert.equal(wait.attempt,1);
 assert.equal(waited.length,1);
 assert.ok(waited[0]!>=60_000&&waited[0]!<=6*3600_000,'waits until the reset, bounded');
 assert.ok(f.records.has('provider-wait-ended'));
 const resumed=JSON.parse(readFileSync(f.argsFile,'utf8'));
 assert.equal(resumed.args[resumed.args.indexOf('--resume')+1],f.invocation.id,'the same session continues');
 assert.match(resumed.stdin,/usage limit has reset/);
});

test('a resumed role counts only its own usage, though Claude Code reports the whole session (#1205)',async()=>{
 const own=[{input:7,output:2,cached:0,cacheCreation:1,model:'claude-haiku-5-5'}];
 const first=fixture(),usage=new ProviderUsage('claude');
 await run(first,'cost-state',undefined,undefined,usage);
 assert.deepEqual(usage.samples(),own);
 const path=claudeTranscriptPath(first.invocation.id,first.invocation.cwd,{CLAUDE_CONFIG_DIR:first.config});
 const second=fixture('developer',{nativeResume:{provider:'claude',session:first.invocation.id,path} as Invocation['nativeResume'],
  stdin:'ROLE PROMPT'},{cwd:first.invocation.cwd,config:first.config}),resumed=new ProviderUsage('claude');
 await run(second,'cost-state',undefined,undefined,resumed);
 assert.deepEqual(resumed.samples(),own);
});

test('a ticket whose worker loses the connection waits, tries again and goes on in the same session (#1109)',async()=>{
 const f=fixture(),waited:number[]=[],waits:{offline?:boolean;reason:string;attempt:number}[]=[],retries:unknown[]=[];
 await run(f,'offline',async ms=>{retries.push((f.records.get('provider-retry') as {ended?:true}).ended);waited.push(ms);waits.push(f.records.get('provider-wait') as typeof waits[number]);});
 assert.deepEqual(roleResult(f.invocation.directory),{candidate:'abc123',summary:'done'});
 assert.deepEqual(waited,[60_000,120_000],'soon at first, then less often');
 assert.deepEqual(retries,[undefined,undefined],'the silence is told while Claude Code tries again, before the wait');
 assert.deepEqual(f.records.get('provider-retry'),{id:f.invocation.id,ended:true});
 assert.deepEqual(waits.map(wait=>[wait.offline,wait.attempt]),[[true,1],[true,2]]);
 assert.match(waits[0]!.reason,/^API Error: Connection refused/);
 const resumed=JSON.parse(readFileSync(f.argsFile,'utf8'));
 assert.equal(resumed.args[resumed.args.indexOf('--resume')+1],f.invocation.id,'the same session continues');
 assert.match(resumed.stdin,/^The connection to the provider is back\. Continue the assigned turn/);
});

test('a role whose sign-in has run out waits, and goes on in the same session once it works again',async()=>{
 for(const extra of [{},{agent:undefined,mvpMode:'answer'} as Partial<Invocation>]){
  const f=fixture('verifier',extra),waits:Record<string,unknown>[]=[];
  await run(f,'signed-out',async()=>{
   waits.push(f.records.get('provider-wait') as typeof waits[number]);
   assert.equal(f.records.has('provider-answered'),false,'a try that failed again is no end of the wait');
  });
  assert.deepEqual(waits.map(wait=>[wait.signedOut,wait.offline,wait.attempt,wait.since]),[1,2].map(attempt=>[true,undefined,attempt,waits[0]!.since]));
  assert.match(String(waits[0]!.reason),/401 OAuth token has expired/);
  assert.deepEqual(f.records.get('provider-answered'),{id:f.invocation.id,attempt:2});
  assert.equal(f.records.has('provider-retry'),false,'a refused sign-in is no lost connection');
  const resumed=JSON.parse(readFileSync(f.argsFile,'utf8'));
  assert.equal(resumed.args[resumed.args.indexOf('--resume')+1],f.invocation.id);
  assert.match(resumed.stdin,/^The sign-in to the provider works again\. Continue the assigned turn/);
 }
});

test('a connection that never comes back fails the role in the end, and says why (#1109)',async()=>{
 const f=fixture();let waited=0;
 await assert.rejects(run(f,'unreachable',async ms=>{waited+=ms;}),
  (error:Error)=>error.message==='Claude worker turn failed: API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED).');
 assert.ok(waited>90*60_000&&waited<3*3600_000,`waited ${waited/60_000} min`);
});

test('a planning turn without a connection fails at once: a person waits at the prompt (#1109)',async()=>{
 const f=fixture('developer',{agent:undefined,mvpMode:'answer'} as Partial<Invocation>);
 await assert.rejects(run(f,'unreachable',async()=>assert.fail('no wait')),/Connection refused/);
 assert.equal(f.records.has('provider-wait'),false);
});

test('only a lost connection or a provider that is down is waited out (#1109)',()=>{
 const next=(text:string,waitsForConnection=true)=>new ProviderWaits({waitsForConnection}).next(text);
 // The Codex texts and the two without "API Error:" are what the CLIs said to a provider that answered so, or not at all.
 const offline=['API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED).','API Error: Connection error.',
  'API Error: Unable to connect to API (ENOTFOUND)','API Error: Request timed out.','API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}','API Error: 503 Service Unavailable',
  'Request timed out. No data arrived for more than 5 minutes.','API Error: Connection lost mid-response. The response above may be incomplete.','API Error: Server error mid-response.',
  'stream disconnected before completion: error sending request for url (https://example.invalid/responses)','Connection failed: dns error',
  'unexpected status 503 Service Unavailable: busy, url: https://example.invalid/responses','exceeded retry limit, last status: 503 Service Unavailable',
  'API Error: Repeated 529 Overloaded errors','API Error: The response stalled before a response was produced. Try again.','API Error: The response stopped arriving. Try again.',
  'API Error: Part of the response never arrived. Try again.','API Error: Your computer went to sleep before a response was produced. Try again.',
  'We’re currently experiencing high demand, which may cause temporary errors.','Selected model is at capacity. Please try a different model.'];
 for(const text of offline){
  assert.equal(next(text)?.hold.offline,true,text);
  assert.equal(next(text,false),undefined,'not for a planning turn: '+text);
 }
 for(const text of ['API Error: 400 {"type":"error","error":{"type":"invalid_request_error"}}','API Error: 404 model: not found','Failed to authenticate. API Error: 403 Request not allowed',
  'API Error: 400 {"message":"tool failed: connect ECONNREFUSED 127.0.0.1:5432"}','API Error: Unable to connect to API: Self-signed certificate detected.',
  'stream disconnected before completion: Incomplete response returned, reason: content_filter','API Error: 402 credit balance is too low',
  'unexpected status 404 Not Found: no such model','The tests fail with connect ECONNREFUSED 127.0.0.1:5432',
  'The page says: Not logged in · Please run /login','stream disconnected','Prompt is too long','The test expects 503 on a timeout'])assert.equal(next(text),undefined,text);
});

test('a missing or expired sign-in is waited for by every role until it works again',()=>{
 // What Claude Code 2.1.358 and Codex 0.180.0 said without a sign-in and to a provider that answered 401.
 const codex='Your access token could not be refreshed. Please log out and sign in again.';
 for(const text of ['Not logged in · Please run /login','Failed to authenticate. API Error: 401 OAuth token has expired.','API Error: 401 Invalid authentication credentials',codex,
  'unexpected status 401 Unauthorized: Provided authentication token is expired. Please try signing in again., url: https://example.invalid/responses',
  'stream disconnected before completion: Your authentication token has expired.'])
  assert.equal(new ProviderWaits({waitsForConnection:false}).next(text)?.hold.signedOut,true,text);
 const now=Date.now(),waits=new ProviderWaits({waitsForConnection:true,deadlineAt:()=>now});
 const spell=Array.from({length:40},(_,n)=>waits.next(codex,now+n*60_000)!);
 assert.deepEqual(spell.slice(0,5).map(wait=>wait.ms/60_000),[1,2,4,5,5]);
 assert.equal(spell.at(-1)!.attempt,40,'an owner who sleeps loses no work');
 assert.equal(spell.at(-1)!.since,new Date(now).toISOString(),'all tries are one wait');
 assert.equal(waits.answered(),40);
 assert.equal(waits.answered(),undefined);
 assert.equal(waits.next(codex,now+3600_000)!.since,new Date(now+3600_000).toISOString(),'a sign-in that runs out later is a new wait');
 assert.equal(waits.next('Your access token could not be refreshed because you have since logged out or signed in to another account. Please sign in again.'),undefined,
  'only a new Codex process takes over another account');
});

test('limits and lost connections are counted apart, and no try outlasts the role (#1109)',()=>{
 const offline='API Error: Connection error.',limit="You've hit your 5-hour limit",minutes=(wait?:{ms:number})=>wait&&wait.ms/60_000;
 const role=new ProviderWaits({waitsForConnection:true});
 assert.deepEqual(Array.from({length:8},()=>minutes(role.next(offline))),[1,2,4,5,5,5,5,5]);
 assert.deepEqual(Array.from({length:9},()=>minutes(role.next(limit))),[15,30,60,120,120,120,120,120,undefined]);
 assert.equal(role.next(offline)?.attempt,17,'the receipts have one sequence');
 // A lost connection counts from its first failed try until the provider answers.
 const lost=new ProviderWaits({waitsForConnection:true}),at=Date.UTC(2026,0,1,9),first=lost.next(offline,at)!;
 assert.deepEqual([first.since,lost.next(offline,at+120_000)?.since],[new Date(at).toISOString(),new Date(at).toISOString()]);
 lost.answered();
 assert.equal(lost.next(offline,at+600_000)?.since,new Date(at+600_000).toISOString());
 for(let n=10;n<=24;n++)assert.ok(role.next(offline),String(n));
 assert.equal(role.next(offline),undefined);
 assert.equal(new ProviderWaits({waitsForConnection:false}).next(limit)?.hold.offline,undefined,'a usage limit stays one, for every role');
 const now=Date.now();let ends:number|null=now+30*60_000;
 const bounded=new ProviderWaits({waitsForConnection:true,deadlineAt:()=>ends});
 assert.ok(bounded.next(offline,now));
 assert.ok(bounded.next(offline,now+26*60_000),'the wait itself does not use up the time (#1137)');
 assert.equal(bounded.next(offline,now+27*60_000),undefined,'the owner reads of the connection, not of the time limit');
 ends=now+60*60_000;assert.ok(bounded.next(offline,now+27*60_000),'the limit moved: no wait counts');
 const agent={role:'verifier'} as Invocation['agent'];
 assert.deepEqual([waitsForConnection({agent}),waitsForConnection({decisionRole:'triage'}),waitsForConnection({})],[true,true,false]);
});

test('a stop requested during a Claude provider wait prevents a second launch',async()=>{
 const f=fixture();
 await assert.rejects(run(f,'limit',async()=>{
  f.record('stop-requested',{id:f.invocation.id});
 }),/stopped during a provider wait/);
 assert.equal(JSON.parse(readFileSync(f.argsFile,'utf8')).stdin,'ROLE PROMPT');
});

test('provider retry waits for a fresh permit for the exact invocation and attempt',async()=>{
 const f=fixture(),id=f.invocation.id;
 f.record('provider-wait-control',{id,attempt:1,decision:'resume',expiresAt:Date.now()+60_000});
 let released=false;
 const retry=authorizeProviderRetry(f.invocation,2,f.record).then(()=>{released=true;});
 try{
  assert.deepEqual(f.records.get('provider-wait-ready'),{id,attempt:2});
  await new Promise(resolve=>setTimeout(resolve,150));
  assert.equal(released,false);
  f.record('provider-wait-control',{id,attempt:2,decision:'resume',expiresAt:Date.now()-1});
  await new Promise(resolve=>setTimeout(resolve,150));
  assert.equal(released,false);
  f.record('provider-wait-control',{id,attempt:2,decision:'resume',expiresAt:Date.now()+60_000});
  await retry;
 }finally{
  if(!released){f.record('stop-requested',{id});await retry.catch(()=>{});}
 }
});

test('limit messages give a reset time when they state one',()=>{
 const now=Date.parse('2026-11-27T12:30:00Z');
 assert.equal(providerLimit("You've hit your 5-hour limit · resets 3pm (Europe/Berlin)",now)?.resumeAt,'2026-11-27T14:00:00.000Z');
 assert.equal(providerLimit("You've hit your 5-hour limit · resets 1pm (Europe/Berlin)",now)?.resumeAt,'2026-11-28T12:00:00.000Z','a passed time is tomorrow');
 assert.equal(providerLimit('Claude AI usage limit reached|1795800000',now)?.resumeAt,new Date(1795800000*1000).toISOString());
 assert.deepEqual(providerLimit('Rate limit reached, try later',now),{reason:'Rate limit reached, try later'});
 assert.equal(providerLimit('API error: overloaded',now),undefined);
});

test('Codex limit messages give a reset time too',()=>{
 const now=Date.parse('2026-11-27T12:00:00Z');
 assert.equal(providerLimit("You've hit your usage limit. Try again in 3 hours 10 minutes.",now)!.resumeAt,new Date(now+3*3600_000+10*60_000).toISOString());
 const dated=providerLimit("You've hit your usage limit. Upgrade to Pro, or try again at Nov 28th, 2026 3:45 PM.",now)!;
 assert.equal(new Date(dated.resumeAt!).getTime(),new Date('Nov 28, 2026 3:45 PM').getTime());
 assert.ok(providerLimit("You've hit your usage limit. Try again at 3:45 PM.",now)!.resumeAt);
});

test('a Claude role whose process the system ended counts as vanished; one that ends by itself keeps its failure (#1115)',async()=>{
 for(const [role,scenario] of [['developer','killed'],['verifier','killed'],['developer','killed-waiting']] as const)
  await assert.rejects(run(fixture(role),scenario,undefined,undefined,new ProviderUsage('claude')),
   {code:'ROLE_PROCESS_KILLED',message:/^Claude Code was ended from outside before it gave a result \((SIGKILL|0xC0000005)\)$/});
 // A final review starts again after a vanish too (#1137).
 await assert.rejects(run(fixture('verifier',{finalReviewAttempt:'single'}),'killed'),{code:'ROLE_PROCESS_KILLED'});
 await assert.rejects(run(fixture(),'gave-up'),(error:NodeJS.ErrnoException)=>error.code===undefined&&/exited before completing its assigned turn/.test(error.message));
});

test('a Claude Verifier that ends without a verdict counts as vanished whatever its exit code says; a refusal keeps its own path',async()=>{
 for(const [scenario,code] of [['terminated',143],['gave-up',1]] as const)
  await assert.rejects(run(fixture('verifier'),scenario,undefined,undefined,new ProviderUsage('claude')),
   {code:'ROLE_PROCESS_KILLED',message:`Claude Code ended before it gave a result (exit code ${code})`});
 await assert.rejects(run(fixture('verifier'),'failed'),(error:NodeJS.ErrnoException)=>error.code===undefined&&/^Claude worker turn failed/.test(error.message));
});
