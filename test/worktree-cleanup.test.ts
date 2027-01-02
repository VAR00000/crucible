import './require-harness.ts';
﻿import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {chmodSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,renameSync,rmSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join,toNamespacedPath} from 'node:path';
import {createInterface} from 'node:readline';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {cleanupFactoryWorktrees,watchWorkerCleanup,type CleanupGoalObservation} from '../src/work/worktree-cleanup.ts';
import {GitDelivery} from '../src/project/git.ts';
import {FactoryStore} from '../src/store.ts';
import {ensureTemporalRoute} from '../src/project/temporal-route.ts';
import {loadProject} from '../src/project/project.ts';
import {canonicalPath,samePath} from '../src/platform/path-identity.ts';
import {ownedDirectoryIdentity,removeOwnedDirectory} from '../src/platform/remove-owned-directory.ts';
import {windowsJobExecutable} from '../src/platform/windows-job.ts';
import {Connection,WorkflowClient} from '@temporalio/client';
import {observeCleanupGoal} from '../src/work/temporal-assignment-status.ts';
import {HerdrAdapter} from '../src/agents/herdr.ts';

const git=(cwd:string,...args:string[])=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.invalid',...args],{cwd,encoding:'utf8',windowsHide:true}).trim();
const day=86_400_000;

function fixture(t:import('node:test').TestContext){
 const root=realpathSync.native(mkdtempSync(join(tmpdir(),'hf-cleanup-')));
 let store:FactoryStore|undefined;
 t.after(()=>{
  store?.close();
  rmSync(toNamespacedPath(root),{recursive:true,force:true,maxRetries:3});
 });
 const repo=join(root,'repo'),state=join(root,'crucible');
 mkdirSync(repo);mkdirSync(state);
 git(repo,'init','-q','-b','main');writeFileSync(join(repo,'a.txt'),'a');git(repo,'add','.');git(repo,'commit','-qm','base');
 const assignment=(id:string,work=join(state,'worktrees',id,'work'),intake='goal-'+id)=>{
  git(repo,'worktree','add','-q','-b','factory/'+id,work,'main');
  writeFileSync(join(work,id+'.txt'),id);git(work,'add','.');git(work,'commit','-qm',id);
  mkdirSync(join(state,'native',intake,'artifacts','temporal-1',id),{recursive:true});
  return work;
 };
 return {root,repo,state,assignment,openStore:()=>store=new FactoryStore(join(state,'factory.sqlite'))};
}

test('cleanup reclaims delivered work, retains blocked and cancelled work until due, and skips active work',async t=>{
 const {root,repo,state,assignment}=fixture(t);
 const delivered=assignment('delivered');
 git(repo,'merge','-q','--ff-only','factory/delivered');
 const blocked=assignment('blocked'),cancelled=assignment('cancelled'),running=assignment('running');
 const superseded=assignment('superseded');
 const dirty=assignment('dirty');writeFileSync(join(dirty,'a.txt'),'edited');
 git(repo,'branch','factory/foreign');
 const outside=join(root,'outside');mkdirSync(outside);writeFileSync(join(outside,'keep.txt'),'survives');
 const deep=join(delivered,'.runtime','a'.repeat(140),'b'.repeat(140));
 mkdirSync(toNamespacedPath(deep),{recursive:true});
 const readonly=toNamespacedPath(join(deep,'read-only.txt'));
 writeFileSync(readonly,'reclaim this file');chmodSync(readonly,0o444);
 symlinkSync(outside,join(delivered,'.runtime','junction'),'junction');

 const settledAt=Date.now();
 let now=settledAt+day, indexing=true;
 let fallback=false;
 const adapter=new class extends GitDelivery {
  override async removeCheckoutWithGit(repo:string,path:string,...args:[string,string,string,boolean]){
   if(samePath(path,delivered))fallback=true;
   return super.removeCheckoutWithGit(repo,path,...args);
  }
 };
 const options={repo,target:'main',state,git:adapter,now:()=>now,goal:async(_intake:string,id:string)=>({
  active:id==='running',cancelled:id==='cancelled',settledAt,
  delivered:id==='delivered',superseded:id==='superseded',
 }),retire:async(work:string,remove:()=>Promise<void>)=>{
  if(indexing&&work===delivered)return 'busy' as const;
  await remove();
 }};
 const early=Object.fromEntries((await cleanupFactoryWorktrees(options)).map(item=>[item.id,item]));
 assert.equal(early.delivered?.status,'kept');
 assert.match(early.blocked?.reason??'',/2 days/);
 assert.equal(early.cancelled?.status,'kept');
 assert.equal(early.superseded?.status,'removed',early.superseded?.reason??'missing cleanup result');
 assert.equal(existsSync(superseded),false);
 indexing=false;
 now=settledAt+3*day;
 const results=Object.fromEntries((await cleanupFactoryWorktrees(options)).map(item=>[item.id,item]));
 assert.equal(results.delivered?.status,'removed',results.delivered?.reason??'missing cleanup result');
 assert.ok((results.delivered?.bytesFreed??0)>=17);
 // Only Windows first tries Git removal under its sharing guard.
 assert.equal(fallback,process.platform==='win32','Git removal was attempted with the Windows sharing guard');
 assert.equal(results.blocked?.status,'removed');
 assert.equal(results.cancelled?.status,'removed');
 for(const work of [delivered,blocked,cancelled])assert.equal(existsSync(work),false,work);
 for(const work of [running,dirty])assert.equal(existsSync(work),true,work);
 assert.equal(readFileSync(join(outside,'keep.txt'),'utf8'),'survives');
 assert.deepEqual(git(repo,'branch','--list','factory/*','--format=%(refname:short)').split('\n').sort(),
  ['factory/blocked','factory/cancelled','factory/dirty','factory/foreign','factory/running','factory/superseded']);
 assert.equal(git(repo,'log','-1','--format=%s','main'),'delivered');
 assert.ok(!git(repo,'worktree','list','--porcelain').includes('factory/delivered'),'fallback retired its Git registration');
});

