import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomBytes,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {WatchQueue} from '../src/superagent/watch-queue.ts';
import {installSuperagent} from '../src/superagent/superagent-install.ts';
import {allProjects,hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {chatSessionRun,recordOwnerAct} from '../src/superagent/superagent-cli.ts';
import {chatCliAncestors} from '../src/platform/windows-job.ts';
import {loadProject} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {codexPermissionFingerprint} from '../src/agents/codex-permissions.ts';
import {cliDouble,fixture,fixtureGit,insideClaudeCode,limits} from './superagent-fixture.ts';
import {fixtureStates} from './dashboard-fixtures.ts';
import {readWatchAcl,requireHookFixtureRoot,sandboxGroup,watchAcl,watchState} from './watch-fixtures.ts';

const start=Date.UTC(2026,0,15,12);
function hold(queue:WatchQueue,time=start,key='hold',goal='t1',project='sample') {
  queue.observe({time:new Date(time).toISOString(),complete:true,active:[goal],uncertain:[],candidates:[{
    key,stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
    event:{kind:'needs-owner',project,goal,ticket:'#42',reason:'A ticket needs an owner decision.'},
  }]});
  return queue.superagents.snapshot(time).events.find(item=>item.event.goal===goal)!.event.id;
}
function install(queue:WatchQueue,name:string,opts:{project?:string}={}) {
  return queue.installSuperagent({name,tool:'codex',tokenHash:hashSuperagentToken(name),credential:randomUUID(),...limits,...opts},start);
}

const fixtureRepository=(state:string)=>fixtureGit(state).repo;

test('superagent authentication identifies missing and mismatched tokens and missing registrations',t=>{
  const {state,queue}=fixture(t),root=fileURLToPath(new URL('../',import.meta.url));
  const {tokenFile}=installSuperagent(queue,state,root,{name:'lookout',tool:'codex',keepSkill:true,...limits},{LOCALAPPDATA:state});
  const token=readFileSync(tokenFile,'utf8').trim(),wrong='sa_'+randomBytes(32).toString('base64url');
  const copiedTokenFile=join(state,'copied token.txt');
  writeFileSync(copiedTokenFile,token);
  writeFileSync(join(state,wrong),token);
  const args=['superagent','list'];
  const refused=(result:ReturnType<ReturnType<typeof cliDouble>>,message:string)=>{
    assert.equal(result.status,1,result.stderr);
    assert.ok(result.stderr.includes(message),result.stderr);
    assert.ok(!result.stderr.includes(token)&&!result.stdout.includes(token));
    assert.ok(!result.stderr.includes(wrong)&&!result.stdout.includes(wrong));
  };
  for(const [input,message] of [
    [undefined,'CRUCIBLE_SUPERAGENT_TOKEN is not set'],
    ['','CRUCIBLE_SUPERAGENT_TOKEN is set but does not match'],
    [wrong,'CRUCIBLE_SUPERAGENT_TOKEN is set but does not match'],
  ] as const){
    const result=cliDouble(state,{},input)(args,'lookout');
    refused(result,message);
    assert.ok(result.stderr.includes('lookout')&&result.stderr.includes(tokenFile),result.stderr);
  }
  for(const path of [copiedTokenFile,tokenFile]){
    refused(cliDouble(state,{},path)(args,'lookout'),
      `CRUCIBLE_SUPERAGENT_TOKEN contains a file path (${path}). Set it to that file's contents.`);
  }
  rmSync(tokenFile);
  refused(cliDouble(state,{},tokenFile)(args,'lookout'),
    `CRUCIBLE_SUPERAGENT_TOKEN contains a file path (${tokenFile}). Set it to that file's contents.`);
  refused(cliDouble(state,{},undefined)(args,'absent'),'Superagent "absent" is not installed in the selected state');
  const empty=join(state,'empty');
  mkdirSync(empty);
  refused(cliDouble(empty,{},wrong)(args,'lookout'),'Superagent "lookout" is not installed in the selected state');
});

test('superagent owner listing shows each registration token file beside its listening state',t=>{
  const {state,queue}=fixture(t),root=fileURLToPath(new URL('../',import.meta.url));
  const [lookout,backup]=(['lookout','backup'] as const).map(name=>
    installSuperagent(queue,state,root,{name,tool:'codex',keepSkill:true,...limits,listeningMs:60_000},{LOCALAPPDATA:state}));
  queue.superagents.heartbeat({name:'lookout'});
  const run=cliDouble(state,{},undefined),args=['superagent','list'];
  const listing=run(args);
  assert.equal(listing.status,0,listing.stderr);
  const lines=listing.stdout.trim().split(/\r?\n/);
  assert.ok(lines.some(line=>line.startsWith('lookout (codex) listening')&&line.includes(lookout!.tokenFile)),listing.stdout);
  assert.ok(lines.some(line=>line.startsWith('backup (codex) not listening')&&line.includes(backup!.tokenFile)),listing.stdout);
  const json=run([...args,'--json']);
  assert.equal(json.status,0,json.stderr);
  assert.deepEqual(JSON.parse(json.stdout).map(({name,listening,tokenFile}:{name:string;listening:boolean;tokenFile:string})=>
    ({name,listening,tokenFile})),[
    {name:'backup',listening:false,tokenFile:backup!.tokenFile},
    {name:'lookout',listening:true,tokenFile:lookout!.tokenFile},
  ]);
  for(const entry of [lookout!,backup!]){
    const token=readFileSync(entry.tokenFile,'utf8').trim();
    assert.ok(!listing.stdout.includes(token)&&!json.stdout.includes(token));
  }
  const asLookout=cliDouble(state,{},readFileSync(lookout!.tokenFile,'utf8').trim(),state)([...args,'--json'],'lookout');
  assert.equal(asLookout.status,0,asLookout.stderr);
  const scoped=JSON.parse(asLookout.stdout);
  assert.equal(scoped.length,1);
  assert.equal(scoped[0].name,'lookout');
  assert.equal(scoped[0].tokenFile,undefined);
});

test('bare legacy start grants confer no authority and delegation still requires the owner',t=>{
  const {state,queue}=fixture(t),repo=fixtureRepository(state);
  const config=join(repo,'crucible.json'),brief=join(state,'brief.json'),request=join(state,'request.txt');
  const project={id:'sample',repo,target:'main',checks:[{name:'check',executable:process.execPath,args:['-v'],kind:'test' as const}],permissions:{yolo:false}};
  writeFileSync(config,JSON.stringify(project));
  writeFileSync(brief,JSON.stringify({outcome:'Use JSON.',acceptance:['The response is JSON.']}));
  writeFileSync(request,'Use JSON.');
  const file=join(state,'factory.sqlite'),store=new FactoryStore(file);
  store.registerProject(project);
  store.close();
  const token='sa_'+randomBytes(32).toString('base64url');
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits,project:'sample'});
  const legacy=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  try{
    legacy.prepare('UPDATE watch_superagents SET permissions=? WHERE name=?')
      .run(JSON.stringify([...queue.superagents.get('lookout').permissions,'start','configure']),'lookout');
  }finally{legacy.close();}
  const run=cliDouble(state,{'./temporal-delegation.ts':`
    export function processTemporalConsoleTurn(){ throw Error('Unauthorized planning dispatch'); }
    export function delegateSelectedTemporalIntake(){ throw Error('Unauthorized goal dispatch'); }`},token,state);
  for(const args of [['submit',config,brief],['intake',config,request],['delegate','saved','0']]){
    const refused=run(args,'lookout');
    assert.equal(refused.status,1,refused.stdout);
    assert.match(refused.stderr,args[0]==='delegate'?/Missing permission 'owner'/ : /Missing permission 'start'.*sample/s);
  }
  const reader=new FactoryStore(file,{readOnly:true});
  try {assert.deepEqual(reader.intakes(),[]);}
  finally {reader.close();}
});

test('after /clear the window is still the connected chat for the guard and for setup status, which both say why (#42)',t=>{
  const {state,queue}=fixture(t),root=fileURLToPath(new URL('../',import.meta.url));
  installSuperagent(queue,state,root,{name:'superagent',tool:'claude',keepSkill:true,...limits},{LOCALAPPDATA:state});
  const sender=join(state,'chat-sender.mjs'),config=join(state,'chat-config.json');
  writeFileSync(sender,`const [to,message]=process.argv.slice(2),line=value=>process.stdout.write(JSON.stringify(value)+'\\n');
line({type:'assistant',message:{content:[{type:'tool_use',name:'SendMessage',id:'send-1',input:{to,message}}]}});
line({type:'user',message:{content:[{type:'tool_result',tool_use_id:'send-1',content:'Delivered to inbox.'}]}});
line({type:'result',is_error:false,result:'CRUCIBLE_MESSAGE_DELIVERED'});`);
  writeFileSync(config,JSON.stringify({version:1,superagentChatCommand:{executable:process.execPath,args:[sender]}}));
  const before=randomUUID(),cleared=randomUUID(),chatEnv={CRUCIBLE_CONFIG:config,CLAUDECODE:'1'};
  const at=(sessionId:string)=>cliDouble(state,{},undefined,state,{...chatEnv,CLAUDE_CODE_SESSION_ID:sessionId});
  // One Claude Code process runs every command: the connection, then the same window after /clear (a new session ID).
  const [connected,sameSession,statusCleared,statusBefore,refused]=insideClaudeCode(state,[
    at(before).command(['superagent','connect','--session','owner-chat','--json'],'superagent'),
    at(before).command(['superagent','permissions','superagent','--grant','amend']),
    at(cleared).command(['setup','status','--json']),
    at(before).command(['setup','status','--json']),
    at(cleared).command(['superagent','permissions','superagent','--grant','amend'])]);
  assert.equal(connected!.status,0,connected!.stderr);
  // The recorded process matches before and after /clear, so the guard refuses both, and setup status agrees for both.
  for(const status of [statusCleared!,statusBefore!]){
    assert.equal(status.status,0,status.stderr);
    const agent=JSON.parse(status.stdout).superagent.agents.find((item:{name:string})=>item.name==='superagent');
    assert.equal(agent.chatHere,true,status.stderr);
    assert.equal(agent.chatMatch,'process');
  }
  assert.equal(sameSession!.status,1);
  assert.match(sameSession!.stderr,/counts as the connected chat of superagent.*same .*process.*After \/clear the window is still the connected chat.*owner runs it in their own terminal/s);
  assert.equal(refused!.status,1);
  assert.match(refused!.stderr,/without --as would act as owner/);
  assert.match(refused!.stderr,/counts as the connected chat of superagent.*process ancestry.*owner runs it in their own terminal/s);
  assert.ok(!queue.superagents.get('superagent').permissions.includes('amend'));
  // A window with no recorded process match and another session ID is another chat, reported as elsewhere by status and allowed by the guard.
  const [elsewhere]=insideClaudeCode(state,[at(cleared).command(['setup','status','--json'])]);
  assert.equal(JSON.parse(elsewhere!.stdout).superagent.agents.find((item:{name:string})=>item.name==='superagent').chatHere,false);
  const owner=at(cleared)(['superagent','permissions','superagent','--grant','amend']);
  assert.equal(owner.status,0,owner.stderr);
});

