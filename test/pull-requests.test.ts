import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {pullRequestSentence,pullRequestWords} from '../src/contracts/pull-request.ts';
import {dashboardView,goalView,type GoalFacts,type OutcomeFacts} from '../src/dashboard/dashboard-model.ts';
import {pullRequestAt,pullRequestHost} from '../src/project/pull-request.ts';
import {FactoryStore} from '../src/store.ts';
import {askForReviews,readPullRequests,setPullRequest} from '../src/work/pull-requests.ts';
import {outcome as outcomeFacts} from './dashboard-facts.ts';
import {watchObservation} from '../src/superagent/watch-events.ts';
import {shownPullRequest} from '../src/work/delivered-subjects.ts';
import {shareTickets} from '../src/work/shared-work.ts';
import {fakeTrackerTools} from './fake-tracker.ts';

const minute=60_000,hour=60*minute,day=24*hour;
const hosts=[{host:'GitHub',origin:'https://github.com/acme/widgets.git',address:(number:number)=>`https://github.com/acme/widgets/pull/${number}`,tool:'gh'},
  {host:'Azure DevOps',origin:'https://dev.azure.com/acme/Shop/_git/widgets',address:(number:number)=>`https://dev.azure.com/acme/Shop/_git/widgets/pullrequest/${number}`,tool:'az'}] as const;
interface Pull {number:number;branch:string;state:'open'|'draft'|'merged'|'closed';ended?:string;repository?:string;fork?:true;author?:string;reviewers?:{name:string;vote?:number}[]}

/** A delivered goal whose owner asked for a pull request; its branch stands on origin unless `pushed` is false. */
function fixture(origin:string,{wanted=true,pushed=true,wishedAgo=0}={}){
  const root=mkdtempSync(join(tmpdir(),'hf-pull-request-')),repo=join(root,'repo'),state=join(root,'state');
  mkdirSync(repo);mkdirSync(state);
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.com','-c','commit.gpgsign=false',...args],{cwd:repo,encoding:'utf8'}).trim();
  git('init','-q','-b','main');git('commit','-q','--allow-empty','-m','Start');git('remote','add','origin',origin);
  git('update-ref','refs/remotes/origin/main','main');git('symbolic-ref','refs/remotes/origin/HEAD','refs/remotes/origin/main');
  git('switch','-q','-c','work');git('commit','-q','--allow-empty','-m','Add totals');
  const commit=git('rev-parse','HEAD'),push=(branch:string)=>git('update-ref','refs/remotes/origin/'+branch,commit);
  if(pushed)push('work');
  const tools=fakeTrackerTools(root),pulls=join(root,'pulls.json'),env:NodeJS.ProcessEnv={...tools.env,FAKE_PULLS_FILE:pulls};
  const exist=(...list:Pull[])=>writeFileSync(pulls,JSON.stringify(list));
  exist();
  const store=new FactoryStore(join(state,'factory.sqlite'));
  store.registerProject({id:'p',repo,target:'work',checks:[]});
  assert.deepEqual(store.fenceDrainedRepository(repo,'fixture'),[]);
  assert.deepEqual(store.selectTemporalRoute(repo,'fixture'),[]);
  const draft=store.createIntake('p','Two totals, then open a pull request');
  const {id}=store.updateIntake(draft.id,draft.revision,{pending:false,ready:true,brief:{outcome:'Two totals',acceptance:['a'],dependencies:[]},
    plan:[{key:'a',outcome:'a',acceptance:['a'],covers:[0],dependencies:[]}],
    temporalAdmission:{workflowType:'goalWorkflow',workflowId:'goal-'+draft.id,runId:'run',taskQueue:'fixture',fingerprint:'fixture',namespace:'default',address:'127.0.0.1:1',revision:0}});
  const started=Date.now();
  if(wanted)store.recordPullRequest(id,{wanted:{at:new Date(started-wishedAgo).toISOString(),by:'owner'}});
  const deliver=()=>{
    const binding={intake:id,outcome:'a',title:'a',state:'open'} as unknown as Parameters<FactoryStore['saveTicket']>[0];
    store.claimTicket(binding);
    assert.ok(store.saveTicket({...binding,settlement:{outcome:'Delivered',commit,at:new Date(started).toISOString()}} as unknown as typeof binding));
  };
  const waits=new Map();let now=started;
  const look=(skip=2*minute,signal?:AbortSignal)=>{now+=skip;return readPullRequests(store,{waits,env,now,signal}).then(()=>shareTickets(store,{env,now,signal}));};
  return {root,repo,state,store,id,env,tools,exist,deliver,look,push,git,commit,started,record:()=>store.pullRequest(id),shown:()=>shownPullRequest(store,store.intake(id),false)};
}