test('the worker removes newly delivered work and retries retired checkouts while preserving active work',async t=>{
 const {repo,state,assignment,openStore}=fixture(t);
 const project=loadProject(join(repo,'crucible.json'),JSON.stringify({
  id:'fixture',repo,target:'main',codebaseMemory:false,cleanup:{retainDays:1},
  checks:[{name:'fixture',executable:process.execPath,args:['--version']}],
 }));
 assert.deepEqual(project.cleanup,{retainDays:1});
 const store=openStore();
 ensureTemporalRoute(store,project);
 const add=(id:string)=>{
  const intake=store.createIntake(project.id,id,{brief:{outcome:id,acceptance:['Done'],dependencies:[]}});
  const request={workflowType:'goalWorkflow' as const,namespace:'default',revision:intake.revision,taskQueue:'test',fingerprint:id};
  store.recordTemporalAdmission(intake.id,request);
  store.recordTemporalAdmission(intake.id,request,id);
  return {intake,work:assignment(id,undefined,intake.id),evidenceDirectory:join(state,'native',intake.id,'artifacts','temporal-1',id,'verifier')};
 };
 const retryId='00000000-0000-4000-8000-000000000001';
 const original=add('original'),retry=add(retryId);
 const leftover=join(state,'worktrees','00000000-0000-4000-8000-000000000002');
 const occupied=join(state,'worktrees','00000000-0000-4000-8000-000000000003');
 const linked=join(state,'worktrees','00000000-0000-4000-8000-000000000004');
 const unrelated=join(state,'worktrees','unrelated');
 const outside=join(state,'..','outside');
 for(const path of [leftover,occupied,unrelated,outside])mkdirSync(path);
 writeFileSync(join(occupied,'work.cleanup'),'retained intent');
 symlinkSync(outside,linked,'junction');
 const target=git(repo,'rev-parse','main');
 let failUnlock=true;
 const adapter=new class extends GitDelivery {
  override async command(cwd:string,...args:string[]){
   if(failUnlock&&args[0]==='worktree'&&['remove','unlock'].includes(args[1]!))throw Error('simulated sharing violation');
   return super.command(cwd,...args);
  }
 };
 const {path:check,owner}=await adapter.prepareDetachedWorktree(repo,join(state,'c','1'.repeat(24)),target,state);
 const live=await adapter.prepareDetachedWorktree(repo,join(state,'c','2'.repeat(24)),target,state);
 await assert.rejects(adapter.removeDetachedWorktree(repo,check,owner,state),/simulated sharing violation/);
 assert.ok(existsSync(check+'.retired'));
 failUnlock=false;
 const ticket={tracker:'github' as const,id:'558',url:'https://github.com/example/project/issues/558'};
 for(const {intake} of [original,retry])store.claimTicket({intake:intake.id,outcome:'outcome',title:'Fixture',ticket});
 const observations=new Map<string,CleanupGoalObservation>([
  [original.intake.id,{active:false,cancelled:false,startedAt:Date.now()-10_000,closedAt:Date.now()-5_000,
   receipts:[{key:'outcome',status:'Blocked',evidenceDirectory:original.evidenceDirectory}]}],
  [retry.intake.id,{active:true,cancelled:false,startedAt:Date.now(),receipts:[]}],
 ]);
 const stop=new AbortController();
 const watcher=watchWorkerCleanup(store,state,stop.signal,async intake=>observations.get(intake.id),25);
 const waitFor=async(condition:()=>boolean)=>{
  const deadline=Date.now()+20_000;
  while(!condition()){
   assert.ok(Date.now()<deadline,'worker cleanup did not complete');
   await delay(25);
  }
 };
 try{
  await waitFor(()=>!existsSync(check+'.retired'));
  assert.equal(existsSync(leftover),false);
  for(const path of [occupied,unrelated,linked,outside])assert.ok(existsSync(path),path);
  assert.ok(existsSync(original.work));
  assert.ok(existsSync(retry.work));
  assert.ok(existsSync(live.path));
  git(repo,'merge','-q','--ff-only','factory/'+retryId);
  observations.set(retry.intake.id,{...observations.get(retry.intake.id)!,receipts:[
   {key:'outcome',status:'Delivered',evidenceDirectory:retry.evidenceDirectory}]});
  await waitFor(()=>!existsSync(retry.work)&&!existsSync(original.work));
 }finally{stop.abort();await watcher;}
 assert.equal(existsSync(dirname(retry.work)),false);
 assert.equal(git(repo,'branch','--list','factory/*','--format=%(refname:short)'),'factory/original');
 assert.ok(existsSync(live.path));
});

test('cleanup owns only worktrees inside its state, including through a migrated state junction',async t=>{
 const {root,repo,state,assignment}=fixture(t);
 const legacy=join(root,'herdr-factory');
 symlinkSync(state,legacy,'junction');
 const inside=assignment('inside'),sibling=assignment('sibling',join(root,'crucible-backup','sibling','work'));
 const options={repo,target:'main',goal:async()=>({active:false,cancelled:true,settledAt:0})};
 const results=await cleanupFactoryWorktrees({...options,state:legacy});
 assert.equal(results.find(item=>item.id==='inside')?.status,'removed');
 assert.equal(existsSync(inside),false);
 assert.equal(results.find(item=>item.id==='sibling')?.reason,'worktree is outside this Crucible state');
 assert.equal(existsSync(sibling),true);
});

