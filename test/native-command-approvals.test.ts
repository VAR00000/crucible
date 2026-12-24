import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {GitDelivery} from '../src/project/git.ts';
import type {Invocation} from '../src/agents/herdr.ts';
import {NativeCommandApprovals,approvalAnswerPath,approvalResponse,writeApprovalAnswer} from '../src/guard/native-command-approvals.ts';
import {DEFER_CODEX_SERVER_REQUEST} from '../src/agents/codex-connection.ts';
import {roleInvocationPolicy} from '../src/guard/role-invocation-policy.ts';
import {applyBackendRebind} from '../src/agents/backend-rebind.ts';

/** The retained requests that still wait or whose decision is not confirmed. */
function openApprovals(invocation:{directory:string}):{status:string;command?:string;cwd?:string;scopes?:string;reason?:string;waitUntil?:string}[]{
 const file=join(invocation.directory,'native-approvals.json');
 return existsSync(file)?JSON.parse(readFileSync(file,'utf8')).requests.filter((item:{status:string})=>['pending','decision-issued'].includes(item.status)):[];
}

async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-command-approval-')),repo=join(root,'repo'),git=new GitDelivery();mkdirSync(repo);
 await git.command(repo,'init','-b','main');await git.command(repo,'config','user.email','fixture@example.invalid');await git.command(repo,'config','user.name','Fixture');
 writeFileSync(join(repo,'a.txt'),'base');await git.command(repo,'add','a.txt');await git.command(repo,'commit','-m','base');
 const base=await git.command(repo,'rev-parse','HEAD');
 await git.command(repo,'switch','-c','retained');writeFileSync(join(repo,'a.txt'),'candidate');await git.command(repo,'commit','-am','candidate');
 const candidate=await git.command(repo,'rev-parse','HEAD');await git.command(repo,'switch','main');
 const workspace=await git.create({repo,target:'main'},'owned',join(root,'worker'),base),directory=join(root,'invocation');mkdirSync(directory);
 const invocation:Invocation={id:'owned-invocation',directory,cwd:workspace.path,executable:'codex',args:[],
  backend:{cli:'codex',model:testModel.modelId,reasoning:'low'},agent:{role:'developer',name:'Developer'},mvpMode:'change',
  routineApproval:{job:'owned',generation:1,workspace,repository:repo,target:'main',commits:[candidate]}};
 writeFileSync(join(directory,'invocation.json'),JSON.stringify(invocation));
 writeFileSync(join(directory,'native-session.json'),JSON.stringify({id:invocation.id,session:'thread'}));
 const record=(name:string,value:unknown)=>writeFileSync(join(directory,name+'.json'),JSON.stringify(value));
 const profiles=Array.from({length:4},(_,index)=>join(root,'profile-'+index+'.ps1'));
 const handler=()=>{const value=new NativeCommandApprovals(invocation,record,{startupProfiles:async (shell,cwd)=>{
  assert.equal(shell,join(process.env.WINDIR!,'System32','WindowsPowerShell','v1.0','powershell.exe'));
  assert.equal(cwd,workspace.path);
  return profiles;
 }});value.bindThread('thread');
  value.observe({method:'turn/started',params:{threadId:'thread',turn:{id:'turn'}}});return value;};
 const command='git merge --ff-only '+candidate;
 const request=(id='request',override:Record<string,unknown>={})=>({id,method:'item/commandExecution/requestApproval',
  params:{threadId:'thread',turnId:'turn',itemId:'item',command,cwd:workspace.path,availableDecisions:['accept','decline','cancel'],...override}});
 return {root,repo,git,base,candidate,workspace,directory,invocation,record,handler,request,command,profiles,close:()=>rmSync(root,{recursive:true,force:true})};
}

async function withUpstream(f:Awaited<ReturnType<typeof fixture>>,branch='main'){
 const remote=join(f.root,'remote.git');
 await f.git.command(f.root,'clone','--bare',f.repo,remote);
 await f.git.command(remote,'update-ref','refs/heads/'+branch,f.candidate);
 await f.git.command(f.repo,'remote','add','origin',remote);
 await f.git.command(f.repo,'config','branch.main.remote','origin');
 await f.git.command(f.repo,'config','branch.main.merge','refs/heads/'+branch);
 await f.git.command(f.repo,'update-ref','refs/remotes/origin/'+branch,f.base);
 f.invocation.routineApproval!.upstream={remote:'origin',branch};
 writeFileSync(join(f.directory,'invocation.json'),JSON.stringify(f.invocation));
 return remote;
}

