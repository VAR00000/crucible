import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openTracker,parseTrackerConfig} from '../src/project/tracker.ts';
import {inferAzureScope,trackerScopeFromSpec} from '../src/project/tracker-scope-inference.ts';
import {fakeTrackerTools} from './fake-tracker.ts';
import {cliDouble} from './superagent-fixture.ts';

/** A shared Azure DevOps project: this repository's Feature 10 with its stories, and other teams' work. */
export const sharedProject=[
  {id:1,title:'Other team epic',type:'Epic',area:'Shop\\Payments'},
  {id:2,title:'Other team feature',parent:1,area:'Shop\\Payments'},
  {id:10,title:'Widgets feature',type:'Feature',area:'Shop\\Widgets'},
  {id:11,title:'Widget sizes',parent:10,area:'Shop\\Widgets',description:'<div>Add <b>small</b> and large sizes.</div>'},
  {id:12,title:'Widget colours',parent:10,area:'Shop\\Widgets'},
  {id:13,title:'Colour picker task',parent:12,area:'Shop\\Widgets'},
  {id:14,title:'Done widget work',parent:10,area:'Shop\\Widgets',state:'Done'},
  {id:20,title:'Tagged item',tags:'widgets; urgent',area:'Shop\\Payments'},
  {id:30,title:'Filed by Crucible',area:'Shop'},
];

function fixture(){
  const root=mkdtempSync(join(tmpdir(),'hf-tracker-scope-')),{env,calls}=fakeTrackerTools(root);
  const items=join(root,'items.json');
  writeFileSync(items,JSON.stringify(sharedProject));
  return {root,env:{...env,FAKE_AZ_ITEMS_FILE:items},calls};
}
const base={type:'azure-devops' as const,organization:'https://dev.azure.com/acme',project:'Shop'};
const ids=(result:Awaited<ReturnType<NonNullable<ReturnType<typeof openTracker>>['listOpen']>>)=>{
  assert.ok(result.ok,!result.ok?result.reason:'');
  return result.value.map(issue=>Number(issue.ref.id));
};

test('tracker.scope is a validated Azure DevOps setting, and setup reads it from parent:, area:, tag: or query:',()=>{
  assert.deepEqual(parseTrackerConfig({...base,scope:{kind:'parent',value:'10',inferred:true}}),{...base,scope:{kind:'parent',value:'10',inferred:true}});
  assert.deepEqual(parseTrackerConfig({...base,scope:{kind:'area',value:'Shop\\Widgets'}}),{...base,scope:{kind:'area',value:'Shop\\Widgets'}});
  for(const scope of [{kind:'parent',value:'x'},{kind:'board',value:'1'},{kind:'tag',value:'a;b'},{kind:'query',value:'not a guid'},'10'])
    assert.throws(()=>parseTrackerConfig({...base,scope}),/tracker\.scope/);
  assert.throws(()=>parseTrackerConfig({type:'github',scope:{kind:'tag',value:'x'}}),/tracker\.scope/);
  assert.deepEqual(trackerScopeFromSpec('parent:AB#0010'),{kind:'parent',value:'10'});
  assert.deepEqual(trackerScopeFromSpec('area:Shop\\Widgets'),{kind:'area',value:'Shop\\Widgets'});
  assert.deepEqual(trackerScopeFromSpec('tag:widgets'),{kind:'tag',value:'widgets'});
  assert.deepEqual(trackerScopeFromSpec('query:0F1E2D3C-4B5A-6978-8796-A5B4C3D2E1F0'),{kind:'query',value:'0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0'});
  assert.throws(()=>trackerScopeFromSpec('everything'),/parent:<work item id>/);
});

test('an Azure DevOps tracker without a scope never lists the whole project (#79)',async t=>{
  const {root,env,calls}=fixture();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const tracker=openTracker(base,root,env)!;
  assert.deepEqual(ids(await tracker.listOpen()),[],'No scope: nothing from the shared project');
  assert.equal(calls().length,0,'Nothing to list, so no query runs');
  assert.deepEqual(ids(await tracker.listOpen({include:['30','11']})),[11,30],'Only the items Crucible filed or bound');
  assert.equal(calls().some(call=>call.action==='wiql'),false,'No query over the project: the named items are read by id');
  assert.deepEqual((calls().find(call=>call.action==='workItemsBatch')!.patch as unknown as {ids:number[]}).ids,[11,30]);
});