test('cleanup preserves residual files when interrupted removal lost its Git metadata',async t=>{
 const {repo,state,assignment}=fixture(t),branch='factory/interrupted';
 const work=assignment('interrupted');
 git(repo,'merge','-q','--ff-only',branch);
 const commit=git(repo,'rev-parse',branch),entry=lstatSync(work,{bigint:true});
 writeFileSync(work+'.cleanup',JSON.stringify({identity:`${entry.dev}:${entry.ino}:${entry.birthtimeNs}`,branch,commit,repo:realpathSync.native(repo)}));
 unlinkSync(join(work,'.git'));
 git(repo,'worktree','prune','--expire','now');
 assert.ok(!git(repo,'worktree','list','--porcelain').includes(branch));
 const results=await cleanupFactoryWorktrees({repo,state,target:'main',goal:async()=>({active:false,cancelled:false,delivered:true})});
 assert.equal(results[0]?.status,'kept');
 assert.equal(readFileSync(join(work,'interrupted.txt'),'utf8'),'interrupted');
 assert.equal(git(repo,'rev-parse',branch),commit);
});

const expired=async()=>({active:false,cancelled:true,settledAt:0});

for(const change of ['new file','tracked edit','file in disposable directory','Git lock'] as const)test(`cleanup keeps a checkout after a late ${change}`,async t=>{
 const {repo,state,assignment}=fixture(t),work=assignment('late-change');
 mkdirSync(join(work,'src'));writeFileSync(join(work,'src','tracked.ts'),'committed');
 git(work,'add','src');git(work,'commit','-qm','tracked source');
 mkdirSync(join(work,'.runtime'));
 const draft=join(work,change==='file in disposable directory'?'.runtime':'src',change==='tracked edit'?'tracked.ts':'draft.ts');
 // The change lands after the manifest capture, at the final registration read. Windows reaches it two reads after its
 // guarded Git removal. Elsewhere there is no such step: it is the fifth read, after the listing, the retirement,
 // the first ownership check and the manifest capture.
 const lateRead=process.platform==='win32'?2:5;
 let reads=0,afterGuard=process.platform!=='win32';
 const adapter=new class extends GitDelivery {
  override async removeCheckoutWithGit(...args:Parameters<GitDelivery['removeCheckoutWithGit']>){
   try{await super.removeCheckoutWithGit(...args);}finally{afterGuard=true;}
  }
  override async command(cwd:string,...args:string[]){
   const result=await super.command(cwd,...args);
   if(afterGuard&&args[0]==='worktree'&&args[1]==='list'&&++reads===lateRead){
    if(change==='Git lock')git(repo,'worktree','lock','--reason','owner lock',work);
    else writeFileSync(draft,'only copy');
   }
   return result;
  }
 };
 const [result]=await cleanupFactoryWorktrees({repo,state,target:'main',git:adapter,goal:expired});
 assert.ok(reads>=lateRead,'the change was made after the last Git registration read');
 assert.ok(existsSync(join(work,'.git')));
 if(change==='Git lock')assert.match(git(repo,'worktree','list','--porcelain'),/locked owner lock/);
 else assert.equal(readFileSync(draft,'utf8'),'only copy');
 assert.equal(result?.status,'kept',result?.reason??'missing cleanup result');
 assert.match(result?.reason??'',change==='Git lock'?/locked/i:/changed during cleanup/i);
});

test('cleanup refuses a symbolic assignment ref and keeps its owner branch',async t=>{
 const {repo,state,assignment}=fixture(t),work=assignment('symbolic'),branch='factory/symbolic';
 git(repo,'merge','-q','--ff-only',branch);
 const commit=git(repo,'rev-parse',branch);
 git(repo,'branch','owner',commit);
 git(repo,'symbolic-ref','refs/heads/'+branch,'refs/heads/owner');
 const [result]=await cleanupFactoryWorktrees({repo,state,target:'main',goal:async()=>({active:false,cancelled:false,delivered:true})});
 assert.equal(result?.status,'kept',result?.reason??'missing cleanup result');
 assert.match(result?.reason??'',/symbolic/);
 assert.ok(existsSync(work));
 assert.equal(git(repo,'symbolic-ref','refs/heads/'+branch),'refs/heads/owner');
 assert.equal(git(repo,'rev-parse','--verify','refs/heads/owner'),commit);
});

test('a symbolic ref installed immediately before branch deletion leaves both refs in place',async t=>{
 const {repo}=fixture(t),branch='factory/ref-race',ref='refs/heads/'+branch,owner='refs/heads/owner';
 const commit=git(repo,'rev-parse','main');
 git(repo,'branch','owner');git(repo,'branch',branch);
 let changed=false;
 const adapter=new class extends GitDelivery {
  override async command(cwd:string,...args:string[]){
   const result=await super.command(cwd,...args);
   if(!changed&&args[0]==='for-each-ref'&&args.includes('--format=%(worktreepath)')){
    changed=true;
    git(repo,'symbolic-ref',ref,owner);
   }
   return result;
  }
 };
 await assert.rejects(adapter.deleteDeliveredBranch({repo,target:'main'},branch,commit),/symbolic/);
 assert.equal(git(repo,'symbolic-ref',ref),owner);
 assert.equal(git(repo,'rev-parse','--verify',owner),commit);
});

test('a dirty checkout is kept before entering graph retirement',async t=>{
 const {repo,state,assignment}=fixture(t),work=assignment('dirty-graph');
 writeFileSync(join(work,'a.txt'),'owner edit');
 let retireCalls=0;
 const [result]=await cleanupFactoryWorktrees({repo,state,target:'main',goal:expired,retire:async(_work,remove)=>{
  retireCalls++;
  await remove();
 }});
 assert.equal(result?.status,'kept',result?.reason??'missing cleanup result');
 assert.equal(retireCalls,0);
 assert.equal(readFileSync(join(work,'a.txt'),'utf8'),'owner edit');
});

