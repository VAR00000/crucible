import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {cliDouble,insideClaudeCode,limits} from './superagent-fixture.ts';
import {declinePersonally,forgetPersonalChoices,personalDeclines} from '../src/project/personal-choices.ts';
import {registeredProjects} from '../src/dashboard/dashboard-project.ts';
import {hashSuperagentToken} from '../src/superagent/superagent-queue.ts';
import {WatchQueue} from '../src/superagent/watch-queue.ts';

// A person sets a project up, and a colleague joins it, by talking to the chat. The chat holds its superagent token, as it does after
// `superagent resume`, so every step runs with --as. No step may end in "ask the owner to run this command".
const author={GIT_AUTHOR_NAME:'F',GIT_AUTHOR_EMAIL:'f@e.invalid',GIT_COMMITTER_NAME:'F',GIT_COMMITTER_EMAIL:'f@e.invalid'};
const git=(cwd:string,...args:string[])=>execFileSync('git',args,{cwd,encoding:'utf8',env:{...process.env,...author}}).trim();
const origins={github:'https://github.com/acme/shop.git',azure:'https://dev.azure.com/acme/Shop/_git/shop'};

function person(t:TestContext,authority:'ask'|'all',connected:boolean,scope:{project?:string;goal?:string}={}){
  const state=mkdtempSync(join(tmpdir(),'setup-chat-')),token='sa_'+randomUUID().replaceAll('-','').padEnd(43,'x'),session=randomUUID(),credential=randomUUID();
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const queue=new WatchQueue(state,{busyMs:0});
  queue.installSuperagent({name:'superagent',tool:'claude',tokenHash:hashSuperagentToken(token),credential,...limits,...scope},Date.now());
  if(authority==='all')queue.superagents.setPermissionsAndOwnerProjects('superagent',[],[],['*']);
  if(connected)queue.connectSuperagentChat({name:'superagent',credential},'owner-chat',Date.now(),session);
  queue.close();
  const double=cliDouble(state,{},token,state,{CLAUDECODE:'1',CLAUDE_CODE_SESSION_ID:session,...author});
  const rights=()=>{
    const queue=new WatchQueue(state,{busyMs:0});
    try{const {permissions,ownerProjects,startGrants}=queue.superagents.get('superagent') as unknown as Record<string,unknown>;return {permissions,ownerProjects,startGrants};}finally{queue.close();}
  };
  const chat=(cwd:string,steps:string[][],{as='superagent' as string|null,env={} as NodeJS.ProcessEnv,withState=true}={})=>
    insideClaudeCode(state,steps.map(args=>{const command=double.command(args,as??undefined),at=command.args.indexOf('--state');
      return {...command,args:withState?command.args:command.args.toSpliced(at,2),cwd,env:{...command.env,CRUCIBLE_SUPERAGENT_RUN:undefined,CRUCIBLE_SUPERAGENT_TOKEN:token,...env}};}));
  return {state,rights,chat};
}
/** Crucible commits with the owner's Git identity, and a build machine has none of its own. */
const commitsAsOwner=(repo:string)=>{git(repo,'config','user.name',author.GIT_AUTHOR_NAME);git(repo,'config','user.email',author.GIT_AUTHOR_EMAIL);};
function repository(state:string,origin:string){
  const repo=join(state,'shop');
  mkdirSync(repo);
  git(repo,'init','-q','-b','main');
  commitsAsOwner(repo);
  writeFileSync(join(repo,'package.json'),'{"name":"shop","scripts":{"test":"node --version"}}');
  git(repo,'add','-A');git(repo,'commit','-q','-m','Start');git(repo,'remote','add','origin',origin);
  return repo;
}
const worked=(steps:string[][],results:ReturnType<typeof insideClaudeCode>)=>results.forEach((result,index)=>
  assert.equal(result.status,0,`crucible ${steps[index]!.join(' ')}\n${result.stderr||result.stdout}`));

