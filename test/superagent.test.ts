import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import {caseOutcome} from './case-fixture.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {installSuperagent} from '../src/superagent/superagent-install.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {chatCliAncestors} from '../src/platform/windows-job.ts';
import {loadProject} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';
import {codexPermissionFingerprint} from '../src/agents/codex-permissions.ts';
import {cliDouble,fixture,fixtureGit,fixtureRepository,hold,insideClaudeCode,install,limits,start} from './superagent-fixture.ts';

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