test('cleanup counts unique untracked and ignored files and skips known disposable directories',async t=>{
 const {repo,state,assignment}=fixture(t);
 writeFileSync(join(repo,'.gitignore'),'secret.txt\nnode_modules/\n/.factory/bootstrap/\n');
 git(repo,'add','.gitignore');git(repo,'commit','-qm','ignore rules');
 const work=assignment('unique');
 writeFileSync(join(work,'draft.ts'),'only copy');
 writeFileSync(join(work,'secret.txt'),'only ignored copy');
 for(const path of ['node_modules','.venv','.factory/bootstrap']){
  mkdirSync(join(work,path),{recursive:true});writeFileSync(join(work,path,'generated'),'disposable');
 }
 const sweep=()=>cleanupFactoryWorktrees({repo,state,target:'main',goal:expired});
 const [kept]=await sweep();
 assert.equal(kept?.status,'kept');
 assert.match(kept?.reason??'',/^has files that exist nowhere else \(2\)$/);
 assert.equal(readFileSync(join(work,'draft.ts'),'utf8'),'only copy');
 assert.equal(readFileSync(join(work,'secret.txt'),'utf8'),'only ignored copy');
 unlinkSync(join(work,'draft.ts'));unlinkSync(join(work,'secret.txt'));
 assert.equal((await sweep())[0]?.status,'removed');
});

test('cleanup keeps initialized submodules whose ignored files the parent index cannot verify',async t=>{
 const {root,repo,state,assignment}=fixture(t),library=join(root,'library');
 mkdirSync(library);git(library,'init','-q','-b','main');
 writeFileSync(join(library,'.gitignore'),'draft.txt\n');git(library,'add','.gitignore');git(library,'commit','-qm','library');
 git(repo,'-c','protocol.file.allow=always','submodule','add','-q','--',library,'vendor');
 git(repo,'commit','-qm','add submodule');
 const work=assignment('populated-submodule');
 git(work,'-c','protocol.file.allow=always','submodule','update','--init','-q');
 const draft=join(work,'vendor','draft.txt');
 writeFileSync(draft,'only copy');
 const [result]=await cleanupFactoryWorktrees({repo,state,target:'main',goal:expired});
 assert.equal(result?.status,'kept');
 assert.equal(readFileSync(draft,'utf8'),'only copy');
});