for(const [host,authority,connected] of [['github','ask',true],['github','all',false],['azure','ask',false],['azure','all',true]] as const){
  const origin=origins[host];
  test(`a chat sets a project up and a colleague joins it: ${host}, owner rights "${authority}", ${connected?'connected':'not connected yet'}`,t=>{
    const lead=person(t,authority,connected),repo=repository(lead.state,origin),before=lead.rights();
    const setup=[
      ['setup','status','--json'],
      ['init',repo,'--dry-run','--json'],
      ['init',repo,'--yes','--json'],
      ['setup','checks','add','unit','--','node','--version'],
      host==='azure'?['setup','tracker','scope','area:Shop\\Web']:['setup','tracker','none'],
      ['setup','intake','suggest'],
      ['setup','budget','--goal','1000000'],
      ['setup','decline','remoteWriters'],
      ['setup','decline','owner'],
      ['setup','sync'],
      ['setup','status','shop','--verify-checks','--json'],
      ['config'],
      ['setup','reviewers',host==='github'?'acme/web':'nora@example.com','tom'],
      ['version'],
    ];
    const results=lead.chat(repo,setup);
    worked(setup,results);
    assert.equal(JSON.parse(results[2]!.stdout).registered,true);
    assert.deepEqual(registeredProjects(lead.state).map(project=>project.id),['shop']);
    assert.ok(JSON.parse(results[10]!.stdout).checks.results.some((check:{name:string;exitCode:number})=>check.name==='unit'&&check.exitCode===0),results[10]!.stdout);
    const shared=JSON.parse(readFileSync(join(repo,'crucible.json'),'utf8'));
    assert.deepEqual(shared.setup.declined,['remoteWriters'],'The lead\'s own "no owner rights" stays out of the file the team shares.');
    assert.equal(JSON.parse(results[10]!.stdout).superagent.owner.status,authority==='all'?'done':'declined');
    assert.deepEqual(lead.rights(),before,'Setting a project up changes no right of the identity.');
    git(repo,'add','-A');git(repo,'commit','-q','-m','Crucible setup');

    const colleague=person(t,authority,connected),clone=join(colleague.state,'shop');
    git(colleague.state,'clone','-q',repo,clone);git(clone,'remote','set-url','origin',origin);
    const joining=[['setup','status','--json'],['init',clone,'--yes'],['setup','status','shop','--json'],['setup','decline','owner'],['setup','status','--json'],['init',clone,'--yes']];
    const joined=colleague.chat(clone,joining);
    worked(joining,joined);
    assert.match(joined[1]!.stdout,/Registered project shop on this computer\. Its settings came with the repository/);
    assert.doesNotMatch(joined[1]!.stdout,/Already initialized/);
    assert.match(joined[5]!.stdout,/Already initialized/);
    const first=JSON.parse(joined[2]!.stdout);
    assert.equal(first.repository.status,'done');
    assert.equal(first.superagent.owner.status,authority==='all'?'done':'missing','A colleague\'s answer is not this person\'s.');
    assert.equal(JSON.parse(joined[4]!.stdout).superagent.owner.status,authority==='all'?'done':'declined');
    assert.equal(git(clone,'status','--porcelain'),'','Joining leaves the shared repository as it is.');
    assert.deepEqual(colleague.rights(),before);
  });
}

