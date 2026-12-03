import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore,type ConversationResponse} from '../src/store.ts';
import {GitDelivery} from '../src/git.ts';
import {HerdrAdapter} from '../src/herdr.ts';

test('returned source contributors do not make a completed goal eligible for replacement',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-completed-tree-conversation-')),repo=join(root,'repo');mkdirSync(repo);
  const git=new GitDelivery();await git.command(repo,'init','-b','main');
  await git.command(repo,'config','user.name','Factory Test');await git.command(repo,'config','user.email','factory@example.invalid');
  writeFileSync(join(repo,'README.md'),'Delivered export documentation');await git.command(repo,'add','.');await git.command(repo,'commit','-m','delivered subject');
  const candidate=await git.command(repo,'rev-parse','HEAD'),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo,target:'main',checks:[]});const draft=store.createIntake('p','Document export');
    const settled=store.updateIntake(draft.id,draft.revision,{ready:true,pending:false,
      brief:{outcome:'Document export',acceptance:['Export documented'],dependencies:[]}});
    let parent=store.delegateIntake(draft.id,settled.revision);
    parent=store.update(parent.id,parent.revision,'completed-owner-fixture',{phase:'Working',
      invocation:{kind:'developer',spec:{id:'owner',directory:root,cwd:repo,executable:'unused',args:[]}}});
    parent=store.assignContributions(parent.id,parent.revision,candidate,[{key:'docs',outcome:'Describe export',acceptance:['Export documented']}]);
    const child=store.get(parent.contributions![0]!);
    // Seed terminal records to exercise conversation authority, not delivery qualification.
    store.update(child.id,child.revision,'returned-contribution-fixture',{phase:'Contributed',candidate});
    parent=store.update(parent.id,parent.revision,'delivered-goal-fixture',{phase:'Delivered',invocation:undefined,candidate,deliveredCommit:candidate,
      verification:{candidate,base:candidate,invocation:'independent-verifier',directory:root,evidence:['Inspected delivered documentation']}});
    assert.equal(store.goalStatus(draft.id).phase,'Delivered');
    const requested=store.requestIntakeMessage(draft.id,'Also cover empty exports.');
    const response=store.updateIntake(requested.id,requested.revision,{invocation:{spec:{id:'amendment-answer',directory:root,cwd:repo,executable:'unused',args:[]},intentRevisions:requested.intentRevisions}});
    const before=store.list();
    assert.throws(()=>store.completeJobConversation(response.id,response.revision,{message:'Extend the completed export documentation.',notes:'Include empty exports.',
      actions:[{job:parent.id,control:{kind:'amend',outcome:parent.outcome,acceptance:[...parent.acceptance,'Empty exports documented']}}]}),/completed goal needs a new intake/i,
      'Historical Contributed records cannot reopen a fully completed goal through unfinished-goal replacement');
    assert.deepEqual(store.list(),before,'A rejected replacement preserves the completed tree and creates no new job');
    assert.deepEqual(store.conversationJobs(store.intake(draft.id)).map(job=>job.id),[parent.id]);
  }finally{store.close();}
});