for(const branch of ['main','release/main'])test('one scoped dry-run fetch reads configured upstream '+branch+' without changing refs or FETCH_HEAD',async()=>{
 const f=await fixture();try{
  const remote=await withUpstream(f,branch),handler=f.handler(),command='git fetch --dry-run origin '+branch;
  writeFileSync(join(f.workspace.path,'a.txt'),'active source edit');
  const before=await f.git.command(f.repo,'show-ref'),remoteBefore=await f.git.command(remote,'show-ref');
  const fetchHead=resolve(f.workspace.path,await f.git.command(f.workspace.path,'rev-parse','--git-path','FETCH_HEAD'));
  writeFileSync(fetchHead,'retained fetch evidence\n');
  assert.deepEqual(await handler.handle(f.request('fetch',{command})),{decision:'accept'});
  await f.git.command(f.workspace.path,'fetch','--dry-run','origin',branch);
  handler.observe({method:'item/completed',params:{threadId:'thread',turnId:'turn',item:{id:'item',type:'commandExecution',status:'completed',exitCode:0}}});
  assert.equal(await f.git.command(f.repo,'show-ref'),before);
  assert.equal(await f.git.command(remote,'show-ref'),remoteBefore);
  assert.equal(readFileSync(fetchHead,'utf8'),'retained fetch evidence\n');
  assert.equal(readFileSync(join(f.workspace.path,'a.txt'),'utf8'),'active source edit');
  assert.deepEqual(openApprovals(f.invocation),[]);
  assert.equal(await f.handler().handle(f.request('reconnected',{command})),DEFER_CODEX_SERVER_REQUEST);
 }finally{f.close();}
});

for(const mode of ['missing upstream','changed upstream','wrong branch','write fetch','compound fetch','managed network','extra permissions','human decision'] as const)
test('dry-run fetch preserves '+mode+' boundary',async()=>{
 const f=await fixture();try{
  await withUpstream(f);const override:Record<string,unknown>={command:'git fetch --dry-run origin main'};
  if(mode==='missing upstream')delete f.invocation.routineApproval!.upstream;
  if(mode==='changed upstream')await f.git.command(f.repo,'config','branch.main.merge','refs/heads/other');
  if(mode==='wrong branch')override.command='git fetch --dry-run origin other';
  if(mode==='write fetch')override.command='git fetch origin main';
  if(mode==='compound fetch')override.command='git fetch --dry-run origin main; git push origin main';
  if(mode==='managed network')override.networkApprovalContext={host:'github.com',protocol:'https'};
  if(mode==='extra permissions')override.additionalPermissions={network:{enabled:true}};
  if(mode==='human decision')override.availableDecisions=['decline','cancel'];
  writeFileSync(join(f.directory,'invocation.json'),JSON.stringify(f.invocation));
  assert.equal(await f.handler().handle(f.request('fetch',override)),DEFER_CODEX_SERVER_REQUEST);
  assert.equal(openApprovals(f.invocation)[0]?.status,'pending');
 }finally{f.close();}
});

test('one scoped native approval advances only its owned worktree and retains the actual outcome',async()=>{
 const f=await fixture();try{
  const handler=f.handler();
  assert.deepEqual(await handler.handle(f.request()),{decision:'accept'});
  await f.git.command(f.workspace.path,'merge','--ff-only',f.candidate);
  handler.observe({method:'serverRequest/resolved',params:{threadId:'thread',requestId:'request'}});
  handler.observe({method:'item/completed',params:{threadId:'thread',turnId:'turn',item:{id:'item',type:'commandExecution',status:'completed',exitCode:0}}});
  assert.equal(await f.git.command(f.workspace.path,'rev-parse','HEAD'),f.candidate);
  assert.equal(await f.git.target({repo:f.repo,target:'main'}),f.base);
  assert.deepEqual(openApprovals(f.invocation),[]);
  assert.equal(await f.handler().handle(f.request('reconnected')),DEFER_CODEX_SERVER_REQUEST,'Reconnect cannot approve a second execution');
 }finally{f.close();}
});

