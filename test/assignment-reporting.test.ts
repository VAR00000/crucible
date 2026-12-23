import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {relayWorkerReports} from '../src/frontend/native-notifications.ts';

test('the main conversation reports retained contributor outcomes without calling them source delivery',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-assignment-reporting-')),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:root,target:'main',checks:[]});
    const draft=store.createIntake('p','Implement the export'),settled=store.updateIntake(draft.id,draft.revision,{
      ready:true,pending:false,brief:{outcome:'Export orders',acceptance:['Verified export'],dependencies:[]}});
    let parent=store.delegateIntake(draft.id,settled.revision);
    parent=store.update(parent.id,parent.revision,'fixture-owner',{phase:'Working',invocation:{kind:'developer',
      spec:{id:'owner',directory:root,cwd:root,executable:'unused',args:[]}}});
    parent=store.assignContributions(parent.id,parent.revision,'base',[{key:'backend',outcome:'Export API',acceptance:['Filtered export']}]);
    let child=store.get(parent.contributions![0]!);
    child=store.update(child.id,child.revision,'fixture-contribution',{phase:'Contributed',candidate:'backend-commit',
      verification:{candidate:'backend-commit',base:'base',invocation:'review',directory:root,evidence:['Independently checked filtering']}});
    const reports:string[]=[],seen=new Map<string,string>(),log=async(message:string)=>{reports.push(message);};
    await relayWorkerReports(store,draft.id,seen,log);await relayWorkerReports(store,draft.id,seen,log);
    assert.ok(reports.some(message=>message.includes(child.id.slice(0,8))&&message.includes('Contributed')&&message.includes('backend-commit')),
      'The human must see the actual contributor outcome and commit in the main conversation');
    assert.match(reports.join('\n'),/collect|assemble/i);assert.doesNotMatch(reports.join('\n'),/Delivered/);
    assert.equal(reports.length,2,'Reconnect reports each retained responsibility once');
    assert.equal(store.get(parent.id).phase,'Waiting');
  }finally{store.close();}
});