test('setting a project up opens no other owner command, and never runs in an automatic wake',t=>{
  const {chat,rights,state}=person(t,'ask',true),repo=repository(state,origins.azure),before=rights();
  worked([['init',repo,'--yes']],chat(repo,[['init',repo,'--yes']]));
  const refused=[
    ['init',repo,'--force','--yes'],['init',repo,'--yolo','--yes'],['dashboard'],
    ['superagent','permissions','superagent','--grant','start','--project','shop'],
    ['superagent','permissions','superagent','--grant','owner','--project','shop'],
    ['superagent','install','second','--tool','claude'],
    ['project','remove','shop'],['uninstall'],
  ];
  const results=chat(repo,refused);
  refused.forEach((args,index)=>{
    assert.notEqual(results[index]!.status,0,args.join(' '));
    assert.match(results[index]!.stderr,/Missing permission 'owner'/,args.join(' '));
  });
  // Setup also answers who may act as owner, so it takes no identity.
  const [setup]=chat(repo,[['setup','--yes','--dry-run']],{withState:false,env:{CRUCIBLE_DEFAULT_STATE:state}});
  assert.notEqual(setup!.status,0);
  assert.match(setup!.stderr,/takes no superagent identity/);
  // A first limit is setup; a changed one spends the owner's money.
  const [first,changed]=chat(repo,[['setup','budget','--goal','1000'],['setup','budget','--goal','9000']]);
  assert.equal(first!.status,0,first!.stderr);
  assert.notEqual(changed!.status,0);
  assert.match(changed!.stderr,/already has a spending limit per goal/);
  for(const args of [['init',repo,'--yes'],['setup','decline','budgets'],['setup','status','--verify-checks'],['update','--check']]){
    const [woken]=chat(repo,[args],{env:{CRUCIBLE_SUPERAGENT_WAKE:'1'}});
    assert.notEqual(woken!.status,0,args.join(' '));
    assert.match(woken!.stderr,/automatic wake cannot run/,args.join(' '));
  }
  assert.deepEqual(rights(),before);
});

test('a superagent limited to one project or goal sets up nothing else',t=>{
  const one=person(t,'ask',true,{project:'books'}),repo=repository(one.state,origins.github);
  const [foreign]=one.chat(repo,[['init',repo,'--yes']]);
  assert.match(foreign!.stderr,/limited to project books, so it registers no other project.*superagent scope superagent --all-projects/);
  assert.equal(existsSync(join(repo,'crucible.json')),false);
  // Its own project it registers, under the name it is limited to.
  const own=join(one.state,'library');
  mkdirSync(own);git(own,'init','-q','-b','main');commitsAsOwner(own);
  worked([['init',own,'--id','books','--yes']],one.chat(own,[['init',own,'--id','books','--yes']]));
  git(own,'rm','-q','crucible.json');git(own,'commit','-q','-m','Remove');
  assert.notEqual(one.chat(own,[['init',own,'--id','other','--yes']])[0]!.status,0,'Not under another name in its own folder either.');
  mkdirSync(join(own,'src'));
  assert.match(one.chat(own,[['init',join(own,'src'),'--yes']])[0]!.stderr,/is inside the Git repository/);
  // A colleague sets the other one up.
  const owner=person(t,'ask',true);
  worked([['init',repo,'--yes']],owner.chat(repo,[['init',repo,'--yes']]));
  const [other]=one.chat(repo,[['setup','intake','skip']]);
  assert.notEqual(other!.status,0);
  assert.match(other!.stderr,/limited to project books/);
  const others=[['config',join(repo,'crucible.json')],['contract','check',repo],['update','--check']];
  one.chat(repo,others).forEach((result,index)=>{
    assert.notEqual(result.status,0,others[index]!.join(' '));
    assert.match(result.stderr,/limited to project books/,others[index]!.join(' '));
  });
  const goal=person(t,'ask',true,{project:'shop',goal:'goal-1'}),second=repository(goal.state,origins.github);
  const [init]=goal.chat(second,[['init',second,'--yes']]);
  assert.notEqual(init!.status,0);
  assert.equal(existsSync(join(second,'crucible.json')),false);
});