test('owner can connect using the stored credential and marked chats cannot dispatch as owner',t=>{
  const {state,queue}=fixture(t),root=fileURLToPath(new URL('../',import.meta.url));
  const {tokenFile}=installSuperagent(queue,state,root,{name:'superagent',tool:'claude',keepSkill:true,...limits},{LOCALAPPDATA:state});
  const token=readFileSync(tokenFile,'utf8').trim();
  const sessionId=randomUUID();
  // The connection test message goes through a fixture chat command that confirms delivery to the named session.
  const sender=join(state,'chat-sender.mjs'),config=join(state,'chat-config.json');
  writeFileSync(sender,`const [to,message]=process.argv.slice(2),line=value=>process.stdout.write(JSON.stringify(value)+'\\n');
line({type:'assistant',message:{content:[{type:'tool_use',name:'SendMessage',id:'send-1',input:{to,message}}]}});
line({type:'user',message:{content:[{type:'tool_result',tool_use_id:'send-1',content:'Delivered to inbox.'}]}});
line({type:'result',is_error:false,result:'CRUCIBLE_MESSAGE_DELIVERED'});`);
  writeFileSync(config,JSON.stringify({version:1,superagentChatCommand:{executable:process.execPath,args:[sender]}}));
  const chatEnv={CRUCIBLE_CONFIG:config,CLAUDECODE:undefined};
  const run=cliDouble(state,{},undefined,state,{...chatEnv,CLAUDE_CODE_SESSION_ID:sessionId});
  // The chat connects from its own Claude Code process, which the connection records (#772). Its commands that unset or
  // change Claude Code's markers are still refused, and so is any Claude Code process with no session ID.
  const unmarked={...chatEnv,CLAUDE_CODE_SESSION_ID:undefined};
  const [connected,...chatCommands]=insideClaudeCode(state,[run.command(['superagent','connect','--session','owner-chat','--json'],'superagent'),
    ...[unmarked,{...unmarked,CLAUDECODE:'1',CLAUDE_CODE_SESSION_ID:randomUUID()}].flatMap(env=>[
      cliDouble(state,{},undefined,state,env).command(['intake','unused.json','unused.txt']),
      cliDouble(state,{},undefined,state,env).command(['pause','--intake','goal','0',randomUUID()])])]);
  assert.equal(connected!.status,0,connected!.stderr);
  for(const refused of chatCommands){
    assert.equal(refused.status,1,refused.stderr);
    assert.match(refused.stderr,/would act as owner/);
  }
  const [stripped,other]=insideClaudeCode(state,[cliDouble(state,{},undefined,state,unmarked).command(['intake','unused.json','unused.txt']),
    cliDouble(state,{},undefined,state,{...unmarked,CLAUDECODE:'1',CLAUDE_CODE_SESSION_ID:randomUUID()}).command(['intake','unused.json','unused.txt'])],{native:true});
  assert.match(stripped!.stderr,/would act as owner/);
  assert.doesNotMatch(other!.stderr,/would act as owner/);
  assert.deepEqual({...JSON.parse(connected!.stdout),lastDelivery:undefined},{name:'superagent',tool:'claude',session:'owner-chat',sessionId,lastDelivery:undefined});
  assert.ok(!connected!.stdout.includes(token));
  const protectedConnect=cliDouble(state,{},undefined,state,{CRUCIBLE_SUPERAGENT_NAME:'other'})(
    ['superagent','connect','--session','replacement'],'superagent');
  assert.equal(protectedConnect.status,1,protectedConnect.stderr);
  assert.match(protectedConnect.stderr,/token is not set/i);
  const intake=(marker:Record<string,string|undefined>)=>cliDouble(state,{},undefined,state,
    {...chatEnv,CLAUDE_CODE_SESSION_ID:undefined,...marker})(['intake','unused.json','unused.txt']);
  for(const marker of [{CRUCIBLE_SUPERAGENT_NAME:'superagent'},{CLAUDE_CODE_SESSION_ID:sessionId}]){
    const refused=intake(marker);
    assert.equal(refused.status,1,refused.stderr);
    assert.match(refused.stderr,/would act as owner/);
  }
  // Another Claude Code chat may act as owner while the connected chat's session ID is known.
  assert.doesNotMatch(intake({CLAUDECODE:'1',CLAUDE_CODE_SESSION_ID:randomUUID()}).stderr,/would act as owner/);
  // Goal control, hold answers and permission changes are owner-only too. A "yes" typed in the connected chat cannot
  // lift that: the same chat with its credentials unset is refused, and the refusal is logged (#767).
  const owner=(args:string[],marker:Record<string,string|undefined>)=>cliDouble(state,{},undefined,state,
    {...chatEnv,CLAUDE_CODE_SESSION_ID:undefined,...marker})(args);
  const decision=join(state,'ruling.json');
  writeFileSync(decision,JSON.stringify({decision:'A stub counts as the failing run.',reason:'The owner ruled in the chat.'}));
  for(const args of [['amend','--intake','goal','0',randomUUID(),decision,'capture'],['pause','--intake','goal','0',randomUUID()],
    ['resume','--intake','goal','0',randomUUID()],['cancel','--intake','goal'],['narrow','--intake','goal','capture'],['delegate','goal','0'],
    ['superagent','answer','event',decision],['superagent','permissions','superagent','--grant','amend'],['superagent','remove','superagent'],
    ['superagent','scope','superagent','--project','sample'],['env','check','staging','--yes'],
    // Another launcher runs with the identity's token and lifts a waking pause (#1090).
    ['superagent','install','superagent','--tool','claude','--launcher',process.execPath]]){
    const refused=owner(args,{CLAUDE_CODE_SESSION_ID:sessionId});
    assert.equal(refused.status,1,args.join(' '));
    assert.match(refused.stderr,/without --as would act as owner, and a connected superagent chat cannot act as owner/,args.join(' '));
    // Another Claude Code chat still acts as owner. Permission changes are checked separately below so they keep the fixture.
    if(args[0]!=='superagent'||args[1]==='answer'||args[1]==='install')
      assert.doesNotMatch(owner(args,{CLAUDECODE:'1',CLAUDE_CODE_SESSION_ID:randomUUID()}).stderr,/would act as owner/,args.join(' '));
  }
  // Refreshing the skills, or installing a superagent that does not exist yet, stays possible from the chat.
  for(const args of [['superagent','install','superagent','--tool','claude'],['superagent','install','another','--tool','claude','--launcher','relative']])
    assert.doesNotMatch(owner(args,{CLAUDE_CODE_SESSION_ID:sessionId}).stderr,/would act as owner/,args.join(' '));
  assert.ok(queue.superagents.isSuperagent('superagent'));
  assert.ok(!queue.superagents.get('superagent').permissions.includes('amend'));
  const granted=owner(['superagent','permissions','superagent','--grant','amend'],{CLAUDECODE:'1',CLAUDE_CODE_SESSION_ID:randomUUID()});
  assert.equal(granted.status,0,granted.stderr);
  assert.ok(queue.superagents.get('superagent').permissions.includes('amend'));
  const refusals=queue.superagents.snapshot().log.filter(entry=>entry.superagent==='owner'&&entry.reason==='Refused in a connected superagent chat');
  for(const action of ['intake','amend','pause','resume','cancel','narrow','delegate','superagent answer','superagent permissions','superagent remove','superagent scope','env check','superagent install'])
    assert.ok(refusals.some(entry=>entry.action===action&&entry.result==='refused'),action);
  // A chat connected without its session ID cannot be told apart, so every Claude Code process is refused.
  // That holds for a new chat name and for reconnecting the same chat, which must drop the earlier ID.
  for(const session of ['owner-chat','unidentified-chat']){
    const unidentified=cliDouble(state,{},undefined,state,{...chatEnv,CLAUDE_CODE_SESSION_ID:undefined})(
      ['superagent','connect','--session',session,'--json'],'superagent');
    assert.equal(unidentified.status,0,unidentified.stderr);
    for(const marker of [{CLAUDECODE:'1'},{CLAUDE_CODE_SESSION_ID:randomUUID()}]){
      const refused=intake(marker);
      assert.equal(refused.status,1,refused.stderr);
      assert.match(refused.stderr,/would act as owner/,session);
    }
  }
  // An owner terminal outside Claude Code still acts as owner. The suite can itself run inside a Claude Code session.
  if(!chatCliAncestors(process.pid).length)assert.doesNotMatch(intake({}).stderr,/would act as owner/);
});

test('the owner changes an installed identity\'s scope in place and keeps its token, grants, chat and history',t=>{
  const {state,queue}=fixture(t);
  install(queue,'lookout');
  const before=queue.superagents.credential('lookout'),token=queue.list().length&&queue.superagents.credential('lookout').token_hash;
  queue.superagents.permissions('lookout',['amend'],[]);
  const permissions=queue.superagents.get('lookout').permissions;
  // The owner is pointed at the supported command, whatever route they tried first.
  assert.throws(()=>queue.unregister('lookout'),/crucible superagent scope/);
  assert.throws(()=>queue.register({name:'lookout',project:'sample'}),/already registered.*crucible superagent scope lookout/);
  assert.throws(()=>installSuperagent(queue,state,'',{name:'lookout',tool:'codex',project:'sample',...limits}),/crucible superagent scope lookout/);
  hold(queue,start,'other','t-other','other');
  hold(queue,start+1,'mine','t-mine','sample');
  const scope=queue.changeSuperagentScope('lookout',{project:'sample'},start+2);
  assert.equal(scope.project,'sample');
  assert.equal(queue.list().find(item=>item.name==='lookout')!.project,'sample');
  assert.equal(queue.superagents.credential('lookout').token_hash,token);
  assert.equal(queue.superagents.credential('lookout').credential,before.credential);
  assert.deepEqual(queue.superagents.get('lookout').permissions,permissions);
  assert.ok(permissions.includes('amend'));
  assert.ok(queue.superagents.snapshot(start+3).log.some(entry=>entry.action==='change scope'&&entry.reason==='lookout'&&/project all.* -> project sample/.test(entry.decision??'')));
  // The wait registration reads only the new scope; widening again offers the other project's open hold.
  const seen=(name:string)=>queue.superagents.snapshot(start+4).events.filter(item=>item.event.goal===name).length;
  assert.equal(seen('t-other'),1);
  queue.changeSuperagentScope('lookout',{project:null,events:['needs-owner']},start+5);
  const widened=queue.list().find(item=>item.name==='lookout')!;
  assert.equal(widened.project,undefined);
  assert.deepEqual(widened.events,['needs-owner','escalation']);
  assert.throws(()=>queue.changeSuperagentScope('nobody',{project:'x'}),/No superagent is installed/);
  assert.throws(()=>queue.changeSuperagentScope('lookout',{events:['nonsense' as never]}),/Choose watcher events/);
});

test('narrowing an identity\'s scope releases its claims and offers outside the new scope',async t=>{
  const {state,queue}=fixture(t);
  install(queue,'lookout');
  install(queue,'helper');
  const holds=[['other','t-other','other'],['offered','t-offered','other'],['mine','t-mine','sample']] as const;
  queue.observe({time:new Date(start).toISOString(),complete:true,active:holds.map(item=>item[1]),uncertain:[],candidates:holds.map(([key,goal,project])=>({
    key,stable:true,hold:'H2',outcome:'capture',holdType:'ticket' as const,event:{kind:'needs-owner' as const,project,goal,ticket:'#42',reason:'A ticket needs an owner decision.'}}))});
  const id=(goal:string)=>queue.superagents.snapshot(start).events.find(item=>item.event.goal===goal)!.event.id;
  const [other,offered,mine]=[id('t-other'),id('t-offered'),id('t-mine')];
  const run=randomUUID(),actor={name:'lookout',run};
  queue.superagents.claim(other,actor,start+3);
  // A delivery offered to a running wake must not survive the narrowing either, or it replays once that wake ends.
  const db=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  db.prepare(`UPDATE watch_superagent_deliveries SET offered_run=? WHERE name='lookout' AND seq=(SELECT seq FROM watch_events WHERE id=?)`).run(randomUUID(),offered);
  db.close();
  queue.changeSuperagentScope('lookout',{project:'sample'},start+4);
  // The claim on another project's hold is released, so another identity can answer it at once.
  assert.equal(queue.superagents.event(other).work?.claim_name??null,null);
  assert.equal(queue.superagents.claim(other,{name:'helper',run:randomUUID()},start+5).name,'helper');
  for(const id of [other,offered])assert.throws(()=>queue.superagents.claim(id,{name:'lookout',run},start+6),/outside this superagent’s scope/);
  assert.equal((await queue.wait('lookout',{timeoutMs:0}))?.id,mine);
  // Later reads (pick-up escalations included) stay inside the new scope.
  for(let event;(event=await queue.wait('lookout',{timeoutMs:0}));)assert.equal(event.project,'sample');
});

test('narrowing an identity\'s events drops its queued holds',async t=>{
  const {queue}=fixture(t);
  // A hold open before install is queued for the identity, ahead of its cursor.
  hold(queue,start,'mine','t-mine','sample');
  install(queue,'lookout');
  queue.changeSuperagentScope('lookout',{events:['goal-ended']},start+1);
  assert.equal(await queue.wait('lookout',{timeoutMs:0}),undefined);
});

test('widening an identity\'s scope offers open holds it had already passed, and it can claim them',async t=>{
  const {queue}=fixture(t);
  install(queue,'lookout',{project:'sample'});
  const now=Date.now(),other=hold(queue,now,'other','t-other','other');
  // The identity reads past the other project's hold while it is out of scope.
  assert.equal(await queue.wait('lookout',{timeoutMs:0}),undefined);
  queue.changeSuperagentScope('lookout',{project:null},now+1);
  assert.equal((await queue.wait('lookout',{timeoutMs:0}))?.id,other);
  assert.equal(queue.superagents.claim(other,{name:'lookout',run:randomUUID()},now+2).name,'lookout');
});

test('owner authority is separate from the listening scope: narrowing keeps it, and owner authority outside the scope is granted (public #84)',t=>{
  const {queue}=fixture(t);
  install(queue,'lookout');
  queue.superagents.permissions('lookout',['owner'],[],{project:'other'});
  assert.equal(queue.changeSuperagentScope('lookout',{project:'sample'}).project,'sample');
  assert.deepEqual(queue.superagents.get('lookout').ownerProjects,['other']);
  queue.superagents.permissions('lookout',['owner'],[],undefined);
  assert.deepEqual(queue.superagents.get('lookout').ownerProjects,['other','*']);
  assert.equal(queue.changeSuperagentScope('lookout',{goal:'g1'}).goal,'g1');
});

