import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {captureInstructions} from '../src/contracts/engineering-skills.ts';
import {nativeHelperHooks} from '../src/agents/native-helpers.ts';
import {relayWorkerReports} from '../src/frontend/native-notifications.ts';

test('a successful complete skill read reports observed guidance across observer replacement',async()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-skill-read-')),database=join(root,'factory.sqlite');let store=new FactoryStore(database);
  try{
    store.registerProject({id:'p',repo:root,target:'main',checks:[]});
    const suppliedInstructions=captureInstructions(root),path=join(suppliedInstructions.directory,'skills/code-review/SKILL.md');
    const content=readFileSync(path,'utf8'),input={id:'human',kind:'message' as const,prompt:'Review this branch',intentRevisions:{}};
    const intake=store.createNativeIntake('p',{session:'session',input,suppliedInstructions,owner:{pid:process.pid,identity:'fixture',token:'owner'}});
    const context=()=>({intake:store.intake(intake.id)}),reports:string[]=[],seen=new Map<string,string>();
    const log=async(message:string)=>{reports.push(message);};
    await relayWorkerReports(store,intake.id,seen,log);
    nativeHelperHooks(store,context).observeDelegation({type:'tool.execution_start',id:'start',data:{toolName:'view',toolCallId:'read',arguments:{path}}});
    await relayWorkerReports(store,intake.id,seen,log);assert.equal(reports.length,0,'A requested read has not loaded guidance');
    store.close();store=new FactoryStore(database);
    const completion={type:'tool.execution_complete',id:'complete',data:{toolCallId:'read',success:true,result:{content}}};
    const replacement=nativeHelperHooks(store,context);replacement.observeDelegation(completion);
    await relayWorkerReports(store,intake.id,seen,log);
    assert.match(reports.join('\n'),/code-review.*guidance loaded/);
    const skill=store.intake(intake.id).native!.skills![0]!;
    assert.equal(skill.path,path);assert.equal(skill.observed.id,'complete');
    assert.equal(skill.instructionRevision,suppliedInstructions.revision);
    replacement.observeDelegation(completion);await relayWorkerReports(store,intake.id,seen,log);
    assert.equal(reports.length,1,'Replayed completion does not duplicate the report');
    assert.deepEqual(store.intake(intake.id).native!.input,input);assert.deepEqual(store.list(),[]);
  }finally{store.close();}
});

test('repository skills retain observed source identity without claiming a bundled revision or crossing owners',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-repo-skill-')),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:root,target:'main',checks:[]});
    const directory=join(root,'.github/skills/custom-method');mkdirSync(directory,{recursive:true});
    const path=join(directory,'SKILL.md'),content='---\nname: custom-method\ndescription: Assess the local contract\n---\nCollect independent evidence.\n';writeFileSync(path,content);
    const intake=store.createNativeIntake('p',{session:'session',owner:{pid:process.pid,identity:'fixture',token:'owner'}});
    const context=()=>({intake:store.intake(intake.id)}),observer=nativeHelperHooks(store,context);
    const start=(id:string)=>observer.observeDelegation({type:'tool.execution_start',id:id+'-start',data:{toolName:'view',toolCallId:id,arguments:{path}}});
    const finish=(id:string)=>observer.observeDelegation({type:'tool.execution_complete',id:id+'-end',data:{toolCallId:id,success:true,result:{content}}});
    start('old');const prior=store.intake(intake.id);store.updateIntake(prior.id,prior.revision,{native:{...prior.native!,owner:{...prior.native!.owner!,token:'new-owner'}}});
    finish('old');assert.deepEqual(store.intake(intake.id).native!.skills??[],[]);
    start('new');finish('new');
    const skill=store.intake(intake.id).native!.skills![0]!;assert.equal(skill.name,'custom-method');assert.equal(skill.instructionRevision,undefined);
    assert.match(skill.read!.sha256,/^[a-f0-9]{64}$/);assert.equal(skill.owner,'new-owner');
  }finally{store.close();}
});

test('failed, partial, uncorrelated and wrong-context reads never claim loaded guidance',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-skill-read-negative-')),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:root,target:'main',checks:[]});
    const suppliedInstructions=captureInstructions(root),path=join(suppliedInstructions.directory,'skills/code-review/SKILL.md'),content=readFileSync(path,'utf8');
    const intake=store.createNativeIntake('p',{session:'session',suppliedInstructions,owner:{pid:process.pid,identity:'fixture',token:'owner'}});
    const observer=nativeHelperHooks(store,()=>({intake:store.intake(intake.id)}));
    for(const [id,success,returned,agent] of [['failed',false,content,undefined],['partial',true,content.slice(0,200),undefined],['wrong-agent',true,content,'another'],['unknown-success',undefined,content,undefined]] as const){
      observer.observeDelegation({type:'tool.execution_start',id:id+'-start',data:{toolName:'view',toolCallId:id,arguments:{path}}});
      observer.observeDelegation({type:'tool.execution_complete',id:id+'-end',agentId:agent,data:{toolCallId:id,success,result:{content:returned}}});
    }
    observer.observeDelegation({type:'tool.execution_complete',id:'uncorrelated',data:{toolCallId:'missing',success:true,result:{content}}});
    assert.deepEqual(store.intake(intake.id).native!.skills??[],[]);
  }finally{store.close();}
});

test('older overlapping read completions and replay cannot replace newer skill evidence',()=>{
  const root=mkdtempSync(join(tmpdir(),'hf-skill-read-order-')),store=new FactoryStore(join(root,'factory.sqlite'));
  try{
    store.registerProject({id:'p',repo:root,target:'main',checks:[]});
    const suppliedInstructions=captureInstructions(root),path=join(suppliedInstructions.directory,'skills/code-review/SKILL.md'),content=readFileSync(path,'utf8');
    const intake=store.createNativeIntake('p',{session:'session',suppliedInstructions,owner:{pid:process.pid,identity:'fixture',token:'owner'}});
    const observer=nativeHelperHooks(store,()=>({intake:store.intake(intake.id)}));
    const start=(id:string,time:string)=>observer.observeDelegation({type:'tool.execution_start',id:id+'-start',timestamp:time,data:{toolName:'view',toolCallId:id,arguments:{path}}});
    const finish=(id:string,time:string)=>observer.observeDelegation({type:'tool.execution_complete',id:id+'-end',timestamp:time,data:{toolCallId:id,success:true,result:{content}}});
    start('old','2026-11-05T00:00:00Z');start('new','2026-11-05T00:01:00Z');
    finish('new','2026-11-05T00:03:00Z');const newer=store.intake(intake.id).native!.skills;
    finish('old','2026-11-05T00:02:00Z');assert.deepEqual(store.intake(intake.id).native!.skills,newer);
    start('old','2026-11-05T00:00:00Z');finish('old','2026-11-05T00:02:00Z');
    assert.deepEqual(store.intake(intake.id).native!.skills,newer,'Replaying an older read must not regress provenance');
    assert.deepEqual(store.intake(intake.id).native!.pendingSkillReads,[]);
  }finally{store.close();}
});
