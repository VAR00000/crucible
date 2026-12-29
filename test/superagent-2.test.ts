import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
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
import {allProjects,hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {chatSessionRun,recordOwnerAct} from '../src/superagent/superagent-cli.ts';
import {loadProject} from '../src/project/project.ts';
import {FactoryStore} from '../src/store.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {codexPermissionFingerprint} from '../src/agents/codex-permissions.ts';
import {cliDouble,fixture,fixtureGit,fixtureRepository,hold,install,limits,} from './superagent-fixture.ts';
import {readWatchAcl,requireHookFixtureRoot,sandboxGroup,watchAcl,watchState} from './watch-fixtures.ts';

// Continued from superagent.test.ts, one of the longest files on Windows CI.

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

test('whether a ticket that is already done still runs is answered by the owner, with or without --as, and by no other superagent (#1357)',t=>{
  const {state,queue}=fixture(t,requireHookFixtureRoot());
  const project={id:'sample',repo:state,target:'main',checks:[]},store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject(project);
  const goal=store.createIntake(project.id,'Round prices.',{project}).id;
  store.close();
  for(const name of ['delegate','other'])install(queue,name);
  queue.superagents.setPermissionsAndOwnerProjects('delegate',[],[],['sample']);
  const double=`export const requestTemporalAnswer=async(_store,goal,_address,outcome,answer)=>{console.log(JSON.stringify([outcome,answer]));};
    export const requestTemporalSuperagentDecision=async()=>{throw Error('sent as an ordinary answer');};`;
  const script=`import {registerHooks} from 'node:module';
    registerHooks({resolve(specifier,context,next){return specifier.endsWith('/temporal-assignment-status.ts')&&context.parentURL?.endsWith('/superagent-cli.ts')
      ?{url:${JSON.stringify('data:text/javascript,'+encodeURIComponent(double))},shortCircuit:true}:next(specifier,context);}});
    const {respondToSuperagentEvent}=await import(${JSON.stringify(new URL('../src/superagent/superagent-cli.ts',import.meta.url).href)});
    const {WatchQueue}=await import(${JSON.stringify(new URL('../src/superagent/watch-queue.ts',import.meta.url).href)});
    const [state,event,name,answer]=process.argv.slice(1),queue=new WatchQueue(state);
    const context=name?{actor:{name,run:crypto.randomUUID()},scope:{},token:crypto.randomUUID()}:undefined;
    if(name)queue.superagents.claim(event,context.actor);
    try{await respondToSuperagentEvent(queue,state,event,context,{action:'answer',answer,decision:'Close ticket.',reason:'The owner said: close it.'});}
    catch(error){console.log(error.message);}finally{queue.close();}`;
  const answered=(name:string,answer='close')=>{
    const hold='satisfaction-'+randomUUID(),at=Date.now();
    queue.observe({time:new Date(at).toISOString(),complete:true,active:[goal],uncertain:[],candidates:[{key:hold,stable:true,hold,outcome:'price',holdType:'ticket',
      event:{kind:'needs-owner',project:'sample',goal,ticket:'#7',reason:'A ticket needs an owner decision.'}}]});
    const event=queue.superagents.snapshot(at).events.find(item=>item.status!=='handled'&&item.event.goal===goal)!.event.id;
    const run=spawnSync(process.execPath,['--no-warnings','--input-type=module','-e',script,state,event,name,answer],{encoding:'utf8',windowsHide:true});
    assert.equal(run.status,0,run.stderr);
    return run.stdout.replace(hold,'H').trim();
  };
  assert.equal(answered(''),'["price",{"hold":"H","answer":"close"}]','the owner, who names nobody');
  assert.equal(answered('','anything'),'Answer this ticket with {"answer":"close"} or {"answer":"dispatch"}.');
  assert.equal(answered('delegate'),'["price",{"hold":"H","answer":"close"}]');
  assert.match(answered('other'),/ordinary answer/,'the workflow side refuses it');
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