test('a project start grant fences branch switches before admission and pins the policy passed to Temporal',t=>{
  const {state,queue}=fixture(t),{repo,git}=fixtureGit(state);
  const config=join(repo,'crucible.json'),brief=join(state,'brief.json'),request=join(state,'request.txt');
  const global=join(state,'crucible','config.json');
  mkdirSync(join(state,'crucible'));
  writeFileSync(global,JSON.stringify({version:1,permissions:{approvalWaitMinutes:12}}));
  const binding={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
  const original={id:'sample',repo:'.',target:'main',checks:[{name:'check',executable:process.execPath,args:['-v']}],
    permissions:{yolo:false,network:['example.invalid']},backend:{default:binding}};
  const changed={...original,checks:[{...original.checks[0],args:['--help']}],permissions:{yolo:true,network:[]}};
  writeFileSync(config,JSON.stringify(original));
  git('add','crucible.json');git('commit','-m','Approved configuration');git('switch','-c','drift');
  writeFileSync(config,JSON.stringify(changed));
  git('commit','-am','Change checks and permissions');git('switch','main');
  writeFileSync(brief,JSON.stringify({outcome:caseOutcome('Use JSON.','The response is JSON.'),acceptance:['The response is JSON.']}));
  writeFileSync(request,'Use JSON.');
  const file=join(state,'factory.sqlite'),store=new FactoryStore(file);
  const project=loadProject(config);
  const codexPermissions={cwd:repo,fingerprint:codexPermissionFingerprint({sandbox_mode:'workspace-write'})};
  const active=store.requestSelection(project,{configuration:{version:1,roles:{orchestrator:binding,developer:binding,verifier:binding}},
    commands:{codex:{executable:process.execPath,args:['--yolo'],network:['old.invalid'],approvalWaitMinutes:1,codexPermissions}}});
  store.completeSelection(active.revision,project.id);
  store.close();
  const token='sa_'+randomBytes(32).toString('base64url'),name='lookout';
  queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  const mark=join(state,'dispatch.json'),switchAfterCapture=join(state,'switch-after-capture');
  const run=cliDouble(state,{
    './backend-model-inspection.ts':`export async function inspectBackendModels(){ throw Error('Unexpected provider probe'); }`,
    './temporal-delegation.ts':`
      import assert from 'node:assert/strict';
      import {execFileSync} from 'node:child_process';
      import {existsSync,readFileSync,writeFileSync} from 'node:fs';
      import {delegateTemporalIntake} from ${JSON.stringify(new URL('../src/temporal/delegate-intake.mjs',import.meta.url).href)};
      const output=${JSON.stringify(mark)}, worker={address:'127.0.0.1:1',namespace:'fixture',taskQueue:'fixture'};
      export async function refreshStaleTemporalWorker(){ throw Error('Unexpected Worker startup'); }
      export async function processTemporalConsoleTurn(store,_state,id){
        const intake=store.intake(id);
        writeFileSync(output,JSON.stringify({project:intake.temporalProject,backend:intake.temporalBackend}));
        return store.updateIntake(id,intake.revision,{pending:false});
      }
      export function delegateSelectedTemporalIntake(store,state,id,revision,yolo){
        const client={options:{namespace:worker.namespace},connection:{options:{address:worker.address}},
          start:async (type,{args,memo,taskQueue,workflowId})=>{
            assert.equal(type,'goalWorkflow');
            writeFileSync(output,readFileSync(args[0].path));
            return {describe:async()=>({type,memo,taskQueue,workflowId,runId:'fixture-run'})};
          },getHandle:()=>({})};
        return delegateTemporalIntake(store,state,id,revision,async()=>{
          if(existsSync(${JSON.stringify(switchAfterCapture)}))
            execFileSync('git',['switch','drift'],{cwd:${JSON.stringify(repo)},windowsHide:true});
          return worker;
        },client,yolo);
      }`,
  },token,state);
  const grant=['superagent','permissions',name,'--grant','start','--project',project.id];
  const submit=['submit',config,brief],intake=['intake',config,request,'--json'];
  const accept=(args:string[],actor?:string)=>{
    const result=run(args,actor);
    assert.equal(result.status,0,result.stderr||result.stdout);
    return result.stdout;
  };
  const refuse=(args:string[],reason:RegExp,actor=name)=>{
    const result=run(args,actor);
    assert.equal(result.status,1,result.stdout);
    assert.match(result.stderr,reason);
  };
  assert.ok(!queue.superagents.get(name).permissions.includes('start'));
  refuse(grant,/Missing permission 'owner'/);
  accept(['superagent','permissions',name,'--revoke',queue.superagents.get(name).permissions.join(',')]);
  assert.match(accept(grant),/start.*sample/s);
  assert.deepEqual(JSON.parse(accept(['superagent','permissions',name,'--json'])),['start']);
  const other=join(repo,'other.json');
  writeFileSync(other,JSON.stringify({...original,id:'other'}));
  refuse(['submit',other,brief],/registered project file/i);
  refuse(['intake',config,request,'existing'],/fresh intake.*Ask the owner/i);
  // A continuation with an open hold names that hold, so the superagent answers it instead of asking the owner.
  const heldEvent=hold(queue,Date.now(),'continuation-hold','existing',project.id);
  refuse(['intake',config,request,'existing'],/fresh intake.*Ask the owner/i,name); // without the answer grant
  queue.superagents.permissions(name,['answer'],[]);
  refuse(['intake',config,request,'existing'],
    new RegExp(`fresh intake\\. Answer the hold instead: A ticket needs an owner decision\\. Run crucible superagent answer ${heldEvent} <decision\\.json> --as ${name}`));
  queue.superagents.permissions(name,[],['answer']);

  git('switch','drift');
  for(const args of [submit,intake])
    refuse(args,/checks and worker permissions changed.*owner.*--grant start --project.*sample/is);
  assert.equal(existsSync(mark),false,'no dispatch before re-approval');
  const reader=new FactoryStore(file,{readOnly:true});
  try{assert.deepEqual(reader.intakes(),[]);}finally{reader.close();}
  assert.equal(queue.superagents.log(name).filter(row=>row.result==='refused'&&/checks and worker permissions changed/i.test(row.reason??'')).length,2);

  accept(grant);
  accept(intake,name);
  const admitted=()=>JSON.parse(readFileSync(mark,'utf8'));
  assert.deepEqual(admitted().project.checks[0].args,changed.checks[0]!.args);
  assert.deepEqual(admitted().backend.commands.codex,{executable:process.execPath,args:['--yolo'],approvalWaitMinutes:12,codexPermissions});
  git('switch','main');
  accept(grant);
  writeFileSync(config,JSON.stringify({...original,checks:changed.checks}));
  refuse(intake,/checks changed/i);
  writeFileSync(config,JSON.stringify(original));
  refuse([...submit,'--yolo'],/permission flags/i);
  writeFileSync(switchAfterCapture,'');
  accept(submit,name);
  assert.deepEqual(JSON.parse(readFileSync(config,'utf8')).permissions,changed.permissions);
  assert.deepEqual(admitted().project.checks[0].args,original.checks[0]!.args);
  assert.deepEqual(admitted().backend.commands.codex,{executable:process.execPath,args:[],network:['example.invalid'],approvalWaitMinutes:12,codexPermissions});
  git('switch','main');
  writeFileSync(global,JSON.stringify({version:1,permissions:{approvalWaitMinutes:20}}));
  refuse(submit,/worker permissions changed/i);
  accept(['superagent','permissions',name,'--revoke','start','--project',project.id]);
  refuse(intake,/Missing permission 'start'/);
  const log=queue.superagents.log();
  assert.ok(log.some(row=>row.superagent==='owner'&&row.action==='grant start'&&/sample/.test(row.reason??'')&&/[0-9a-f]{64}/.test(row.decision??'')));
  assert.ok(log.some(row=>row.action==='revoke start'&&/sample/.test(row.reason??'')));
  assert.deepEqual(log.filter(row=>row.superagent===name&&row.result==='admitted').map(row=>row.action),['submit','intake']);
});

test('a start grant retries its own retained intake that never started a run, and nothing else',t=>{
  const {state,queue}=fixture(t),{repo,git}=fixtureGit(state);
  const config=join(repo,'crucible.json'),request=join(state,'request.txt'),other=join(state,'other.txt');
  const binding={cli:'codex',model:testModel.modelId,reasoning:'low'} as const;
  writeFileSync(config,JSON.stringify({id:'sample',repo:'.',target:'main',checks:[{name:'check',executable:process.execPath,args:['-v']}],
    permissions:{yolo:false},backend:{default:binding}}));
  git('add','crucible.json');git('commit','-m','Approved configuration');
  writeFileSync(request,'Add a sum function.');
  writeFileSync(other,'Add a product function.');
  const file=join(state,'factory.sqlite'),store=new FactoryStore(file);
  const project=loadProject(config);
  const active=store.requestSelection(project,{configuration:{version:1,roles:{orchestrator:binding,developer:binding,verifier:binding}},
    commands:{codex:{executable:process.execPath,args:[],
      codexPermissions:{cwd:repo,fingerprint:codexPermissionFingerprint({sandbox_mode:'workspace-write'})}}}});
  store.completeSelection(active.revision,project.id);
  store.close();
  const token='sa_'+randomBytes(32).toString('base64url'),name='lookout';
  queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits});
  const broken=join(state,'worker-broken'),turns=join(state,'turns.txt');
  const run=cliDouble(state,{
    './backend-model-inspection.ts':`export async function inspectBackendModels(){ throw Error('Unexpected provider probe'); }`,
    './temporal-delegation.ts':`
      import {appendFileSync,existsSync} from 'node:fs';
      export async function refreshStaleTemporalWorker(){ throw Error('Unexpected Worker startup'); }
      export async function processTemporalConsoleTurn(store,_state,id){
        appendFileSync(${JSON.stringify(turns)},id+'\\n');
        if(existsSync(${JSON.stringify(broken)}))throw Error('Herdr Core is missing.');
        const intake=store.intake(id);
        return store.updateIntake(id,intake.revision,{pending:false});
      }`,
  },token,state);
  const result=(args:string[],actor?:string)=>run(args,actor);
  assert.equal(result(['superagent','permissions',name,'--grant','start','--project',project.id]).status,0,result(['superagent','permissions',name,'--grant','start','--project',project.id]).stderr);
  const intakes=()=>{const reader=new FactoryStore(file,{readOnly:true});try{return reader.intakes();}finally{reader.close();}};
  writeFileSync(broken,'');
  const failed=result(['intake',config,request],name);
  assert.equal(failed.status,1,failed.stdout);
  assert.match(failed.stderr,/Herdr Core is missing/);
  const [retained]=intakes();
  assert.ok(retained?.pending);
  assert.deepEqual({...retained.superagent,checksHash:undefined,permissionsHash:undefined},
    {name,credential:queue.superagents.credential(name).credential,checksHash:undefined,permissionsHash:undefined});
  assert.match(retained.superagent!.permissionsHash,/^[0-9a-f]{64}$/);
  const refuse=(args:string[],reason:RegExp)=>{
    const refused=result(args,name);
    assert.equal(refused.status,1,refused.stdout);
    assert.match(refused.stderr,reason);
  };
  refuse(['intake',config,other,retained.id],new RegExp(`Retry intake ${retained.id} with the text of its original request`));
  refuse(['intake',config,request,retained.id,'--retry-from','#1'],/fresh intake.*Ask the owner/i);
  // An owner request is not the superagent's to retry, even when it never started.
  const writer=new FactoryStore(file);
  // Windows cannot remove the state directory while this handle stays open.
  const owner=(()=>{try{return writer.createIntake(project.id,'Add a sum function.');}finally{writer.close();}})();
  refuse(['intake',config,request,owner.id],/fresh intake.*Ask the owner/i);
  // The retry runs with the permissions frozen at admission, so a re-approved change needs a fresh request.
  const approved=readFileSync(config,'utf8'),grant=['superagent','permissions',name,'--grant','start','--project',project.id];
  writeFileSync(config,JSON.stringify({...JSON.parse(approved),permissions:{yolo:false,network:['example.invalid']}}));
  git('commit','-qam','Change permissions');
  assert.equal(result(grant).status,0);
  refuse(['intake',config,request,retained.id],new RegExp(`worker permissions changed since intake ${retained.id} was admitted`));
  writeFileSync(config,approved);
  git('commit','-qam','Restore permissions');
  assert.equal(result(grant).status,0);
  const stillBroken=result(['intake',config,request,retained.id],name);
  assert.equal(stillBroken.status,1);
  assert.match(stillBroken.stderr,/Herdr Core is missing/);
  rmSync(broken);
  const retried=result(['intake',config,request,retained.id],name);
  assert.equal(retried.status,0,retried.stderr);
  assert.deepEqual(intakes().map(item=>[item.id,item.pending]).sort(),[[owner.id,true],[retained.id,false]].sort());
  assert.deepEqual(readFileSync(turns,'utf8').trim().split('\n'),[retained.id,retained.id,retained.id]);
  assert.deepEqual(queue.superagents.log(name).filter(row=>row.goal===retained.id&&row.action==='intake').map(row=>row.result).reverse(),
    ['admitted','retried','retried']);
  // Once its turn ran, a further message is a planning reply, which goes through the hold.
  refuse(['intake',config,request,retained.id],/fresh intake.*Ask the owner/i);
});

test('a superagent can explicitly escalate a claimed hold through the durable queue',t=>{
  const {state,queue}=fixture(t,requireHookFixtureRoot()),token='sa_'+randomBytes(32).toString('base64url');
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),
    ...limits,pickupMs:60_000,leaseMs:60_000});
  const run=cliDouble(state,{'./notify-command.ts':'export async function notifyCommand(){ return 0; }'},token);
  const event=hold(queue,Date.now()),args=['notify','escalate',event];
  const refused=run(args,'lookout');
  assert.equal(refused.status,1,refused.stdout);
  assert.match(refused.stderr,/Claim this event/);
  const claim=run(['superagent','claim',event],'lookout');
  assert.equal(claim.status,0,claim.stderr);
  const escalated=run([...args,'--reason','The owner must decide.'],'lookout');
  assert.equal(escalated.status,0,escalated.stderr);
  assert.equal(queue.superagents.snapshot().events.find(row=>row.event.relatedEvent===event)?.event.reason,'The owner must decide.');
  assert.equal(run(args).status,0,'the owner can still send a manual escalation');
});

test('a Claude Code chat keeps one claim across shells without a run UUID, and another chat stays fenced',t=>{
  const {state,queue}=fixture(t,requireHookFixtureRoot()),token='sa_'+randomBytes(32).toString('base64url');
  queue.installSuperagent({name:'lookout',tool:'claude',credential:randomUUID(),tokenHash:hashSuperagentToken(token),
    ...limits,pickupMs:60_000,leaseMs:60_000});
  const event=hold(queue,Date.now());
  const chat=(session:string)=>cliDouble(state,{},token,undefined,{CRUCIBLE_SUPERAGENT_RUN:undefined,CLAUDE_CODE_SESSION_ID:session});
  // Each Bash call is a new shell, so each command is a separate process with only the chat's session ID in common.
  for(let attempt=0;attempt<3;attempt++){
    const claim=chat('chat-one')(['superagent','claim',event],'lookout');
    assert.equal(claim.status,0,claim.stderr);
  }
  const other=chat('chat-two')(['superagent','claim',event],'lookout');
  assert.equal(other.status,1,other.stdout);
  assert.match(other.stderr,/being handled by lookout/);
  const explicit=cliDouble(state,{},token,undefined,{CLAUDE_CODE_SESSION_ID:'chat-one'})(['superagent','claim',event],'lookout');
  assert.equal(explicit.status,1,'an explicit run UUID inside a chat is refused at claim');
  assert.match(explicit.stderr,/CRUCIBLE_SUPERAGENT_RUN is set to a different run/);
  assert.deepEqual(queue.superagents.log('lookout').filter(row=>row.action==='claim').map(row=>row.result).reverse(),
    ['ok','already-claimed','already-claimed','failed']);
  assert.ok(queue.superagents.log('lookout').some(row=>row.action==='superagent claim'&&row.result==='refused'),'the refusal is logged');
});

