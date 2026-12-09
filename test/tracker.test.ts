import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {openTracker,parseTrackerConfig,projectTracker,trackerFromRemote} from '../src/tracker.ts';
import {loadProject} from '../src/project.ts';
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
  assert.deepEqual(created,{ok:true,value:{tracker:'github',id:'41',url:'https://github.com/acme/widgets/issues/41'}});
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
  assert.deepEqual(await tracker.findByBodyMarker(marker,cutoff.toISOString()),created);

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
  assert.deepEqual(created,{ok:true,value:{tracker:'azure-devops',id:'7',url:'https://dev.azure.com/acme/Shop/_workitems/edit/7'}});
  const create=calls()[0]!.args;
  assert.deepEqual(create.slice(0,3),['boards','work-item','create']);
  const option=(args:string[],name:string)=>args[args.indexOf(name)+1];
  assert.equal(option(create,'--type'),'Issue','The default work item type exists in the Basic, Agile and CMMI processes');
  assert.equal(option(create,'--org'),'https://dev.azure.com/acme');assert.equal(option(create,'--project'),'Shop');
  assert.equal(option(create,'--area'),'Shop\\Web');
  assert.equal(option(create,'--description'),'Line one<br>Line &lt;two&gt; &amp; 100&#37;','Text is HTML without newlines, so cmd.exe passes it intact');
  const ref=(created as {value:any}).value;
  assert.deepEqual(await tracker.comment(ref,'Blocked: check failed'),{ok:true,value:undefined});
  assert.deepEqual(calls().slice(1).map(call=>call.args[2]),['show','update']);
  assert.equal(option(calls().at(-1)!.args,'--id'),'7');assert.equal(option(calls().at(-1)!.args,'--discussion'),'Blocked: check failed');
  assert.deepEqual(await tracker.close(ref,'Delivered in abc123'),{ok:true,value:undefined});
  assert.deepEqual(calls().slice(3).map(call=>call.args[2]),['show','update']);
  assert.equal(option(calls().at(-1)!.args,'--state'),'Done','Basic process Issue items close as Done by default');
  assert.equal(option(calls().at(-1)!.args,'--discussion'),'Delivered in abc123');
  const read=await tracker.read(ref);assert.equal(read.ok&&read.value.title,'Fake');
  assert.deepEqual(tracker.parseRef('https://dev.azure.com/acme/Shop/_workitems/edit/3'),{tracker:'azure-devops',id:'3',url:'https://dev.azure.com/acme/Shop/_workitems/edit/3'});
  assert.deepEqual(tracker.parseRef('AB#15'),{tracker:'azure-devops',id:'15',url:'https://dev.azure.com/acme/Shop/_workitems/edit/15'});

  const closing=openTracker({...config,closedState:'Closed',workItemType:'Task'},root,{...env,FAKE_AZ_STATE_FAIL:'1'})!;
  const refused=await closing.close(ref,'Delivered in abc123');
  assert.equal(refused.ok,false);assert.match(!refused.ok?refused.reason:'',/Commented, but could not set state 'Closed'/);
  assert.equal(option(calls().at(-1)!.args,'--discussion'),'Delivered in abc123','A refused state change still leaves the delivery comment');
  const beforeRetry=calls().length;
  assert.equal((await closing.close(ref,undefined)).ok,false);
  assert.deepEqual(calls().slice(beforeRetry).map(call=>call.args[2]),['show','update']);
  assert.equal(calls().at(-1)!.args.includes('--discussion'),false);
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
  assert.deepEqual(azSignedOut,{ok:false,reason:'Azure CLI is not signed in to Azure DevOps; run az login (or az devops login).'});
  const noExtension=await openTracker({type:'azure-devops',organization:'https://dev.azure.com/acme',project:'Shop'},root,
    {...env,FAKE_TRACKER_FAIL:"ERROR: 'boards' is misspelled or not recognized by the system."})!.create({title:'t',body:'b'});
  assert.deepEqual(noExtension,{ok:false,reason:'The Azure DevOps CLI extension is missing; run az extension add --name azure-devops.'});
  const other=await openTracker({type:'github'},root,{...env,FAKE_TRACKER_FAIL:'HTTP 422: Validation Failed'})!.create({title:'t',body:'b'});
  assert.deepEqual(other,{ok:false,reason:'gh issue create failed: HTTP 422: Validation Failed'});
  assert.equal(openTracker({type:'none'},root,env),undefined);
});