test('an Azure DevOps scope lists a parent subtree, an area, a tag or a saved query, plus Crucible\'s own items',async t=>{
  const {root,env,calls}=fixture();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const list=(scope:object,include:string[]=[],extra:NodeJS.ProcessEnv={})=>openTracker({...base,scope} as never,root,{...env,...extra})!.listOpen({include});
  assert.deepEqual(ids(await list({kind:'parent',value:'10'},['30'])),[11,12,13,30],'The subtree under the Feature, open items only, and Crucible\'s item');
  const tree=calls().find(call=>call.args.includes('wiql'))!;
  assert.deepEqual(tree.args.slice(0,4),['devops','invoke','--area','wit']);
  assert.match((tree.patch as unknown as {query:string}).query,
    /FROM WorkItemLinks WHERE \[Source\]\.\[System\.Id\] = 10 AND \[System\.Links\.LinkType\] = 'System\.LinkTypes\.Hierarchy-Forward' MODE \(Recursive\)/);
  assert.deepEqual(ids(await list({kind:'area',value:'Shop\\Widgets'})),[10,11,12,13]);
  assert.match((calls().findLast(call=>call.action==='wiql')!.patch as unknown as {query:string}).query,
    /\[System\.TeamProject\] = 'Shop' AND \[System\.State\] NOT IN \('Done'\) AND \[System\.AreaPath\] UNDER 'Shop\\Widgets'/);
  assert.deepEqual(ids(await list({kind:'tag',value:'widgets'})),[20]);
  assert.deepEqual(ids(await list({kind:'query',value:'0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0'},[],{FAKE_AZ_SAVED_QUERY_IDS:'[2,12]'})),[2,12]);
  assert.deepEqual(calls().find(call=>call.args.includes('--id')&&call.args[1]==='query')!.args.slice(0,4),
    ['boards','query','--id','0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0']);
  assert.deepEqual(ids(await list({kind:'parent',value:'13'})),[],'A leaf parent has an empty subtree');
});

test('bind-time inference takes the nearest common parent of the work items linked to the repository, else their area path',async t=>{
  const {root,env,calls}=fixture();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo');
  execFileSync('git',['init','-q','-b','main',repo]);
  const commit=(message:string)=>execFileSync('git',['-C',repo,'-c','user.name=F','-c','user.email=f@example.invalid','commit','-q','--allow-empty','-m',message]);
  commit('Initial commit');
  commit('Colour picker, AB#13');
  execFileSync('git',['-C',repo,'remote','add','origin','https://dev.azure.com/acme/Shop/_git/widgets']);
  // Pull request 5 links story 11; commit "AB#13" links the task under story 12: both sit under Feature 10.
  const parent=await inferAzureScope(base,repo,{...env,FAKE_AZ_PR_ITEMS:'{"5":[11]}'});
  assert.deepEqual(parent,{ok:true,value:{kind:'parent',value:'10',inferred:true}});
  const prList=calls().find(call=>call.args[0]==='repos'&&call.args[2]==='list')!.args;
  assert.equal(prList[prList.indexOf('--repository')+1],'widgets');
  assert.equal(prList[prList.indexOf('--status')+1],'all');

  // Items with no common parent share an area path below the project root.
  commit('Unrelated AB#999 is not in the project');
  const area=await inferAzureScope(base,repo,{...env,FAKE_AZ_PR_ITEMS:'{"5":[2],"6":[10]}'});
  assert.equal(area.ok,false,'The project root area is the whole project, never a scope');
  assert.match(!area.ok?area.reason:'',/no common parent work item or area path/);

  const repoOnly=join(root,'other');
  execFileSync('git',['init','-q','-b','main',repoOnly]);
  execFileSync('git',['-C',repoOnly,'remote','add','origin','https://dev.azure.com/acme/Shop/_git/other']);
  const none=await inferAzureScope(base,repoOnly,env);
  assert.equal(none.ok,false);
  assert.match(!none.ok?none.reason:'',/No work items are linked/);
  writeFileSync(join(root,'items.json'),JSON.stringify(sharedProject.map(item=>item.id===2?{...item,parent:undefined}:item)));
  const sameArea=await inferAzureScope(base,repoOnly,{...env,FAKE_AZ_PR_ITEMS:'{"7":[2,20]}'});
  assert.deepEqual(sameArea,{ok:true,value:{kind:'area',value:'Shop\\Payments',inferred:true}});
});