test('chat session runs are stable UUIDs per identity and session, and an explicit run wins',()=>{
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const first=chatSessionRun('lookout',undefined,{CLAUDE_CODE_SESSION_ID:'s1'})!;
  assert.match(first,uuid);
  assert.equal(chatSessionRun('lookout',undefined,{CLAUDE_CODE_SESSION_ID:'s1'}),first);
  assert.notEqual(chatSessionRun('lookout',undefined,{CLAUDE_CODE_SESSION_ID:'s2'}),first);
  assert.notEqual(chatSessionRun('other',undefined,{CLAUDE_CODE_SESSION_ID:'s1'}),first);
  const explicit=randomUUID();
  assert.equal(chatSessionRun('lookout',explicit,{CLAUDE_CODE_SESSION_ID:'s1'}),explicit);
  assert.equal(chatSessionRun('lookout',undefined,{}),undefined);
});

// The fixture hands the directory to another Windows principal, which needs Windows ACLs.
test('superagent queue refusal names a foreign-owned ancestor and explains how to fix it',
  {skip:process.platform!=='win32'&&'Assigning a directory to another owner needs Windows ACLs'},async t=>{
  const parent=watchState(t,requireHookFixtureRoot()),state=join(parent,'state');
  mkdirSync(state);
  const queue=new WatchQueue(state);
  try{
    watchAcl(parent,{reset:'private',owner:sandboxGroup});
    assert.equal(readWatchAcl(parent).owner,sandboxGroup);
    await assert.rejects(queue.requirePrivateSuperagentQueue(),error=>{
      assert.ok(error instanceof Error);
      assert.ok(error.message.includes(`'${parent}'`),error.message);
      assert.ok(error.message.includes(sandboxGroup),error.message);
      assert.match(error.message,/choose a state directory with trusted owners and permissions/i);
      return true;
    });
  }finally{queue.close();}
});

test('permission listings ignore old start and configure entries and granting start requires a project',t=>{
  const {state,queue}=fixture(t);
  install(queue,'lookout');
  const legacy=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  try{
    legacy.exec('ALTER TABLE watch_superagents DROP COLUMN start_grants');
    legacy.prepare('UPDATE watch_superagents SET permissions=?').run('["watch","start","configure"]');
  }
  finally{legacy.close();}
  const run=cliDouble(state,{},'');
  assert.deepEqual(JSON.parse(run(['superagent','permissions','lookout','--json']).stdout),['watch']);
  const snapshot=queue.superagents.snapshot();
  assert.deepEqual(snapshot.registrations[0]?.superagent?.permissions,['watch']);
  const start=run(['superagent','permissions','lookout','--grant','start']);
  assert.equal(start.status,1,start.stdout);
  assert.match(start.stderr,/--project/);
  const configure=run(['superagent','permissions','lookout','--grant','configure']);
  assert.equal(configure.status,1,configure.stdout);
  assert.match(configure.stderr,/Choose permissions from/);
  assert.ok(!snapshot.permissions?.some(name=>String(name)==='configure'));
});

test('every superagent JSON report redacts planted credentials while keeping event and goal IDs',async t=>{
  const {state,queue}=fixture(t,requireHookFixtureRoot()),now=Date.now();
  const token='sa_'+randomBytes(32).toString('base64url'),other='sa_'+randomBytes(32).toString('base64url');
  const native=randomUUID(),bearer=randomBytes(32).toString('base64url');
  const secrets=[token,other,native,bearer],message='Planted credentials '+secrets.join(' / ');
  const pasted=randomUUID(),conversationText=message+'\nOwner pasted '+pasted+' from another state.';
  const repo=fixtureRepository(state);
  const store=new FactoryStore(join(state,'factory.sqlite')),project={id:'sample',repo,target:'main',checks:[]};
  store.registerProject(project);
  ensureTemporalRoute(store,project);
  const goal=store.createIntake(project.id,conversationText,{project});
  store.updateIntake(goal.id,goal.revision,{native:{session:randomUUID(),owner:{pid:process.pid,identity:'1234',token:native},
    codexJournal:{intake:goal.id,session:randomUUID(),owner:native}}});
  const followup=store.createIntake(project.id,'Check the response.',{project});
  store.close();
  queue.installSuperagent({name:'lookout',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(token),...limits,pickupMs:600_000,leaseMs:120_000,
    events:['needs-owner','scheduled','progress']});
  queue.superagents.permissions('lookout',['schedule','cancel','pause','resume','amend'],[]);
  const event=hold(queue,now,'token-hold',goal.id);
  const schedule='fixture';
  queue.superagents.addSchedule({name:schedule,registration:'lookout',at:new Date(now+1000).toISOString(),note:message},now);
  queue.tickSuperagent(now+1000);
  const reminder=queue.superagents.snapshot(now+1000).events.find(item=>item.event.kind==='scheduled')!.event.id;
  queue.observe({time:new Date(now+1000).toISOString(),complete:false,uncertain:[],active:[goal.id],
    candidates:[{key:'progress',stable:true,event:{kind:'progress',project:project.id,goal:goal.id,ticket:'#42',reason:message}}]});
  queue.superagents.record({superagent:'lookout',action:'ruling',reason:message,result:'ok'});
  queue.superagents.note('lookout',message);
  const reply=join(state,'decision.json');
  writeFileSync(reply,JSON.stringify({decision:'Use JSON.',reason:'The API reads JSON.'}));
  await queue.requirePrivateSuperagentQueue();
  const run=cliDouble(state,{
    './temporal-assignment-status.ts':`
      const report={reason:${JSON.stringify(message)}};
      export const activeWorkerIntake=async()=>undefined,inspectTemporalIntake=async()=>report,
        requestTemporalControl=async()=>report,observeCleanupGoal=async()=>undefined;
      export async function requestTemporalSuperagentDecision(_store,_goal,_address,_outcome,_hold,_key,_decision,_actor,fence){ fence(); }
    `,
    './temporal-delegation.ts':`export const restoreTemporalWorker=async()=>true;`,
  },token,queue.state);
  const scan=(label:string,output:string)=>{
    for(const secret of secrets)assert.ok(!output.includes(secret),label+' exposed a planted credential');
  };
  const read=(...args:string[])=>{
    const result=run(args,'lookout');
    const label=args.slice(0,2).join(' ');
    scan(label,result.stderr);
    assert.equal(result.status,0,label+' '+result.stderr);
    const output=result.stdout.trim();
    assert.doesNotThrow(()=>JSON.parse(output),label);
    scan(label,output);
    return JSON.parse(output);
  };
  const conversation=read('conversation',goal.id);
  assert.equal(conversation.id,goal.id);
  assert.ok(JSON.stringify(conversation).includes('Owner pasted '+pasted+' from another state.'));
  read('conversation');
  read('status','--json');
  read('status','--intake',goal.id,'--json');
  read('cancel','--intake',goal.id);
  read('pause','--intake',goal.id,'0',randomUUID());
  read('resume','--intake',goal.id,'1',randomUUID());
  read('run','--intake',goal.id);
  read('watch','list');
  assert.equal(read('watch','list','--name','lookout','--progress').kind,'progress');
  assert.equal(read('watch','wait','--name','lookout','--timeout','0').id,event);
  assert.equal(read('watch','wait','--name','lookout','--timeout','0').id,reminder);
  read('schedule','list','--json');
  read('schedule','add','another','--name','lookout','--cron','0 9 * * *','--note','Keep '+native,'--json');
  read('schedule','remove','another','--json');
  read('superagent','list','--json');
  read('superagent','heartbeat','--json');
  read('superagent','note','Keep '+native,'--json');
  assert.equal(read('superagent','brief',event,'--json').event.id,event);
  read('superagent','claim',reminder,'--json');
  read('superagent','complete',reminder,'--reason','Done.','--json');
  read('superagent','claim',event,'--json');
  read('superagent','release',event,'--json');
  read('superagent','claim',event,'--json');
  read('superagent','answer',event,reply,'--json');
  const requested=hold(queue,Date.now(),'recheck',followup.id);
  read('superagent','claim',requested,'--json');
  read('recheck','--intake',followup.id,'capture','--event',requested,'--reason','Recheck the file.');
  const recheck=join(state,'recheck.json');writeFileSync(recheck,JSON.stringify({answer:'recheck',reason:'Recheck the file.'}));
  read('superagent','answer',requested,recheck,'--json');
  read('superagent','log','--json');
  scan('retained events and audit',JSON.stringify(queue.superagents.snapshot(now+1000)));
  scan('watcher log',readFileSync(join(state,'watcher.log'),'utf8'));
});

test('superagent skill discovery includes the cru alias',()=>{
  const read=(path:string)=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
  const [description]=read('skills/superagent/crucible/SKILL.md').split(/^---\s*$/m).slice(1);
  assert.match(description??'',/^description: .*\bcru\b/m);
  assert.match(read('skills/README.md'),/\bcru\b/);
});

test('the superagent skill pairs anticipating owner needs with stopping repeated failures',()=>{
  const skill=readFileSync(new URL('../skills/superagent/crucible-operate/SKILL.md',import.meta.url),'utf8');
  assert.match(skill,/^\*\*Anticipate[^\r\n]*\r?\n[^\r\n]+\r?\n\r?\n\*\*Waiters must be able to finish\.\*\*/m);
  assert.ok(skill.includes("heavy work (test suites, installs, builds, agent turns) goes through Crucible's own capacity controls (the project's parallelism caps), and on a 4-core machine at most two heavy jobs run at once;"));
});

test('the superagent skill places the background wait rule immediately before the convergence rule',()=>{
  const skill=readFileSync(new URL('../skills/superagent/crucible-operate/SKILL.md',import.meta.url),'utf8');
  const paragraphs=skill.split(/\r?\n\r?\n/);
  const convergence=paragraphs.findIndex(paragraph=>paragraph.startsWith('**Stop when it does not converge**'));
  assert.ok(convergence>0,'Expected the convergence rule in the shipped skill');
  assert.equal(paragraphs[convergence-1],
    '**Waiters must be able to finish.** Before starting any background wait, run its condition once and confirm it can become true (a search for running processes must exclude itself; prefer waiting on a task id, a file or a CI run id), give it a hard time limit, and check the effect it waits for, such as a CI run having started or a port answering, within minutes instead of trusting the notification.');
});

test('the conversation documentation explains pasted secrets',()=>{
  const reference=readFileSync(new URL('../docs/REFERENCE.md',import.meta.url),'utf8');
  assert.match(reference,/Other pasted secrets may appear in conversation reports/);
});

test('the owner hears of a new identity and of another launcher, not of refreshed skills (#1090)',t=>{
  const {state,queue}=fixture(t);
  const actor=install(queue,'lead');
  install(queue,'known');
  queue.installSuperagent({name:'new',tool:'codex',tokenHash:hashSuperagentToken('new'),credential:randomUUID(),...limits});
  const act=(name:string,...fields:[string,string][])=>recordOwnerAct(state,{actor,token:randomUUID(),scope:{},owner:allProjects},'superagent install',[name],new Map(fields));
  act('known',['tool','codex']);
  act('known',['tool','codex'],['launcher','auto']);
  act('new',['tool','codex']);
  assert.deepEqual(queue.superagents.snapshot().log.filter(entry=>entry.action==='act as owner').map(entry=>entry.decision).sort(),
    ['crucible superagent install known --launcher auto','crucible superagent install new']);
});