test('cleanup serializes removal and rechecks a retained intent after a tracked edit',async t=>{
 const {repo,state,assignment}=fixture(t),work=assignment('retry-edit'),branch='factory/retry-edit';
 const commit=git(repo,'rev-parse',branch);
 const entry=lstatSync(work,{bigint:true});
 writeFileSync(work+'.cleanup',JSON.stringify({identity:`${entry.dev}:${entry.ino}:${entry.birthtimeNs}`,branch,commit,repo:realpathSync.native(repo)}));
 let started!:()=>void,release!:()=>void;
 const entered=new Promise<void>(resolve=>{started=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
 const first=new GitDelivery().removeWorktree(repo,work,state,branch,commit,async(_path,remove)=>{
  started();await gate;await remove();
 });
 await entered;
 try{
  let enteredSecond=false;
  assert.equal(await new GitDelivery().removeWorktree(repo,work,state,branch,commit,async()=>{
   enteredSecond=true;return 'busy';
  }),'busy');
  assert.equal(enteredSecond,false,'the second sweeper never enters retirement');
 }finally{writeFileSync(join(work,'a.txt'),'owner edit');release();await first.catch(()=>{});}
 await assert.rejects(new GitDelivery().removeWorktree(repo,work,state,branch,commit),/uncommitted|commit or discard/i);
 assert.equal(readFileSync(join(work,'a.txt'),'utf8'),'owner edit');
});

test('the Windows mutex owner finishes its own deletion when the controller pipe closes',{skip:process.platform!=='win32'&&'The checkout mutex belongs to the native Windows helper'},async t=>{
 const {state}=fixture(t),work=join(state,'abandoned');
 mkdirSync(work);
 const key=createHash('sha256').update(canonicalPath(work)).digest('hex');
 const args=['checkout-lock',key],options={windowsHide:true};
 const helper=spawn(windowsJobExecutable(),args,options),closed=once(helper,'close');
 const lines=createInterface({input:helper.stdout})[Symbol.asyncIterator]();
 try{
  assert.equal((await lines.next()).value,'ready');
  assert.equal(execFileSync(windowsJobExecutable(),args,{...options,encoding:'utf8'}).trim(),'busy');
  const remove=['remove-empty-directory','abandoned',ownedDirectoryIdentity(work)!,toNamespacedPath(state),ownedDirectoryIdentity(state)!];
  helper.stdin.end(remove.map(field=>Buffer.from(field).toString('base64')).join(' ')+'\n');
  assert.equal((await lines.next()).value,'ok 0','the helper that took the mutex must execute deletion even after EOF');
  assert.equal(existsSync(work),false);
 }finally{helper.stdin.end();await closed;}
});

test('a Git refusal does not fall back, and a filesystem failure retires only its own registration',{skip:process.platform!=='win32'&&'Only Windows tries guarded Git removal before its own deletion'},async t=>{
 const {root,repo,state,assignment}=fixture(t),branch='factory/locked-race',work=assignment('locked-race');
 const commit=git(repo,'rev-parse',branch),external=join(root,'external'),offline=join(root,'offline');
 git(repo,'worktree','add','--detach',external,'main');
 renameSync(external,offline);
 let failure='refusal';
 const adapter=new class extends GitDelivery {
  override async removeCheckoutWithGit(){
   if(failure==='refusal'){
    git(repo,'worktree','lock','--reason','owner lock',work);
    throw Error('fatal: cannot remove a locked working tree');
   }
   if(failure==='locked sharing')git(repo,'worktree','lock','--reason','owner lock',work);
   throw Error('simulated sharing violation');
  }
 };
 await assert.rejects(adapter.removeWorktree(repo,work,state,branch,commit),/lock/);
 assert.ok(existsSync(work));
 git(repo,'worktree','unlock',work);failure='locked sharing';
 await assert.rejects(adapter.removeWorktree(repo,work,state,branch,commit),/lock/);
 assert.ok(existsSync(work));
 git(repo,'worktree','unlock',work);failure='sharing';
 await adapter.removeWorktree(repo,work,state,branch,commit);
 assert.equal(existsSync(work),false);
 assert.ok(git(repo,'worktree','list','--porcelain').replaceAll('/','\\').includes(external));
 assert.ok(!git(repo,'worktree','list','--porcelain').includes(branch));
});

test('the removal helper refuses a reparse replacement of the owned directory before use',async t=>{
 const {root,state}=fixture(t),work=join(state,'work'),outside=join(root,'outside');
 mkdirSync(work);mkdirSync(outside);writeFileSync(join(outside,'keep.txt'),'outside');
 const entry=lstatSync(work,{bigint:true});
 const identity=`${entry.dev}:${entry.ino}:${entry.birthtimeNs}`;
 renameSync(work,join(state,'moved'));
 symlinkSync(outside,work,'junction');
 await assert.rejects(removeOwnedDirectory(state,work,identity),/ownership|reparse/i);
 assert.ok(lstatSync(work).isSymbolicLink());
 assert.equal(readFileSync(join(outside,'keep.txt'),'utf8'),'outside');
 const alias=join(state,'alias'),inside=join(state,'moved','nested');
 mkdirSync(inside);writeFileSync(join(inside,'keep.txt'),'inside');
 symlinkSync(join(state,'moved'),alias,'junction');
 await assert.rejects(removeOwnedDirectory(state,join(alias,'nested')),/reparse/i);
 assert.equal(readFileSync(join(inside,'keep.txt'),'utf8'),'inside');
});

test('closed goal cleanup needs completed child results and descendant stop evidence',async t=>{
 const {repo,openStore}=fixture(t),store=openStore();
 const project=loadProject(join(repo,'crucible.json'),JSON.stringify({id:'fixture',repo,target:'main',codebaseMemory:false,
  checks:[{name:'fixture',executable:process.execPath,args:['--version']}]}));
 ensureTemporalRoute(store,project);
 const intake=store.createIntake(project.id,'cleanup',{brief:{outcome:'cleanup',acceptance:['Done'],dependencies:[]}});
 const admission={workflowType:'goalWorkflow' as const,namespace:'default',revision:intake.revision,taskQueue:'test',fingerprint:'cleanup'};
 store.recordTemporalAdmission(intake.id,admission);store.recordTemporalAdmission(intake.id,admission,'root-run');
 const retained=store.intake(intake.id),root=retained.temporalAdmission!.workflowId,completed=root+'/outcome/a',cancelled=root+'/outcome/b',descendant=cancelled+'/verifier';
 const identities=new Map([[root,'root-run'],[completed,'a-run'],[cancelled,'b-run'],[descendant,'verifier-run']]);
 const childEvents=(id:string,start:number,done:boolean)=>{
  const workflowExecution={workflowId:id,runId:identities.get(id)};
  return [
   {eventId:start,startChildWorkflowExecutionInitiatedEventAttributes:{workflowId:id,workflowType:{name:'invocationProof'}}},
   {eventId:start+1,childWorkflowExecutionStartedEventAttributes:{initiatedEventId:start,workflowExecution}},
   {eventId:start+2,[done?'childWorkflowExecutionCompletedEventAttributes':'childWorkflowExecutionCanceledEventAttributes']:
    {initiatedEventId:start,startedEventId:start+1,workflowExecution}},
  ];
 };
 let unresolvedResult=true,unresolvedMemo=false,unavailable=false,rootDone=false;
 const connection=Connection.lazy({address:'127.0.0.1:1'});
 t.mock.method(Connection,'lazy',()=>connection);
 t.mock.method(connection,'ensureConnected',async()=>{});t.mock.method(connection,'close',async()=>{});
 t.mock.method(WorkflowClient.prototype,'getHandle',(id:string)=>({
  describe:async()=>({workflowId:id,runId:identities.get(id),taskQueue:'test',type:id===root?'goalWorkflow':'invocationProof',
   status:{name:id===completed||id===root&&rootDone?'COMPLETED':'CANCELLED'},startTime:new Date(0),closeTime:new Date(1),
   memo:id===root?{assignmentFingerprint:'cleanup'}:id===descendant&&unresolvedMemo?{unconfirmedVerifierStop:{}}:{},
   parentExecution:id===root?undefined:id===descendant?{workflowId:cancelled,runId:'b-run'}:{workflowId:root,runId:'root-run'}}),
  fetchHistory:async()=>({events:[...(id===root?[...childEvents(completed,2,true),...childEvents(cancelled,5,false)]:id===cancelled?childEvents(descendant,2,false):[]),
   {[id===completed||id===root&&rootDone?'workflowExecutionCompletedEventAttributes':'workflowExecutionCanceledEventAttributes']:{}}]}),
  result:async()=>{if(unavailable)throw Error('history unavailable');return id===root?[]:{state:'unavailable',directory:'fixture',...(unresolvedResult?{unconfirmedVerifierStop:true}:{})};},
 }));
 const observe=()=>observeCleanupGoal(store,retained).then(result=>result?.reclaimable);
 assert.equal(await observe(),false,'completed child reports an unresolved verifier');
 rootDone=true;
 assert.equal(await observe(),false,'completed goals also check children');
 unresolvedResult=false;unresolvedMemo=true;
 assert.equal(await observe(),false,'a cancelled grandchild reports an unresolved verifier');
 unresolvedMemo=false;unavailable=true;
 assert.equal(await observe(),false,'missing result keeps the checkout');
 unavailable=false;
 assert.equal(await observe(),true);
});

test('a target rewind or assignment ref update during cleanup preserves the assignment branch',async t=>{
 const {repo,state,assignment}=fixture(t),work=assignment('ref-race'),branch='factory/ref-race';
 const commit=git(repo,'rev-parse',branch),base=git(repo,'rev-parse','main');
 git(repo,'merge','-q','--ff-only',branch);
 const adapter=new class extends GitDelivery {
  override async removeWorktree(...args:Parameters<GitDelivery['removeWorktree']>){
   const result=await super.removeWorktree(...args);
   git(repo,'update-ref','refs/heads/main',base,commit);
   return result;
  }
 };
 const options={repo,state,target:'main',goal:async()=>({active:false,cancelled:false,delivered:true})};
 await cleanupFactoryWorktrees({...options,git:adapter});
 assert.equal(existsSync(work),false);
 assert.equal(git(repo,'rev-parse','--verify',branch),commit);
 git(repo,'update-ref','refs/heads/main',commit,base);
 let rewound=false;
 const targetRace=new class extends GitDelivery {
  override async command(cwd:string,...args:string[]){
   if(!rewound&&args[0]==='for-each-ref'&&args.includes('--format=%(worktreepath)')){
    rewound=true;
    git(repo,'update-ref','refs/heads/main',base,commit);
   }
   return super.command(cwd,...args);
  }
 };
 await cleanupFactoryWorktrees({...options,git:targetRace});
 assert.ok(rewound);
 assert.equal(git(repo,'rev-parse','--verify',branch),commit);
 git(repo,'update-ref','refs/heads/main',commit,base);
 let moved=false;
 const refRace=new class extends GitDelivery {
  override async command(cwd:string,...args:string[]){
   if(!moved&&(args[0]==='branch'&&args[1]==='-D'||args[0]==='for-each-ref'&&args.includes('--format=%(worktreepath)'))){
    moved=true;
    git(repo,'update-ref',`refs/heads/${branch}`,base,commit);
   }
   return super.command(cwd,...args);
  }
 };
 await cleanupFactoryWorktrees({...options,git:refRace});
 assert.equal(git(repo,'rev-parse','--verify',branch),base);
});

test('cleanup preserves a delivered branch in use by a rebase with detached HEAD',async t=>{
 const {repo,state,assignment}=fixture(t),work=assignment('rebasing'),branch='factory/rebasing';
 git(repo,'merge','-q','--ff-only',branch);
 git(work,'switch','--detach','-q');
 const rebase=git(work,'rev-parse','--path-format=absolute','--git-path','rebase-merge');
 mkdirSync(rebase);writeFileSync(join(rebase,'head-name'),`refs/heads/${branch}\n`);
 const [result]=await cleanupFactoryWorktrees({repo,state,target:'main',goal:async()=>({active:false,cancelled:false,delivered:true})});
 assert.equal(result?.status,'kept');
 assert.equal(git(repo,'rev-parse','--verify',branch),git(repo,'rev-parse','main'));
 assert.ok(existsSync(work));
});

test('cleanup keeps a checkout while a retained invocation can still write to it',async t=>{
 const {repo,state,assignment}=fixture(t),work=assignment('live-writer');
 const directory=join(state,'native','goal-live-writer','artifacts','temporal-1','live-writer','verifier');
 mkdirSync(directory);writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:'writer',directory,cwd:work}));
 const observe=t.mock.method(HerdrAdapter.prototype,'inspectInvocationProcesses',()=> 'LIVE');
 const [result]=await cleanupFactoryWorktrees({repo,state,target:'main',goal:expired});
 assert.equal(result?.status,'kept');
 assert.match(result?.reason??'',/invocation/);
 assert.ok(existsSync(work));
 assert.ok(observe.mock.callCount()>0);
 const adapter=new GitDelivery(),check=await adapter.prepareDetachedWorktree(repo,join(state,'c','writer'),git(repo,'rev-parse','main'),state);
 writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:'writer',directory,cwd:check.path}));
 await assert.rejects(adapter.removeDetachedWorktree(repo,check.path,check.owner,state),/invocation/);
 assert.ok(existsSync(check.path));
});

