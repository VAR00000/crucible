import './require-harness.ts';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,mkdirSync,realpathSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {GitDelivery} from '../src/project/git.ts';
import {FactoryStore} from '../src/store.ts';
import {prepareProject,repositoryState} from '../src/project/startup.ts';
import {rememberState} from './remembered-state.ts';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

async function fixture(){
  const root=mkdtempSync(join(tmpdir(),'hf-branch-start-')),repo=join(root,'repo'),state=join(root,'state');mkdirSync(repo);mkdirSync(state);
  const git=new GitDelivery();await git.command(repo,'init','-b','VR/123_Task');await git.command(repo,'config','user.name','Factory Test');await git.command(repo,'config','user.email','factory@example.invalid');
  writeFileSync(join(repo,'code.py'),'value = 42\n');writeFileSync(join(repo,'test_code.py'),'import unittest\n');
  writeFileSync(join(repo,'.gitignore'),'.venv/\n');
  await promisify(execFile)('python',['-m','venv','--without-pip',join(repo,'.venv')],{windowsHide:true,timeout:30000});
  await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');
  return {root,repo,state,git,store:new FactoryStore(join(state,'factory.sqlite'))};
}

test('automatic startup retains the selected feature branch and an upstream whose remote branch does not yet exist',async()=>{
  const f=await fixture();try{
    await f.git.command(f.repo,'remote','add','origin',join(f.root,'remote.git'));
    await f.git.command(f.repo,'config','branch.VR/123_Task.remote','origin');
    await f.git.command(f.repo,'config','branch.VR/123_Task.merge','refs/heads/VR/123_RemoteTask');
    writeFileSync(join(f.repo,'local-notes.txt'),'unfinished user notes');const before=await f.git.command(f.repo,'status','--porcelain');
    const project=await prepareProject(f.repo,f.store);assert.equal(project.target,'VR/123_Task');
    assert.deepEqual(project.upstream,{remote:'origin',branch:'VR/123_RemoteTask'});
    f.store.registerProject(project);assert.deepEqual(await prepareProject(f.repo,f.store),project);
    assert.equal(await f.git.command(f.repo,'for-each-ref','--format=%(refname)','refs/heads/delivery'),'');
    assert.equal(await f.git.command(f.repo,'status','--porcelain'),before);
  }finally{f.store.close();}
});

test('linked branches share state discovery but keep separate targets, conversations and paused assignments',async()=>{
  const f=await fixture();try{
    const first=await prepareProject(f.repo,f.store);f.store.registerProject(first);await rememberState(f.repo,f.state);
    f.store.registerProject({...first,modelPreferences:{developer:{modelId:'chosen',reasoningEffort:'medium'}}});
    const job=f.store.accept({project:first.id,outcome:'Keep this assignment',acceptance:['Preserved'],dependencies:[]});
    const paused=f.store.update(job.id,job.revision,'paused',{phase:'Paused'});
    const linked=join(f.root,'linked');await f.git.command(f.repo,'worktree','add','-b','VR/456_Other',linked,'HEAD');
    assert.equal(await repositoryState(linked,join(f.root,'unused')),f.state);
    const second=await prepareProject(linked,f.store);assert.equal(second.target,'VR/456_Other');assert.notEqual(second.id,first.id);
    assert.equal(realpathSync.native(second.repo),realpathSync.native(linked));assert.deepEqual(second.checks,first.checks);
    assert.equal(second.modelPreferences?.developer?.modelId,'chosen');f.store.registerProject(second);f.store.requestSelection(second);
    assert.equal((await prepareProject(f.repo,f.store)).id,first.id);
    assert.deepEqual(f.store.get(job.id),paused);assert.equal(f.store.project(first.id).target,'VR/123_Task');
  }finally{f.store.close();}
});

test('legacy automatic delivery settings cannot redirect a newly selected branch or rewrite historical jobs',async()=>{
  const f=await fixture();try{
    const common=realpathSync.native(await f.git.command(f.repo,'rev-parse','--path-format=absolute','--git-common-dir'));
    const key=process.platform==='win32'?common.toLowerCase():common,id='repo-'+createHash('sha256').update(key).digest('hex').slice(0,16);
    await f.git.command(f.repo,'branch','delivery');
    const legacy={id,repo:f.repo,target:'delivery',concurrency:2,checks:[{name:'retained',kind:'test' as const,executable:process.execPath,args:['--version']}]};
    f.store.registerProject(legacy);const job=f.store.accept({project:id,outcome:'Retained work',acceptance:['Preserved'],dependencies:[]});
    const paused=f.store.update(job.id,job.revision,'paused',{phase:'Paused'}),target=await f.git.target(legacy);
    const corrected=await prepareProject(f.repo,f.store);assert.equal(corrected.target,'VR/123_Task');assert.notEqual(corrected.id,id);
    assert.deepEqual(corrected.checks,legacy.checks);assert.equal(corrected.concurrency,2);f.store.registerProject(corrected);
    assert.deepEqual(f.store.project(id),legacy);assert.deepEqual(f.store.get(job.id),paused);assert.equal(await f.git.target(legacy),target);
  }finally{f.store.close();}
});

test('detached startup requires a selected branch or an explicit target instead of inventing delivery',async()=>{
  const f=await fixture();try{
    await f.git.command(f.repo,'checkout','--detach');
    await assert.rejects(prepareProject(f.repo,f.store),/detached|select.*branch/i);
    assert.equal(await f.git.command(f.repo,'for-each-ref','--format=%(refname)','refs/heads/delivery'),'');
    writeFileSync(join(f.repo,'herdr-factory.json'),JSON.stringify({id:'explicit',repo:'.',target:'VR/123_Task',checks:[{name:'tests',kind:'test',executable:process.execPath,args:['--version']}]}));
    assert.equal((await prepareProject(f.repo,f.store)).target,'VR/123_Task');
  }finally{f.store.close();}
});

test('a saved non-default explicit target is not mistaken for the legacy automatic delivery default',async()=>{
  const f=await fixture();try{
    const common=realpathSync.native(await f.git.command(f.repo,'rev-parse','--path-format=absolute','--git-common-dir'));
    const key=process.platform==='win32'?common.toLowerCase():common,id='repo-'+createHash('sha256').update(key).digest('hex').slice(0,16);
    const configured={id,repo:f.repo,target:'VR/123_Task',checks:[{name:'explicit',kind:'test' as const,executable:process.execPath,args:['--version']}]};
    f.store.registerProject(configured);await f.git.command(f.repo,'switch','-c','VR/456_Other');
    assert.deepEqual(await prepareProject(f.repo,f.store),configured);
  }finally{f.store.close();}
});