test('superagent CLI protects and revokes identity, denies missing grants, and never prints credentials',async t=>{
  const {state,queue}=fixture(t,requireHookFixtureRoot()),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const home=watchState(t);
  const preload=join(state,'workflow-double.mjs'),receipt=join(state,'workflow-receipt.json');
  const double=`import {writeFileSync} from 'node:fs';
    export async function requestTemporalSuperagentDecision(_store, goal, _address, outcome, hold, key, decision, superagent, fence){
      fence();
      writeFileSync(${JSON.stringify(receipt)},JSON.stringify({goal,outcome,hold,key,decision,superagent}),{flag:'wx'});
    }`;
  writeFileSync(preload,`import {registerHooks} from 'node:module';
    registerHooks({resolve(specifier,context,next){
      if(specifier.endsWith('/temporal-assignment-status.ts')&&context.parentURL?.endsWith('/src/superagent/superagent-cli.ts'))
        return {url:${JSON.stringify('data:text/javascript,'+encodeURIComponent(double))},shortCircuit:true};
      return next(specifier,context);
    }});`);
  const run=(args:string[],superagent?:{token:string;run:string})=>spawnSync(process.execPath,['--no-warnings','--import',pathToFileURL(preload).href,cli,...args,'--state',state],{
    cwd:state,encoding:'utf8',env:{...process.env,LOCALAPPDATA:home,USERPROFILE:home,CODEX_HOME:join(home,'.codex'),CRUCIBLE_SUPERAGENT_TOKEN:superagent?.token,
      CRUCIBLE_SUPERAGENT_RUN:superagent?.run,HF_DASHBOARD_PREVIEW:undefined,HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1'},windowsHide:true,
  });
  const result=run(['superagent','install','lookout','--tool','codex','--daily-check','--json']);
  assert.equal(result.status,0,result.stderr);
  const installed=JSON.parse(result.stdout);
  const again=run(['superagent','install','lookout','--tool','codex','--daily-check']);
  assert.match(again.stdout,/^Refreshed lookout .*The daily check comes with the first installation only\. Add one with crucible schedule add/s,again.stderr);
  assert.match(run(['superagent','install','lookout','--tool','codex','--launcher',process.execPath,'--launcher-cwd',join(home,'gone')]).stderr,
    /The launcher folder .*gone does not exist\. Name one with --launcher-cwd/);
  const token=readFileSync(installed.tokenFile,'utf8').trim(),superagent={token,run:randomUUID()};
  assert.equal(typeof installed.skill,'string');
  assert.ok(existsSync(join(installed.skill,'SKILL.md')));
  if(process.platform==='win32'){
    const acl=readWatchAcl(installed.tokenFile);
    assert.deepEqual([...new Set(acl.rules.map(rule=>rule.sid))],[acl.user]);
  }else{
    const stat=statSync(installed.tokenFile);
    assert.equal(stat.uid,process.getuid!());
    assert.equal(stat.mode&0o077,0,'only the owner can read the token');
  }
  const refused=run(['cancel','--intake','goal','--as','lookout'],superagent);
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/permission.*cancel/i);
  assert.match(refused.stderr,/superagent permissions/);
  assert.equal(run(['cancel','--intake','goal'],superagent).status,1);
  assert.equal(run(['status','--as','lookout'],{...superagent,token:'incorrect'}).status,1);
  assert.equal(run(['watch','register','--name','lookout','--command','echo no','--as','lookout'],superagent).status,1);
  assert.equal(run(['watch','unregister','--name','lookout']).status,1);
  assert.match(run(['superagent','refresh-skill','--tool','codex','--as','lookout'],superagent).stderr,/Missing permission 'owner'/);
  assert.equal(run(['superagent','note',`embedded ${token}`,'--as','lookout'],superagent).status,1);
  assert.equal(run(['superagent','note','Waiting on verification.','--as','lookout','--json'],superagent).status,0);
  assert.equal(JSON.parse(run(['schedule','list','--json']).stdout)[0].name,'lookout health check');
  const listing=run(['superagent','list','--json']),log=run(['superagent','log','--json']);
  assert.equal(JSON.parse(listing.stdout)[0].listening,true);
  assert.ok(JSON.parse(log.stdout).some((entry:{superagent:string;action:string;result:string})=>
    entry.superagent==='lookout'&&entry.action==='cancel'&&entry.result==='refused'));
  assert.ok(!JSON.stringify([installed,refused.stderr,listing.stdout,log.stdout,queue.superagents.snapshot()]).includes(token));
  assert.equal(run(['superagent','permissions','lookout','--grant','cancel']).status,0);
  assert.ok(JSON.parse(run(['superagent','permissions','lookout','--json']).stdout).includes('cancel'));
  const project={id:'sample',repo:home,target:'main',checks:[]};
  const store=new FactoryStore(join(state,'factory.sqlite'));
  const goal=store.createIntake(project.id,'Make the response consistent.',{project}).id;
  store.close();
  const event=hold(queue,Date.now(),'routine-answer',goal),file=join(state,'decision.json');
  const resolution={decision:'Use JSON.\nPreserve line breaks.',reason:'The API reads JSON.'};
  writeFileSync(file,JSON.stringify(resolution));
  assert.equal(run(['superagent','answer',event,file,'--as','lookout'],superagent).status,1);
  const claim=run(['superagent','claim',event,'--as','lookout','--json'],superagent);
  assert.equal(claim.status,0,claim.stderr);
  // A free-text ruling amends the held ticket, so it needs the owner's scoped amend grant (#767).
  const brief=()=>JSON.parse(run(['superagent','brief',event,'--as','lookout','--json'],superagent).stdout);
  assert.match(brief().ruling,/crucible superagent permissions "lookout" --grant amend/);
  const ungranted=run(['superagent','answer',event,file,'--as','lookout','--json'],superagent);
  assert.equal(ungranted.status,1);
  assert.match(ungranted.stderr,/Missing permission 'amend'.*--grant amend/s);
  assert.ok(JSON.parse(run(['superagent','log','--json']).stdout).some((entry:{superagent:string;action:string;result:string;event?:string})=>
    entry.superagent==='lookout'&&entry.action==='superagent answer'&&entry.result==='refused'&&entry.event===event));
  assert.equal(run(['superagent','permissions','lookout','--grant','amend']).status,0);
  assert.match(brief().ruling,/\{"decision":"<the person's ruling>"/);
  const handled=run(['superagent','answer',event,file,'--as','lookout','--json'],superagent);
  assert.equal(handled.status,0,handled.stderr);
  const replay=run(['superagent','answer',event,file,'--as','lookout','--json'],superagent);
  assert.equal(replay.status,0,replay.stderr);
  assert.equal(JSON.parse(replay.stdout).status,'already-handled');
  assert.deepEqual(JSON.parse(readFileSync(receipt,'utf8')),{goal,outcome:'capture',hold:'H2',key:JSON.parse(handled.stdout).key,
    decision:{action:'answer',...resolution},superagent:true});
  const answer=queue.superagents.snapshot(Date.now(),[goal]).answers?.[0];
  assert.deepEqual([answer?.superagent,answer?.event,answer?.decision,answer?.reason],['lookout',event,resolution.decision,resolution.reason]);
  assert.equal(run(['superagent','remove','lookout','--json']).status,0);
  assert.ok(!existsSync(installed.tokenFile));
  assert.ok(!existsSync(installed.skill));
  assert.deepEqual(JSON.parse(run(['schedule','list','--json']).stdout),[]);
  assert.equal(run(['superagent','heartbeat','--as','lookout'],superagent).status,1);
});

test('superagent install preserves a customised skill by default and registers with --keep-skill',t=>{
  const {state,queue}=fixture(t,requireHookFixtureRoot()),home=watchState(t);
  const skill=join(home,'.agents','skills','crucible-superagent');
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const run=(...args:string[])=>spawnSync(process.execPath,['--no-warnings',cli,'superagent',...args,'--state',state],{
    cwd:state,encoding:'utf8',env:{...process.env,LOCALAPPDATA:home,USERPROFILE:home,CODEX_HOME:join(home,'.codex')},windowsHide:true,
  });
  const install=(name:string,...flags:string[])=>run('install',name,'--tool','codex','--json',...flags);
  const first=install('first');
  assert.equal(first.status,0,first.stderr);
  writeFileSync(join(skill,'SKILL.md'),'Owner copy');
  const contents=()=>readdirSync(skill,{recursive:true,withFileTypes:true}).filter(entry=>entry.isFile())
    .map(entry=>[join(entry.parentPath,entry.name),readFileSync(join(entry.parentPath,entry.name),'utf8')]).sort();
  const before=contents();
  const refused=install('second');
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/--keep-skill/);
  assert.deepEqual(contents(),before);
  assert.equal(queue.superagents.isSuperagent('second'),false);
  const kept=install('second','--keep-skill');
  assert.equal(kept.status,0,kept.stderr);
  assert.equal(queue.superagents.isSuperagent('second'),true);
  assert.deepEqual(contents(),before);
  assert.equal(run('remove','second').status,0);
  assert.deepEqual(contents(),before);
});

test('the owner can replace an unrecorded skill with a sibling backup before registering an identity',t=>{
  const home=mkdtempSync(join(tmpdir(),'hf-skill-refresh-')),claude=join(home,'.claude');
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url)),state=join(home,'state');
  const skill=join(claude,'skills','crucible-superagent');
  mkdirSync(skill,{recursive:true});
  writeFileSync(join(skill,'SKILL.md'),'Owner copy');
  const refresh=()=>{
    const result=spawnSync(process.execPath,['--no-warnings',cli,'superagent','refresh-skill','--tool','claude','--state',state,'--json'],{
      cwd:home,encoding:'utf8',env:{...process.env,LOCALAPPDATA:home,USERPROFILE:home,CODEX_HOME:join(home,'.codex'),CLAUDE_CONFIG_DIR:claude},windowsHide:true,
    });
    assert.equal(result.status,0,result.stderr);
    return JSON.parse(result.stdout);
  };
  const result=refresh();
  assert.equal(result.skill,skill);
  assert.ok(result.backup.startsWith(skill+'.backup-'));
  assert.equal(readFileSync(join(result.backup,'SKILL.md'),'utf8'),'Owner copy');
  assert.equal(readFileSync(join(skill,'SKILL.md'),'utf8'),readFileSync(new URL('../skills/superagent/crucible-superagent/SKILL.md',import.meta.url),'utf8'));
  assert.equal(refresh().backup,undefined);
  assert.ok(!existsSync(join(state,'watcher','queue.sqlite')));
});

test('a claim fences a second run and a second superagent, expires after a crash, and is overridden by the owner',t=>{
  const {queue,superagents}=fixture(t);
  const first=install(queue,'first'),second=install(queue,'second'),event=hold(queue);
  const a={name:first.name,run:randomUUID()},b={name:second.name,run:randomUUID()};
  superagents.claim(event,a,start);
  assert.throws(()=>superagents.claim(event,{...a,run:randomUUID()},start+1),/being handled by first since/);
  assert.throws(()=>superagents.claim(event,b,start+1),/being handled by first since/);
  superagents.heartbeat(a,start+4_000);
  assert.throws(()=>superagents.claim(event,b,start+5_001),/being handled by first/);
  superagents.claim(event,b,start+9_001);
  assert.throws(()=>superagents.assertClaim(event,a,start+9_002),/being handled by second/);
  superagents.ownerAnswered(event,'answer','Use line breaks.','Owner choice.',start+9_002);
  assert.equal(superagents.snapshot(start+9_002).events.find(item=>item.event.id===event)?.status,'handled');
  assert.deepEqual(superagents.log().slice(0,2).map(row=>[row.superagent,row.action,row.decision]),
    [['owner','answer','Use line breaks.'],['owner','override claim',null]]);
});

test('a crashed claimant is offered the same event again after lease expiry (intended, test updated: waits settle deadlines by the clock)',async t=>{
  const {queue,superagents}=fixture(t);
  let now=start;
  t.mock.method(Date,'now',()=>now);
  install(queue,'lookout');
  const event=hold(queue);
  assert.equal((await queue.wait('lookout',{timeoutMs:0}))?.id,event);
  superagents.claim(event,{name:'lookout',run:randomUUID()},start);
  assert.equal(await queue.wait('lookout',{timeoutMs:0}),undefined);
  now+=limits.leaseMs+1;
  queue.tickSuperagent(now);
  assert.equal((await queue.wait('lookout',{timeoutMs:0}))?.id,event);
  assert.equal(await queue.wait('lookout',{timeoutMs:0}),undefined);
  assert.equal(superagents.claim(event,{name:'lookout',run:randomUUID()},now).name,'lookout');
  assert.equal(queue.wakeEventsAfter(0).events.some(row=>row.kind==='escalation'),false);
});

test('a retry after claimant expiry reuses the accepted Temporal update',async t=>{
  const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {queue,superagents,state}=fixture(t);
  install(queue,'first');install(queue,'second');
  const event=hold(queue),first={name:'first',run:randomUUID()},second={name:'second',run:randomUUID()};
  const decision={action:'answer' as const,answer:'json',decision:'Use JSON.',reason:'The API reads JSON.'};
  const received=new Set<string>(),accepted=Promise.withResolvers<void>(),response=Promise.withResolvers<void>();
  const receive=(key:string,fence:()=>void)=>{fence();received.add(key);};
  superagents.claim(event,first,start);
  const interrupted=runSuperagentDecision(superagents,event,first,decision,async(key,_decision,_target,fence)=>{
    receive(key,fence);
    accepted.resolve();
    await response.promise;
  },()=>start);
  const superseded=assert.rejects(interrupted,/Already resolved by second at .*: Use JSON\./);
  try{
    await accepted.promise;
    const now=start+limits.leaseMs+1;
    const restarted=new WatchQueue(state);
    try{
      restarted.tickSuperagent(now);
      restarted.superagents.claim(event,second,now);
      const retry=await runSuperagentDecision(restarted.superagents,event,second,decision,async(key,_decision,_target,fence)=>{
        receive(key,fence);
      },()=>now);
      assert.equal(received.size,1,'the workflow must recognise the retry while recording the original answer');
      assert.equal(retry.key,[...received][0]);
    }finally{restarted.close();}
  }finally{response.resolve();await superseded;}
  assert.equal(superagents.log().filter(row=>row.event===event&&row.action==='answer'&&row.result==='handled').length,1);
});

test('only a refusal or an error before submission reads as "nothing changed"; a failure while applying is marked as recorded (public #50)',async t=>{
  const {runSuperagentDecision,SuperagentDecisionRefused,recordedDecisionFailures}=await import('../src/superagent/superagent-actions.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'lookout');
  const actor={name:'lookout',run:randomUUID()},event=hold(queue);
  superagents.claim(event,actor,start);
  const decision={action:'answer' as const,answer:'json',decision:'Use JSON.',reason:'The API reads JSON.'};
  const refused=new SuperagentDecisionRefused('The hold changed.'),broken=Error('Temporal is unreachable.');
  await assert.rejects(runSuperagentDecision(superagents,event,actor,decision,async()=>{throw refused;},()=>start),refused);
  assert.equal(recordedDecisionFailures.has(refused),false,'a refusal changed nothing');
  superagents.claim(event,actor,start+1);
  await assert.rejects(runSuperagentDecision(superagents,event,actor,decision,async()=>{throw broken;},()=>start),broken);
  assert.equal(recordedDecisionFailures.has(broken),true,'an error after the intent was recorded may have changed state');
});

for(const submission of ['saved','failed','accepted'] as const)test(
  'the owner can replace a claimant decision and the override is recorded ('+submission+')',async t=>{
    const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
    const {queue,superagents}=fixture(t);
    install(queue,'lookout');
    const actor={name:'lookout',run:randomUUID()},event=hold(queue);
    const original={action:'answer' as const,answer:'json',decision:'Use JSON.',reason:'The API reads JSON.'};
    const owner={...original,answer:'xml',decision:'Use XML.',reason:'The owner confirmed the contract.'};
    superagents.claim(event,actor,start);
    let originalKey:string|undefined;
    if(submission==='saved')superagents.beginDecision(event,actor,original,start);
    else {
      const sent=runSuperagentDecision(superagents,event,actor,original,async (key,_decision,_target,fence)=>{
        fence();
        originalKey=key;
        if(submission==='failed')throw Error('Connection lost before sending.');
      },()=>start);
      if(submission==='failed')await assert.rejects(sent,/Connection lost/);
      else await sent;
    }
    const result=await runSuperagentDecision(superagents,event,undefined,owner,async (key,decision,_target,fence)=>{
      fence();
      assert.deepEqual(decision,owner);
      assert.notEqual(key,originalKey);
    },()=>start+1);
    assert.equal(result.status,'handled');
    const actions=superagents.log().filter(row=>row.event===event&&row.superagent==='owner');
    assert.deepEqual(actions.find(row=>row.action.startsWith('override '))?.reason,actor.name);
    assert.deepEqual(actions.filter(row=>row.action==='answer'&&row.result==='handled').map(row=>row.decision),[owner.decision]);
});

test('an expired claimant’s saved intent is abandoned and fenced before the owner or a new claimant answers',async t=>{
  const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'first');install(queue,'second');
  const first={name:'first',run:randomUUID()},second={name:'second',run:randomUUID()};
  const old={action:'answer' as const,answer:'json',decision:'Use JSON.',reason:'The first claimant chose JSON.'};
  const replacement={...old,answer:'xml',decision:'Use XML.',reason:'The contract calls for XML.'};
  for(const [n,answerer] of [undefined,second].entries()){
    const begun=start+n*60_000,expired=begun+limits.leaseMs+1;
    const event=hold(queue,begun,'hold-'+n,'goal-'+n);
    superagents.claim(event,first,begun);
    const saved=superagents.beginDecision(event,first,old,begun)!;
    if(n===0)queue.tickSuperagent(expired);
    assert.equal(buildSuperagentBrief(superagents,event,answerer,fixtureStates(begun).idle!,[],expired).pendingDecision,null);
    if(answerer)superagents.claim(event,answerer,expired);
    let appliedKey:string|undefined;
    const result=await runSuperagentDecision(superagents,event,answerer,replacement,async (key,decision,_target,fence)=>{
      fence();
      appliedKey=key;
      assert.deepEqual(decision,replacement);
      assert.throws(()=>superagents.assertAttempt(event,saved.attempt,first,'answer',expired),
        new RegExp('being handled by '+(answerer?.name??'owner'),'i'));
    },()=>expired);
    assert.equal(result.status,'handled');
    assert.notEqual(appliedKey,'superagent-event-'+event);
    const audit=superagents.log().find(row=>row.event===event&&row.result==='abandoned');
    assert.deepEqual([audit?.superagent,audit?.decision,audit?.reason],['first',old.decision,old.reason]);
  }
});

