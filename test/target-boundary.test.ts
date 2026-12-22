import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {GitDelivery} from '../src/project/git.ts';
import {FactoryStore} from '../src/store.ts';
import {assertTargetBoundary} from './live/target-boundary.ts';

test('qualification rejects a target update before its recorded Runner integration',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-target-boundary-')),git=new GitDelivery(),store=new FactoryStore(join(root,'state.sqlite'));
 try{
  await git.command(root,'init','-b','main');await git.command(root,'config','user.name','Factory Proof');await git.command(root,'config','user.email','factory@example.invalid');
  writeFileSync(join(root,'README.md'),'baseline\n');await git.command(root,'add','README.md');await git.command(root,'commit','-m','baseline');
  const project={id:'p',repo:root,target:'main',checks:[]};store.registerProject(project);const base=await git.target(project);
  let job=store.accept({project:project.id,outcome:'Prepare a verified local change',acceptance:['Verified target'],dependencies:[]});
  const control={project:project.id,job:job.id,base};assert.equal(await assertTargetBoundary(store,git,control),base);
  await git.command(root,'checkout','-b','candidate');writeFileSync(join(root,'README.md'),'candidate\n');await git.command(root,'add','README.md');await git.command(root,'commit','-m','candidate');
  const candidate=await git.command(root,'rev-parse','HEAD');await git.command(root,'update-ref','refs/heads/main',candidate,base);
  await assert.rejects(assertTargetBoundary(store,git,control),/before.*Runner integration/);
  job=store.update(job.id,job.revision,'integration-started',{phase:'Integrating',candidate});
  assert.equal(await assertTargetBoundary(store,git,control),candidate);
 }finally{store.close();}
});
