import {herdrCoreSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {privateTemporalService} from './service.mjs';
import {Client} from '@temporalio/client';
import {HerdrAdapter} from '../../src/agents/herdr.ts';

import {until,worker,stop} from './recovery-worker.mjs';

export function parentPauseRecoveryCase(mode){
test(`a parent pause survives restart before ${mode}`,{skip:herdrCoreSkip},async t=>{
  const resume=mode!=='cancel';
  const nestedSelf=mode.startsWith('nested-self'),withdrawn=mode==='independent-cancel'||mode==='nested-self-cancel';
  const root=mkdtempSync(join(tmpdir(),'hf-temporal-pause-')),id=randomUUID(),adapter=new HerdrAdapter();
  let server=await privateTemporalService(root),runner,workflow;
  const launched=join(root,'child-launched'),collected=join(root,'parent-collected'),release=join(root,'release'),finished=join(root,'finished');
  const childRelease=mode==='child-self-resume'||nestedSelf?join(root,'child-release'):release;
  const completed={id:randomUUID(),directory:join(root,'completed-child'),cwd:root,executable:process.execPath,
    args:['-e',`require('node:fs').appendFileSync(${JSON.stringify(finished)},'once')`]};
  const child={id:randomUUID(),directory:join(root,'child'),cwd:root,executable:process.execPath,timeoutMs:120000,
    args:['-e',`const fs=require('node:fs');fs.appendFileSync(${JSON.stringify(launched)},'child');
      const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(childRelease)}))clearInterval(timer);},100);`]};
  const parent={id,directory:join(root,'parent'),cwd:root,executable:process.execPath,timeoutMs:120000,
    args:['-e',`require('node:fs').writeFileSync(${JSON.stringify(collected)},'collected')`]};
  const blocker={...child,id:randomUUID(),directory:join(root,'blocker'),args:['-e',`const fs=require('node:fs');
    const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)}))clearInterval(timer);},100);`]};
  const middle={...parent,id:randomUUID(),directory:join(root,'middle'),args:['-e',"console.log('nested collection')"]};
  const tree=[{invocation:completed},{invocation:child},...(['independent-cancel','child-self-resume'].includes(mode)||nestedSelf?[{invocation:blocker}]:[])];
  let handle;
  try{
    runner=await worker(t,root,server.address,id,'initial-worker');
    workflow=await new Client({connection:server.connection}).workflow.start('invocationProof',{
      workflowId:id,taskQueue:id,args:[parent,mode.startsWith('nested')?[{invocation:middle,children:tree}]:tree]});
    await until(()=>existsSync(launched));handle=await adapter.find(child);
    await until(async()=>{const candidate=await adapter.find(completed);return candidate&&(await adapter.observe(candidate)).state==='completed';});
    assert.equal((await adapter.observe(handle)).state,'running');
    if(nestedSelf){
      const independent=new Client({connection:server.connection}).workflow.getHandle(`${id}/${middle.id}`);
      await independent.signal('pause');await until(async()=>(await independent.query('controlState')).phase==='Paused');
      await independent.signal('resume');await until(()=>readFileSync(launched,'utf8')==='childchild');
      const current=(await independent.query('controlState')).children[1].workflowId;
      const descendant=new Client({connection:server.connection}).workflow.getHandle(current);
      if(withdrawn){await descendant.cancel();await assert.rejects(descendant.result(),/cancel/i);}
      writeFileSync(childRelease,'finish nested child');
      if(!withdrawn)assert.equal((await descendant.result()).exitCode,0);
    }
    if(mode==='child-self-resume'){
      const independent=new Client({connection:server.connection}).workflow.getHandle(`${id}/${child.id}`);
      await independent.signal('pause');await until(async()=>(await independent.query('controlState')).phase==='Paused');
      await independent.signal('resume');await until(()=>readFileSync(launched,'utf8')==='childchild');
      await independent.signal('pause');await until(async()=>(await independent.query('controlState')).phase==='Paused');
      writeFileSync(childRelease,'finish child');await independent.signal('resume');
      assert.equal((await independent.result()).exitCode,0);
      assert.equal(readFileSync(launched,'utf8'),'childchildchild');
    }
    if(mode==='independent-pause'){
      const independent=new Client({connection:server.connection}).workflow.getHandle(`${id}/${child.id}`);
      await independent.signal('pause');
      await until(async()=>(await independent.query('controlState')).phase==='Paused');
    }
    if(mode==='independent-cancel'){
      const independent=new Client({connection:server.connection}).workflow.getHandle(`${id}/${child.id}`);
      await independent.cancel();await assert.rejects(independent.result(),/cancel/i);
      await until(()=>existsSync(join(blocker.directory,'started.json')));
    }
    const runId=(await workflow.describe()).runId;
    await workflow.signal('pause');
    await until(async()=>{
      try{return (await workflow.query('controlState')).phase==='Paused';}
      catch(error){if(error.name==='QueryNotRegisteredError'||String(error).includes('not registered'))return false;throw error;}
    });
    assert.notEqual((await adapter.observe(handle)).state,'running','Acknowledged pause must fence the descendant');
    assert.equal(existsSync(collected),false,'Pausing children cannot release parent collection');
    await stop(runner);await server.close();server=await privateTemporalService(root);
    workflow=new Client({connection:server.connection}).workflow.getHandle(id);
    runner=await worker(t,root,server.address,id,'replacement-worker');
    await until(async()=>(await workflow.query('controlState')).phase==='Paused');
    assert.equal((await workflow.describe()).runId,runId);
    assert.equal(readFileSync(launched,'utf8'),mode==='child-self-resume'?'childchildchild':nestedSelf?'childchild':'child','Recovery cannot restart explicitly paused work');
    assert.notEqual((await adapter.observe(handle)).state,'running');
    assert.equal(existsSync(collected),false);
    if(resume){
      if(mode==='twice'){
        await workflow.signal('resume');await until(()=>readFileSync(launched,'utf8')==='childchild');
        await workflow.signal('pause');await until(async()=>(await workflow.query('controlState')).phase==='Paused');
        assert.equal(existsSync(collected),false);assert.equal(readFileSync(finished,'utf8'),'once');
      }
      writeFileSync(release,'continue');await workflow.signal('resume');
      if(mode==='independent-pause'){
        await until(async()=>(await workflow.query('controlState')).children[1].workflowId!==`${id}/${child.id}`);
        const resumedChild=new Client({connection:server.connection}).workflow.getHandle((await workflow.query('controlState')).children[1].workflowId);
        await until(async()=>{
          try{return (await resumedChild.describe()).status.name==='COMPLETED'||(await resumedChild.query('controlState')).phase==='Paused';}
          catch(error){if(error.name==='WorkflowNotFoundError')return false;throw error;}
        });
        assert.equal((await resumedChild.query('controlState')).phase,'Paused','Parent resume must preserve the independent child pause');
        assert.equal(readFileSync(launched,'utf8'),'child');assert.equal(existsSync(collected),false);
        await resumedChild.signal('resume');
      }
      await until(()=>existsSync(collected));
      const result=await workflow.result();assert.equal(result.exitCode,0);
      assert.equal(readFileSync(finished,'utf8'),'once','Completed contribution must not execute twice');
      assert.equal(readFileSync(launched,'utf8'),mode==='independent-cancel'?'child':['twice','child-self-resume'].includes(mode)?'childchildchild':'childchild','Only unfinished authorized effects restart');
      const returned=mode.startsWith('nested')?result.contributions[0].contributions:result.contributions;
      assert.equal(returned.length,['independent-cancel','child-self-resume'].includes(mode)||nestedSelf?3:2);
      if(withdrawn)assert.equal(returned[1].state,'cancelled');
      else assert.ok(returned.every(item=>item.state==='completed'&&item.exitCode===0));
      if(!withdrawn)assert.notEqual(returned[1].directory,child.directory,'Restart uses a fresh invocation artifact directory');
    }else{await workflow.cancel();await assert.rejects(workflow.result(),/cancel/i);}
  }finally{
    try{
      await stop(runner);
      if(workflow)await server.connection.withDeadline(Date.now()+5_000,()=>workflow.cancel()).catch(()=>{});
      handle??=await adapter.find(child);
      if(handle&&(await adapter.observe(handle)).state==='running')await adapter.stop(handle);
    }finally{await server.close();}
  }
});

}