test('a hold closed by the answer itself still counts as applied, while a claim displaced by another fails (live run)',async t=>{
  const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'scout');install(queue,'rival');
  const actor={name:'scout',run:randomUUID()},rival={name:'rival',run:randomUUID()};
  const input={action:'answer' as const,answer:'proceed',decision:'proceed',reason:'The owner approved.'};
  const closeHold=(time:number)=>queue.observe({time:new Date(time).toISOString(),complete:true,active:['t1'],uncertain:[],candidates:[]});
  const event=hold(queue,start,'hold-close');
  superagents.claim(event,actor,start);
  const result=await runSuperagentDecision(superagents,event,actor,input,async(_key,_decision,_target,fence)=>{
    fence();
    closeHold(start+1_000);
    fence();
  },()=>start+2_000);
  assert.equal(result.status,'handled');
  const row=superagents.event(event,undefined,start+3_000).work!;
  assert.ok(row.applied!=null&&row.handled!=null);
  const other=hold(queue,start+10_000,'hold-other','t2');
  superagents.claim(other,actor,start+10_000);
  await assert.rejects(runSuperagentDecision(superagents,other,actor,input,async(_key,_decision,_target,fence)=>{
    superagents.takeOver(other,start+11_000);
    fence();
  },()=>start+12_000),/Claim this event|being handled|superseded/i);
  void rival;
});

test('a saved 1.4.0 needs-owner subscription receives the same escalation as an explicit subscription',async t=>{
  const {state,queue}=fixture(t,requireHookFixtureRoot());
  queue.register({name:'legacy',project:'sample',events:['needs-owner'],
    wake:{method:'command',cwd:state,command:{executable:process.execPath,args:[]}}});
  queue.register({name:'outside',project:'other',events:['needs-owner']});
  queue.register({name:'explicit',events:['escalation']});
  const db=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  try {
    db.prepare(`UPDATE watch_registrations SET document=json_set(document,'$.events',json('["needs-owner"]')) WHERE name='legacy'`).run();
  }finally{db.close();}
  install(queue,'lookout');
  const upgraded=new WatchQueue(state);
  try{
    const event=hold(queue);
    const request=upgraded.claim('legacy',start,5000);
    assert.ok(request);
    assert.equal(request.event.id,event);
    upgraded.settle(request,{},start);
    queue.tickSuperagent(start+limits.pickupMs);
    const escalation=await queue.wait('explicit',{timeoutMs:0});
    assert.equal(escalation?.relatedEvent,event);
    assert.equal(upgraded.claim('legacy',start+limits.pickupMs,5000)?.event.id,escalation?.id);
    assert.equal(await queue.wait('outside',{timeoutMs:0}),undefined);
    assert.equal(queue.superagents.snapshot(start+limits.pickupMs).events.find(row=>row.event.id===event)?.status,'unhandled');
  }finally{upgraded.close();}
});

test('a 1.4.0 wait registration keeps receiving events without credentials after adoption',t=>{
  const {state,queue}=fixture(t),name='legacy',now=Date.now();
  queue.register({name,project:'sample',events:['needs-owner']});
  queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(name),...limits},now,true);
  const event=hold(queue,now);
  const run=cliDouble(state,{},'');
  const wait=run(['watch','wait','--name',name,'--timeout','0','--no-detector-check']);
  assert.equal(wait.status,0,wait.stderr);
  assert.equal(JSON.parse(wait.stdout).id,event);
});

test('an adopted 1.4.0 watcher can acknowledge holds and read progress without credentials',t=>{
  const {state,queue}=fixture(t),name='legacy',now=Date.now();
  const events=['needs-owner','progress'] as const;
  queue.register({name,project:'sample',events:[...events]});
  queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(name),...limits},now,true);
  queue.installSuperagent({name:'new',tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken('new'),...limits,events:[...events]},now);
  queue.observe({time:new Date(now).toISOString(),complete:true,active:['t1'],uncertain:[],candidates:['sample','other'].map(project=>({
    key:`progress:${project}`,stable:true,event:{kind:'progress' as const,project,goal:'t1',ticket:null,reason:'Review progress'},
  }))});
  const event=hold(queue,now);
  const run=cliDouble(state,{},''),ack=['watch','ack',event,'--name'],progress=['watch','list','--progress','--name'];
  const acknowledged=run([...ack,name]);
  assert.equal(acknowledged.status,0,acknowledged.stderr);
  const read=run([...progress,name]);
  assert.equal(read.status,0,read.stderr);
  assert.equal(JSON.parse(read.stdout).project,'sample');
  assert.equal(run([...progress,name]).stdout,'');
  const wait=run(['watch','wait','--name',name,'--timeout','0','--no-detector-check']);
  assert.equal(wait.status,0,wait.stderr);
  assert.equal(wait.stdout,'');
  for(const args of [ack,progress])assert.match(run([...args,'new']).stderr,/credential/);
});

test('removing an adopted identity preserves the original 1.4.0 registration and delivery position',async t=>{
  const {state,queue}=fixture(t),name='legacy',now=Date.now();
  queue.register({name,project:'sample',goal:'t1',events:['needs-owner']});
  const first=hold(queue,now,'acknowledged');
  assert.equal((await queue.wait(name,{timeoutMs:0}))?.id,first);
  assert.equal(queue.acknowledge(name,first),true);
  queue.superagents.addSchedule({registration:name,name:'Existing reminder',cron:'0 9 * * *'},now);
  const file=join(state,'watcher','queue.sqlite'),db=new DatabaseSync(file,{readOnly:true});
  try{
    const registration=()=>db.prepare('SELECT * FROM watch_registrations WHERE name=?').get(name);
    const acknowledgements=()=>db.prepare('SELECT seq FROM watch_acknowledged WHERE name=?').all(name);
    const before=registration(),delivered=acknowledgements(),scoped=queue.list(),schedules=queue.superagents.schedules(name);
    queue.installSuperagent({name,tool:'codex',credential:randomUUID(),tokenHash:hashSuperagentToken(name),...limits},now+1,true);
    queue.superagents.pause(name,true,now+2);
    const run=cliDouble(state,{},'');
    const removed=run(['superagent','remove',name]);
    assert.equal(removed.status,0,removed.stderr);
    assert.equal(queue.superagents.isSuperagent(name),false);
    assert.deepEqual(registration(),before);
    assert.deepEqual(acknowledgements(),delivered);
    assert.deepEqual(queue.list(),scoped);
    assert.deepEqual(queue.superagents.schedules(name),schedules);
    assert.match(removed.stdout,/Removed the superagent identity for legacy\./);
    assert.equal(queue.superagents.paused(name),false);
    const next=hold(queue,now+3,'remaining');
    assert.equal((await queue.wait(name,{timeoutMs:0}))?.id,next);
  }finally{db.close();}
});

test('two wait registrations wake for the same hold and one answer reaches the workflow (intended, test updated: both waits run before pick-up expires)',async t=>{
  const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {queue,state}=fixture(t),second=new WatchQueue(state);
  try{
    t.mock.method(Date,'now',()=>start);
    install(queue,'first');install(queue,'second');
    const event=hold(queue),applied:string[]=[];
    const decision={action:'answer' as const,decision:'Use JSON.',reason:'The API reads JSON.'};
    const watchers=[[queue,'first'],[second,'second']] as const;
    const wakes=await Promise.all(watchers.map(([active,name])=>active.wait(name,{timeoutMs:0})));
    assert.deepEqual(wakes.map(wake=>wake?.id),[event,event]);
    const outcome=await Promise.allSettled(watchers.map(async([active,name])=>{
      const actor={name,run:randomUUID()};
      active.superagents.claim(event,actor,start);
      await runSuperagentDecision(active.superagents,event,actor,decision,async key=>{
        await Promise.resolve();
        applied.push(key);
      },()=>start);
    }));
    assert.equal(outcome.filter(item=>item.status==='fulfilled').length,1);
    assert.match(String(outcome.find(item=>item.status==='rejected')?.reason),/being handled by|already handled/);
    assert.equal(applied.length,1);
    assert.ok(applied[0]?.startsWith('superagent-event-'+event));
  }finally{second.close();}
});

test('a failed attempt releases its lease and a retry uses the same durable decision and key',async t=>{
  const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {queue,superagents}=fixture(t);
  const identity=install(queue,'lookout'),event=hold(queue),actor={name:identity.name,run:randomUUID()};
  const decision={action:'answer' as const,answer:'json',decision:'Use JSON. Preserve line breaks.',reason:'The API reads JSON.'};
  const applied=new Set<string>();
  const apply=async (key:string)=>{applied.add(key);throw Error('Connection lost after the server accepted the answer.');};
  superagents.claim(event,actor,start);
  await assert.rejects(runSuperagentDecision(superagents,event,actor,decision,apply,()=>start),/Connection lost/);
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  assert.deepEqual(buildSuperagentBrief(superagents,event,actor,fixtureStates(start).idle!,[],start).pendingDecision,decision);
  const retry={...actor,run:randomUUID()};
  superagents.claim(event,retry,start+1);
  await assert.rejects(runSuperagentDecision(superagents,event,retry,{...decision,answer:'xml'},async()=>{},()=>start+1),/original decision/i);
  await runSuperagentDecision(superagents,event,retry,decision,async key=>{applied.add(key);},()=>start+2);
  await runSuperagentDecision(superagents,event,retry,decision,async key=>{applied.add(key);},()=>start+3);
  assert.equal(applied.size,1);
  const answers=superagents.log().filter(row=>row.action==='answer'&&row.result==='handled');
  assert.deepEqual(answers.map(row=>[row.event,row.decision,row.reason]),[[event,decision.decision,decision.reason]]);
});

test('removing an automatic superagent preserves a deferred wake and stops covering new holds',t=>{
  const {queue,state}=fixture(t),now=Date.now();
  queue.installSuperagent({name:'lookout',tool:'codex',tokenHash:hashSuperagentToken('lookout'),credential:randomUUID(),
    ...limits,launcher:{executable:process.execPath,args:[],cwd:state,protocol:true}},now);
  queue.reportDetector(now);
  const event=hold(queue,now);
  assert.equal(queue.ownerWakeTarget(event).event,null);
  queue.removeSuperagent('lookout');
  const deadline=now+limits.pickupMs;
  queue.tickSuperagent(deadline-1);
  assert.equal(queue.ownerWakeTarget(event).event,null);
  queue.tickSuperagent(deadline);
  const escalated=queue.superagents.snapshot(deadline).events.find(item=>item.event.relatedEvent===event);
  assert.equal(escalated?.event.reason,'Pick-up deadline missed.');
  assert.equal(queue.ownerWakeTarget(event).event,escalated?.event.id);
  const next=hold(queue,deadline+1,'second','t2');
  assert.equal(queue.ownerWakeTarget(next).event,next);
});

test('the supervised tick durably escalates missed pick-up and abandoned handling once and preserves healthy claims',async t=>{
  const {queue,superagents,state}=fixture(t);
  install(queue,'helper');install(queue,'lookout');
  queue.register({name:'owner-watch',events:['escalation']});
  const actor={name:'lookout',run:randomUUID()},event=hold(queue);
  const escalation=()=>queue.wait('owner-watch',{timeoutMs:0});
  const tick=(time:number)=>queue.tickSuperagent(time);
  superagents.claim(event,actor,start+9_000);
  for(let offset=13_000;offset<=69_000;offset+=4_000){
    superagents.heartbeat(actor,start+offset);
    tick(start+offset);
  }
  assert.equal(await escalation(),undefined);
  assert.equal(superagents.get('lookout',start+69_000).listening,true);
  tick(start+74_001);
  tick(start+129_000);
  tick(start+130_000);
  const abandoned=await escalation();
  assert.equal(abandoned?.relatedEvent,event);
  assert.equal(abandoned.superagent,'lookout');
  assert.equal(await escalation(),undefined);
  assert.equal(superagents.snapshot(start+130_000).events.find(item=>item.event.id===event)?.status,'unhandled');
  assert.equal(superagents.get('lookout',start+130_000).listening,false);
  const next=hold(queue,start+131_000,'second','t2');
  tick(start+141_000);
  assert.equal((await escalation())?.relatedEvent,next);
  const {auditStateConsistency}=await import('../src/install/consistency-audit.ts');
  assert.deepEqual((await auditStateConsistency(state,undefined,{offline:true})).findings,[]);
});