// #814: a goal from before an in-place target move, or a feature-branch goal, delivered to a branch other than today's target.
test('cleanup reclaims work delivered to the goal\'s own branch, also after that branch was merged and deleted',async t=>{
 const {repo,state,assignment}=fixture(t);
 const moved=assignment('moved'),feature=assignment('feature'),gone=assignment('gone');
 git(repo,'branch','dev');
 git(repo,'branch','old','factory/moved');
 git(repo,'branch','feature/x','factory/feature');
 git(repo,'checkout','-q','-b','feature/y','factory/gone');
 git(repo,'checkout','-q','main');
 git(repo,'merge','-q','--no-ff','-m','merge y','feature/y');
 git(repo,'branch','-D','feature/y');
 const targets:Record<string,string[]>={moved:['old'],feature:['feature/x','main'],gone:['feature/y','main']};
 const results=Object.fromEntries((await cleanupFactoryWorktrees({repo,target:'dev',state,goal:async(_intake:string,id:string)=>({
  active:false,cancelled:false,settledAt:0,delivered:true,targets:targets[id]!,
 })})).map(item=>[item.id,item]));
 assert.equal(results.moved?.status,'removed',results.moved?.reason??"");
 assert.match(results.moved?.reason??'',/commits are on old/);
 assert.equal(results.feature?.status,'removed',results.feature?.reason??"");
 assert.equal(results.gone?.status,'removed',results.gone?.reason??"");
 assert.match(results.gone?.reason??'',/commits are on main/);
 for(const work of [moved,feature,gone])assert.equal(existsSync(work),false,work);
});

