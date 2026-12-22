import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {appendFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {claudeTranscriptPath} from '../src/agents/claude-worker.ts';
import {invocationSpendReport,requestCostRecheck} from '../src/runtime/invocation-cost.ts';
import {nativeBootstrap} from '../src/agents/native-journal.ts';
import {observeFactory} from '../src/frontend/native-notifications.ts';
import type {NativeBinding} from '../src/frontend/native-tools.ts';
import {nativeWorkerJournalPath} from '../src/agents/native-worker.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {FactoryStore} from '../src/store.ts';

for(const cli of ['claude','copilot'] as const)test(cli+' foreground records the current turn and blocks at 100%',async t=>{
 const state=mkdtempSync(join(tmpdir(),'crucible-native-cost-')),store=new FactoryStore(join(state,'factory.sqlite'));
 const projectFile=join(state,'crucible.json');
 const budget=(tokens:number)=>writeFileSync(projectFile,JSON.stringify({costBudgets:{goal:{tokens}}}));
 budget(10);
 for(const [name,value] of Object.entries({CLAUDE_CONFIG_DIR:join(state,'claude'),COPILOT_HOME:join(state,'copilot'),
  CRUCIBLE_TEST_MACHINE_LEASE_DIRECTORY:state,CRUCIBLE_CONFIG:join(state,'global.json')})){
  const previous=process.env[name];process.env[name]=value;
  t.after(()=>{if(previous===undefined)delete process.env[name];else process.env[name]=previous;});
 }
 t.after(()=>{store.close();rmSync(state,{recursive:true,force:true});});
 const session=randomUUID(),owner={pid:process.pid,identity:processIdentity(process.pid)!,token:randomUUID()};
 const backend={cli,model:cli==='claude'?'claude-haiku-5-5':testModel.modelId,reasoning:'low'} as const;
 store.registerProject({id:'sample',repo:state,target:'main',checks:[],configFile:projectFile});
 const intake=store.createNativeIntake('sample',{session,owner,backend});
 const binding:NativeBinding={state,project:'sample',intake:intake.id,session,...owner,backend,bootstrap:nativeBootstrap};
 const bindingPath=join(state,'binding.json');writeFileSync(bindingPath,JSON.stringify(binding));
 type Decision={decision?:string;reason?:string}|undefined;
 const nextSession=randomUUID();
 const journal=(id:string)=>cli==='claude'?claudeTranscriptPath(id,state):nativeWorkerJournalPath(id);
 function exercise(submit:(prompt:string,id?:string)=>Decision,stop:()=>Decision){
  const path=journal(session);
  mkdirSync(dirname(path),{recursive:true});
  const evidence=(id:string,sessionId=session)=>JSON.stringify(cli==='claude'
   ?{type:'assistant',sessionId,message:{id,model:backend.model,usage:{input_tokens:8,output_tokens:2,cache_read_input_tokens:0,cache_creation_input_tokens:0}}}
   :{type:'session.usage_record',data:{usage:{apiCallId:id,model:backend.model,inputTokens:8,outputTokens:2,cacheReadTokens:0,cacheWriteTokens:0}}})+'\n';
  writeFileSync(path,evidence('previous'));
  assert.equal(submit(nativeBootstrap),undefined);
  appendFileSync(path,evidence('current')+evidence('current'));
  assert.equal(stop(),undefined);
  assert.equal(invocationSpendReport(state,store).goals[0]?.spend.tokens,10);
  assert.match(submit('A follow-up')?.reason??'',/reached its limit/);
  assert.equal(store.intake(intake.id).native?.input?.kind,'bootstrap');
  assert.equal(submit('Start a separate goal',nextSession),undefined);
  const next=JSON.parse(readFileSync(bindingPath,'utf8')) as NativeBinding;
  assert.equal(next.session,nextSession);
  assert.notEqual(next.intake,intake.id);
  assert.equal(store.intake(next.intake).messages[0]?.content,'Start a separate goal');
  const nextJournal=journal(nextSession);
  mkdirSync(dirname(nextJournal),{recursive:true});
  writeFileSync(nextJournal,evidence('new-goal',nextSession));
  assert.equal(stop(),undefined);
  const spend=invocationSpendReport(state,store).goals;
  assert.equal(spend.find(goal=>goal.goal===intake.id)?.spend.tokens,10);
  assert.equal(spend.find(goal=>goal.goal===next.intake)?.spend.tokens,10);
  assert.equal(submit('A follow-up',nextSession)?.decision,'block');
  budget(20);
  assert.equal(submit('A follow-up',nextSession)?.decision,'block');
  requestCostRecheck(store,next.intake);
  assert.equal(submit('A follow-up',nextSession),undefined);
 }
 if(cli==='claude'){
  const bridge=fileURLToPath(new URL('../src/frontend/native-bridge.ts',import.meta.url));
  const hook=(mode:string,payload:object):Decision=>{
   const output=execFileSync(process.execPath,[bridge,mode,bindingPath],{input:JSON.stringify(payload),encoding:'utf8'});
   return output?JSON.parse(output):undefined;
  };
  exercise((prompt,id=session)=>hook('claude-hook',{hook_event_name:'UserPromptSubmit',session_id:id,cwd:state,prompt}),
   ()=>hook('claude-stop',{hook_event_name:'Stop'}));
 }else{
  await observeFactory(async({hooks})=>{
   exercise((prompt,id=session)=>hooks.onUserPromptSubmitted({cwd:state,prompt},{sessionId:id}) as Decision,
    ()=>hooks.onAgentStop({stopReason:'end_turn'}) as Decision);
   const current=store.intake((JSON.parse(readFileSync(bindingPath,'utf8')) as NativeBinding).intake);
   store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:undefined}});
   return {sessionId:nextSession,log:async()=>{}};
  },bindingPath);
 }
});