test('cron and once schedules persist, pause, and target only their registration (intended, test updated: reminders are read before pick-up expires)',async t=>{
  const {queue,superagents,state}=fixture(t);
  let now=start;
  t.mock.method(Date,'now',()=>now);
  install(queue,'lookout'); install(queue,'other');
  superagents.addSchedule({name:'health',registration:'lookout',cron:'*/5 * * * *',note:'Review health.'},start);
  superagents.addSchedule({name:'once',registration:'lookout',at:new Date(start+60_000).toISOString()},start);
  superagents.pauseSchedule('once',true);
  const reopened=new WatchQueue(state);
  try{
    now=start+300_000;
    reopened.tickSuperagent(now);
    assert.equal(await reopened.wait('other',{timeoutMs:0}),undefined);
    const scheduled=await reopened.wait('lookout',{timeoutMs:0});
    assert.deepEqual([scheduled?.kind,scheduled?.schedule,scheduled?.note],['scheduled','health','Review health.']);
    reopened.tickSuperagent(now);
    assert.equal(await reopened.wait('lookout',{timeoutMs:0}),undefined);
    reopened.superagents.pauseSchedule('once',false);
    now=start+301_000;
    reopened.tickSuperagent(now);
    assert.equal(await reopened.wait('other',{timeoutMs:0}),undefined);
    assert.equal((await reopened.wait('lookout',{timeoutMs:0}))?.schedule,'once');
    assert.deepEqual(reopened.superagents.schedules().map(item=>[item.name,item.nextRun,item.lastRun]),[
      ['health',new Date(start+600_000).toISOString(),new Date(start+300_000).toISOString()],
      ['once',null,new Date(start+301_000).toISOString()],
    ]);
    assert.throws(()=>reopened.superagents.addSchedule({name:'invalid',registration:'lookout',cron:'echo broken'},now),/cron/i);
  }finally{reopened.close();}
});

test('the brief is scoped to the event, includes the named hold and presents newest personal notes first',async t=>{
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',{project:'sample'}); install(queue,'other');
  const event=hold(queue),actor={name:'lookout',run:randomUUID()};
  superagents.note('lookout','First note.',start);
  superagents.note('lookout','Latest note.',start+1);
  superagents.note('other','Private to the other superagent.',start+1);
  const view=structuredClone(fixtureStates(start)['phone-hold-after-replan']!);
  const goal=view.needsYou[0]!;
  goal.project='sample';
  goal.outcomes[0]!.hold='H2';
  const brief=buildSuperagentBrief(superagents,event,actor,view,['CONTEXT.md'],start+1);
  assert.equal(brief.ticket?.key,'capture');
  assert.deepEqual(brief.notes.map(note=>note.text),['Latest note.','First note.']);
  assert.ok(brief.ways.some(way=>way.answer==='recheck'));
  assert.ok(!JSON.stringify(brief).includes('Private to the other superagent'));
  const foreign=hold(queue,start+2,'foreign','t2','different');
  assert.throws(()=>buildSuperagentBrief(superagents,foreign,actor,view,[],start+2),/scope/i);
});

// Public #45: a goal ticket refuses a superagent's free-form ruling, which could cut scope past the reviewed narrowing path.
// The owner's own ruling still applies, and so does one from an identity the owner delegated owner authority over the project.
test('a hold that refuses a superagent ruling offers it only to the owner and to delegated owner authority',async t=>{
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',{project:'sample'});
  superagents.setPermissionsAndOwnerProjects('lookout',['amend'],[],[],start);
  const event=hold(queue),actor={name:'lookout',run:randomUUID()};
  const view=structuredClone(fixtureStates(start)['phone-hold-after-replan']!);
  const goal=view.needsYou[0]!;
  goal.project='sample';
  Object.assign(goal.outcomes[0]!,{hold:'H2',needsOwner:'recheck',rulingRefused:true,ask:undefined});
  const answers=(brief:{commands:string[]})=>brief.commands.some(command=>command.startsWith('crucible superagent answer '));
  const scoped=buildSuperagentBrief(superagents,event,actor,view,[],start+1);
  assert.equal(scoped.rulingRefused,true);
  // Its only answer is the Re-check way out (#973): no offered answer and no ruling.
  assert.deepEqual(scoped.ways.map(way=>way.answer),['recheck'],JSON.stringify(scoped.ways));
  assert.equal(scoped.proposal,null);
  assert.match(scoped.ruling??'',/owner/);
  assert.match(scoped.ruling??'',/crucible notify escalate/);
  assert.doesNotMatch(scoped.ruling??'',/--grant amend/);
  const owner=buildSuperagentBrief(superagents,event,undefined,view,[],start+1);
  assert.equal(owner.rulingRefused,false,'the owner\'s own ruling applies');
  assert.ok(answers(owner));
  superagents.setPermissionsAndOwnerProjects('lookout',[],['amend'],['sample'],start+2);
  const delegated=buildSuperagentBrief(superagents,event,actor,view,[],start+3);
  assert.equal(delegated.rulingRefused,false);
  assert.ok(answers(delegated));
  assert.match(delegated.ruling??'',/owner authority/);
});