test('a chat that forgets --as gets the command that works, with its own name',t=>{
  const {chat,state}=person(t,'ask',true),repo=repository(state,origins.github);
  for(const args of [['init',repo,'--yes'],['version'],['update','--check']]){
    const [refused]=chat(repo,[args],{as:null});
    assert.notEqual(refused!.status,0,args.join(' '));
    assert.match(refused!.stderr,/Run it as this chat's identity: crucible .* --as superagent/,args.join(' '));
  }
  const [scope]=chat(repo,[['setup','tracker','scope','area:Shop\\Web']],{as:null});
  assert.match(scope!.stderr,/scope 'area:Shop\\Web'/,'The backslash is not doubled, because PowerShell would keep both.');
  const [installation]=chat(repo,[['setup','--yes','--dry-run']],{as:null,withState:false});
  assert.match(installation!.stderr,/crucible setup takes no superagent identity\. Run it in a shell that has not loaded the superagent token\./);
  assert.doesNotMatch(installation!.stderr,/--as/);
  assert.match(chat(repo,[['setup','--yes','--dry-run']],{withState:false})[0]!.stderr,/takes no superagent identity/);
  // After -- the words belong to the check, so the name goes before it.
  const [check]=chat(repo,[['setup','checks','add','unit','--','node','--version']],{as:null});
  assert.match(check!.stderr,/--as superagent -- node --version/);
});

test('the chat checks the installation as its superagent',t=>{
  const {chat,state}=person(t,'ask',true);
  const [doctor]=chat(state,[['doctor','--offline','--json']],{env:{CRUCIBLE_DEFAULT_STATE:state},withState:false});
  assert.ok(Array.isArray(JSON.parse(doctor!.stdout).checks),doctor!.stderr||doctor!.stdout);
});

test('a setup command stays in the state its identity was authorized in',t=>{
  const one=person(t,'ask',true),other=person(t,'ask',true),repo=repository(other.state,origins.github);
  worked([['init',repo,'--yes']],other.chat(repo,[['init',repo,'--yes']]));
  git(repo,'config','--local','crucible.test','1');
  writeFileSync(join(git(repo,'rev-parse','--absolute-git-dir'),'herdr-factory-state.json'),JSON.stringify({state:other.state}));
  const [result]=one.chat(one.state,[['setup','decline','owner','--project',repo]],{withState:false,env:{CRUCIBLE_DEFAULT_STATE:one.state}});
  assert.deepEqual(personalDeclines(other.state,'shop'),[],result!.stderr||result!.stdout);
  // Owner authority for all projects reaches every project of its own state, not another state.
  const all=person(t,'all',true);
  const queue=new WatchQueue(all.state,{busyMs:0});
  try{queue.superagents.setPermissionsAndOwnerProjects('superagent',[],['status'],['*']);}finally{queue.close();}
  const [verified]=all.chat(all.state,[['setup','status',repo,'--verify-checks','--json']],{withState:false,env:{CRUCIBLE_DEFAULT_STATE:all.state}});
  assert.equal(JSON.parse(verified!.stdout).state,all.state,verified!.stderr);
});

test('personal answers survive parallel saves, a damaged file is never overwritten, and removal forgets them',async t=>{
  const state=mkdtempSync(join(tmpdir(),'choices-')),file=join(state,'setup-choices.json');
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  await Promise.all([declinePersonally(state,'a','owner'),declinePersonally(state,'b','chat'),declinePersonally(state,'a','chat')]);
  assert.deepEqual(personalDeclines(state,'a').sort(),['chat','owner']);
  assert.deepEqual(personalDeclines(state,'b'),['chat']);
  await forgetPersonalChoices(state,'a');
  assert.deepEqual([personalDeclines(state,'a'),personalDeclines(state,'b')],[[],['chat']]);
  writeFileSync(file,'{broken');
  await assert.rejects(declinePersonally(state,'a','owner'),/Could not read your saved setup answers/);
  assert.equal(readFileSync(file,'utf8'),'{broken');
});

test('owner authority for all projects reads settings outside the listening scope, also with the plain permission',t=>{
  const {chat,state}=person(t,'all',true,{project:'books'}),repo=repository(state,origins.github);
  const steps=[['init',repo,'--yes'],['config',join(repo,'crucible.json')]];
  worked(steps,chat(repo,steps));
});

test('an automatic wake looks at the installation but asks no model',t=>{
  const {chat,state}=person(t,'ask',true),wake={CRUCIBLE_DEFAULT_STATE:state,CRUCIBLE_SUPERAGENT_WAKE:'1'};
  const [plain,deep]=chat(state,[['doctor','--offline','--json'],['doctor','--deep','--json']],{env:wake,withState:false});
  assert.ok(Array.isArray(JSON.parse(plain!.stdout).checks),plain!.stderr||plain!.stdout);
  assert.match(deep!.stderr+deep!.stdout,/An automatic wake cannot run doctor/);
});
