import {testModel} from '../../src/install/test-model.ts';
// Opt-in: one actual test model/Low turn in an already-owned, stopped native worker conversation. --large tests a changed middle requirement.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {findCliExecutable} from '../../src/platform/cli-runtime.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {roleResult} from '../../src/checks/role-result.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const source=resolve(process.argv[2]),root=mkdtempSync(resolve('.factory/codex-role-resume-')),directory=join(root,'invocation');
const json=file=>JSON.parse(readFileSync(file,'utf8')),rows=file=>readFileSync(file,'utf8').trim().split('\n').map(JSON.parse);
const hash=value=>createHash('sha256').update(value).digest('hex'),run=promisify(execFile),execution=new HerdrAdapter();
const config=join(process.env.CODEX_HOME??join(homedir(),'.codex'),'config.toml'),configHash=()=>existsSync(config)?hash(readFileSync(config)):'absent';
const prior=json(join(source,'proof.json')),old=json(join(source,'invocation/invocation.json')),native=json(join(source,'invocation/native-session.json'));
const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
let handle,invocation,proof,failure;
try{
 assert.equal(prior.childProbe??false,false,'Use the controlled standalone worker; do not consume another fixture’s child history');
 assert.equal(prior.roleResult.message,'codex-native-worker-ok');assert.equal(old.agent.role,'developer');
 assert.deepEqual(old.backend,{cli:'codex',model:testModel.modelId,reasoning:'low'});assert.equal(native.version,'0.166.0');assert.equal(native.session,prior.session);
 const predecessor=await execution.observe({id:old.id,directory:old.directory,address:'retained:'+old.id});assert.equal(predecessor.state,'completed');assert.equal(predecessor.exitCode,0);assert.equal(inspectWorkerJob(old.id),-1);
 for(const name of ['started','child','native-ui']){
  if(name==='native-ui'&&!existsSync(join(old.directory,'native-ui.json')))continue;
  const value=json(join(old.directory,name+'.json')),role=name==='started'?'wrapper':'child';assert.notEqual(processIdentity(value[role+'Pid']),value[role+'Identity']);}
 const previous=rows(join(old.directory,'codex-events.jsonl'));
 const observedPath=previous.find(event=>event.method==='thread/started'&&event.params.thread.id===native.session)?.params.thread.path;
 assert.ok(observedPath&&existsSync(observedPath),'Original provider-observed history path is required');
 const history=rows(observedPath),header=history.find(row=>row.type==='session_meta').payload;
 assert.equal(header.id,native.session);assert.equal(header.cli_version,'0.166.0');
 const oldTurn=previous.findLast(event=>event.method==='turn/completed'&&event.params.threadId===native.session).params.turn;
 assert.equal(oldTurn.status,'completed');
 const git=async(...args)=>(await run('git',args,{cwd:old.cwd,windowsHide:true,timeout:5000})).stdout.trim();
 const previousBytes=readFileSync(observedPath);
 const baseline={head:await git('rev-parse','HEAD'),status:await git('status','--porcelain'),providerConfigHash:configHash(),historyHash:hash(previousBytes),historyBytes:previousBytes.length,oldTurn:oldTurn.id};
 assert.equal(baseline.status,'');writeFileSync(join(root,'baseline.json'),JSON.stringify(baseline));
 const marker='codex-role-resumed-'+randomUUID(),resume={provider:'codex',session:native.session,path:observedPath,invocation:old.id,directory:old.directory};
 const large=process.argv.includes('--large'),padding='Reference constraint: preserve the existing source and native permissions.\n'.repeat(420);
 const assignment=`The earlier diagnostic is complete. This is the current read-only assignment for the same test role and native conversation.\n${large?padding:''}`
  +`Current required result: return exactly ${JSON.stringify({message:marker})}.\n${large?padding:''}`
  +'Do not run commands, delegate, edit files, change settings or publish anything. Return the current required result above.';
 invocation={id:randomUUID(),directory,cwd:old.cwd,executable:findCliExecutable('codex'),
  args:['-c',`agents.default_subagent_model="${testModel.modelId}"`,'-c','agents.default_subagent_reasoning_effort="low"'],timeoutMs:0,
  backend:{cli:'codex',model:testModel.modelId,reasoning:'low'},nativeResume:resume,agent:{role:'developer',name:'Codex retained-role check'},
  stdin:assignment};
 writeFileSync(join(root,'source.json'),JSON.stringify({source,session:native.session,path:observedPath,invocation:old.id,marker}));
 handle=await execution.launch(invocation);writeFileSync(join(root,'handle.json'),JSON.stringify(handle));console.log(JSON.stringify({root,terminal:handle.address,id:handle.id}));
 let observed,lastReport=Date.now();
 for(;;){
  try{observed=await execution.observe(handle);}catch(error){writeFileSync(join(root,'observation-error.json'),JSON.stringify({error:String(error)}));await delay(500);continue;}
  if(observed.state!=='running')break;
  if(Date.now()-lastReport>15000){console.log(JSON.stringify({root,terminal:handle.address,state:observed.state}));lastReport=Date.now();}await delay(250);
 }
 assert.equal(observed.state,'completed');assert.equal(observed.exitCode,0,JSON.stringify(observed));assert.equal(roleResult(directory).message,marker);
 const current=json(join(directory,'native-session.json')),checkpoint=json(join(directory,'native-checkpoint.json')),ready=json(join(directory,'native-worker-ready.json'));
 assert.equal(current.session,native.session);assert.equal(checkpoint.session,native.session);assert.equal(ready.session,native.session);assert.equal(current.model,testModel.modelId);assert.equal(current.reasoning,'low');
 const events=rows(join(directory,'codex-events.jsonl')),starts=events.filter(event=>event.method==='turn/started');
 assert.equal(starts.length,1);assert.equal(starts[0].params.threadId,native.session);assert.notEqual(starts[0].params.turn.id,oldTurn.id);
 const final=events.findLast(event=>event.method==='turn/completed'&&event.params.threadId===native.session).params.turn;assert.equal(final.id,starts[0].params.turn.id);assert.equal(final.status,'completed');
 const retained=rows(checkpoint.path);assert.ok(retained.some(row=>row.type==='turn_context'&&row.payload.turn_id===oldTurn.id),'Original native turn must remain in the conversation');
 const oldFinal=retained.find(row=>row.type==='response_item'&&row.payload.type==='message'&&row.metadata?.client_authored===false&&row.metadata.retained_source?.id?.turn_id===oldTurn.id&&row.payload.phase==='final_answer');assert.ok(oldFinal);
 const context=retained.findLast(row=>row.type==='turn_context'&&row.payload.turn_id===final.id)?.payload;assert.equal(context?.model,testModel.modelId);assert.equal(context.effort,'low');
 const actualFinal=retained.findLast(row=>row.type==='response_item'&&row.payload.type==='message'&&row.payload.role==='assistant'&&row.metadata?.client_authored===false
  &&row.metadata.retained_source?.complete===true&&row.metadata.retained_source.id?.turn_id===final.id&&row.payload.phase==='final_answer');
 assert.equal(JSON.parse(actualFinal.payload.content.filter(part=>part.type==='output_text').map(part=>part.text).join('')).message,marker);
 const instructions=json(join(directory,'native-instruction-evidence.json')),instructionSource=json(join(directory,'native-context-source.json'));
 assert.equal(instructions.status,'observed');assert.equal(instructions.invocation,invocation.id);assert.equal(instructions.session,native.session);assert.equal(instructions.turn,final.id);
 assert.equal(instructions.expectedSha256,hash(invocation.stdin));assert.equal(instructions.source.sha256,hash(invocation.stdin));
 assert.equal(instructionSource.start,previousBytes.length);assert.ok(instructions.source.offset>instructionSource.start);
 const currentBytes=readFileSync(checkpoint.path);assert.ok(currentBytes.subarray(0,previousBytes.length).equals(previousBytes),'Original native history prefix must remain byte-for-byte intact');
 const appended=currentBytes.subarray(previousBytes.length).toString('utf8').trim().split('\n').map(JSON.parse);
 assert.equal(instructions.transport,'factoryInjection');
 const supplied=json(join(directory,'native-guidance.json'));assert.equal(supplied.status,'supplied');assert.equal(supplied.transport,'factoryInjection');
 assert.equal(supplied.sha256,hash(invocation.stdin));assert.equal(supplied.checkpoint,instructions.source.checkpoint);
 const envelope=`<herdr-factory-guidance id="${supplied.checkpoint}">\n${invocation.stdin}\n</herdr-factory-guidance>`;
 assert.equal(appended.filter(row=>row.type==='response_item'&&row.payload.role==='developer'&&row.payload.content?.some(part=>part.text===envelope)).length,1,
  'The complete current assignment must occur once in its owned machine-context envelope');
 const usage=events.findLast(event=>event.method==='thread/tokenUsage/updated'&&event.params.threadId===native.session)?.params.tokenUsage;
 assert.equal(await git('rev-parse','HEAD'),baseline.head);assert.equal(await git('status','--porcelain'),baseline.status);assert.equal(configHash(),baseline.providerConfigHash);
 const stopped=[];for(const name of ['started','child','native-ui']){
  if(name==='native-ui'&&!existsSync(join(directory,'native-ui.json')))continue;
  const value=json(join(directory,name+'.json')),role=name==='started'?'wrapper':'child';assert.notEqual(processIdentity(value[role+'Pid']),value[role+'Identity']);stopped.push({role:name,pid:value[role+'Pid'],identity:value[role+'Identity']});}assert.equal(inspectWorkerJob(handle.id),-1);
 proof={root,source,session:current.session,oldInvocation:old.id,newInvocation:invocation.id,oldTurn:oldTurn.id,newTurn:final.id,marker,
  nativeTuiObserved:existsSync(join(directory,'native-ui-ready.json'))&&JSON.parse(readFileSync(join(directory,'native-ui-ready.json'),'utf8')).session===current.session,model:context.model,reasoning:context.effort,modelTurnsStarted:starts.length,usage,priorUsage:prior.usage,stopped,
  sourcePreserved:true,userConfigPreserved:true,originalTurnRetained:true,originalHistoryPrefixPreserved:true,instructions,assignmentTransport:instructions.transport,assignmentCharacters:invocation.stdin.length,largeChangedMiddle:large,
  scope:'Actual contained native Codex role continuation with complete owned machine-context assignment, one fresh test model/Low turn, current result, original history and cleanup. Other role, dirty-edit, cross-provider and delivery profiles remain separate qualification.'};
}catch(error){failure=error;}
finally{
 let cleanupError;
 try{
  if(invocation){
   // The manifest identity survives a lost launch acknowledgment. Never launch again.
   handle??={id:invocation.id,directory:invocation.directory,address:'retained:'+invocation.id};
   try{handle=await execution.find(invocation)??handle;}catch(error){writeFileSync(join(root,'cleanup-discovery-error.json'),JSON.stringify({error:String(error)}));}
   if(existsSync(join(directory,'invocation.json'))){
    let stopped=false;
    try{stopped=(await execution.observe(handle)).state!=='running';}catch(error){writeFileSync(join(root,'cleanup-observation-error.json'),JSON.stringify({error:String(error)}));}
    if(!stopped)await execution.stop(handle);
    assert.notEqual((await execution.observe(handle)).state,'running');assert.equal(inspectWorkerJob(invocation.id),-1);
    const terminal=await execution.find(invocation);
    if(terminal){
     let detail=JSON.parse((await run(core,['get','--json',terminal.address],{windowsHide:true,timeout:5000})).stdout);
     assert.equal(detail.labels?.['factory-invocation'],invocation.id);
     if(detail.state==='live'){await execution.stop(terminal);detail=JSON.parse((await run(core,['get','--json',terminal.address],{windowsHide:true,timeout:5000})).stdout);}
     assert.equal(detail.state,'finished');writeFileSync(join(root,'terminal.json'),JSON.stringify(detail));
     const removed=JSON.parse((await run(core,['rm','--json',terminal.address],{windowsHide:true,timeout:5000})).stdout);assert.equal(removed.removed,terminal.address);
    }
    assert.equal(await execution.find(invocation),undefined);
   }else assert.equal(inspectWorkerJob(invocation.id),-1);
   writeFileSync(join(root,'cleanup-audit.json'),JSON.stringify({invocation:invocation.id,jobAbsent:true,terminalAbsent:true}));
  }
 }catch(error){cleanupError=error;writeFileSync(join(root,'cleanup-error.json'),JSON.stringify({error:String(error)}));}
 if(failure||cleanupError){
  const record={root,error:failure?String(failure):undefined,cleanupError:cleanupError?String(cleanupError):undefined};
  writeFileSync(join(root,'failure.json'),JSON.stringify(record));console.error(JSON.stringify(record));process.exitCode=1;
 }else{
  assert.ok(proof);proof.cleanupVerified=true;writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify(proof));
 }
}