// #1305: a build writes ignored files, and a delivered worktree kept its dependencies for them.
test('cleanup removes delivered work whose only leftovers are build output that the project ignores',async t=>{
 const {repo,state,assignment}=fixture(t);
 writeFileSync(join(repo,'.gitignore'),'node_modules/\ndist/\n/build/*.log\n.env\n/bin/*\n!/bin/deploy.sh\n/coverage/**\nlocal/\n/drafts/*\n!/drafts/.gitkeep\n');
 mkdirSync(join(repo,'packages','a'),{recursive:true});
 writeFileSync(join(repo,'packages','a','.gitignore'),'/target\n');
 git(repo,'add','.');git(repo,'commit','-qm','ignore build output');
 const put=(work:string,path:string,text='generated')=>{
  mkdirSync(dirname(join(work,path)),{recursive:true});writeFileSync(join(work,path),text);
 };
 const works:Record<string,string>={};
 const extra:Record<string,string[]>={
  built:[],
  secret:['.env'],
  draft:['notes/draft.md'],
  single:['build/run.log'],
  local:['obj/result.txt'],
  exception:['bin/deploy.sh'],
  contents:['coverage/baseline.json'],
  private:['local/bin/notes.sh'],
  privateContents:['drafts/bin/notes.sh'],
  undelivered:[],
 };
 for(const [id,files] of Object.entries(extra)){
  const work=works[id]=assignment(id);
  if(id!=='undelivered')git(repo,'merge','-q','--no-edit','factory/'+id);
  for(const path of ['dist/index.js','packages/a/dist/ü x.js','packages/a/target/a.bin','node_modules/x/index.js','packages/a/node_modules/y/index.js',...files])put(work,path);
 }
 const nested=works.nested=assignment('nested');
 git(repo,'merge','-q','--no-edit','factory/nested');
 put(nested,'dist/clone/only.txt');git(join(nested,'dist','clone'),'init','-q','-b','main');
 const bare=works.bare=assignment('bare');
 git(repo,'merge','-q','--no-edit','factory/bare');
 mkdirSync(join(bare,'dist'));git(bare,'init','-q','--bare','dist/b.git');
 const unconfigured=works.unconfigured=assignment('unconfigured');
 git(repo,'merge','-q','--no-edit','factory/unconfigured');
 mkdirSync(join(unconfigured,'dist'));git(unconfigured,'clone','-q','--bare',repo,'dist/b.git');rmSync(join(unconfigured,'dist','b.git','config'));
 const headless=works.headless=assignment('headless');
 git(repo,'merge','-q','--no-edit','factory/headless');
 mkdirSync(join(headless,'dist'));git(headless,'clone','-q','--bare',repo,'dist/b.git');rmSync(join(headless,'dist','b.git','HEAD'));
 const damaged=works.damaged=assignment('damaged');
 git(repo,'merge','-q','--no-edit','factory/damaged');
 put(damaged,'dist/clone/only.txt');git(join(damaged,'dist','clone'),'init','-q','-b','main');
 rmSync(join(damaged,'dist','clone','.git','HEAD'));
 // A rule on this machine only is not the project's word that the folder can be rebuilt.
 writeFileSync(join(repo,'.git','info','exclude'),'obj/\n');
 const sweep=async()=>Object.fromEntries((await cleanupFactoryWorktrees({repo,state,target:'main',goal:async(_intake,id)=>
  id==='undelivered'?expired():{active:false,cancelled:false,settledAt:0,delivered:true}})).map(item=>[item.id,item]));
 const first=await sweep();
 assert.equal(first.built?.status,'removed',first.built?.reason);
 assert.equal(existsSync(works.built!),false);
 for(const id of ['secret','draft','single','local','exception','contents','private','privateContents']){
  const work=works[id]!;
  assert.equal(first[id]?.status,'kept',id);
  assert.equal(first[id]?.reason,'has files that exist nowhere else (1); removed only its dependency and cache folders',id);
  assert.equal(first[id]?.bytesFreed,18,id);
  for(const path of [...extra[id]!,'dist/index.js','packages/a/target/a.bin'])assert.ok(existsSync(join(work,path)),`${id}: ${path}`);
  for(const path of ['node_modules','packages/a/node_modules'])assert.equal(existsSync(join(work,path)),false,`${id}: ${path}`);
 }
 assert.equal(first.nested?.status,'kept','a repository inside build output can hold commits');
 assert.ok(existsSync(join(nested,'dist','clone','only.txt')));
 assert.equal(first.bare?.status,'kept',first.bare?.reason);
 assert.ok(existsSync(join(bare,'dist','b.git','HEAD')));
 for(const [id,part] of [['unconfigured','HEAD'],['headless','config']] as const){
  assert.equal(first[id]?.status,'kept',first[id]?.reason);
  assert.ok(existsSync(join(works[id]!,'dist','b.git',part)),id);
 }
 assert.equal(first.damaged?.status,'kept',first.damaged?.reason);
 assert.ok(existsSync(join(damaged,'dist','clone','.git','config')));
 assert.equal(first.undelivered?.reason,'has files that exist nowhere else (3)');
 assert.ok(existsSync(join(works.undelivered!,'node_modules','x','index.js')),'work that was not delivered keeps everything');
 rmSync(join(works.secret!,'.env'));
 const second=await sweep();
 assert.equal(second.secret?.status,'removed',second.secret?.reason);
 assert.equal(second.draft?.reason,'has files that exist nowhere else (1)');
});