for(const {host,origin,address,tool} of hosts){
  test(`a pull request that somebody opens for the delivery is found and followed until it is merged (${host})`,async()=>{
    const {store,exist,deliver,look,shown,tools,started}=fixture(origin),at=(ms:number)=>new Date(started+ms).toISOString();
    try{
      await look();
      assert.equal(shown()?.state,'wanted');
      assert.equal(tools.calls().length,0,'before the delivery there is nothing to ask the host');
      deliver();
      // One that was merged before this delivery brought something else from the same branch.
      exist({number:3,branch:'work',state:'merged',ended:at(-day)},{number:4,branch:'other',state:'open'});
      await look();
      assert.equal(shown()?.state,'wanted');
      exist({number:3,branch:'work',state:'merged',ended:at(-day)},{number:5,branch:'work',state:'draft'});
      await look();
      assert.deepEqual([shown()?.state,shown()?.url,shown()?.number],['draft',address(5),'5']);
      exist({number:5,branch:'work',state:'open'});
      await look();
      assert.equal(shown()?.state,'open');
      exist({number:5,branch:'work',state:'merged',ended:at(hour)});
      await look();
      assert.deepEqual([shown()?.state,shown()?.since],['merged',at(hour)]);
      const calls=tools.calls().length;
      await look(day);
      assert.equal(tools.calls().length,calls,'a merged one never changes');
      assert.ok(tools.calls().every(call=>call.tool===tool));
    }finally{store.close();}
  });

  test(`the reviewers that the project names are asked once, when the pull request is open and no draft (${host})`,async()=>{
    const {store,repo,env,exist,deliver,look,shown,record,tools,root}=fixture(origin),pulls=()=>JSON.parse(readFileSync(join(root,'pulls.json'),'utf8')) as Pull[];
    const ask=(now=Date.now())=>askForReviews(store,{env,now}),writes=()=>tools.calls().filter(({args})=>args.includes('POST')||args.includes('add')).length;
    try{
      store.registerProject({...store.project('p'),repo,reviewers:['nora','tom','paula']});
      deliver();exist({number:5,branch:'work',state:'draft',author:'tom',reviewers:[{name:'paula',vote:10}]});
      await look();await ask();
      assert.equal(writes(),0,'a draft is not ready for a review');
      exist({number:5,branch:'work',state:'open',author:'tom',reviewers:[{name:'paula',vote:10}]});
      await look();await ask();
      assert.deepEqual(pulls()[0]!.reviewers,[{name:'paula',vote:10},{name:'nora'}],'the author is not asked, and a vote that was given stays');
      assert.deepEqual(record()?.review,{asked:['nora','paula']});
      assert.match(pullRequestSentence(pullRequestWords(shown()!,true)),/is open\. nora and paula were asked to review it\.$/);
      // Somebody who is taken off it stays off.
      exist({number:5,branch:'work',state:'open',author:'tom'});
      await look();await ask();
      assert.equal(writes(),1);
    }finally{store.close();}
  });

  test(`a reviewer who cannot be asked is tried again, and then the page says so (${host})`,async()=>{
    const {store,repo,env,exist,deliver,look,shown,record,tools}=fixture(origin);
    let now=Date.now();
    const ask=(skip:number)=>askForReviews(store,{env,now:now+=skip}),tried=()=>tools.calls().filter(({args})=>args.some(arg=>/^(?:reviewers\[\]=)?ghost$/.test(arg))).length;
    try{
      store.registerProject({...store.project('p'),repo,reviewers:['ghost','nora']});
      deliver();exist({number:5,branch:'work',state:'open'});
      await look();await ask(0);await ask(minute);
      assert.equal(tried(),1);
      assert.deepEqual(record()?.review?.asked,['nora']);
      assert.equal(shown()?.notAsked,undefined,'the first failure may pass');
      await ask(6*minute);await ask(hour);await ask(day);
      assert.equal(tried(),3);
      assert.deepEqual(shown()?.notAsked?.names,['ghost']);
      assert.ok(record()?.review?.refused?.[0]?.reason);
      const facts:GoalFacts={id:'g',project:'p',projectName:'p',title:'t',target:'main',pending:false,noWork:false,tickets:[],turns:[],admitted:true,status:'RUNNING',outcomes:[outcomeFacts()],pullRequest:shown()};
      const news=watchObservation(dashboardView([goalView(facts)],{at:new Date().toISOString(),state:'s',build:'b',temporalUi:'http://example.test',health:{temporal:'up',worker:'up'},projects:[]}))
        .candidates.filter(({event})=>event.news);
      assert.deepEqual(news.map(({event})=>event.reason),['One reviewer of pull request #5 could not be asked.']);
    }finally{store.close();}
  });

  test(`a later goal on the same pull request does not end the tries for a reviewer, and asks nobody again (${host})`,async()=>{
    const {store,repo,env,exist,deliver,look,record,tools}=fixture(origin);
    let now=Date.now();
    const ask=(skip:number)=>askForReviews(store,{env,now:now+=skip}),tried=(who:string)=>tools.calls().filter(({args})=>args.some(arg=>arg===who||arg==='reviewers[]='+who)).length;
    try{
      store.registerProject({...store.project('p'),repo,reviewers:['ghost','nora']});
      deliver();exist({number:5,branch:'work',state:'open'});
      await look();await ask(0);
      const {id}=store.createIntake('p','Follow-up');
      store.recordPullRequest(id,{url:address(5),state:'open',since:new Date().toISOString()});
      await ask(6*minute);await ask(hour);await ask(day);
      assert.deepEqual([tried('ghost'),tried('nora')],[3,1]);
      assert.ok(record()?.review?.at);
      assert.equal(store.pullRequest(id)?.review,undefined);
    }finally{store.close();}
  });

  test(`a host that does not answer keeps the last state and says so, and is asked less often (${host})`,async()=>{
    const {store,env,exist,deliver,look,shown,tools}=fixture(origin);
    try{
      deliver();exist({number:5,branch:'work',state:'open'});
      await look();
      env.FAKE_TRACKER_FAIL='HTTP 502: bad gateway';
      await look();
      assert.equal(shown()?.state,'open');
      assert.match(shown()!.problem!,/502/);
      assert.match(pullRequestSentence(pullRequestWords(shown()!,true)),/^Pull request #5 is open\. Its current state could not be read: .*502/);
      const calls=tools.calls().length;
      await look(2*minute);await look(minute);
      const second=tools.calls().length;
      assert.ok(second>calls);
      await look(2*minute);
      assert.equal(tools.calls().length,second,'the second failure waits four minutes');
      delete env.FAKE_TRACKER_FAIL;
      await look(hour);
      assert.deepEqual([shown()?.state,shown()?.problem],['open',undefined]);
    }finally{store.close();}
  });

  test(`a closed pull request is looked at again, because it can be opened again (${host})`,async()=>{
    const {store,exist,deliver,look,shown}=fixture(origin);
    try{
      deliver();exist({number:5,branch:'work',state:'closed',ended:new Date(Date.now()+minute).toISOString()});
      await look();
      assert.equal(shown()?.state,'closed');
      exist({number:5,branch:'work',state:'open'});
      await look(2*hour);
      assert.equal(shown()?.state,'open');
    }finally{store.close();}
  });

  test(`the address of a pull request is recorded by hand, whatever follows its number (${host})`,async()=>{
    const {store,id,env,exist,record}=fixture(origin,{wanted:false,pushed:false});
    try{
      exist({number:7,branch:'elsewhere',state:'open'});
      assert.equal(await setPullRequest(store,id,{url:address(7)+'?tab=files'},'owner',undefined,env),`Pull request #7 is open. ${address(7)}`);
      assert.deepEqual([record()?.url,record()?.state,record()?.wanted?.by],[address(7),'open',undefined]);
      await assert.rejects(setPullRequest(store,id,{url:address(8)},'owner',undefined,env),/There is no pull request at/);
      await assert.rejects(setPullRequest(store,id,{url:'https://example.com/pull/7'},'owner',undefined,env),/Name the pull request by its address/);
      // A command that cannot reach the host still records what the person knows.
      env.FAKE_TRACKER_FAIL='HTTP 502: bad gateway';
      assert.match(await setPullRequest(store,id,{url:address(9)},'owner',undefined,env),/^Pull request #9 exists, its state is not known yet\./);
      await setPullRequest(store,id,{none:true},'owner',undefined,env);
      assert.equal(record(),undefined);
    }finally{store.close();}
  });
}

test('both pull request hosts have the same operations, and each refuses the address form of the other (GLOBAL-015)',()=>{
  const [github,azure]=hosts.map(({origin})=>Object.keys(pullRequestHost(origin,'.')!).sort());
  assert.deepEqual(github,azure);
  for(const {address} of hosts)assert.equal(pullRequestAt(address(12)+'/files#r1','.')?.url,address(12));
  assert.equal(pullRequestAt('https://github.com/acme/widgets/pullrequest/12','.'),undefined);
  assert.equal(pullRequestAt('https://dev.azure.com/acme/Shop/_git/widgets/pull/12','.'),undefined);
  assert.equal(pullRequestHost('https://gitlab.com/acme/widgets.git','.'),undefined);
});

test('an Azure DevOps number that belongs to another repository is refused',async()=>{
  const {store,id,env,exist}=fixture(hosts[1].origin);
  try{
    exist({number:7,branch:'work',state:'open',repository:'other'});
    await assert.rejects(setPullRequest(store,id,{url:hosts[1].address(7)},'owner',undefined,env),/belongs to another repository/);
  }finally{store.close();}
});

test('the branch is the one that was pushed for the delivery, and a guess is not made between several',async()=>{
  const {store,deliver,exist,look,push,shown}=fixture(hosts[0].origin,{pushed:false});
  try{
    deliver();exist({number:5,branch:'feature/totals',state:'open'});
    await look();
    assert.equal(shown()?.state,'wanted','nothing is on origin yet');
    push('feature/totals');push('later');
    await look();
    assert.equal(shown()?.state,'wanted');
    push('work');exist({number:5,branch:'feature/totals',state:'open'},{number:6,branch:'work',state:'open'});
    await look();
    assert.equal(shown()?.number,'6');
  }finally{store.close();}
});

test('a wish that is older than the delivery does not slow the first look for its pull request',async()=>{
  const {store,deliver,exist,look,shown}=fixture(hosts[0].origin,{wishedAgo:40*day});
  try{
    await look();deliver();await look();
    exist({number:5,branch:'work',state:'open'});
    await look();
    assert.equal(shown()?.number,'5');
  }finally{store.close();}
});

for(const {host,origin} of hosts)test(`a pull request that was merged before anybody looked is found, whatever the merge left behind (${host})`,async()=>{
  for(const how of ['merge commit','squash, branch deleted'] as const){
    const {store,git,commit,deliver,exist,look,shown,started}=fixture(origin);
    try{
      deliver();exist({number:5,branch:'work',state:'merged',ended:new Date(started+minute).toISOString()});
      if(how==='merge commit')git('update-ref','refs/remotes/origin/main',commit);
      else git('update-ref','-d','refs/remotes/origin/work');
      await look();
      assert.deepEqual([shown()?.state,shown()?.number],['merged','5'],how);
    }finally{store.close();}
  }
});

test('once main has the work, a later pull request from the same branch is not taken for it',async()=>{
  const later=2*hour,cases:[string,(at:(ms:number)=>string)=>Pull[],string|undefined][]=[
    ['a later open one',at=>[{number:5,branch:'work',state:'merged',ended:at(minute)},{number:6,branch:'work',state:'open'}],'5'],
    ['a later merged one',at=>[{number:5,branch:'work',state:'merged',ended:at(minute)},{number:6,branch:'work',state:'merged',ended:at(later)}],'5'],
    ['only an open one',()=>[{number:9,branch:'work',state:'open'}],undefined]];
  for(const [name,pulls,expected] of cases){
    const {store,git,commit,deliver,exist,look,shown,started}=fixture(hosts[0].origin);
    try{
      deliver();git('update-ref','refs/remotes/origin/main',commit);
      exist(...pulls(ms=>new Date(started+ms).toISOString()));
      await look(later);
      assert.equal(shown()?.number,expected,name);
    }finally{store.close();}
  }
});

test('a branch that was seen with the work wins over a later branch that holds it too',async()=>{
  const {store,git,deliver,exist,look,push,shown,started}=fixture(hosts[0].origin,{pushed:false});
  try{
    deliver();push('feature/one');
    await look();
    git('update-ref','-d','refs/remotes/origin/feature/one');push('feature/two');
    exist({number:5,branch:'feature/one',state:'merged',ended:new Date(started+minute).toISOString()},{number:6,branch:'feature/two',state:'open'});
    await look();
    assert.equal(shown()?.number,'5');
  }finally{store.close();}
});

test('work that is on the main branch without a pull request never says that one is still to come',async()=>{
  const {store,git,commit,deliver,look,shown}=fixture(hosts[0].origin);
  try{
    deliver();git('update-ref','refs/remotes/origin/main',commit);
    await look();
    assert.equal(shown()?.state,'landed');
    assert.match(pullRequestSentence(pullRequestWords(shown()!,false)),/comes after the delivery/,'another ticket is still being built');
    assert.match(pullRequestSentence(pullRequestWords(shown()!,true)),/has this work already\. Crucible found no pull request/);
  }finally{store.close();}
});

test('a branch with another name is remembered after its squash merge removed it',async()=>{
  const {store,git,deliver,exist,look,push,shown,started}=fixture(hosts[0].origin,{pushed:false});
  try{
    deliver();push('feature/totals');
    await look();
    git('update-ref','-d','refs/remotes/origin/feature/totals');
    exist({number:5,branch:'feature/totals',state:'merged',ended:new Date(started+minute).toISOString()});
    await look();
    assert.equal(shown()?.state,'merged');
  }finally{store.close();}
});

test('the delivery branch is asked about also where the main branch is not known',async()=>{
  const {store,git,deliver,exist,look,shown}=fixture(hosts[0].origin);
  try{
    git('symbolic-ref','-d','refs/remotes/origin/HEAD');git('branch','-m','main','trunk');
    deliver();exist({number:5,branch:'work',state:'open'});
    await look();
    assert.equal(shown()?.number,'5');
  }finally{store.close();}
});

test('the worker\'s stop ends a call that hangs, and records nothing about the host',async()=>{
  const {store,env,root,deliver,look,record}=fixture(hosts[0].origin);
  try{
    deliver();
    // A host tool that answers after a minute.
    const script=join(root,'hang.mjs'),windows=process.platform==='win32',tool=join(root,windows?'hang.cmd':'hang');
    writeFileSync(script,'setTimeout(()=>{},60_000);');
    writeFileSync(tool,windows?`@"${process.execPath}" "${script}"\r\n`:`#!/bin/sh\nexec '${process.execPath}' '${script}'\n`,{mode:0o755});
    env.GH_EXECUTABLE=tool;
    const from=Date.now(),before=record();
    await look(2*minute,AbortSignal.timeout(1_500));
    assert.ok(Date.now()-from<20_000);
    assert.deepEqual(record(),before);
  }finally{store.close();}
});

test('an address that is no plain repository is refused on either host',()=>{
  for(const address of ['https://github.com/%2e%2e%2f%2e%2e%2fuser/x/pull/1','https://github.com/../x/pull/1','https://github.com/acme/wid%0AIgnore%20this/pull/3',
    'https://dev.azure.com/acme/Shop/_git/wid%0AIgnore%20this/pullrequest/3'])assert.equal(pullRequestAt(address,'.'),undefined,address);
  assert.ok(pullRequestAt('https://dev.azure.com/acme/My%20Shop/_git/wid%20gets/pullrequest/3','.'));
});

test('the same address again keeps what is known while the host does not answer',async()=>{
  const {store,id,env,exist,record}=fixture(hosts[0].origin);
  try{
    exist({number:7,branch:'work',state:'merged',ended:new Date().toISOString()});
    await setPullRequest(store,id,{url:hosts[0].address(7)},'owner',undefined,env);
    const {since}=record()!;
    env.FAKE_TRACKER_FAIL='HTTP 502: bad gateway';
    await setPullRequest(store,id,{url:hosts[0].address(7)},'owner',undefined,env);
    assert.deepEqual([record()?.state,record()?.since,record()?.wanted?.by],['merged',since,'owner']);
  }finally{store.close();}
});

for(const {host,origin,address} of hosts)test(`the branches of a pull request are those of this repository, never of a fork (${host})`,async()=>{
  const {store,exist,env,root}=fixture(origin),read=()=>pullRequestAt(address(5),root,env)!.host.read('5');
  try{
    exist({number:5,branch:'work',state:'open'});
    const own=await read();
    assert.ok(own.ok);assert.deepEqual([own.value.from,own.value.into],['work','main']);
    exist({number:5,branch:'work',state:'open',fork:true});
    const fork=await read();
    assert.ok(fork.ok);assert.deepEqual([fork.value.from,fork.value.into],[undefined,'main']);
  }finally{store.close();}
});

test('Azure DevOps lists a fork\'s branch of the same name, which is another pull request',async()=>{
  const {store,deliver,exist,look,shown}=fixture(hosts[1].origin);
  try{
    deliver();exist({number:5,branch:'work',state:'open',fork:true});
    await look();
    assert.equal(shown()?.state,'wanted');
  }finally{store.close();}
});

test('one branch with another name than the delivery branch is enough',async()=>{
  const {store,deliver,exist,look,push,shown}=fixture(hosts[0].origin,{pushed:false});
  try{
    deliver();push('feature/totals');exist({number:5,branch:'feature/totals',state:'open'});
    await look();
    assert.equal(shown()?.number,'5');
  }finally{store.close();}
});

test('what the worker read does not undo what a person recorded meanwhile',()=>{
  const {store,id,record}=fixture(hosts[0].origin);
  try{
    const seen=record(),{revision}=store.intake(id);
    store.recordPullRequest(id,undefined);
    assert.equal(store.recordPullRequest(id,{...seen,url:hosts[0].address(1),state:'open'},{record:seen}),false);
    assert.equal(record(),undefined);
    assert.equal(store.intake(id).revision,revision,'the plan is the same one');
  }finally{store.close();}
});

test('a goal that goes on with a request still owes its pull request, and not the one of the earlier goal',()=>{
  const {store,id,record}=fixture(hosts[0].origin);
  try{
    store.recordPullRequest(id,{...record(),url:hosts[0].address(1),state:'closed'});
    const again=store.createIntake('p','Two totals',{retryFrom:{intake:id} as never});
    assert.deepEqual(store.pullRequest(again.id),{wanted:record()!.wanted});
  }finally{store.close();}
});

test('the page says that a pull request is still to come, and after work without a change says nothing',()=>{
  const at='2027-01-02T10:00:00.000Z',pullRequest={state:'wanted' as const,since:at};
  const goal=(more:Partial<GoalFacts>,outcome:Partial<OutcomeFacts>):GoalFacts=>({id:'g',project:'p',projectName:'P',title:'Totals',target:'work',pending:false,noWork:false,turns:[],tickets:[],
    admitted:true,startedAt:at,pullRequest,outcomes:[outcomeFacts({key:'a',title:'Totals',...outcome})],...more});
  const delivered:Partial<OutcomeFacts>={receipt:{status:'Delivered'} as never,deliveryMatch:'exact',commit:{sha:'abc1234'}};
  const text=(facts:GoalFacts)=>{const pull=goalView(facts,Date.parse(at)+minute).pullRequest;return pull&&pullRequestSentence(pull);};
  const ended={status:'COMPLETED',closedAt:at};
  assert.equal(text(goal({status:'RUNNING'},{})),'You asked for a pull request. It comes after the delivery.');
  assert.equal(text(goal(ended,delivered)),'The pull request you asked for is not open yet.');
  assert.equal(text(goal(ended,{...delivered,unchanged:true})),undefined);
  assert.equal(text(goal(ended,{...delivered,manualLanding:{commit:'abc1234',at} as never})),undefined,'landed by hand');
  assert.equal(text(goal({status:'CANCELED',closedAt:at},{})),undefined);
  assert.equal(text(goal({...ended,pullRequest:{state:'merged',url:hosts[0].address(5),number:'5'}},delivered)),'Pull request #5 is merged.');
});

test('crucible pull-request records the wish and the address, and crucible status shows both',()=>{
  const {store,repo,state,id,env,exist,deliver}=fixture(hosts[0].origin,{wanted:false});
  deliver();store.close();exist({number:5,branch:'work',state:'open'});
  const run=(...args:string[])=>spawnSync(process.execPath,[join(import.meta.dirname,'../src/cli.ts'),...args,'--state',state],{cwd:repo,env:{...env,HERDR_TEMPORAL_ADDRESS:'127.0.0.1:1',HERDR_FACTORY_DASHBOARD:'off'},encoding:'utf8'});
  const wrong=run('pull-request',id);
  assert.notEqual(wrong.status,0);
  assert.match(wrong.stderr,/Give the address of the pull request, or use --wanted or --none/);
  const asked=run('pull-request',id,'--wanted');
  assert.match(asked.stdout,/Recorded that the owner wants a pull request/,asked.stderr);
  const linked=run('pull-request',id,hosts[0].address(5));
  assert.match(linked.stdout,/Pull request #5 is open/,linked.stderr);
  const status=run('status','--intake',id);
  assert.ok(status.stdout,status.stderr);
  const report=JSON.parse(status.stdout);
  assert.deepEqual([report.pullRequest.state,report.pullRequest.url],['open',hosts[0].address(5)]);
});