test('setup tracker scope saves an explicit or inferred scope and setup status shows it',async t=>{
  const {root,env}=fixture();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),state=join(root,'state'),file=join(repo,'crucible.json');
  mkdirSync(state);
  execFileSync('git',['init','-q','-b','main',repo]);
  execFileSync('git',['-C',repo,'remote','add','origin','https://dev.azure.com/acme/Shop/_git/widgets']);
  writeFileSync(file,JSON.stringify({id:'widgets',repo:'.',target:'main',checks:[{name:'unit',executable:process.execPath,args:['--version']}]}));
  const run=cliDouble(state,{},undefined,undefined,{...env,FAKE_AZ_PR_ITEMS:'{"5":[11,13]}'});
  const commit=()=>execFileSync('git',['-C',repo,'-c','user.name=F','-c','user.email=f@example.invalid','commit','-q','-m','Crucible setup: Tracker','--','crucible.json']);
  execFileSync('git',['-C',repo,'add','crucible.json']);
  commit();
  // Setup status checks the binding in process (#80), so the fake az is in this process's environment too.
  for(const key of ['AZ_EXECUTABLE','FAKE_TRACKER_LOG','FAKE_AZ_ITEMS_FILE'] as const){
    const previous=process.env[key];
    t.after(()=>previous===undefined?delete process.env[key]:process.env[key]=previous);
    process.env[key]=env[key];
  }
  const status=async()=>{
    const {readSetupStatus,formatSetupStatus}=await import('../src/install/setup-status.ts');
    const read=await readSetupStatus(state,repo,{localAppData:root});
    return {json:read.repository.tracker,text:formatSetupStatus(read)};
  };
  const before=await status();
  assert.equal(before.json.scope,null);
  assert.match(before.text,/Tracker \(azure-devops\) \[done\].*no scope, so the queue lists only the work items Crucible files or binds, never the whole project\. Set one with crucible setup tracker scope/);

  const saved=run(['setup','tracker','scope','infer','--project',repo]);
  assert.equal(saved.status,0,saved.stderr||saved.stdout);
  assert.match(saved.stdout,/lists the work items under parent work item 10 \(inferred/);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).tracker,{...base,scope:{kind:'parent',value:'10',inferred:true}});
  commit();
  const inferred=await status();
  assert.deepEqual(inferred.json.scope,{kind:'parent',value:'10',inferred:true});
  assert.match(inferred.text,/under parent work item 10 \(inferred.*Confirm it, or change it with crucible setup tracker scope/);

  // The owner confirms or overrides: an explicit scope replaces the inferred one.
  assert.equal(run(['setup','tracker','scope','area:Shop\\Widgets','--project',repo]).status,0);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).tracker.scope,{kind:'area',value:'Shop\\Widgets'});
  commit();
  assert.doesNotMatch((await status()).text,/inferred/);
  const unchanged=readFileSync(file,'utf8');
  assert.notEqual(run(['setup','tracker','scope','everything','--project',repo]).status,0);
  writeFileSync(file,JSON.stringify({...JSON.parse(unchanged),tracker:{type:'github',repo:'acme/widgets'}}));
  const github=run(['setup','tracker','scope','tag:x','--project',repo]);
  assert.notEqual(github.status,0);
  assert.match(github.stderr,/only to an Azure DevOps tracker/);
});

test('a queue scope of thousands of work items keeps every az argument short and lists every open item (review of #79)',async t=>{
  const {root,env,calls}=fixture();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  // A parent with 3000 children, 500 of them closed, and 2500 more items Crucible filed or bound.
  const children=Array.from({length:3000},(_,index)=>({id:1000+index,title:'Child '+index,parent:10,area:'Shop\\Widgets',...(index%6===0?{state:'Done'}:{})}));
  const own=Array.from({length:2500},(_,index)=>({id:10_000+index,title:'Own '+index,area:'Shop'}));
  writeFileSync(join(root,'items.json'),JSON.stringify([...sharedProject,...children,...own]));
  const listed=await openTracker({...base,scope:{kind:'parent',value:'10'}},root,env)!.listOpen({include:own.map(item=>String(item.id))});
  const expected=[11,12,13,...children.filter(item=>!item.state).map(item=>item.id),...own.map(item=>item.id)];
  assert.deepEqual(ids(listed),expected,'none dropped, closed ones excluded');
  for(const call of calls())for(const arg of call.args)
    assert.ok(arg.length<300,`${call.args.slice(0,6).join(' ')} has an argument of ${arg.length} characters`);
  const batches=calls().filter(call=>call.action==='workItemsBatch');
  assert.ok(batches.every(call=>(call.patch as unknown as {ids:number[]}).ids.length<=200));
  // The area and tag scopes post their WIQL in a file too.
  const area=await openTracker({...base,scope:{kind:'area',value:'Shop\\Widgets'}},root,env)!.listOpen({include:own.map(item=>String(item.id))});
  assert.equal(ids(area).length,4+2500+2500);
  for(const call of calls())for(const arg of call.args)assert.ok(arg.length<300);
});

