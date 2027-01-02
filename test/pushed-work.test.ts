import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {requestedOutcome} from '../src/contracts/ticket-binding.ts';
import {FactoryStore} from '../src/store.ts';
import type {Project} from '../src/project/project.ts';
import {readPullRequests,setPullRequest} from '../src/work/pull-requests.ts';
import {shownPullRequest} from '../src/work/delivered-subjects.ts';
import {sharedWork} from '../src/work/shared-work.ts';
import {showTicketProgress} from '../src/work/ticket-progress.ts';
import {closeMergedTickets,openTickets,settleRequestedItem,settleTicket} from '../src/work/tickets.ts';
import {fakeTrackerTools} from './fake-tracker.ts';

const minute=60_000;
const hosts=[{host:'GitHub',origin:'https://github.com/acme/widgets.git',tracker:{type:'github',repo:'acme/widgets'}},
  {host:'Azure DevOps',origin:'https://dev.azure.com/acme/Shop/_git/widgets',tracker:{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'}}] as const;

/** A goal with one ticket, whose commit stands on its local branch. `origin/main` holds the start. */
async function fixture(t:TestContext,{origin,tracker}:typeof hosts[number],{remote=true,branch,target='main'}:{remote?:boolean;branch?:string;target?:string}={}){
  const root=mkdtempSync(join(tmpdir(),'hf-pushed-work-')),repo=join(root,'repo'),state=join(root,'state');
  mkdirSync(repo);mkdirSync(state);
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.com','-c','commit.gpgsign=false',...args],{cwd:repo,encoding:'utf8'}).trim();
  const change=(file:string,message:string)=>{writeFileSync(join(repo,file),file+'\n');git('add',file);git('commit','-q','-m',message);return git('rev-parse','HEAD');};
  git('init','-q','-b','main');change('start.txt','Start');
  const push=(name:string,commit='HEAD')=>git('update-ref','refs/remotes/origin/'+name,commit);
  if(remote){git('remote','add','origin',origin);push('main');git('symbolic-ref','refs/remotes/origin/HEAD','refs/remotes/origin/main');}
  if(target!=='main'){git('switch','-q','-c',target);push(target);}
  if(branch)git('switch','-q','-c',branch);
  const commit=change('totals.txt','Add totals');
  const tools=fakeTrackerTools(root),pulls=join(root,'pulls.json'),env:NodeJS.ProcessEnv={...tools.env,FAKE_PULLS_FILE:pulls,...(tracker.type==='github'?{}:{FAKE_AZ_PROJECT:'Shop',FAKE_AZ_TYPES:'Epic,Task,User Story',FAKE_AZ_STATE:'New'})};
  writeFileSync(pulls,'[]');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
  const project:Project={id:'p',repo,target:branch??target,checks:[],tracker,...(branch?{deliveryBranches:['feature'],delivery:{branch,integration:'main',base:commit,head:commit,policyFiles:[]}}:{})};
  store.registerProject({id:'p',repo,target,checks:[],tracker,...(branch?{deliveryBranches:['feature']}:{})});
  const draft=store.createIntake('p','Two totals',branch?{project}:{});
  const {id}=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,brief:{outcome:'Two totals',acceptance:['a'],dependencies:[]},
    plan:[{key:'a',outcome:'a',acceptance:['a'],covers:[0],dependencies:[]},{key:'b',outcome:'b',acceptance:['b'],covers:[0],dependencies:[]}]});
  await openTickets(store,id,{env});
  const ticket=(index=0)=>store.tickets(id)[index]!,tool=tracker.type==='github'?'gh' as const:'az' as const,waits=new Map(),marks=new Map();let now=Date.now();
  return {env,repo,git,change,push,commit,store,id,ticket,pulls,
    read:()=>readPullRequests(store,{env,now:now+=3*minute}),
    deliver:(key='a',of=commit,deliveredCommits?:string[])=>settleTicket(store,id,key,{outcome:'Delivered',commit:of,...(deliveredCommits?{deliveredCommits}:{})},{env,capturedProject:project}),
    look:async()=>{now+=3*minute;await readPullRequests(store,{waits,env,now});await closeMergedTickets(store,{env,now});await showTicketProgress(store,async()=>undefined,{waits:marks,env,now});},
    board:()=>{const {state='New',labels=[]}=tools.shown(tool,ticket().ticket!.id);return tracker.type==='github'?labels.join():state;},
    said:(index=0)=>tools.comments(tool,ticket(index).ticket!.id)};
}

for(const host of hosts){
  const github=host.tracker.type==='github';
  test(`a ticket of work that goes straight to main closes once it is pushed (${host.host})`,async t=>{
    const {deliver,look,push,ticket,board,said,store,id}=await fixture(t,host);
    await deliver();await look();await look();
    assert.deepEqual([ticket().settlement?.outcome,ticket().settlement?.closed],['Delivered',false]);
    assert.equal(board(),github?'not shared yet':'Resolved');
    assert.match(said().at(-1)!,/on one computer only\. The ticket stays open until it is in origin\/main/);
    push('main');await look();await look();
    assert.deepEqual([ticket().settlement?.closed,ticket().settlement?.share?.ended?.by],[true,'push']);
    assert.equal(board(),github?'':'Closed');
    assert.equal(said().filter(text=>text.includes('The shared branch in origin has this work now.')).length,1);
    assert.equal(store.awaitedPullRequests().some(goal=>goal.id===id),false,'nothing is left to look for');
  });

  test(`work that was rebased before its push counts as pushed, and other work does not (${host.host})`,async t=>{
    const {deliver,look,push,git,change,commit,ticket}=await fixture(t,host);
    await deliver();
    git('reset','-q','--hard','HEAD~1');change('other.txt','Work of a colleague');push('main');await look();
    assert.equal(ticket().settlement?.closed,false);
    git('cherry-pick',commit);push('main');await look();
    assert.equal(ticket().settlement?.closed,true);
  });

  test(`a ticket of two commits needs both in origin, and a squash of both counts (${host.host})`,async t=>{
    const part=await fixture(t,host),last=part.change('more.txt','More');
    await part.deliver('a',last,[part.commit,last]);
    part.git('reset','-q','--hard','origin/main');part.git('cherry-pick',last);part.push('main');await part.look();
    assert.equal(part.ticket().settlement?.closed,false,'the first commit is missing');
    part.git('cherry-pick',part.commit);part.push('main');await part.look();
    assert.equal(part.ticket().settlement?.closed,true);
    const whole=await fixture(t,host),end=whole.change('more.txt','More');
    await whole.deliver('a',end,[whole.commit,end]);
    whole.git('reset','-q','--hard','origin/main');whole.change('other.txt','Work of a colleague');
    whole.git('merge','-q','--squash',end);whole.git('commit','-q','-m','All at once');whole.push('main');await whole.look();
    assert.equal(whole.ticket().settlement?.closed,true);
  });

  test(`a ticket closes at the delivery when nobody else waits for it: without an origin, or pushed already (${host.host})`,async t=>{
    const alone=await fixture(t,host,{remote:false});
    await alone.deliver();
    assert.equal(alone.ticket().settlement?.closed,true);
    const pushed=await fixture(t,host);
    pushed.push('main');await pushed.deliver();
    assert.equal(pushed.ticket().settlement?.closed,true);
  });

  test(`a delivery branch waits for the pull request that somebody opens without a word to Crucible (${host.host})`,async t=>{
    const {deliver,look,push,pulls,ticket,board,store,id}=await fixture(t,host,{branch:'feature'});
    await deliver();push('feature');await look();
    assert.equal(ticket().settlement?.closed,false,'pushed on its own branch only');
    writeFileSync(pulls,JSON.stringify([{number:5,branch:'feature',state:'open'}]));
    await look();await look();
    assert.equal(store.pullRequest(id)?.state,'open');
    assert.equal(board(),github?'in review':'Resolved');
    writeFileSync(pulls,JSON.stringify([{number:5,branch:'feature',state:'merged',ended:new Date(Date.now()+minute).toISOString()}]));
    await look();await look();
    assert.equal(ticket().settlement?.closed,true,'also after a squash merge, which leaves other commits');
  });

  test(`what an earlier ticket brought to origin says nothing about a later one (${host.host})`,async t=>{
    const {deliver,look,push,change,ticket,store,id,read}=await fixture(t,host);
    await deliver();push('main');await look();
    assert.equal(ticket().settlement?.closed,true);
    const settling=deliver('b',change('more.txt','More'));
    while(!ticket(1).settlement)await new Promise(done=>setTimeout(done,2));
    assert.ok(ticket(1).settlement?.pending,'the worker looks while the delivery is being written down');
    await read();
    assert.equal(store.pullRequest(id),undefined);
    await settling;await look();
    assert.equal(ticket(1).settlement?.closed,false);
    push('main');await look();
    assert.equal(ticket(1).settlement?.closed,true);
  });

  test(`a ticket delivered after the goal's pull request was merged waits for the next one (${host.host})`,async t=>{
    const {deliver,commit,look,push,change,pulls,ticket}=await fixture(t,host,{branch:'feature'});
    await deliver();push('feature');writeFileSync(pulls,JSON.stringify([{number:5,branch:'feature',state:'merged',ended:new Date().toISOString(),head:commit}]));await look();
    assert.equal(ticket().settlement?.closed,true);
    await deliver('b',change('more.txt','More'));await look();
    assert.equal(ticket(1).settlement?.closed,false);
    push('main');await look();
    assert.equal(ticket(1).settlement?.closed,true);
  });

  test(`a push counts beside a pull request that was closed, and when none is wanted any more (${host.host})`,async t=>{
    const other=await fixture(t,host,{branch:'feature'});
    await other.deliver();other.push('feature');
    writeFileSync(other.pulls,JSON.stringify([{number:5,branch:'feature',state:'closed',ended:new Date(Date.now()+minute).toISOString()}]));
    await other.look();
    assert.deepEqual([other.store.pullRequest(other.id)?.state,other.ticket().settlement?.closed],['closed',false]);
    other.push('main');await other.look();
    assert.equal(other.ticket().settlement?.closed,true);
    const {store,id,env,deliver,look,push,ticket,board}=await fixture(t,host);
    await setPullRequest(store,id,{wanted:true},'owner',undefined,env);await deliver();await look();
    assert.equal(board(),github?'in review':'Resolved');
    assert.match(await setPullRequest(store,id,{none:true},'owner',undefined,env),/stay open until it is pushed/);await look();
    assert.deepEqual([ticket().settlement?.closed,board()],[false,github?'not shared yet':'Resolved']);
    push('main');await look();
    assert.equal(ticket().settlement?.closed,true);
  });

  for(const way of ['merge','squash merge'])test(`a ${way} closes only the tickets that the pull request held, also when all were delivered before it (${host.host})`,async t=>{
    const {deliver,look,push,git,commit,change,pulls,ticket,said}=await fixture(t,host,{branch:'feature'});
    const pull=(head:string,number=5)=>({number,branch:'feature',state:'merged',ended:new Date(Date.now()+number*minute).toISOString(),head});
    await deliver();push('feature');
    await deliver('b',change('more.txt','More'));const last=git('rev-parse','HEAD');
    // Only the first was pushed. The merge comes after both deliveries, and this copy hears of it from the host or by a pull.
    writeFileSync(pulls,JSON.stringify([pull(commit)]));
    if(way==='merge')push('main',commit);
    else git('update-ref','-d','refs/remotes/origin/feature');
    for(let i=0;i<4;i++)await look();
    assert.deepEqual([ticket().settlement?.closed,ticket(1).settlement?.closed],[true,false]);
    assert.match(said().at(-1)!,/Pull request #5 is merged/);
    push('feature',last);writeFileSync(pulls,JSON.stringify([pull(commit),pull(last,6)]));await look();await look();
    assert.equal(ticket(1).settlement?.closed,true);
    assert.match(said(1).at(-1)!,/Pull request #6 is merged/);
  });

  test(`a merge whose last commit this copy lacks counts for what its branch held before, whatever happens to the branch later (${host.host})`,async t=>{
    const {deliver,look,push,git,commit,pulls,ticket,change,store,id}=await fixture(t,host,{branch:'feature'}),unknown='e'.repeat(40);
    await deliver();push('feature');writeFileSync(pulls,JSON.stringify([{number:5,branch:'feature',state:'open',head:commit}]));await look();
    await deliver('b',change('more.txt','More'));
    // A colleague changed it on the host, and its branch was removed after a squash merge.
    writeFileSync(pulls,JSON.stringify([{number:5,branch:'feature',state:'merged',ended:new Date(Date.now()+minute).toISOString(),head:unknown}]));
    git('update-ref','-d','refs/remotes/origin/feature');await look();await look();
    assert.deepEqual([ticket().settlement?.closed,ticket(1).settlement?.closed],[true,false]);
    // For the next pull request, from the same branch.
    push('feature');await look();await look();
    assert.deepEqual([store.pullRequest(id)?.state,ticket(1).settlement?.closed],['merged',false]);
  });

  test(`a push to the branch of an open pull request is noted before its merge (${host.host})`,async t=>{
    const {deliver,push,commit,pulls,ticket,change,store,env}=await fixture(t,host,{branch:'feature'}),waits=new Map(),now=Date.now();
    const pass=async(after:number)=>{await readPullRequests(store,{waits,env,now:now+after});await closeMergedTickets(store,{env,now:now+after});};
    await deliver();push('feature');writeFileSync(pulls,JSON.stringify([{number:5,branch:'feature',state:'open',head:commit}]));await pass(0);
    await deliver('b',change('more.txt','More'));push('feature');await pass(minute/2);
    writeFileSync(pulls,JSON.stringify([{number:5,branch:'feature',state:'merged',ended:new Date(now+minute).toISOString(),head:'e'.repeat(40)}]));await pass(5*minute);
    assert.deepEqual([ticket().settlement?.closed,ticket(1).settlement?.closed],[true,true]);
  });

  test(`without a delivery branch of its own, the work is shared on the project's branch, and on main where a pull request is to bring it (${host.host})`,async t=>{
    const at=(after=0)=>new Date(Date.now()+after).toISOString(),closed=await fixture(t,host,{target:'develop'});
    await closed.deliver();closed.push('work');writeFileSync(closed.pulls,JSON.stringify([{number:5,branch:'work',state:'open',head:closed.commit}]));await closed.look();
    assert.equal(closed.store.pullRequest(closed.id)?.state,'open');
    writeFileSync(closed.pulls,JSON.stringify([{number:5,branch:'work',state:'closed',ended:at(minute),head:closed.commit}]));await closed.look();
    closed.push('develop');await closed.look();await closed.look();
    assert.deepEqual([closed.store.pullRequest(closed.id)?.state,closed.ticket().settlement?.closed],['closed',true]);
    const {store,id,env,deliver,look,push,change,commit,pulls,ticket,said}=await fixture(t,host,{target:'develop'});
    await setPullRequest(store,id,{wanted:true},'owner',undefined,env);await deliver();push('develop');await look();
    assert.equal(ticket().settlement?.closed,false);
    writeFileSync(pulls,JSON.stringify([{number:5,branch:'develop',state:'merged',ended:at(minute),head:commit}]));await look();await look();
    assert.equal(ticket().settlement?.closed,true);
    await deliver('b',change('more.txt','More'));
    assert.match(said(1).at(-1)!,/until it is in origin\/main/);
    push('develop');await look();await look();
    assert.equal(ticket(1).settlement?.closed,false,'main lacks it');
    push('main');await look();
    assert.equal(ticket(1).settlement?.closed,true);
  });

  test(`a pull request that was named by its address counts for its own branch, not for the delivery branch (${host.host})`,async t=>{
    const {store,id,env,deliver,look,push,git,commit,change,pulls,ticket}=await fixture(t,host,{branch:'feature'}),pull={number:5,branch:'part',head:commit};
    await deliver();push('part');await deliver('b',change('more.txt','More'));push('feature');
    writeFileSync(pulls,JSON.stringify([{...pull,state:'open'}]));
    await setPullRequest(store,id,{url:github?'https://github.com/acme/widgets/pull/5':'https://dev.azure.com/acme/Shop/_git/widgets/pullrequest/5'},'owner',undefined,env);await look();
    git('update-ref','-d','refs/remotes/origin/part');
    writeFileSync(pulls,JSON.stringify([{...pull,state:'merged',ended:new Date(Date.now()+minute).toISOString(),head:'e'.repeat(40)}]));await look();await look();
    assert.deepEqual([ticket().settlement?.closed,ticket(1).settlement?.closed],[true,false]);
  });

  test(`a pull request into the project's own branch shares the work there (${host.host})`,async t=>{
    const {store,id,env,deliver,look,push,commit,change,pulls,ticket}=await fixture(t,host,{target:'develop'});
    await setPullRequest(store,id,{wanted:true},'owner',undefined,env);await deliver();push('x');
    writeFileSync(pulls,JSON.stringify([{number:5,branch:'x',into:'develop',state:'open',head:commit}]));await look();
    writeFileSync(pulls,JSON.stringify([{number:5,branch:'x',into:'develop',state:'merged',ended:new Date().toISOString(),head:commit}]));await look();await look();
    assert.equal(ticket().settlement?.closed,true);
    await deliver('b',change('more.txt','More'));await look();
    assert.equal(ticket(1).settlement?.closed,false);
    push('develop');await look();
    assert.equal(ticket(1).settlement?.closed,true);
  });

  test(`the item that a request named waits for work whose own tickets could not be filed (${host.host})`,async t=>{
    const {store,id,env,deliver,look,push,change,ticket}=await fixture(t,host),{ticket:named,...first}=ticket(),{ticket:_second,...second}=ticket(1),item=()=>store.requestedTicket(id)!;
    store.saveTicket({...first,reason:'HTTP 502'});store.saveTicket({...second,reason:'HTTP 502'});
    store.claimTicket({intake:id,outcome:requestedOutcome,title:'The request',ticket:named});
    await deliver();await deliver('b',change('more.txt','More'));
    await settleRequestedItem(store,id,{status:'COMPLETED',aggregate:{pass:true}},{env});await look();
    assert.deepEqual([item().settlement?.outcome,item().settlement?.closed],['Delivered',false]);
    push('main');await look();
    assert.equal(item().settlement?.closed,true);
  });

  test(`what version 1.8.4 saved reads as it did, and its unfinished tickets wait for the team's copy from now on (${host.host})`,async t=>{
    const {look,push,pulls,ticket,store,id,commit,env}=await fixture(t,host,{branch:'feature'}),at=new Date(Date.now()-minute).toISOString();
    const old=(key:string,settlement:object)=>store.saveTicket({...store.tickets(id).find(item=>item.outcome===key)!,settlement:{outcome:'Delivered',commit,at,commentMarker:'m '+key,...settlement} as never});
    old('a',{closed:true});old('b',{closed:false,error:'HTTP 502',closeRetry:{comment:'Delivered by Crucible'}});
    const before=ticket().settlement;
    await look();
    assert.deepEqual([ticket().settlement,ticket(1).settlement?.share],[before,undefined],'without a pull request nothing waits');
    push('feature');writeFileSync(pulls,JSON.stringify([{number:5,branch:'feature',state:'open',head:commit}]));
    store.recordPullRequest(id,{wanted:{at,by:'owner'},url:(host.tracker.type==='github'?'https://github.com/acme/widgets/pull/5':'https://dev.azure.com/acme/Shop/_git/widgets/pullrequest/5'),state:'open',since:at});
    await look();
    assert.deepEqual([ticket().settlement,ticket(1).settlement?.share],[before,{from:at}]);
    await settleTicket(store,id,'b',{outcome:'Delivered',commit},{env,failedClose:'retry'});
    assert.equal(ticket(1).settlement?.closed,false);
    writeFileSync(pulls,JSON.stringify([{number:5,branch:'feature',state:'merged',ended:new Date().toISOString(),head:commit}]));
    for(let i=0;i<22;i++)await look();
    assert.deepEqual([ticket(1).settlement?.closed,ticket(1).settlement?.share?.ended?.by],[true,'pull-request']);
    // Its own word for work that is on main without a pull request.
    const landed=await fixture(t,host);landed.push('main');
    landed.store.saveTicket({...landed.ticket(),settlement:{outcome:'Delivered',commit:landed.commit,at,closed:true}});
    landed.store.recordPullRequest(landed.id,{wanted:{at,by:'owner'},landed:true} as never);
    await landed.look();
    assert.equal(shownPullRequest(landed.store,landed.store.intake(landed.id),true)?.state,'landed');
  });

  test(`a squash merge closes what it held, and what came after it waits for the next one (${host.host})`,async t=>{
    const {deliver,look,push,git,change,pulls,ticket,store,id,said}=await fixture(t,host,{branch:'feature'});
    const pull=(number:number,state:string,after:number)=>({number,branch:'feature',state,...(state==='open'?{}:{ended:new Date(Date.now()+after).toISOString()})});
    await deliver();push('feature');writeFileSync(pulls,JSON.stringify([pull(5,'open',0)]));await look();
    // Merged on the host, and another ticket is delivered before Crucible hears of it.
    const merged=pull(5,'merged',0);writeFileSync(pulls,JSON.stringify([merged]));
    await new Promise(done=>setTimeout(done,5));
    await deliver('b',change('more.txt','More'));await look();await look();
    assert.deepEqual([ticket().settlement?.closed,ticket(1).settlement?.closed,store.pullRequest(id)?.state],[true,false,'merged']);
    git('update-ref','refs/remotes/origin/feature','HEAD');
    writeFileSync(pulls,JSON.stringify([merged,{...pull(6,'merged',minute),head:git('rev-parse','HEAD')}]));await look();await look();
    assert.equal(ticket(1).settlement?.closed,true);
    assert.match(said(1).at(-1)!,/Pull request #6 is merged/);
  });

  test(`a merge that nobody saw before the next delivery still closes what it held, also after a second try to tell the ticket (${host.host})`,async t=>{
    const {deliver,look,push,git,commit,change,pulls,ticket,store,id,env}=await fixture(t,host,{branch:'feature'});
    await deliver();push('feature');
    // The comment failed at first, and the try that succeeded came after the merge.
    const first=ticket().settlement!,pause=()=>new Promise(done=>setTimeout(done,5));
    writeFileSync(pulls,JSON.stringify([{number:5,branch:'feature',state:'merged',ended:new Date().toISOString(),head:commit}]));await pause();
    store.replaceSettlement(id,'a',first,{...first,at:new Date().toISOString()});
    await deliver('b',change('more.txt','More'));git('update-ref','-d','refs/remotes/origin/feature');await look();await look();
    assert.deepEqual([ticket().settlement?.closed,ticket(1).settlement?.closed],[true,false]);
    const none=()=>setPullRequest(store,id,{none:true},'owner',undefined,env);
    assert.match(await none(),/stays open until its work is pushed/);await look();
    assert.equal(ticket(1).settlement?.closed,false);
    await none();await look();
    assert.equal(ticket(1).settlement?.closed,true);
  });

  test(`a pull request is found although a later ticket of the goal is not on its branch (${host.host})`,async t=>{
    const {deliver,commit,look,push,change,pulls,ticket}=await fixture(t,host,{branch:'feature'});
    await deliver();push('feature');writeFileSync(pulls,JSON.stringify([{number:5,branch:'feature',state:'merged',ended:new Date().toISOString(),head:commit}]));
    await new Promise(done=>setTimeout(done,5));
    await deliver('b',change('more.txt','More'));await look();await look();
    assert.deepEqual([ticket().settlement?.closed,ticket(1).settlement?.closed],[true,false]);
    push('main');await look();
    assert.equal(ticket(1).settlement?.closed,true);
  });

  test(`a pull request opened in the place of a closed one is followed (${host.host})`,async t=>{
    const {deliver,commit,look,push,pulls,ticket,store,id}=await fixture(t,host,{branch:'feature'}),closed={number:5,branch:'feature',state:'closed',ended:new Date(Date.now()+minute).toISOString()};
    await deliver();push('feature');writeFileSync(pulls,JSON.stringify([closed]));await look();
    writeFileSync(pulls,JSON.stringify([closed,{number:6,branch:'feature',state:'merged',ended:new Date(Date.now()+2*minute).toISOString(),head:commit}]));
    for(let i=0;i<22;i++)await look();
    assert.match(store.pullRequest(id)?.url??'',/6$/);
    assert.equal(ticket().settlement?.closed,true);
  });

  test(`none wanted holds while a pull request is open, and said twice it closes the ticket (${host.host})`,async t=>{
    const {deliver,look,push,pulls,ticket,store,id,env}=await fixture(t,host,{branch:'feature'}),none=()=>setPullRequest(store,id,{none:true},'owner',undefined,env);
    await deliver();push('feature');writeFileSync(pulls,JSON.stringify([{number:5,branch:'feature',state:'open'}]));await look();
    await none();await look();await look();
    assert.deepEqual([store.pullRequest(id),ticket().settlement?.closed],[{declined:true},false]);
    await none();await look();
    assert.equal(ticket().settlement?.closed,true);
  });
}

test('a merge counts as rebased once every commit that it brought is there',async t=>{
  const {repo,git,change,commit,push}=await fixture(t,hosts[0]);
  git('switch','-q','-c','side','HEAD~1');change('one.txt','One');change('two.txt','Two');
  git('switch','-q','main');git('merge','-q','--no-ff','-m','Join','side');
  const merge=git('rev-parse','HEAD'),shared=()=>sharedWork(repo,{target:'main'},{commit:merge});
  git('reset','-q','--hard','origin/main');change('other.txt','Work of a colleague');git('cherry-pick',commit,'side~1');push('main');
  assert.equal(await shared(),false);
  git('cherry-pick','side');push('main');
  assert.equal(await shared(),true);
});

test('a Git failure is no answer for later',async t=>{
  const {repo,git,change,commit}=await fixture(t,hosts[0]);
  git('reset','-q','--hard','origin/main');change('other.txt','Work of a colleague');git('merge','-q','--squash',commit);git('commit','-q','-m','Squashed');
  git('update-ref','refs/remotes/origin/main','HEAD');
  const object=join(repo,'.git','objects',commit.slice(0,2),commit.slice(2)),shared=()=>sharedWork(repo,{target:'main'},{commit});
  renameSync(object,object+'.away');
  assert.equal(await shared(),false);
  renameSync(object+'.away',object);
  t.mock.timers.enable({apis:['Date'],now:Date.now()+minute});
  assert.equal(await shared(),true);
});