test('the exact Windows PowerShell envelope preserves a one-time scoped Git approval',{skip:process.platform!=='win32'&&'Codex wraps approval commands in Windows PowerShell only on Windows'},async()=>{
 const f=await fixture();
 const shell=join(process.env.WINDIR!,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const request={kind:'command',environmentId:'local',command:JSON.stringify(shell)+" -Command '"+f.command+"'",
  commandActions:[{type:'unknown',command:f.command}],proposedExecpolicyAmendment:[shell,'-Command',f.command]};
 try{
  assert.deepEqual(await f.handler().handle(f.request('wrapped',request)),{decision:'accept'});
  assert.equal(await f.handler().handle(f.request('git-executable-preview',{command:f.command.replace(/^git /,'git.exe ')})),DEFER_CODEX_SERVER_REQUEST);
  assert.equal(await f.handler().handle(f.request('legacy-preview',{command:f.command})),DEFER_CODEX_SERVER_REQUEST);
  const lower=shell.toLowerCase();
  assert.equal(await f.handler().handle(f.request('alternate-preview',{...request,
   command:JSON.stringify(lower)+" -Command '"+f.command+"'",proposedExecpolicyAmendment:[lower,'-Command',f.command]})),DEFER_CODEX_SERVER_REQUEST);
  assert.equal(await f.handler().handle(f.request('reconnect',request)),DEFER_CODEX_SERVER_REQUEST);
 }finally{f.close();}
});

for(const mode of ['compound display','different action','extra argument','other executable','remote environment','startup profile'] as const)
test('PowerShell approval rejects '+mode,{skip:process.platform!=='win32'&&'Codex wraps approval commands in Windows PowerShell only on Windows'},async()=>{
 const f=await fixture();
 const shell=join(process.env.WINDIR!,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const request={kind:'command',environmentId:'local',command:JSON.stringify(shell)+" -Command '"+f.command+"'",
  commandActions:[{type:'unknown',command:f.command}],proposedExecpolicyAmendment:[shell,'-Command',f.command]};
 try{
  if(mode==='startup profile')writeFileSync(f.profiles[0]!,'# A startup profile is present');
  const overrides={
   'compound display':{command:request.command+'; git status'},
   'different action':{commandActions:[{type:'unknown',command:f.command+'; git status'}]},
   'extra argument':{proposedExecpolicyAmendment:[shell,'-Command',f.command,'extra']},
   'other executable':{proposedExecpolicyAmendment:[join(f.root,'powershell.exe'),'-Command',f.command]},
   'remote environment':{environmentId:'remote'},
   'startup profile':{},
  };
  assert.equal(await f.handler().handle(f.request('rejected',{...request,...overrides[mode]})),DEFER_CODEX_SERVER_REQUEST);
 }finally{f.close();}
});

test('native approval waits remain visible for network and unbound commands without changing provider policy',async()=>{
 const f=await fixture();try{
  const handler=f.handler(),command='git fetch --dry-run origin main';
  assert.equal(await handler.handle(f.request('fetch',{command,networkApprovalContext:{host:'github.com',protocol:'https'}})),DEFER_CODEX_SERVER_REQUEST);
  const waits=openApprovals(f.invocation);
  assert.equal(waits.length,1);assert.equal(waits[0]?.command,command);assert.equal(waits[0]?.status,'pending');
  assert.equal(await f.git.command(f.workspace.path,'rev-parse','HEAD'),f.base);
  handler.observe({method:'serverRequest/resolved',params:{threadId:'thread',requestId:'fetch'}});
  assert.deepEqual(openApprovals(f.invocation),[]);
 }finally{f.close();}
});

for(const mode of ['wrong thread','wrong directory','compound command','not offered','reviewer','pause','unknown commit','shared target'] as const)
test('routine approval preserves '+mode+' boundary',async()=>{
 const f=await fixture();try{
  const override:Record<string,unknown>={};
  if(mode==='wrong thread')override.threadId='other';
  if(mode==='wrong directory')override.cwd=f.repo;
  if(mode==='compound command')override.command=f.command+'; git push origin main';
  if(mode==='not offered')override.availableDecisions=['decline','cancel'];
  if(mode==='reviewer')f.invocation.agent!.role='verifier';
  if(mode==='pause')writeFileSync(join(f.directory,'stop-requested.json'),JSON.stringify({id:f.invocation.id}));
  if(mode==='unknown commit')f.invocation.routineApproval!.commits=[];
  if(mode==='shared target'){f.invocation.cwd=f.repo;f.invocation.routineApproval!.workspace={path:f.repo,branch:'main',base:f.base};override.cwd=f.repo;}
  writeFileSync(join(f.directory,'invocation.json'),JSON.stringify(f.invocation));
  assert.equal(await f.handler().handle(f.request('request',override)),DEFER_CODEX_SERVER_REQUEST);
  assert.equal(await f.git.target({repo:f.repo,target:'main'}),f.base);
 }finally{f.close();}
});

test('native resolution during scope validation preserves the existing decision',async()=>{
 const f=await fixture();try{
  const handler=f.handler(),approval=handler.handle(f.request());
  handler.observe({method:'serverRequest/resolved',params:{threadId:'thread',requestId:'request'}});
  assert.equal(await approval,DEFER_CODEX_SERVER_REQUEST);
 }finally{f.close();}
});

test('concurrent requests cannot approve the same retained fast-forward twice',async()=>{
 const f=await fixture();try{
  const handler=f.handler();
  const decisions=await Promise.all([handler.handle(f.request('first')),handler.handle(f.request('second',{itemId:'second-item'}))]);
  assert.equal(decisions.filter(value=>value!==DEFER_CODEX_SERVER_REQUEST).length,1);
 }finally{f.close();}
});

test('runtime role binding retains known candidates while pauses and review-only assignments have no command authority',async()=>{
 const f=await fixture();try{
  const project={id:'project',repo:f.repo,target:'main',checks:[],upstream:{remote:'origin',branch:'main'}};
  const job={id:'owned',outcome:'Repair the retained candidate',generation:2,phase:'Working' as const,workspace:f.workspace,
   candidate:f.candidate,development:[],instructions:undefined};
  const selected=roleInvocationPolicy('developer',job,project);
  assert.ok(selected.routineApproval?.commits.includes(f.candidate));
  assert.deepEqual(selected.routineApproval?.upstream,project.upstream);
  assert.equal(roleInvocationPolicy('verifier',job,project).routineApproval,undefined);
  assert.ok(roleInvocationPolicy('developer',{...job,effect:'result'},project).routineApproval,'A legacy effect no longer removes command authority');
  assert.equal(roleInvocationPolicy('developer',{...job,phase:'Paused'},project).routineApproval,undefined);
  assert.equal(roleInvocationPolicy('developer',{...job,control:{kind:'pause'}},project).routineApproval,undefined);
 }finally{f.close();}
});

test('resumed workers retain a prior native denial instead of automatically approving the command again',async()=>{
 const f=await fixture();try{
  const prior=join(f.root,'prior');mkdirSync(prior);
  f.invocation.nativeResume={provider:'codex',session:'thread',path:join(prior,'rollout.jsonl'),invocation:'prior-invocation',directory:prior};
  writeFileSync(join(f.directory,'invocation.json'),JSON.stringify(f.invocation));
  writeFileSync(join(prior,'native-approvals.json'),JSON.stringify({version:1,invocation:'prior-invocation',requests:[{
   invocation:'prior-invocation',thread:'thread',turn:'previous',item:'previous',requestId:'previous',
   method:'item/commandExecution/requestApproval',status:'completed',outcome:'declined',command:f.command,cwd:f.workspace.path,
   observedAt:new Date().toISOString(),
  }]}));
  assert.equal(await f.handler().handle(f.request()),DEFER_CODEX_SERVER_REQUEST);
  assert.equal(openApprovals(f.invocation)[0]?.status,'pending');
 }finally{f.close();}
});

test('staging and committing in the assignment worktree is routine; hooks, shell syntax and other places are not',async()=>{
 const f=await fixture();try{
  const handler=f.handler(),ask=(id:string,command:string,cwd=f.workspace.path)=>handler.handle(f.request(id,{command,cwd,itemId:id}));
  assert.deepEqual(await ask('add','git add -- bin/ledger.js test/cli.test.js'),{decision:'accept'});
  assert.deepEqual(await ask('commit','git commit -m "Add --sum option"'),{decision:'accept'});
  // Codex wraps commands in Windows PowerShell only on Windows.
  if(process.platform==='win32'){
    const shell=join(process.env.WINDIR??'C:\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),inner='git commit -m "Wrapped commit"';
    assert.deepEqual(await handler.handle(f.request('wrapped',{itemId:'wrapped',kind:'command',environmentId:'local',command:JSON.stringify(shell)+" -Command '"+inner+"'",
     commandActions:[{type:'unknown',command:inner}],proposedExecpolicyAmendment:['git','commit']})),{decision:'accept'},'a proposed policy amendment is never adopted, so it does not block');
    const doubled="git commit -m 'Reject conflicting modes' -m 'Second paragraph.'";
    assert.deepEqual(await handler.handle(f.request('doubled',{itemId:'doubled',kind:'command',environmentId:'local',command:JSON.stringify(shell)+' -Command "'+doubled+'"',
     commandActions:[{type:'unknown',command:doubled}]})),{decision:'accept'},'Codex also wraps the script in double quotes');
    const expanded='git commit -m $(Get-Date)';
    assert.equal(await handler.handle(f.request('expanded',{itemId:'expanded',kind:'command',environmentId:'local',command:JSON.stringify(shell)+' -Command "'+expanded+'"',
     commandActions:[{type:'unknown',command:expanded}]})),DEFER_CODEX_SERVER_REQUEST,'double quotes would expand $()');
  }
  assert.equal(await ask('chain','git add -A; Remove-Item x'),DEFER_CODEX_SERVER_REQUEST);
  assert.equal(await ask('config','git -c core.hooksPath=x commit -m y'),DEFER_CODEX_SERVER_REQUEST);
  assert.equal(await ask('hard','git reset --hard HEAD~1'),DEFER_CODEX_SERVER_REQUEST);
  assert.equal(await ask('shared','git add a.txt',f.repo),DEFER_CODEX_SERVER_REQUEST,'never the shared checkout');
  const hooks=resolve(f.workspace.path,await f.git.command(f.workspace.path,'rev-parse','--git-path','hooks'));
  mkdirSync(hooks,{recursive:true});writeFileSync(join(hooks,'pre-commit'),'#!/bin/sh\nexit 0\n');
  assert.equal(await ask('hooked','git commit -m "with hook"'),DEFER_CODEX_SERVER_REQUEST,'a hook would run outside the sandbox');
  const saved=JSON.parse(readFileSync(join(f.directory,'native-approvals.json'),'utf8')).requests;
  assert.deepEqual(saved.find((item:{item:string})=>item.item==='add').authority,{job:'owned',generation:1,local:'git add -- bin/ledger.js test/cli.test.js'});
 }finally{f.close();}
});

test('a resumed worker decides a routine command its stopped predecessor left undecided',async()=>{
 const f=await fixture();try{
  const prior=join(f.root,'prior');mkdirSync(prior);
  f.invocation.nativeResume={provider:'codex',session:'thread',path:join(prior,'rollout.jsonl'),invocation:'prior-invocation',directory:prior};
  writeFileSync(join(f.directory,'invocation.json'),JSON.stringify(f.invocation));
  const command='git commit -m "Repair"';
  writeFileSync(join(prior,'native-approvals.json'),JSON.stringify({version:1,invocation:'prior-invocation',requests:[{
   invocation:'prior-invocation',thread:'thread',turn:'previous',item:'previous',requestId:'previous',
   method:'item/commandExecution/requestApproval',status:'pending',command,cwd:f.workspace.path,observedAt:new Date().toISOString(),
  }]}));
  assert.deepEqual(await f.handler().handle(f.request('again',{command})),{decision:'accept'});
 }finally{f.close();}
});

test('a rebound worker can take a routine approval using its effective binding',async()=>{
 const f=await fixture();try{
  f.record('backend-rebind',{version:1,id:f.invocation.id,role:'developer',from:f.invocation.backend,
   backend:{...f.invocation.backend,model:'rebound'},backendCommand:{executable:'codex',args:[]},executable:'codex',args:[]});
  Object.assign(f.invocation,applyBackendRebind(f.invocation));
  assert.deepEqual(await f.handler().handle(f.request()),{decision:'accept'});
 }finally{f.close();}
});

test('a command request retains the full command, working directory and every requested scope',async()=>{
 const f=await fixture();try{
  const additionalPermissions={fileSystem:{write:['C:/outside']}},networkApprovalContext={host:'example.invalid',protocol:'https'};
  await f.handler().handle(f.request('scopes',{additionalPermissions,networkApprovalContext}));
  const [pending]=openApprovals(f.invocation);
  assert.equal(pending?.command,f.command);
  assert.equal(pending?.cwd,f.workspace.path);
  assert.deepEqual(JSON.parse(pending!.scopes!),{additionalPermissions,networkApprovalContext});
 }finally{f.close();}
});

test('the worker declines a dashboard approval created after the deadline',async()=>{
 const f=await fixture();try{
  let clock=Date.now();const original=Date.now;Date.now=()=>clock;
  try{
   const handler=new NativeCommandApprovals(f.invocation,f.record,{waitMs:50,sleep:async ms=>{
    clock+=ms+1;
    writeFileSync(approvalAnswerPath(f.directory,'thread','late'),JSON.stringify({
     invocation:f.invocation.id,thread:'thread',requestId:'late',decision:'accept',by:'dashboard',at:new Date(Date.now()).toISOString()}));
   }});
   handler.bindThread('thread');
   assert.deepEqual(await handler.decide(f.request('late')),{decision:'decline'});
  }finally{Date.now=original;}
 }finally{f.close();}
});

test('an undecided request waits for the owner: the dashboard answer reaches the worker in its own shape',async()=>{
 const f=await fixture();try{
  const handler=new NativeCommandApprovals(f.invocation,f.record,{waitMs:60_000,sleep:()=>new Promise(resolve=>setTimeout(resolve,5))});
  handler.bindThread('thread');handler.observe({method:'turn/started',params:{threadId:'thread',turn:{id:'turn'}}});
  const command='python -c "print(1)"';
  const answer=handler.decide(f.request('network',{command,reason:'Fetch PyPI metadata'}));
  for(let attempt=0;attempt<100&&!openApprovals(f.invocation).some(item=>item.waitUntil);attempt++)await new Promise(resolve=>setTimeout(resolve,5));
  const [pending]=openApprovals(f.invocation);
  assert.equal(pending?.reason,'Fetch PyPI metadata');assert.ok(Date.parse(pending!.waitUntil!)>Date.now());
  assert.ok(writeApprovalAnswer(f.directory,{invocation:f.invocation.id,thread:'thread',requestId:'network',decision:'accept',by:'dashboard'}));
  assert.deepEqual(await answer,{decision:'accept'});
  const saved=JSON.parse(readFileSync(join(f.directory,'native-approvals.json'),'utf8')).requests[0];
  assert.equal(saved.status,'decision-issued');assert.deepEqual([saved.decision.by,saved.decision.decision],['owner','accept']);
  // Other request kinds answer in their own protocol shape; a question for input can only be declined.
  assert.deepEqual(approvalResponse('item/permissions/requestApproval',{permissions:{network:{enabled:true}}},'accept'),{permissions:{network:{enabled:true}},scope:'turn'});
  assert.deepEqual(approvalResponse('item/permissions/requestApproval',{},'decline'),{permissions:{}});
  assert.deepEqual(approvalResponse('mcpServer/elicitation/request',{},'decline'),{action:'decline'});
  assert.deepEqual(approvalResponse('item/commandExecution/requestApproval',{availableDecisions:['accept','cancel']},'decline'),{decision:'cancel'});
 }finally{f.close();}
});

test('nobody answering declines after the bounded wait and tells the worker why',async()=>{
 const f=await fixture();try{
  let clock=0;const steered:unknown[]=[];
  const handler=new NativeCommandApprovals(f.invocation,f.record,{waitMs:30*60_000,sleep:async ms=>{clock+=ms;}});
  const realNow=Date.now;Date.now=()=>realNow()+clock;
  try{
   handler.bindThread('thread');handler.observe({method:'turn/started',params:{threadId:'thread',turn:{id:'turn'}}});
   handler.bindSteer(async(...args)=>{steered.push(args);});
   assert.deepEqual(await handler.decide(f.request('late',{command:'python -c "x"',reason:'Pin uv'})),{decision:'decline'});
  }finally{Date.now=realNow;}
  assert.ok(clock>=29.9*60_000,'the wait lasted the configured 30 minutes: '+clock);
  const saved=JSON.parse(readFileSync(join(f.directory,'native-approvals.json'),'utf8')).requests[0];
  assert.deepEqual([saved.status,saved.decision.by,saved.decision.decision],['decision-issued','timeout','decline']);
  assert.equal(steered.length,1);
  const [thread,turn,text]=steered[0] as [string,string,string];
  assert.deepEqual([thread,turn],['thread','turn']);
  assert.match(text,/declined your request to run python -c "x" because nobody answered it within 30 minutes \(your reason: Pin uv\)/);
  assert.match(text,/permissions\.network/);
 }finally{f.close();}
});

test('the answer writer refuses to publish a dashboard decision at the deadline',async()=>{
 const f=await fixture();try{
  const answer={invocation:f.invocation.id,thread:'thread',requestId:'expired',decision:'accept',by:'dashboard'} as const;
  assert.equal(writeApprovalAnswer(f.directory,answer,Date.now()),false);
  assert.equal(existsSync(approvalAnswerPath(f.directory,answer.thread,answer.requestId)),false);
 }finally{f.close();}
});

test('a request answered in the worker terminal, a child thread request and an allowed network host',async()=>{
 const f=await fixture();try{
  f.invocation.backendCommand={executable:'codex',args:[],network:['pypi.org']};
  writeFileSync(join(f.directory,'invocation.json'),JSON.stringify(f.invocation));
  const handler=new NativeCommandApprovals(f.invocation,f.record,{waitMs:60_000,sleep:()=>new Promise(resolve=>setTimeout(resolve,5))});
  handler.bindThread('thread');handler.observe({method:'turn/started',params:{threadId:'thread',turn:{id:'turn'}}});
  // A delegated child's request is recorded and waits like the worker's own.
  const child=handler.decide({id:7,method:'item/commandExecution/requestApproval',params:{threadId:'child',turnId:'child-turn',itemId:'i',command:'npm install',availableDecisions:['accept','decline']}});
  for(let attempt=0;attempt<100&&!JSON.parse(readFileSync(join(f.directory,'native-approvals.json'),'utf8')).requests.some((item:{waitUntil?:string})=>item.waitUntil);attempt++)
   await new Promise(resolve=>setTimeout(resolve,5));
  handler.observe({method:'serverRequest/resolved',params:{threadId:'child',requestId:7}});
  assert.equal(await child,DEFER_CODEX_SERVER_REQUEST,'the terminal answered it: the Factory sends nothing');
  assert.deepEqual(await handler.decide(f.request('proxy',{command:'pip download uv',networkApprovalContext:{host:'PyPI.org',protocol:'https'}})),{decision:'accept'});
  const saved=JSON.parse(readFileSync(join(f.directory,'native-approvals.json'),'utf8')).requests;
  assert.deepEqual(saved.map((item:{thread:string;status:string})=>[item.thread,item.status]),[['child','resolved'],['thread','decision-issued']]);
  assert.equal(saved[1].authority.network,'pypi.org');
 }finally{f.close();}
});

test('the deadline and the owner answer through one file: exactly one decides, and typed request ids never share it',async()=>{
 const f=await fixture();try{
  assert.notEqual(approvalAnswerPath(f.directory,'thread',1),approvalAnswerPath(f.directory,'thread','1'));
  let clock=0;
  const handler=new NativeCommandApprovals(f.invocation,f.record,{waitMs:60_000,sleep:async ms=>{clock+=ms;
   // The owner answers in the last second before the deadline.
   if(clock>=59_000&&!owner){owner=writeApprovalAnswer(f.directory,{invocation:f.invocation.id,thread:'thread',requestId:'race',decision:'accept',by:'dashboard'});}}});
  let owner=false;
  const realNow=Date.now;Date.now=()=>realNow()+clock;
  try{
   handler.bindThread('thread');handler.observe({method:'turn/started',params:{threadId:'thread',turn:{id:'turn'}}});
   assert.deepEqual(await handler.decide(f.request('race',{command:'python -c "x"'})),{decision:'accept'});
  }finally{Date.now=realNow;}
  assert.equal(owner,true);
  assert.equal(writeApprovalAnswer(f.directory,{invocation:f.invocation.id,thread:'thread',requestId:'race',decision:'decline',by:'timeout'}),false,'a second answer is refused');
  // A permission request records exactly what it would grant.
  const asked=new NativeCommandApprovals(f.invocation,f.record);asked.bindThread('thread');
  await asked.handle({id:'scope',method:'item/permissions/requestApproval',params:{threadId:'thread',turnId:'turn',itemId:'p',permissions:{network:{enabled:true},fileSystem:{write:['C:/outside']}}}});
  const saved=JSON.parse(readFileSync(join(f.directory,'native-approvals.json'),'utf8')).requests.find((item:{requestId:string})=>item.requestId==='scope');
  assert.match(saved.scopes,/"write": \[\s*"C:\/outside"/);
 }finally{f.close();}
});