test('bind-time inference reads the linked work items in batches, takes a linked parent itself, and stops at its time budget',async t=>{
  const {root,env,calls}=fixture();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo');
  execFileSync('git',['init','-q','-b','main',repo]);
  const commit=(message:string)=>execFileSync('git',['-C',repo,'-c','user.name=F','-c','user.email=f@example.invalid','commit','-q','--allow-empty','-m',message]);
  commit('Widgets feature AB#10');commit('Sizes AB#11');commit('Colour picker AB#13');
  const progress:string[]=[];
  // Feature 10 is linked itself, with work under it: the Feature is the parent.
  assert.deepEqual(await inferAzureScope(base,repo,env,{progress:line=>progress.push(line)}),{ok:true,value:{kind:'parent',value:'10',inferred:true}});
  assert.equal(calls().some(call=>call.action==='show'),false,'no work item is read one at a time');
  const lookups=calls().filter(call=>call.action==='list');
  assert.ok(lookups.length<=3,`${lookups.length} lookups`);
  const query=lookups[0]!.args.slice(lookups[0]!.args.indexOf('--query-parameters')+1);
  assert.ok(query.includes('ids=10,11,13'),query.join(' '));
  assert.ok(query.some(arg=>/^fields=.*System\.Parent/.test(arg)));
  assert.ok(progress.length>0,'init shows progress');

  const started=Date.now();
  const slow=await inferAzureScope(base,repo,{...env,FAKE_AZ_SLEEP_MS:'800'},{budgetMs:1000});
  assert.equal(slow.ok,false);
  assert.match(!slow.ok?slow.reason:'',/time/);
  assert.ok(Date.now()-started<4000,`took ${Date.now()-started} ms`);
});

test('setup status shows a tracker binding check it could not finish as unverified, not missing',async t=>{
  const {root,env}=fixture();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),state=join(root,'state'),file=join(repo,'crucible.json');
  mkdirSync(state);
  execFileSync('git',['init','-q','-b','main',repo]);
  writeFileSync(file,JSON.stringify({id:'widgets',repo:'.',target:'main',tracker:{...base,scope:{kind:'area',value:'Shop\\Widgets'}},
    checks:[{name:'unit',executable:process.execPath,args:['--version']}]}));
  execFileSync('git',['-C',repo,'add','crucible.json']);
  execFileSync('git',['-C',repo,'-c','user.name=F','-c','user.email=f@example.invalid','commit','-q','-m','setup']);
  const status=async(extra:Record<string,string>)=>{
    const keys=['AZ_EXECUTABLE','FAKE_TRACKER_LOG',...Object.keys(extra)];
    const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
    Object.assign(process.env,{AZ_EXECUTABLE:env.AZ_EXECUTABLE,FAKE_TRACKER_LOG:env.FAKE_TRACKER_LOG},extra);
    try{
      const {readSetupStatus}=await import('../src/install/setup-status.ts');
      return (await readSetupStatus(state,repo,{localAppData:root})).repository.tracker;
    }finally{for(const key of keys)previous[key]===undefined?delete process.env[key]:process.env[key]=previous[key];}
  };
  const transient=await status({FAKE_TRACKER_FAIL:'ERROR: Connection aborted: remote end closed connection without response'});
  assert.equal(transient.status,'unverified',transient.reason);
  assert.match(transient.reason,/could not be checked.*Connection aborted/s);
  const denied=await status({FAKE_AZ_DENY_CREATE:'1'});
  assert.equal(denied.status,'missing');
  assert.match(denied.reason,/Create work item permission/);
  const done=await status({});
  assert.equal(done.status,'done');
  assert.match(done.reason,/creates Issue work items and closes them as Done/);
});