// Public #61: the answer that integrates on a reviewer pass without its evidence arrays is the owner's. A default superagent is not
// offered it and `superagent answer` refuses it; the owner and an identity with owner authority over the project give it.
test('an answer that is the owner\'s alone is offered to and accepted from the owner only, and integrating on the reviewer pass is not recommended',async t=>{
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const {ownerOnlyAnswerRefusal}=await import('../src/superagent/superagent-start.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',{project:'sample'});
  const event=hold(queue),actor={name:'lookout',run:randomUUID()};
  const view=structuredClone(fixtureStates(start)['phone-hold-after-replan']!);
  const goal=view.needsYou[0]!;
  goal.project='sample';
  const accept={id:'A1',label:'Integrate on the reviewer pass and the recorded evidence',acceptFinalReview:true as const,consequence:'Delivers.',amendment:'Owner: integrate.'};
  Object.assign(goal.outcomes[0]!,{hold:'H2',needsOwner:'recheck',rulingRefused:true,finalReviewResumeCondition:'Re-checking again fails the same way: the reviewer left out the same fields.',ask:{question:'Integrate?',why:'Re-check asks again.',suggestions:[accept]}});
  const answers=(brief:{commands:string[]})=>brief.commands.some(command=>command.startsWith('crucible superagent answer '));
  const scoped=buildSuperagentBrief(superagents,event,actor,view,[],start+1);
  assert.deepEqual(scoped.ways.map(way=>way.answer),['recheck'],JSON.stringify(scoped.ways));
  assert.deepEqual(scoped.proposal?.suggestions??[],[],'a superagent without owner authority is not offered it');
  assert.match(scoped.resumeCondition??'',/fails the same way/,'the brief carries the final review hold\'s resume condition');
  assert.equal((accept as {recommended?:true}).recommended,undefined);
  const owner=buildSuperagentBrief(superagents,event,undefined,view,[],start+1);
  assert.deepEqual(owner.proposal?.suggestions.map(item=>item.id),['A1']);
  assert.ok(answers(owner));
  assert.equal(owner.proposal?.suggestions[0]?.recommended,undefined);
  assert.match(ownerOnlyAnswerRefusal(superagents,actor,'sample',accept)??'',/owner/i);
  assert.equal(ownerOnlyAnswerRefusal(superagents,undefined,'sample',accept),undefined);
  assert.equal(ownerOnlyAnswerRefusal(superagents,actor,'sample',{}),undefined);
  // An answer that changes a recorded rule is the owner's too (#1119).
  const rule={id:'A1',label:'Use the proposed rule',consequence:'Changes the recorded rule 6.',amendment:'Settled by the owner, ruling 1 for "rounding": Round to even.\nRule: Change the recorded rule 6: round half to even.'};
  const keep={id:'A2',label:'Keep trying under the current wording',consequence:'Work may stop again.',amendment:'Owner: keep the current acceptance.'};
  goal.outcomes[0]!.ask!.suggestions=[rule,keep];
  const withheld=buildSuperagentBrief(superagents,event,actor,view,[],start+1);
  assert.deepEqual(withheld.proposal?.suggestions,[keep]);
  assert.match(withheld.ruling??'',/One answer of this hold is the owner's and is not listed here\. Escalate/);
  assert.match(ownerOnlyAnswerRefusal(superagents,actor,'sample',rule)??'',/Changing a recorded rule is the owner's answer\. Escalate it with crucible notify escalate; /);
  assert.equal(ownerOnlyAnswerRefusal(superagents,actor,'sample',keep),undefined);
  goal.outcomes[0]!.ask!.suggestions=[accept];
  superagents.setPermissionsAndOwnerProjects('lookout',[],['amend'],['sample'],start+2);
  const delegated=buildSuperagentBrief(superagents,event,actor,view,[],start+3);
  assert.deepEqual(delegated.proposal?.suggestions.map(item=>item.id),['A1']);
  assert.ok(answers(delegated));
  assert.equal(ownerOnlyAnswerRefusal(superagents,actor,'sample',accept),undefined);
});

// Public #57 follow-up (#906): a Re-check that would fail the same way is neither listed nor offered to a superagent.
test('a hold that withholds Re-check lists no recheck command in the brief',async t=>{
  const {buildSuperagentBrief}=await import('../src/superagent/superagent-brief.ts');
  const {queue,superagents}=fixture(t);
  install(queue,'lookout',{project:'sample'});
  const event=hold(queue),actor={name:'lookout',run:randomUUID()};
  const view=structuredClone(fixtureStates(start)['phone-hold-after-replan']!);
  const goal=view.needsYou[0]!;
  goal.project='sample';
  Object.assign(goal.outcomes[0]!,{hold:'H2',needsOwner:'recheck',finalReviewResumeCondition:'Re-check is not offered: it would fail the same way.'});
  const rechecks=(brief:{ways:{answer:string}[]})=>brief.ways.filter(way=>way.answer==='recheck');
  assert.equal(rechecks(buildSuperagentBrief(superagents,event,actor,view,[],start+1)).length,1,'offered while nothing is withheld');
  Object.assign(goal.outcomes[0]!,{recheckWithheld:true});
  for(const who of [actor,undefined]){
    const brief=buildSuperagentBrief(superagents,event,who,view,[],start+1);
    assert.deepEqual(rechecks(brief),[]);
    assert.equal(brief.recheckWithheld,true);
    assert.match(brief.resumeCondition??'',/Re-check is not offered/);
  }
});

test('bounded notes and audit retain complete decisions on the answered ticket',async t=>{
  const {runSuperagentDecision}=await import('../src/superagent/superagent-actions.ts');
  const {queue,superagents,state}=fixture(t);
  install(queue,'lookout');
  const event=hold(queue),actor={name:'lookout',run:randomUUID()};
  superagents.claim(event,actor,start);
  await runSuperagentDecision(superagents,event,actor,{action:'answer',decision:'Use JSON.\nKeep line breaks.',reason:'The API reads JSON.'},async()=>{},()=>start);
  for(let n=0;n<270;n++)superagents.note(actor.name,`Note ${n}`,start+n+1);
  const reader=new WatchQueue(state);
  try{
    assert.equal(reader.superagents.log().length,256);
    assert.equal(reader.superagents.log().at(0)?.decision,'Note 269');
    assert.equal(reader.superagents.notes(actor.name).length,32);
    assert.equal(reader.superagents.notes(actor.name).at(-1)?.text,'Note 238');
    assert.equal(reader.superagents.snapshot(start+271,['t1']).answers?.[0]?.decision,'Use JSON.\nKeep line breaks.');
    queue.removeSuperagent(actor.name);
    install(queue,actor.name,{project:'another-project'});
    assert.deepEqual(reader.superagents.log(actor.name),[]);
    assert.deepEqual(reader.superagents.notes(actor.name),[]);
  }finally{reader.close();}
});

test('the owner and a superagent with manage pause and resume a listener, others are refused, and the log names who did it (#691)',t=>{
  const {state,queue}=fixture(t,requireHookFixtureRoot()),cli=fileURLToPath(new URL('../src/cli.ts',import.meta.url));
  const home=watchState(t);
  const run=(args:string[],token?:string)=>spawnSync(process.execPath,['--no-warnings',cli,...args,'--state',state],{
    cwd:state,encoding:'utf8',env:{...process.env,LOCALAPPDATA:home,USERPROFILE:home,CODEX_HOME:join(home,'.codex'),CRUCIBLE_SUPERAGENT_TOKEN:token,CRUCIBLE_SUPERAGENT_RUN:undefined,
      CLAUDECODE:undefined,CLAUDE_CODE_SESSION_ID:undefined,HF_DASHBOARD_PREVIEW:undefined},windowsHide:true});
  const installed=(name:string)=>{
    const result=run(['superagent','install',name,'--tool','codex','--json']);
    assert.equal(result.status,0,result.stderr);
    return readFileSync(JSON.parse(result.stdout).tokenFile,'utf8').trim();
  };
  installed('lookout');
  const helper=installed('helper');
  assert.ok(!queue.superagents.get('helper').permissions.includes('manage'),'manage is off by default');

  const paused=run(['superagent','pause','lookout','--json']);
  assert.equal(paused.status,0,paused.stderr);
  assert.deepEqual((({name,paused,pausedBy})=>({name,paused,pausedBy}))(JSON.parse(paused.stdout)),{name:'lookout',paused:true,pausedBy:'owner'});
  assert.equal(queue.superagents.paused('lookout'),true);
  assert.equal(queue.superagents.get('lookout').pause?.by,'owner');
  assert.match(run(['superagent','pause','lookout']).stdout,/lookout is already paused/);
  const unknown=run(['superagent','resume','ghost']);
  assert.equal(unknown.status,1);
  assert.match(unknown.stderr,/ghost/);

  const refused=run(['superagent','resume','lookout','--as','helper'],helper);
  assert.equal(refused.status,1);
  assert.match(refused.stderr,/Missing permission 'manage'.*--grant manage/s);
  assert.equal(queue.superagents.paused('lookout'),true,'a refused resume leaves the listener paused');

  assert.equal(run(['superagent','permissions','helper','--grant','manage']).status,0);
  const resumed=run(['superagent','resume','lookout','--as','helper','--json'],helper);
  assert.equal(resumed.status,0,resumed.stderr);
  assert.equal(JSON.parse(resumed.stdout).paused,false);
  assert.equal(queue.superagents.paused('lookout'),false);
  assert.equal(queue.superagents.get('lookout').pause,undefined);

  const self=run(['superagent','pause','helper','--as','helper'],helper);
  assert.equal(self.status,0,self.stderr);
  assert.match(self.stdout,/Paused helper/);
  assert.equal(queue.superagents.get('helper').pause?.by,'helper');
  assert.equal(run(['superagent','resume','helper','--as','helper'],helper).status,0,'a paused identity can resume itself');
  assert.equal(queue.superagents.paused('helper'),false);

  const log=queue.superagents.log().filter(entry=>entry.action==='pause watcher'||entry.action==='resume watcher')
    .map(entry=>[entry.superagent,entry.action,entry.reason]);
  assert.deepEqual(log.reverse(),[['owner','pause watcher','lookout'],['helper','resume watcher','lookout'],
    ['helper','pause watcher','helper'],['helper','resume watcher','helper']]);
});

test('a superagent resume leaves a wake safety stop for the owner to lift (#691 review)',t=>{
  const {state,queue}=fixture(t);
  queue.installSuperagent({name:'lookout',tool:'codex',tokenHash:hashSuperagentToken('lookout'),credential:randomUUID(),...limits,
    launcher:{executable:process.execPath,args:[],cwd:state,protocol:true}},start);
  const db=new DatabaseSync(join(state,'watcher','queue.sqlite'));
  try{db.prepare("UPDATE watch_superagent_waking SET paused_reason='The superagent exceeded its maximum run duration and was stopped.',failures=3 WHERE name='lookout'").run();}
  finally{db.close();}
  assert.equal(queue.superagents.pause('lookout',false,start+1,'helper'),false);
  assert.match(queue.superagents.get('lookout',start+1).waking?.pausedReason??'',/maximum run duration/);
  assert.equal(queue.superagents.pause('lookout',false,start+2),true);
  assert.equal(queue.superagents.get('lookout',start+2).waking?.pausedReason,null);
});

function deferralFixture(t:Parameters<typeof fixture>[0]){
  const {queue,state}=fixture(t),token='sa_'+randomBytes(32).toString('base64url'),name='lookout',now=Date.now();
  queue.installSuperagent({name,tool:'codex',tokenHash:hashSuperagentToken(token),credential:randomUUID(),...limits},now);
  queue.register({name:'chat',events:['escalation']});
  // The goals a deferral may wait for are running.
  queue.observe({time:new Date(now).toISOString(),complete:true,active:['plan-1','goal-x','g','done-goal'],uncertain:[],candidates:[{
    key:'parked',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
    event:{kind:'needs-owner',project:'sample',goal:'plan-1',ticket:'#42',reason:'A ticket needs an owner decision.'}}]});
  const event=queue.superagents.snapshot(now).events.find(item=>item.event.goal==='plan-1')!.event.id;
  return {queue,state,name,now,event,run:cliDouble(state,{},token,queue.state)};
}
const claimedBy=(run:ReturnType<typeof cliDouble>,event:string)=>{
  const claim=run(['superagent','claim',event],'lookout');
  assert.equal(claim.status,0,claim.stderr);
};

test('a claimed hold deferred until a goal lands does not escalate, shows as deferred, and returns when the goal ends (#46)',async t=>{
  const {queue,now,event,run}=deferralFixture(t);
  claimedBy(run,event);
  const deferred=run(['superagent','defer',event,'--reason','Waits for goal-x to land','--until-goal','goal-x','--json'],'lookout');
  assert.equal(deferred.status,0,deferred.stderr);
  const late=now+limits.handlingMs*3;
  queue.tickSuperagent(late);
  let view=queue.superagents.snapshot(late).events.find(item=>item.event.id===event)!;
  assert.equal(view.escalation,undefined,'a deferred hold must not escalate');
  assert.equal(queue.superagents.snapshot(late).events.some(item=>item.event.kind==='escalation'),false);
  assert.equal(view.deferred?.reason,'Waits for goal-x to land');
  assert.equal(view.deferred?.goal,'goal-x');
  assert.equal(view.status,'pending');
  // An unrelated goal ending leaves it deferred.
  const parked=(time:number)=>({key:'parked',stable:true as const,hold:'H2',outcome:'capture',holdType:'ticket' as const,
    event:{kind:'needs-owner' as const,project:'sample',goal:'plan-1',ticket:'#42',reason:'A ticket needs an owner decision.'}});
  queue.observe({time:new Date(late).toISOString(),complete:true,active:['plan-1','goal-x'],uncertain:[],candidates:[parked(late),
    {key:'other-ended',event:{kind:'goal-ended',project:'sample',goal:'other',ticket:null,reason:'Goal delivered.'}}]});
  assert.ok(queue.superagents.snapshot(late).events.find(item=>item.event.id===event)!.deferred);
  // The awaited goal ends: the hold is a normal pending hold with fresh deadlines.
  const landed=late+1000;
  queue.observe({time:new Date(landed).toISOString(),complete:true,active:['plan-1'],uncertain:[],candidates:[parked(landed),
    {key:'goal-x-ended',event:{kind:'goal-ended',project:'sample',goal:'goal-x',ticket:null,reason:'Goal delivered.'}}]});
  view=queue.superagents.snapshot(landed).events.find(item=>item.event.id===event)!;
  assert.equal(view.deferred,undefined);
  assert.equal(view.escalation,undefined);
  assert.equal((await queue.wait('lookout',{timeoutMs:0}))?.id,event);
  queue.tickSuperagent(landed+limits.pickupMs+1);
  assert.equal(queue.superagents.snapshot(landed+limits.pickupMs+1).events.find(item=>item.event.id===event)!.escalation,'Pick-up deadline missed.');
});

test('a hold deferred until a time returns when the time passes, and a claim overrides a deferral (#46)',t=>{
  const {queue,now,event,run}=deferralFixture(t);
  claimedBy(run,event);
  const until=new Date(now+limits.handlingMs*2).toISOString();
  assert.equal(run(['superagent','defer',event,'--reason','Wait for the fix','--until',until],'lookout').status,0);
  queue.tickSuperagent(now+limits.handlingMs*2-1);
  assert.ok(queue.superagents.snapshot(now+limits.handlingMs*2-1).events.find(item=>item.event.id===event)!.deferred);
  const back=now+limits.handlingMs*2+1;
  queue.tickSuperagent(back);
  const view=queue.superagents.snapshot(back).events.find(item=>item.event.id===event)!;
  assert.equal(view.deferred,undefined);
  assert.equal(view.escalation,undefined);
  const again=run(['superagent','claim',event],'lookout');
  assert.equal(again.status,0,again.stderr);
  assert.equal(run(['superagent','defer',event,'--reason','Again','--until-goal','g'],'lookout').status,0);
  assert.equal(run(['superagent','claim',event],'lookout').status,0);
  assert.equal(queue.superagents.snapshot(back).events.find(item=>item.event.id===event)!.deferred,undefined);
});

test('a deferred hold returns and escalates also when its superagent was paused meanwhile (#1152)',async t=>{
  const {queue,now,event,run}=deferralFixture(t);
  claimedBy(run,event);
  const until=now+limits.handlingMs*2;
  assert.equal(run(['superagent','defer',event,'--reason','Wait for the fix','--until',new Date(until).toISOString()],'lookout').status,0);
  queue.superagents.pause('lookout',true,now+1000);
  queue.superagents.pause('lookout',false,now+2000);
  const view=(time:number)=>queue.superagents.snapshot(time).events.find(item=>item.event.id===event)!;
  queue.tickSuperagent(until-1);
  assert.ok(view(until-1).deferred,'a pause does not end the deferral');
  const back=until+1;
  queue.tickSuperagent(back);
  assert.deepEqual([view(back).deferred,view(back).escalation],[undefined,undefined]);
  assert.equal((await queue.wait('lookout',{timeoutMs:0}))?.id,event,'the superagent gets the question again');
  queue.tickSuperagent(back+limits.pickupMs+1);
  assert.equal(view(back+limits.pickupMs+1).escalation,'Pick-up deadline missed.');
});

test('defer needs a live claim, a reason and exactly one condition, and the owner can answer a deferred hold (#46)',t=>{
  const {queue,now,event,run}=deferralFixture(t);
  assert.match(run(['superagent','defer',event,'--reason','x','--until-goal','g'],'lookout').stderr,/Claim this event/);
  claimedBy(run,event);
  assert.notEqual(run(['superagent','defer',event,'--reason','x'],'lookout').status,0);
  assert.notEqual(run(['superagent','defer',event,'--reason','x','--until-goal','g','--until',new Date(now+1e6).toISOString()],'lookout').status,0);
  assert.match(run(['superagent','defer',event,'--reason','x','--until','2020-01-01T00:00:00Z'],'lookout').stderr,/future/i);
  assert.equal(run(['superagent','defer',event,'--reason','x','--until-goal','g'],'lookout').status,0);
  queue.superagents.ownerAnswered(event,'answer','Use JSON.',undefined,now+5);
  assert.equal(queue.superagents.snapshot(now+6).events.find(item=>item.event.id===event)!.status,'handled');
});

test('defer waits only for a running goal other than its own, and --until needs a time zone (#46)',t=>{
  const {queue,now,event,run}=deferralFixture(t);
  queue.observe({time:new Date(now+1).toISOString(),complete:true,active:['plan-1','goal-x','g'],uncertain:[],candidates:[
    {key:'parked',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
      event:{kind:'needs-owner',project:'sample',goal:'plan-1',ticket:'#42',reason:'A ticket needs an owner decision.'}},
    {key:'done-goal-ended',event:{kind:'goal-ended',project:'sample',goal:'done-goal',ticket:null,reason:'Goal delivered.'}}]});
  claimedBy(run,event);
  const refused=(args:string[],message:RegExp)=>{
    const result=run(['superagent','defer',event,'--reason','x',...args],'lookout');
    assert.notEqual(result.status,0,result.stdout);
    assert.match(result.stderr,message);
  };
  // A typo or an ended goal would never return the hold.
  refused(['--until-goal','goal-y'],/Goal goal-y is not running/);
  refused(['--until-goal','done-goal'],/Goal done-goal is not running/);
  refused(['--until-goal','plan-1'],/its own goal/);
  // A time without a zone means different instants on different hosts.
  refused(['--until','2099-01-31 09:00'],/time zone/);
  refused(['--until','2099-01-31'],/time zone/);
  refused(['--until','tomorrow'],/time zone/);
  assert.equal(queue.superagents.snapshot(now+2).events.find(item=>item.event.id===event)!.deferred,undefined);
  const deferred=run(['superagent','defer',event,'--reason','x','--until','2099-01-31T09:00:00+01:00','--json'],'lookout');
  assert.equal(deferred.status,0,deferred.stderr);
  assert.equal(JSON.parse(deferred.stdout).until,'2099-01-31T08:00:00.000Z');
});

test('a project-scoped identity defers only behind goals of its own project (#46)',t=>{
  const {queue,state}=fixture(t),token='sa_'+randomBytes(32).toString('base64url'),now=Date.now();
  queue.installSuperagent({name:'lookout',tool:'codex',tokenHash:hashSuperagentToken(token),credential:randomUUID(),...limits,project:'sample'},now);
  queue.observe({time:new Date(now).toISOString(),complete:true,active:['plan-1','mine','theirs'],uncertain:[],
    goals:{'plan-1':{project:'sample',ticket:null},mine:{project:'sample',ticket:null},theirs:{project:'other',ticket:null}},candidates:[{
      key:'parked',stable:true,hold:'H2',outcome:'capture',holdType:'ticket',
      event:{kind:'needs-owner',project:'sample',goal:'plan-1',ticket:'#42',reason:'A ticket needs an owner decision.'}}]});
  const event=queue.superagents.snapshot(now).events.find(item=>item.event.goal==='plan-1')!.event.id;
  const run=cliDouble(state,{},token,queue.state);
  claimedBy(run,event);
  assert.match(run(['superagent','defer',event,'--reason','x','--until-goal','theirs'],'lookout').stderr,/Goal theirs is not running/);
  const deferred=run(['superagent','defer',event,'--reason','x','--until-goal','mine'],'lookout');
  assert.equal(deferred.status,0,deferred.stderr);
});

test('a superagent acknowledges an escalation its chat received for itself, and the owner keeps the alarm and the hold (#46)',async t=>{
  const {queue,now,event,run}=deferralFixture(t);
  const late=now+limits.pickupMs+1;
  queue.tickSuperagent(late);
  const escalation=queue.superagents.snapshot(late).events.find(item=>item.event.relatedEvent===event)!;
  assert.ok(escalation);
  const ack=run(['watch','ack',escalation.event.id,'--name','lookout'],'lookout');
  assert.equal(ack.status,0,ack.stderr);
  // Only the owner closes the owner's escalation. The identity's acknowledgement does not speak for the owner.
  const after=queue.superagents.snapshot(late+1);
  const shown=after.events.find(item=>item.event.id===escalation.event.id)!;
  assert.equal(shown.status,'unhandled');
  assert.equal(shown.handledBy,undefined);
  assert.ok(after.events.find(item=>item.event.id===event));
  assert.ok(after.log.some(row=>row.superagent==='lookout'&&row.action==='watch ack'&&row.event===escalation.event.id));
  assert.equal(after.log.some(row=>row.superagent==='owner'&&row.event===escalation.event.id),false);
  // The acknowledged escalation is not delivered to that registration again; another registration still gets it.
  const read:string[]=[];
  for(let item;(item=await queue.wait('lookout',{timeoutMs:0}));)read.push(item.id);
  assert.equal(read.includes(escalation.event.id),false,read.join(','));
  assert.equal((await queue.wait('chat',{timeoutMs:0}))?.id,escalation.event.id);
  // The owner closes it as before.
  assert.equal(queue.superagents.markWarningHandled(escalation.event.id,late+2),true);
  assert.equal(queue.superagents.snapshot(late+3).events.find(item=>item.event.id===escalation.event.id)?.handledBy,'owner');
  assert.match(run(['watch','ack','missing-id','--name','lookout'],'lookout').stderr,/No watcher event has that ID/);
});
