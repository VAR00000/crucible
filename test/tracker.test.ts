import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {stripTags} from '../src/project/work-item-text.ts';
import {existingOutcomeTicket,openTracker,parseTrackerConfig,projectTracker,requestedIssueLine,requestedIssueNotice,resolveRequestedIssue,withIssueTitle,trackerFromRemote,trackerLinkHint} from '../src/project/tracker.ts';
import {serviceUnreachable} from '../src/platform/unreachable-service.ts';
import {loadProject} from '../src/project/project.ts';
import {fakeTrackerTools} from './fake-tracker.ts';

test('the tracker is inferred from the origin remote: GitHub, dev.azure.com, visualstudio.com or none',()=>{
  assert.deepEqual(trackerFromRemote('https://github.com/acme/widgets.git'),{type:'github',repo:'acme/widgets'});
  assert.deepEqual(trackerFromRemote('git@github.com:acme/widgets.git'),{type:'github',repo:'acme/widgets'});
  assert.deepEqual(trackerFromRemote('https://acme@dev.azure.com/acme/Shop%20Floor/_git/widgets'),
    {type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop Floor'});
  assert.deepEqual(trackerFromRemote('git@ssh.dev.azure.com:v3/acme/Shop/widgets'),{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'});
  assert.deepEqual(trackerFromRemote('https://acme.visualstudio.com/Shop/_git/widgets'),{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'});
  assert.deepEqual(trackerFromRemote('https://gitlab.example.com/acme/widgets.git'),{type:'none'});
  assert.deepEqual(trackerFromRemote(undefined),{type:'none'});

  const repo=mkdtempSync(join(tmpdir(),'hf-tracker-remote-'));
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  assert.deepEqual(projectTracker({repo}),{type:'none'},'A repository without origin keeps briefs local');
  execFileSync('git',['remote','add','origin','https://dev.azure.com/acme/Shop/_git/widgets'],{cwd:repo,windowsHide:true});
  assert.deepEqual(projectTracker({repo}),{type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'});
  assert.deepEqual(projectTracker({repo,tracker:{type:'none'}}),{type:'none'},'An explicit tracker wins over the remote');
});

test('tracker and intake.workflow are validated project settings with documented defaults',()=>{
  assert.deepEqual(parseTrackerConfig({type:'github',repo:'acme/widgets'}),{type:'github',repo:'acme/widgets'});
  assert.deepEqual(parseTrackerConfig({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop',workItemType:'Task',areaPath:'Shop\\Web',closedState:'Closed'}),
    {type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop',workItemType:'Task',areaPath:'Shop\\Web',closedState:'Closed'});
  assert.throws(()=>parseTrackerConfig({type:'jira'}),/tracker\.type/);
  assert.throws(()=>parseTrackerConfig({type:'azure-devops',project:'Shop'}),/organization/);
  assert.throws(()=>parseTrackerConfig({type:'github',repo:'not a repo'}),/owner\/name/);
  const root=mkdtempSync(join(tmpdir(),'hf-tracker-project-')),file=join(root,'herdr-factory.json');
  const base={id:'p',repo:'.',target:'main',checks:[{name:'test',executable:'npm',args:['test']}]};
  writeFileSync(file,JSON.stringify(base));
  const plain=loadProject(file);
  assert.equal(plain.tracker,undefined);assert.equal(plain.intake,undefined);
  writeFileSync(file,JSON.stringify({...base,tracker:{type:'github'},intake:{workflow:'skip'}}));
  const configured=loadProject(file);
  assert.deepEqual(configured.tracker,{type:'github'});assert.deepEqual(configured.intake,{workflow:'skip'});
  writeFileSync(file,JSON.stringify({...base,intake:{workflow:'sometimes'}}));
  assert.throws(()=>loadProject(file),/intake\.workflow/);
});

test('GitHub tickets are created, commented, closed and read through gh with bodies on stdin',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-tracker-gh-')),{env,calls}=fakeTrackerTools(root);
  const tracker=openTracker({type:'github',repo:'acme/widgets'},root,env)!;
  const created=await tracker.create({title:'Month totals split by year',body:'Line one\nLine "two" & 100%'});
  assert.deepEqual(created,{ok:true,value:{tracker:'github',id:'41',url:'https://github.com/acme/widgets/issues/41',body:'Line one\nLine "two" & 100%'}});
  assert.deepEqual(calls()[0]!.args,['issue','create','--repo','acme/widgets','--title','Month totals split by year','--body-file','-']);
  assert.equal(calls()[0]!.stdin,'Line one\nLine "two" & 100%','Multi-line text travels on stdin, never through cmd.exe arguments');
  const ref=(created as {value:any}).value;
  assert.deepEqual(await tracker.comment(ref,'Delivered in abc123'),{ok:true,value:undefined});
  assert.deepEqual(calls()[1]!.args,['issue','comment',ref.url,'--body-file','-']);assert.equal(calls()[1]!.stdin,'Delivered in abc123');
  assert.deepEqual(await tracker.close(ref,'Delivered in abc123'),{ok:true,value:undefined});
  assert.deepEqual(calls().slice(2).map(call=>call.args.slice(0,2)),[['issue','comment'],['issue','close']]);
  const read=await tracker.read(ref);
  assert.equal(read.ok&&read.value.title,'Existing');
  assert.deepEqual(tracker.parseRef('https://github.com/acme/widgets/issues/9'),{tracker:'github',id:'9',url:'https://github.com/acme/widgets/issues/9'});
  assert.deepEqual(tracker.parseRef('#12'),{tracker:'github',id:'12',url:'https://github.com/acme/widgets/issues/12'});
  assert.equal(tracker.parseRef('https://dev.azure.com/acme/Shop/_workitems/edit/3'),undefined);
});

test('GitHub looks up a marker in the repository issue list by creation time',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-tracker-marker-')),{env,calls}=fakeTrackerTools(root);
  const config={type:'github' as const,repo:'acme/widgets'};
  const tracker=openTracker(config,root,env)!;
  const marker='crucible-decision: D-abcdefab';
  const cutoff=new Date(Date.now()-60_000);cutoff.setUTCMilliseconds(500);
  const stale=openTracker(config,root,{...env,FAKE_TRACKER_CREATED_AT:new Date(cutoff.getTime()-10_000).toISOString()})!;
  assert.ok((await stale.create({title:'Old issue updated today',body:marker})).ok);
  assert.deepEqual(await tracker.findByBodyMarker(marker,cutoff.toISOString()),{ok:true,value:undefined});

  const sameSecond=new Date(cutoff);sameSecond.setUTCMilliseconds(0);
  const recent=openTracker(config,root,{...env,FAKE_TRACKER_CREATED_AT:sameSecond.toISOString()})!;
  const created=await recent.create({title:'New issue',body:`Details\r\n\r\n${marker}`});
  assert.ok(created.ok);
  const {body,...ticket}=created.value;
  assert.equal(body,`Details\r\n\r\n${marker}`);
  assert.deepEqual(await tracker.findByBodyMarker(marker,cutoff.toISOString()),{ok:true,value:ticket});

  const lists=calls().filter(call=>call.args.includes('repos/acme/widgets/issues'));
  assert.equal(lists.length,2);
  for(const {args} of lists){
    assert.equal(args[0],'api');
    for(const field of ['state=all','sort=created','direction=desc'])assert.ok(args.includes(field));
    assert.ok(args.some(arg=>arg.startsWith('since=')));
  }
});

test('Azure DevOps work items are created, commented and resolved through az boards with HTML text',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-tracker-az-')),{env,calls}=fakeTrackerTools(root);
  const config={type:'azure-devops' as const,organization:'https://dev.azure.com/acme',project:'Shop',areaPath:'Shop\\Web'};
  const tracker=openTracker(config,root,env)!;
  const created=await tracker.create({title:'Month totals',body:'Line one\nLine <two> & 100%'});
  assert.deepEqual(created,{ok:true,value:{tracker:'azure-devops',id:'7',url:'https://dev.azure.com/acme/Shop/_workitems/edit/7',body:'Line one\nLine <two> & 100%'}});
  const creates=calls();
  assert.deepEqual(creates.map(call=>call.action),['workItemTypes','create'],'the project process is read once, then the item is created');
  const create=creates[1]!.args,fields=creates[1]!.fields!;
  const option=(args:string[],name:string)=>args[args.indexOf(name)+1];
  assert.ok(create.includes('type=Issue'),'The Basic process has no User Story, Product Backlog Item or Requirement, so Issue is its type');
  assert.equal(option(create,'--org'),'https://dev.azure.com/acme');assert.ok(create.includes('project=Shop'));
  assert.equal(fields['System.AreaPath'],'Shop\\Web');
  assert.equal(fields['System.Title'],'Month totals');
  assert.equal(fields['System.Description'],'<p>Line one<br>Line &lt;two&gt; &amp; 100%</p>','Text is HTML');
  assert.ok(create.every(arg=>arg.length<200),'No field text travels on the command line');
  const ref=(created as {value:any}).value;
  assert.deepEqual(await tracker.comment(ref,'Blocked: check failed'),{ok:true,value:undefined});
  assert.deepEqual(calls().slice(2).map(call=>call.action),['show','update']);
  assert.equal(calls().at(-1)!.id,'7');assert.equal(calls().at(-1)!.fields!['System.History'],'<p>Blocked: check failed</p>');
  assert.deepEqual(await tracker.close(ref,'Delivered in abc123'),{ok:true,value:undefined});
  assert.deepEqual(calls().slice(4).map(call=>call.action),['show','update']);
  assert.equal(calls().at(-1)!.fields!['System.State'],'Done','Basic process Issue items close as Done by default');
  assert.equal(calls().at(-1)!.fields!['System.History'],'<p>Delivered in abc123</p>');
  const read=await tracker.read(ref);assert.equal(read.ok&&read.value.title,'Fake');
  assert.deepEqual(tracker.parseRef('https://dev.azure.com/acme/Shop/_workitems/edit/3'),{tracker:'azure-devops',id:'3',url:'https://dev.azure.com/acme/Shop/_workitems/edit/3'});
  assert.deepEqual(tracker.parseRef('AB#15'),{tracker:'azure-devops',id:'15',url:'https://dev.azure.com/acme/Shop/_workitems/edit/15'});

  const closing=openTracker({...config,closedState:'Closed',workItemType:'Task'},root,{...env,FAKE_AZ_STATE_FAIL:'1'})!;
  const refused=await closing.close(ref,'Delivered in abc123');
  assert.equal(refused.ok,false);assert.match(!refused.ok?refused.reason:'',/Commented, but could not set state 'Closed'/);
  assert.equal(calls().at(-1)!.fields!['System.History'],'<p>Delivered in abc123</p>','A refused state change still leaves the delivery comment');
  const beforeRetry=calls().length;
  assert.equal((await closing.close(ref,undefined)).ok,false);
  assert.deepEqual(calls().slice(beforeRetry).map(call=>call.action),['show','update']);
  assert.equal('System.History' in calls().at(-1)!.fields!,false);
});

test('Azure remainder lookup supplies the organisation, project and filing identity to WIQL',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-tracker-marker-az-')),{env,calls}=fakeTrackerTools(root);
  const config={type:'azure-devops' as const,organization:'https://dev.azure.com/acme',project:'Widget Tools'};
  const tracker=openTracker(config,root,env)!;
  assert.deepEqual(await tracker.findByBodyMarker('crucible-decision: D-abcdefab',new Date().toISOString()),{ok:true,value:undefined});
  const {args}=calls().at(-1)!;
  const option=(name:string)=>args[args.indexOf(name)+1];
  assert.deepEqual(args.slice(0,2),['boards','query']);
  assert.equal(option('--org'),config.organization);
  assert.equal(option('--project'),config.project);
  assert.match(option('--wiql')!,/\[System.TeamProject\] = 'Widget Tools'/);
  assert.match(option('--wiql')!,/\[System.CreatedBy\] = @Me/);
});

test('Azure remainder lookup accepts empty output and names the command on malformed output',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-tracker-empty-az-')),{env}=fakeTrackerTools(root);
  const config={type:'azure-devops' as const,organization:'https://dev.azure.com/acme',project:'Widget Tools'};
  const lookup=(output:string)=>openTracker(config,root,{...env,FAKE_AZ_QUERY_OUTPUT:output})!
    .findByBodyMarker('crucible-decision: D-abcdefab',new Date().toISOString());
  for(const output of ['',' \r\n','[]']){
    assert.deepEqual(await lookup(output),{ok:true,value:undefined},JSON.stringify(output));
  }
  assert.deepEqual(await lookup('unexpected output'),{ok:false,reason:'az boards query returned invalid JSON.'});
  assert.deepEqual(await lookup('null'),{ok:false,reason:'az boards query returned an invalid work item list.'});
});

test('Azure refuses work item writes when the live item belongs to a different organization',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-tracker-az-scope-')),{env,calls}=fakeTrackerTools(root);
  const tracker=openTracker({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'},root,
    {...env,FAKE_AZ_ORGANIZATION:'https://dev.azure.com/other',FAKE_AZ_PROJECT:'Shop'})!;
  const ref=tracker.parseRef('AB#7')!;
  for(const result of [await tracker.comment(ref,'Blocked'),await tracker.close(ref,'Delivered')]){
    assert.equal(result.ok,false);
    assert.match(!result.ok?result.reason:'',/organization/i);
  }
  assert.deepEqual(calls().map(call=>call.args[2]),['show','show']);
});

test('a missing, signed-out or failing tracker CLI returns one clear sentence instead of throwing',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-tracker-fail-')),{env}=fakeTrackerTools(root);
  const missingGh=await openTracker({type:'github'},root,{...env,GH_EXECUTABLE:join(root,'absent','gh.exe')})!.create({title:'t',body:'b'});
  assert.deepEqual(missingGh,{ok:false,reason:'GitHub CLI (gh) is not installed or not on PATH.'});
  const missingAz=await openTracker({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'},root,
    {...env,AZ_EXECUTABLE:join(root,'absent','az.cmd')})!.create({title:'t',body:'b'});
  assert.equal(missingAz.ok,false);assert.match(!missingAz.ok?missingAz.reason:'',/Azure CLI \(az\) is not installed.*azure-devops/);
  const signedOut=await openTracker({type:'github'},root,{...env,FAKE_TRACKER_FAIL:'To get started with GitHub CLI, please run:  gh auth login'})!.comment({tracker:'github',id:'1',url:'https://github.com/acme/widgets/issues/1'},'x');
  assert.deepEqual(signedOut,{ok:false,reason:'GitHub CLI is not signed in; run gh auth login.'});
  const azSignedOut=await openTracker({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'},root,
    {...env,FAKE_TRACKER_FAIL:"ERROR: Please run 'az login' to setup account."})!.create({title:'t',body:'b'});
  assert.deepEqual(azSignedOut,{ok:false,binding:true,reason:'Azure CLI is not signed in to Azure DevOps; run az login (or az devops login).'});
  // What does not exist is no outage, and neither is a repository named like one.
  for(const said of ['GraphQL: Could not resolve to an issue or pull request with the number of 999. (repository.issue)',
    "GraphQL: Could not resolve to a Repository with the name 'acme/timeout'. (repository)",'HTTP 404: Not Found (https://api.github.com/repos/acme/timeout/issues/3)']){
    const refused=await openTracker({type:'github'},root,{...env,FAKE_TRACKER_FAIL:said})!.create({title:'t',body:'b'});
    assert.match(!refused.ok?refused.reason:'',/^gh issue create failed: /);
  }
  for(const said of ['Post "https://api.github.com/graphql": EOF','Post https://api.github.com/graphql: EOF','dial tcp 1.2.3.4:443: i/o timeout','HTTP/1.1 503 Service Unavailable','Could not resolve host: github.com'])
    assert.ok(serviceUnreachable(said),said);
  // #195: a service that is away is never called a sign-in problem, and never a broken binding.
  const away=await openTracker({type:'github'},root,{...env,FAKE_TRACKER_FAIL:'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com'})!.create({title:'t',body:'b'});
  assert.match(!away.ok?away.reason:'',/^GitHub can't be reached right now\. gh issue create: /);
  const azAway=await openTracker({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'},root,
    {...env,FAKE_TRACKER_FAIL:"ERROR: HTTPSConnectionPool(host='dev.azure.com', port=443): Max retries exceeded (Caused by ProxyError('Proxy Authentication Required')). Please run 'az login'."})!.create({title:'t',body:'b'});
  assert.equal('binding' in azAway,false);assert.match(!azAway.ok?azAway.reason:'',/^Azure DevOps can't be reached right now\. /);
  const noExtension=await openTracker({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'},root,
    {...env,FAKE_TRACKER_FAIL:"ERROR: 'boards' is misspelled or not recognized by the system."})!.create({title:'t',body:'b'});
  assert.deepEqual(noExtension,{ok:false,binding:true,reason:'The Azure DevOps CLI extension is missing; run az extension add --name azure-devops.'});
  const other=await openTracker({type:'github'},root,{...env,FAKE_TRACKER_FAIL:'HTTP 422: Validation Failed'})!.create({title:'t',body:'b'});
  assert.deepEqual(other,{ok:false,reason:'gh issue create failed: HTTP 422: Validation Failed'});
  assert.equal(openTracker({type:'none'},root,env),undefined);
});

test('what a tracker CLI printed is passed on without its credentials, on GitHub and Azure DevOps alike (#1408)',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-tracker-secret-')),{env}=fakeTrackerTools(root);
  const github={type:'github'} as const,azure={type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'} as const;
  const token='ghp_'+'a1B2c3'.repeat(6),pat='Ab3dE'.repeat(15)+'AZDO1a2B';
  for(const config of [github,azure])for(const secret of [token,pat]){
    const reason=async(said:string)=>{
      const result=await openTracker(config,root,{...env,FAKE_TRACKER_FAIL:said})!.create({title:'t',body:'b'});
      assert.equal(result.ok,false);return result.ok?'':result.reason;
    };
    assert.match(await reason(`HTTP 422: refused ${secret} here`),/failed: HTTP 422: refused \[credential redacted\] here$/);
    assert.match(await reason(`HTTP 503 Service Unavailable for ${secret} here`),/can't be reached right now.*for \[credential redacted\] here$/);
    // The reason is cut at 300 characters, in the middle of this one.
    const cut=await reason('x '.repeat(140)+secret);
    assert.ok(!cut.includes(secret.slice(0,12)),cut);
  }
});

function repoWithRemote(remote?:string){
  const repo=mkdtempSync(join(tmpdir(),'hf-tracker-issue-'));
  execFileSync('git',['init','-b','main'],{cwd:repo,stdio:'ignore',windowsHide:true});
  if(remote)execFileSync('git',['remote','add','origin',remote],{cwd:repo,windowsHide:true});
  return repo;
}

test('a request names an existing item: bound through the tracker, or kept as a link when the project has no tracker (public #47)',async()=>{
  const azure='https://dev.azure.com/acme/Shop/_git/widgets';
  const bound=repoWithRemote(azure);
  assert.deepEqual(await resolveRequestedIssue({repo:bound},'123'),
    {url:'https://dev.azure.com/acme/Shop/_workitems/edit/123',id:'123',tracker:'azure-devops'});
  assert.deepEqual(await resolveRequestedIssue({repo:bound},'AB#123'),await resolveRequestedIssue({repo:bound},'123'));
  await assert.rejects(resolveRequestedIssue({repo:bound},'not an item'),/not a azure-devops issue or work item/);
  const github=repoWithRemote('https://github.com/acme/widgets.git');
  assert.deepEqual(await resolveRequestedIssue({repo:github},'#7'),{url:'https://github.com/acme/widgets/issues/7',id:'7',tracker:'github'});
  // Another repository's issue is not this project's: binding it would comment on and close it.
  const {env,calls}=fakeTrackerTools(mkdtempSync(join(tmpdir(),'hf-tracker-rename-')));
  const renamed={...env,FAKE_GH_RENAMED:JSON.stringify({'acme/gadgets':'acme/widgets'})};
  await assert.rejects(resolveRequestedIssue({repo:github},'https://github.com/other/repo/issues/7',renamed),/not a github issue or work item of this project/);
  // The same repository under its name from before a rename is this project's (#1047).
  assert.deepEqual(await resolveRequestedIssue({repo:github},'https://github.com/Acme/gadgets/issues/7',renamed),
    {url:'https://github.com/acme/widgets/issues/7',id:'7',tracker:'github'});
  assert.ok(calls().every(call=>call.args[0]==='api'&&call.args.includes('GET')));
  await assert.rejects(resolveRequestedIssue({repo:bound},'https://dev.azure.com/other/Shop/_workitems/edit/5'),/not a azure-devops issue or work item of this project/);

  // The owner's report: tracker "none" on a repository whose remote is Azure DevOps.
  const project={repo:bound,tracker:{type:'none'} as const};
  const link='https://dev.azure.com/acme/Shop/_workitems/edit/123#comments';
  assert.deepEqual(await resolveRequestedIssue(project,link),{url:'https://dev.azure.com/acme/Shop/_workitems/edit/123'});
  await assert.rejects(resolveRequestedIssue(project,'123'),/full https URL.*azure-devops.*"tracker"/s);
  await assert.rejects(resolveRequestedIssue(project,'http://tracker.example/items/1'),/full https URL/);
  await assert.rejects(resolveRequestedIssue(project,'https://'+'user:secret'+'@tracker.example/items/1'),/full https URL/);
  await assert.rejects(resolveRequestedIssue({repo:repoWithRemote(),tracker:{type:'none'}},'12'),/full https URL/);
});

test('a request that names an existing item keeps its title, on both trackers, and goes on when it cannot be read',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-tracker-title-')),items=join(root,'items.json'),{env:tools}=fakeTrackerTools(root);
  writeFileSync(items,JSON.stringify([{id:12,title:'Totals are wrong'}]));
  const env={...tools,FAKE_AZ_ITEMS_FILE:items};
  for(const [remote,value,title] of [['https://github.com/acme/widgets.git','41','Existing'],['https://dev.azure.com/acme/Shop/_git/widgets','12','Totals are wrong']] as const){
    const project={repo:repoWithRemote(remote)},issue=await resolveRequestedIssue(project,value,env);
    assert.deepEqual(await withIssueTitle(project,issue,env),{...issue,title});
    assert.deepEqual(await withIssueTitle(project,issue,{}),issue,'no tracker CLI');
  }
  assert.deepEqual(await withIssueTitle({repo:repoWithRemote()},{url:'https://x.example/1'},env),{url:'https://x.example/1'});
});

test('a project with tracker none on a repository whose remote has a tracker says the request is not linked and how to configure it',()=>{
  const repo=repoWithRemote('https://dev.azure.com/acme/Shop/_git/widgets');
  const hint=trackerLinkHint({repo,tracker:{type:'none'}})!;
  assert.match(hint,/supports azure-devops/);
  assert.match(hint,/not linked/);
  assert.match(hint,/"type":"azure-devops","organization":"https:\/\/dev\.azure\.com\/acme","project":"Shop"/);
  assert.match(hint,/--issue/);
  assert.equal(trackerLinkHint({repo}),undefined,'an inferred tracker needs no hint');
  assert.equal(trackerLinkHint({repo:repoWithRemote('https://gitlab.example.com/a/b.git'),tracker:{type:'none'}}),undefined);
  assert.match(requestedIssueNotice({repo,tracker:{type:'none'}},{url:'https://x.example/1'})!,/external link.*no comments or state changes.*not linked/s);
  const notice=requestedIssueNotice({repo},{url:'https://dev.azure.com/acme/Shop/_workitems/edit/5',id:'5',tracker:'azure-devops'})!;
  assert.match(notice,/binds the existing work item/);
  assert.match(notice,/several tickets.*becomes their parent.*closed when all of them are delivered/s,'the notice says what a plan with several tickets does with the item');
  // The request text tells the Orchestrator which item it plans, and whether it may name it as a ticket.
  assert.match(requestedIssueLine({url:'https://github.com/acme/widgets/issues/7',id:'7',tracker:'github'}),/^Existing issue named for this request: https:\/\/github\.com\/acme\/widgets\/issues\/7\. .*`ticket:\{ref\}`/);
  assert.match(requestedIssueLine({url:'https://x.example/1'}),/^Existing work item named for this request: https:\/\/x\.example\/1 \(a link only.*never use it as a ticket `ref`\)\.$/);
});

test('the named item binds the goal\'s one outcome and no other',()=>{
  const tracker=openTracker({type:'github',repo:'acme/widgets'},mkdtempSync(join(tmpdir(),'hf-tracker-bind-')))!;
  const requestedIssue={url:'https://github.com/acme/widgets/issues/7',id:'7',tracker:'github' as const};
  const base={messages:[{role:'user' as const,content:'Do it'}],requestedIssue};
  assert.equal(existingOutcomeTicket(base,{key:'outcome'},tracker),requestedIssue.url);
  assert.equal(existingOutcomeTicket(base,{key:'outcome',ticket:{ref:'#9'}},tracker),'#9','an explicit ref of the brief wins');
  const item=(key:string,extra={})=>({key,outcome:key,acceptance:[],dependencies:[],covers:[],...extra});
  assert.equal(existingOutcomeTicket({...base,plan:[item('a')]},{key:'a'},tracker),requestedIssue.url);
  assert.equal(existingOutcomeTicket({...base,plan:[item('setup',{gateSetup:true}),item('a')]},{key:'a'},tracker),requestedIssue.url);
  assert.equal(existingOutcomeTicket({...base,plan:[item('a'),item('b')]},{key:'a'},tracker),undefined);
  const other={...requestedIssue,tracker:'azure-devops' as const};
  assert.equal(existingOutcomeTicket({...base,requestedIssue:other},{key:'outcome'},tracker),undefined);
});

test('Azure description text keeps no tag, even one rebuilt by removing an inner tag',()=>{
  assert.equal(stripTags('<div>Hello <b>world</b></div>'),'Hello world');
  assert.equal(stripTags('<scr<b>ipt>alert(1)'),'ipt>alert(1)');
  assert.equal(stripTags('a < b'),'a < b');
  assert.equal(stripTags('<'.repeat(20000)+'x'),'<'.repeat(20000)+'x');
});

test('the fake tracker keeps every comment of tickets that are commented at the same time (#1278)',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-fake-comments-'));
  try{
    const {env}=fakeTrackerTools(root),tracker=openTracker({type:'github',repo:'acme/widgets'},root,env)!;
    const ids=Array.from({length:24},(_,index)=>String(index+1));
    const sent=await Promise.all(ids.map(id=>tracker.comment(tracker.parseRef(id)!,'Delivered '+id+'.'.repeat(4000))));
    assert.deepEqual(sent.filter(result=>!result.ok),[]);
    for(const id of ids)assert.deepEqual(await tracker.findCommentByBodyMarker(tracker.parseRef(id)!,'none','Delivered '+id+'.'.repeat(4000)),{ok:true,value:true},id);
  }finally{rmSync(root,{recursive:true,force:true});}
});
