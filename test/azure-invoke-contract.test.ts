import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {openTracker} from '../src/project/tracker.ts';
import {inferAzureScope} from '../src/project/tracker-scope-inference.ts';
import {fakeTrackerTools} from './fake-tracker.ts';

/**
 * Pins every `az devops invoke` shape as it was run on real Basic, Agile, Scrum and CMMI projects (azure-cli 2.94.1, azure-devops 1.0.12):
 * wit workItems create POST /{project}/_apis/wit/workitems/${type}?validateOnly, update as a PATCH .../workitems/{id} inside the batch route, wiql POST,
 * workItemsBatch POST, workItemTypes GET, workItemTypes/{type}/states GET, comments GET (7.1-preview), git commits GET (history from a commit with includeWorkItems; commitsBatch is not used: its `ids` may not be combined with other parameters).
 * The CLI cannot reach every documented route (#933): it picks one by area and resource name alone.
 */
test('az devops invoke arguments match the REST reference route names, methods and api versions',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-invoke-contract-')),{env,calls}=fakeTrackerTools(root);
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const items=join(root,'items.json');
  writeFileSync(items,JSON.stringify([{id:11,title:'Story',parent:10,area:'Shop\\Widgets'},{id:10,title:'Feature',area:'Shop\\Widgets'}]));
  const config={type:'azure-devops' as const,organization:'https://dev.azure.com/acme',project:'Shop',scope:{kind:'parent' as const,value:'10'}};
  const tracker=openTracker(config,root,{...env,FAKE_AZ_ITEMS_FILE:items})!;
  await tracker.checkBinding!();
  await tracker.listOpen({include:['11']});
  await tracker.create({title:'T',body:'B'});
  await tracker.findCommentByBodyMarker(tracker.parseRef('11')!,'marker');
  execFileSync('git',['init','-q','-b','main',root]);
  execFileSync('git',['-C',root,'-c','user.name=F','-c','user.email=f@example.invalid','commit','-q','--allow-empty','-m','x']);
  const tip=execFileSync('git',['-C',root,'rev-parse','HEAD'],{encoding:'utf8'}).trim();
  execFileSync('git',['-C',root,'update-ref','refs/remotes/origin/main',tip]);
  execFileSync('git',['-C',root,'remote','add','origin','https://dev.azure.com/acme/Shop/_git/widgets']);
  await inferAzureScope(config,root,{...env,FAKE_AZ_ITEMS_FILE:items});
  const shape=(action:string)=>{
    const call=calls().find(entry=>entry.action===action)!;
    assert.ok(call,action);
    const args=call.args,flag=(name:string)=>{
      const start=args.indexOf(name)+1,end=args.findIndex((arg,index)=>index>=start&&arg.startsWith('--'));
      return args.slice(start,end<0?undefined:end);
    };
    return {area:flag('--area')[0],resource:flag('--resource')[0],method:flag('--http-method')[0],version:flag('--api-version')[0],
      routes:args.includes('--route-parameters')?flag('--route-parameters'):[],query:args.includes('--query-parameters')?flag('--query-parameters'):[],media:args.includes('--media-type')?flag('--media-type')[0]:undefined};
  };
  const wit={area:'wit',version:'7.1'};
  assert.deepEqual(shape('workItemTypes'),{...wit,resource:'workItemTypes',method:'GET',routes:['project=Shop'],query:[],media:undefined});
  assert.deepEqual(shape('wiql'),{...wit,resource:'wiql',method:'POST',routes:['project=Shop'],query:[],media:undefined});
  assert.deepEqual(shape('workItemsBatch'),{...wit,resource:'workItemsBatch',method:'POST',routes:['project=Shop'],query:[],media:undefined});
  assert.deepEqual(shape('check'),{...wit,resource:'workItems',method:'POST',routes:['project=Shop','type=Issue'],query:['validateOnly=true'],media:'application/json-patch+json'});
  assert.deepEqual(shape('create'),{...wit,resource:'workItems',method:'POST',routes:['project=Shop','type=Issue'],query:[],media:'application/json-patch+json'});
  assert.deepEqual(shape('commits'),{area:'git',version:'7.1',resource:'commits',method:'GET',routes:['project=Shop','repositoryId=widgets'],media:undefined,
    query:['searchCriteria.itemVersion.versionType=commit','searchCriteria.itemVersion.version='+tip,'searchCriteria.$top=200','searchCriteria.includeWorkItems=true']});
  assert.equal(calls().find(entry=>entry.action==='commits')!.patch,undefined,'a GET has no body');
  await tracker.comment(tracker.parseRef('11')!,'Done');
  assert.deepEqual(shape('update'),{...wit,resource:'batch',method:'PATCH',routes:[],query:[],media:undefined});
  assert.equal(calls().find(entry=>entry.action==='update')!.id,'11');
  assert.deepEqual(shape('comments'),{area:'wit',version:'7.1-preview',resource:'comments',method:'GET',routes:['project=Shop','workItemId=11'],query:[],media:undefined});
  const batch=calls().find(entry=>entry.action==='workItemsBatch')!.patch as unknown as {ids:number[];fields:string[];errorPolicy:string};
  assert.equal(batch.errorPolicy,'omit');
  assert.ok(batch.ids.every(Number.isInteger)&&!('$expand' in batch),'fields and $expand cannot be combined in one batch read');
});