test('bind-time inference also reads the work items a commit is linked to through its Development link (#933)',async t=>{
  const {root,env,calls}=fixture();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo');
  execFileSync('git',['init','-q','-b','main',repo]);
  const commit=(message:string)=>{
    execFileSync('git',['-C',repo,'-c','user.name=F','-c','user.email=f@example.invalid','commit','-q','--allow-empty','-m',message]);
    return execFileSync('git',['-C',repo,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
  };
  const first=commit('No mention at all'),second=commit('Also no mention');
  execFileSync('git',['-C',repo,'remote','add','origin','https://dev.azure.com/acme/Shop/_git/widgets']);
  // An unpushed local commit is no part of the walk: it starts at the remote-tracking tip.
  execFileSync('git',['-C',repo,'update-ref','refs/remotes/origin/main',second]);
  const unpushed=commit('Local only');
  // The commits name no work item; only their ArtifactLinks (vstfs:///Git/Commit/...) do: stories 11 and 13 sit under Feature 10.
  const commits={FAKE_AZ_COMMIT_ITEMS:JSON.stringify({[first]:[11],[second]:[13],[unpushed]:[99]})};
  const linked=await inferAzureScope(base,repo,{...env,...commits});
  assert.deepEqual(linked,{ok:true,value:{kind:'parent',value:'10',inferred:true}});
  const walk=calls().find(call=>call.action==='commits')!;
  assert.deepEqual(walk.args.slice(0,18),['devops','invoke','--area','git','--resource','commits','--route-parameters','project=Shop','repositoryId=widgets',
    '--http-method','GET','--api-version','7.1','--query-parameters','searchCriteria.itemVersion.versionType=commit','searchCriteria.itemVersion.version='+second,
    'searchCriteria.$top=200','searchCriteria.includeWorkItems=true'],'One GET walk from the remote-tracking tip');
  assert.equal(walk.patch,undefined,'no body: ids cannot be combined with other parameters');
  // The repository's own project names the route when it differs from the tracker's.
  execFileSync('git',['-C',repo,'remote','set-url','origin','https://dev.azure.com/acme/Other/_git/widgets']);
  await inferAzureScope(base,repo,{...env,...commits});
  assert.ok(calls().filter(call=>call.action==='commits').at(-1)!.args.includes('project=Other'));
  execFileSync('git',['-C',repo,'remote','set-url','origin','https://dev.azure.com/acme/Shop/_git/widgets']);
  // A commit with no link and no mention is no evidence.
  assert.equal((await inferAzureScope(base,repo,env)).ok,false);
  // A refusal of only the commits call, or one that times out, leaves the pull request and AB# evidence (pull request 5 links story 11).
  const mention=commit('Colour picker, AB#13');
  execFileSync('git',['-C',repo,'update-ref','refs/remotes/origin/main',mention]);
  for(const [name,extra,options] of [['refused',{FAKE_AZ_FAIL_ONCE:'commits:ERROR: TF401019'},{}],
    ['timed out',{FAKE_AZ_SLEEP_MS:'3000',FAKE_AZ_SLEEP_ONLY:'commits'},{commitsMs:500}]] as const){
    const result=await inferAzureScope(base,repo,{...env,FAKE_AZ_PR_ITEMS:'{"5":[11]}',...commits,...extra},options);
    assert.deepEqual(result,{ok:true,value:{kind:'parent',value:'10',inferred:true}},name);
  }
});

test('the Development-link walk starts at origin/HEAD, then origin/main, origin/master, and takes an upstream only under origin (#933)',async t=>{
  const {root,env,calls}=fixture();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const repo=join(root,'repo'),git=(...args:string[])=>execFileSync('git',['-C',repo,'-c','user.name=F','-c','user.email=f@example.invalid',...args],{encoding:'utf8'}).trim();
  execFileSync('git',['init','-q','-b','main',repo]);
  const shas=['a','b','c','d','e'].map(message=>{git('commit','-q','--allow-empty','-m',message);return git('rev-parse','HEAD');});
  git('remote','add','origin','https://dev.azure.com/acme/Shop/_git/widgets');
  const tip=async()=>{
    await inferAzureScope(base,repo,env);
    return calls().filter(call=>call.action==='commits').at(-1)?.args.find(arg=>arg.startsWith('searchCriteria.itemVersion.version='))?.split('=')[1];
  };
  git('update-ref','refs/remotes/upstream/dev',shas[4]!);git('config','branch.main.remote','upstream');git('config','branch.main.merge','refs/heads/dev');
  assert.equal(await tip(),undefined,'an upstream outside origin is no tip');
  git('update-ref','refs/remotes/origin/master',shas[0]!);
  assert.equal(await tip(),shas[0]);
  git('update-ref','refs/remotes/origin/main',shas[1]!);
  assert.equal(await tip(),shas[1],'origin/main before origin/master');
  git('update-ref','refs/remotes/origin/feature',shas[3]!);git('config','branch.main.remote','origin');git('config','branch.main.merge','refs/heads/feature');
  assert.equal(await tip(),shas[1],'origin/main before an origin upstream');
  git('update-ref','-d','refs/remotes/origin/main');git('update-ref','-d','refs/remotes/origin/master');
  assert.equal(await tip(),shas[3],'an origin upstream is accepted last');
  git('update-ref','refs/remotes/origin/dev',shas[2]!);git('symbolic-ref','refs/remotes/origin/HEAD','refs/remotes/origin/dev');
  assert.equal(await tip(),shas[2],'origin/HEAD first');
});