test('a Git repository inside a dependency or cache folder keeps its worktree, and only an owner who discards it loses it (#1434)',async t=>{
 const {repo,state,assignment}=fixture(t);
 writeFileSync(join(repo,'.gitignore'),'build/\nnode_modules/\n.tools/\n.factory/cache/\n');git(repo,'add','.');git(repo,'commit','-qm','ignore');
 const places:Record<string,string>={tools:'.tools/local',build:'build/.tools/local',modules:'packages/a/node_modules/@x/y',bare:'.venv/mirror.git',root:'node_modules',cache:'.factory/cache/tool'};
 const delivery=new GitDelivery(),works:Record<string,{work:string;commit:string}>={};
 for(const [id,place] of Object.entries(places)){
  const work=assignment(id),inner=join(work,place);
  git(repo,'merge','-q','--no-edit','factory/'+id);
  mkdirSync(inner,{recursive:true});
  git(inner,'init','-q','-b','main',...id==='bare'?['--bare']:[]);
  const tree=git(inner,'write-tree').trim();
  const commit=git(inner,'-c','user.name=F','-c','user.email=f@example.invalid','commit-tree',tree,'-m','only here').trim();
  git(inner,'update-ref','refs/heads/main',commit);
  works[id]={work,commit};
 }
 // Ordinary dependencies, also with names and files that look like a part of a repository.
 const plain=assignment('plain');git(repo,'merge','-q','--no-edit','factory/plain');
 for(const file of ['node_modules/x/HEAD','node_modules/x/refs/a.js','node_modules/git/objects/a.js','node_modules/y/.gitignore','.tools/bin/tool'])
  {mkdirSync(dirname(join(plain,file)),{recursive:true});writeFileSync(join(plain,file),'x');}
 // A clone as `pip install -e git+…` makes it can be made again, until somebody commits in it.
 const cloned=assignment('cloned'),changed=assignment('changed'),tagged=assignment('tagged');
 for(const work of [cloned,changed,tagged]){git(repo,'merge','-q','--no-edit','factory/'+work.split(/[\\/]/).at(-2));mkdirSync(join(work,'.venv/src'),{recursive:true});git(work,'clone','-q',repo,'.venv/src/pkg');}
 for(const work of [changed,tagged])git(join(work,'.venv/src/pkg'),'commit','-q','--allow-empty','-m','mine');
 git(join(tagged,'.venv/src/pkg'),'tag','keep');git(join(tagged,'.venv/src/pkg'),'reset','-q','--hard','origin/HEAD');
 mkdirSync(join(works.build!.work,'node_modules/w'),{recursive:true});writeFileSync(join(works.build!.work,'node_modules/w/a.js'),'x');
 // With another file that keeps the worktree, the sweep removes only folders without a repository.
 const mixed=works.tools!.work;writeFileSync(join(mixed,'notes.txt'),'mine');mkdirSync(join(mixed,'node_modules/z'),{recursive:true});writeFileSync(join(mixed,'node_modules/z/a.js'),'x');
 const sweep=async()=>Object.fromEntries((await cleanupFactoryWorktrees({repo,state,target:'main',
  goal:async()=>({active:false,cancelled:false,settledAt:0,delivered:true})})).map(item=>[item.id,item]));
 const first=await sweep();
 assert.equal(first.plain?.status,'removed',first.plain?.reason);
 assert.equal(first.cloned?.status,'removed',first.cloned?.reason);
 assert.equal(first.changed?.status,'kept',first.changed?.reason);
 assert.equal(first.tagged?.status,'kept',first.tagged?.reason);
 assert.equal(existsSync(join(mixed,'node_modules')),false);
 for(const [id,{work,commit}] of Object.entries(works)){
  const place=places[id]!,inner=join(work,place);
  assert.equal(first[id]?.status,'kept',`${id}: ${first[id]?.reason}`);
  if(id!=='tools')assert.match(first[id]?.reason??'',/^has a Git repository of its own in ".+", with commits that can exist nowhere else/);
  assert.equal(git(inner,'log','-1','--format=%s',commit).trim(),'only here',id);
  assert.ok((await delivery.inspectAssignmentWorktree(repo,work)).leftovers.includes(place+'/'),id);
 }
 // The kept repository alone does not hold on to the other dependencies.
 assert.equal(existsSync(join(works.build!.work,'node_modules')),false);
 const {work}=works.build!;
 await delivery.removeWorktree(repo,work,state,'factory/build',git(work,'rev-parse','HEAD').trim(),undefined,undefined,true);
 assert.equal(existsSync(work),false);
});

test('a dependency folder that cannot be removed leaves the reason and the other folders alone',{skip:process.platform==='win32'&&'Uses POSIX folder rights'||process.getuid?.()===0&&'root ignores folder rights'},async t=>{
 const {repo,state,assignment}=fixture(t);
 writeFileSync(join(repo,'.gitignore'),'node_modules/\n');git(repo,'add','.');git(repo,'commit','-qm','ignore');
 const work=assignment('stuck');git(repo,'merge','-q','--ff-only','factory/stuck');
 for(const path of ['node_modules','web/node_modules']){mkdirSync(join(work,path),{recursive:true});writeFileSync(join(work,path,'a.js'),'a');}
 writeFileSync(join(work,'draft.md'),'only copy');
 chmodSync(join(work,'node_modules'),0o555);
 const [result]=await cleanupFactoryWorktrees({repo,state,target:'main',goal:async()=>({active:false,cancelled:false,settledAt:0,delivered:true})})
  .finally(()=>chmodSync(join(work,'node_modules'),0o755));
 assert.equal(result?.status,'kept');
 assert.equal(result?.reason,'has files that exist nowhere else (1); removed only its dependency and cache folders; could not remove 1 of its dependency and cache folders');
 assert.equal(existsSync(join(work,'web','node_modules')),false);
});

test('cleanup keeps the dependencies of delivered work that Git does not ignore or that a writer can still use',async t=>{
 const {repo,state,assignment}=fixture(t);
 const work=assignment('plain');
 git(repo,'merge','-q','--ff-only','factory/plain');
 for(const path of ['node_modules','dist']){mkdirSync(join(work,path));writeFileSync(join(work,path,'a.js'),'a');}
 const options={repo,state,target:'main',goal:async()=>({active:false,cancelled:false,settledAt:0,delivered:true})};
 assert.equal((await cleanupFactoryWorktrees(options))[0]?.reason,'has files that exist nowhere else (1)');
 assert.ok(existsSync(join(work,'node_modules','a.js')));
 const busy=assignment('busy');
 writeFileSync(join(busy,'.gitignore'),'node_modules/\n');git(busy,'add','.');git(busy,'commit','-qm','ignore');
 git(repo,'merge','-q','--no-edit','factory/busy');
 mkdirSync(join(busy,'node_modules'));writeFileSync(join(busy,'node_modules','a.js'),'a');writeFileSync(join(busy,'draft.md'),'only copy');
 const directory=join(state,'native','goal-busy','artifacts','temporal-1','busy','verifier');
 mkdirSync(directory);writeFileSync(join(directory,'invocation.json'),JSON.stringify({id:'writer',directory,cwd:busy}));
 t.mock.method(HerdrAdapter.prototype,'inspectInvocationProcesses',()=> 'LIVE');
 const result=(await cleanupFactoryWorktrees(options)).find(item=>item.id==='busy');
 assert.match(result?.reason??'',/invocation/);
 assert.ok(existsSync(join(busy,'node_modules','a.js')));
});
