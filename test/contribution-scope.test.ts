import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {FactoryStore} from '../src/store.ts';
import {GitDelivery} from '../src/project/git.ts';
import {backendAgentCommand} from '../src/agents/backend-command.ts';
import type {BackendConfiguration} from '../src/agents/backend-config.ts';

const execute=promisify(execFile);
const activities:string='../src/temporal/activities.mjs';
const {prepareSourceReconciliation,contributionHasMerge}=await import(activities) as {
  prepareSourceReconciliation:(owner:{cwd:string;directory:string},project:{repo:string;target:string},base:string,id:string,contribution:true)
    =>Promise<{executable:string;args:string[];cwd:string}>;
  contributionHasMerge:(cwd:string,base:string)=>Promise<boolean>;
};

test('contribution reconciliation compares trees and leaves conflicting work for its Developer',async t=>{
  const root=mkdtempSync(join(tmpdir(),'hf-scope-merge-')),repo=join(root,'repo'),git=new GitDelivery();
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(repo);
  await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Proof');await git.command(repo,'config','user.email','proof@example.invalid');
  const commit=async(cwd:string,file:string,content:string)=>{
    writeFileSync(join(cwd,file),content);await git.command(cwd,'add',file);await git.command(cwd,'commit','-m',content.trim());
    return git.candidate(cwd);
  };
  const base=await commit(repo,'publisher.txt','old\n'),project={repo,target:'main'};
  const lead=await git.create(project,'lead',join(root,'lead'),base);
  const empty=await git.create(project,'empty',join(root,'empty'),base);
  const conflict=await git.create(project,'conflict',join(root,'conflict'),base);
  await commit(empty.path,'projection.txt','published\n');
  const conflictHead=await commit(conflict.path,'projection.txt','different\n');
  await commit(lead.path,'publisher.txt','new\n');
  const leadHead=await commit(lead.path,'projection.txt','published\n');
  const merge=async(cwd:string)=>{
    const spec=await prepareSourceReconciliation({cwd,directory:root},project,leadHead,'merge',true);
    await execute(spec.executable,spec.args,{cwd:spec.cwd,windowsHide:true});
  };
  await merge(empty.path);
  const merged=await git.candidate(empty.path);
  assert.notEqual(merged,leadHead);
  assert.equal(await git.hasCommitAncestor(empty.path,leadHead,merged),true);
  assert.equal(await git.sameTree(empty.path,leadHead,merged),true);
  await assert.rejects(merge(conflict.path));
  assert.equal(await contributionHasMerge(conflict.path,leadHead),true);
  assert.equal(await git.command(conflict.path,'rev-parse','HEAD'),conflictHead);
  assert.match(await git.command(conflict.path,'status','--porcelain'),/AA projection\.txt/);
  assert.equal(await git.candidate(lead.path),leadHead);
  assert.equal(await git.target(project),base);
});

for(const cli of ['codex','copilot'] as const)
test(`${cli} durable child treats producer context as reference and retains scoped delegation`,async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-contribution-scope-')),repo=join(root,'repo');mkdirSync(repo);
 const git=new GitDelivery();await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Test');await git.command(repo,'config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'README.md'),'Preserve source\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','baseline');
 const base=await git.command(repo,'rev-parse','HEAD'),project={id:'p',repo,target:'main',checks:[]},store=new FactoryStore(join(root,'factory.sqlite'));
 try{
  store.registerProject(project);
  const context='OWNER ONLY: yield one final JSON assignment request. The requested child must perform its hold directly.';
  let parent=store.accept({project:'p',effect:'result',outcome:'Prepare one controlled witness',acceptance:['Create one scoped child'],dependencies:[],context});
  const workspace=await git.create(project,parent.id,join(root,'work',parent.id),base);
  parent=store.update(parent.id,parent.revision,'prepared-producer',{phase:'Working',workspace,invocation:{kind:'developer',spec:{id:'producer',directory:root,cwd:workspace.path,executable:'unused',args:[]}}});
  parent=store.assignContributions(parent.id,parent.revision,base,[{key:'hold',outcome:'Perform the controlled wait directly',acceptance:['Write readiness then hold; no additional delegates'],effect:'result'}]);
  const child=store.get(parent.contributions![0]!),childWorkspace=await git.create(project,child.id,join(root,'work',child.id),base);
  const binding={cli,model:testModel.modelId,reasoning:'low' as const};
  const config:BackendConfiguration={version:1,roles:{orchestrator:binding,developer:binding,verifier:binding}};
  const command=backendAgentCommand(config,{[cli]:{executable:process.execPath,args:[]}});
  for(const role of ['developer','verifier'] as const){
   const supplied=command(role,{...child,workspace:childWorkspace},project);
   const task=JSON.parse(supplied.stdin!.split('\n\nAssignment:\n')[1]!.split('\n\nBefore returning')[0]!);
   assert.equal(task.context,undefined,'Parent producer commands must not remain the child execution context');
   assert.equal(task.contributionScope.parentContextReference,context,'Relevant parent constraints remain available as reference');
   assert.equal(task.contributionScope.parent,parent.id);assert.equal(task.outcome,child.outcome);
   assert.deepEqual(task.acceptance,child.acceptance);assert.match(task.executionAuthority,/only.*current contribution/i);
   if(role==='developer'){
    assert.equal(task.contributionInterface.optional,true,'A capability is not an instruction to delegate again');
    assert.equal(task.contributionInterface.allowedChildEffects,undefined,'Every contribution is a change assignment');
   }else assert.equal(task.contributionInterface,undefined);
  }
  assert.equal(store.get(child.id).context,context,'Stored provenance is preserved');
  assert.equal(await git.command(repo,'rev-parse','HEAD'),base);
 }finally{store.close();}
});
