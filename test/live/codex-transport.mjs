import {testModel} from '../../src/install/test-model.ts';
// Opt-in native Windows protocol/TUI qualification. This fixture never starts a model turn.
import assert from 'node:assert/strict';
import {spawn,execFile} from 'node:child_process';
import {randomBytes,createHash,randomUUID} from 'node:crypto';
import {mkdirSync,mkdtempSync,writeFileSync,appendFileSync,readFileSync,existsSync,realpathSync,renameSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {attachWorkerJob} from '../../src/platform/windows-job.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {findCliExecutable} from '../../src/platform/cli-runtime.ts';
import {connectCodex} from '../../src/agents/codex-connection.ts';
import {readCodexHooks} from '../../src/agents/codex-hooks.ts';
import {readCodexFamily} from '../../src/agents/codex-family.ts';
import {auditCodexResultReceipts} from '../../src/agents/codex-receipts.ts';
import {observesCodexStatus} from './codex-ui-proof.ts';
import {prepareCodexThread,codexSessionEnvironment} from '../../src/agents/codex-session.ts';
import {configureCodexSkills} from '../../src/agents/codex-skills.ts';
import {CodexRoleEvents} from '../../src/agents/codex-role-events.ts';
import {nativeTestPolicyArgs,verifyNativeTestPolicy} from './codex-test-policy.ts';
import {observeCodexWorkerModel} from '../../src/agents/codex-worker-model.ts';
import {codexSessionModels} from '../../src/agents/codex-model.ts';
import {retainedNativeModel} from '../../src/agents/native-worker-model.ts';
import {requestWorkerModelRead} from '../../src/agents/worker-model-observation.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const run=promisify(execFile),id=randomUUID(),identity=processIdentity(process.pid);
assert.ok(identity);attachWorkerJob(id,process.pid,identity);
const root=mkdtempSync(resolve('.factory/codex-transport-')),repo=join(root,'repo'),tui=process.argv.includes('--tui');
const nativeGuidance=process.argv.includes('--developer-instructions')?'Factory native developer guidance qualification '+randomUUID()+'. No inference or source changes are authorized.':undefined;
const materialize=tui||!!nativeGuidance||process.argv.includes('--checkpoint'),childDefaults=process.argv.includes('--child-defaults');
const reportDisplay=process.argv.includes('--report-display'),reportMarker='Factory activity: transport-only workflow report '+randomUUID();
if(reportDisplay)assert.ok(tui,'Report display discovery requires the actual native TUI');
const userConfig=join(process.env.CODEX_HOME??join(homedir(),'.codex'),'config.toml');
const configHash=()=>existsSync(userConfig)?createHash('sha256').update(readFileSync(userConfig)).digest('hex'):'absent';
const originalConfig=configHash();
const testPolicyIndex=process.argv.indexOf('--test-policy'),testPolicy=testPolicyIndex<0?undefined:resolve(process.argv[testPolicyIndex+1]);
const withoutDelegation=process.argv.includes('--require-no-delegation');
const policyCwdIndex=process.argv.indexOf('--policy-cwd'),policyCwd=policyCwdIndex<0?repo:resolve(process.argv[policyCwdIndex+1]);
assert.ok(policyCwdIndex<0||testPolicy,'--policy-cwd requires --test-policy');
const ownership={id,pid:process.pid,identity,root},deadline=setTimeout(()=>process.exit(2),25_000);
writeFileSync(join(root,'ownership.json'),JSON.stringify(ownership));
const native=command=>run('git',command,{cwd:repo,windowsHide:true,timeout:5000});
let connection,thread;
try{
 if(tui)assert.ok(process.stdin.isTTY&&process.stdout.isTTY&&process.env.HC_TERMINAL_ID,'Run --tui inside an isolated Herdr terminal');
 mkdirSync(repo);await native(['init','-b','main']);await native(['config','user.name','Factory test']);await native(['config','user.email','factory-test@example.invalid']);
 writeFileSync(join(repo,'README.md'),'Native transport fixture. No model inference or source edits are authorized.\n');
 await native(['add','README.md']);await native(['commit','-m','baseline']);
 const base=(await native(['rev-parse','HEAD'])).stdout.trim();
 const executableIndex=process.argv.indexOf('--executable');
 const token=randomBytes(32).toString('base64url'),hash=createHash('sha256').update(token).digest('hex'),executable=executableIndex<0?findCliExecutable('codex'):resolve(process.argv[executableIndex+1]);
 const environment=process.argv.includes('--server-temp')?codexSessionEnvironment(root):process.env;
 const server=spawn(executable,[...(testPolicy?nativeTestPolicyArgs(testPolicy,withoutDelegation):childDefaults?['-c',`agents.default_subagent_model="${testModel.modelId}"`,'-c','agents.default_subagent_reasoning_effort="low"']:[]),'app-server','--listen','ws://127.0.0.1:0','--ws-auth','capability-token','--ws-token-sha256',hash],
  {cwd:repo,stdio:['ignore','pipe','pipe'],windowsHide:true,env:environment});
 ownership.server={pid:server.pid,identity:processIdentity(server.pid)};writeFileSync(join(root,'ownership.json'),JSON.stringify(ownership));
 server.stdout.resume();
 const endpoint=await new Promise((resolve,reject)=>{
  let buffer='';server.once('error',reject);server.once('close',code=>reject(Error('App server exited '+code)));
  server.stderr.on('data',data=>{
   buffer=(buffer+data).slice(-8192);const found=[...buffer.matchAll(/ws:\/\/127\.0\.0\.1:(\d+)/g)].find(match=>Number(match[1])>0);
   if(found)resolve(found[0]);
  });
 });
 let turnsStarted=0;
 connection=await connectCodex({endpoint,token,notification:event=>{
  if(event.method==='turn/started')turnsStarted++;
  appendFileSync(join(root,'notifications.jsonl'),JSON.stringify({method:event.method,threadId:event.params?.threadId??event.params?.thread?.id})+'\n');
 }});
 if(testPolicy){await verifyNativeTestPolicy(connection,policyCwd,testPolicy,withoutDelegation);writeFileSync(join(root,'test-model-policy.json'),JSON.stringify({catalog:testPolicy,cwd:policyCwd,model:testModel.modelId,reasoning:'low',delegation:withoutDelegation?false:undefined,scope:'Effective native catalog/default/role preflight; no inference.'}));}
 const skillRootIndex=process.argv.indexOf('--skill-root'),skillSnapshotIndex=process.argv.indexOf('--skill-snapshot');let skillCatalog;
 assert.ok(skillRootIndex<0||skillSnapshotIndex<0,'Choose raw discovery or captured-snapshot qualification');
 if(skillSnapshotIndex>=0){
  const directory=realpathSync.native(resolve(process.argv[skillSnapshotIndex+1]));
  skillCatalog=await configureCodexSkills(connection,repo,{directory,revision:basename(directory)});
  writeFileSync(join(root,'native-skill-catalog.json'),JSON.stringify(skillCatalog,null,2));
 }
 if(skillRootIndex>=0){
  const skillRoot=realpathSync.native(resolve(process.argv[skillRootIndex+1]));
  const before=await connection.request('skills/list',{cwds:[repo],forceReload:true});
  await connection.request('skills/extraRoots/set',{extraRoots:[skillRoot]});
  const after=await connection.request('skills/list',{cwds:[repo],forceReload:true});
  assert.ok(after.data.some(entry=>entry.cwd===repo&&entry.skills.some(skill=>realpathSync.native(skill.path).startsWith(skillRoot))),'The native catalog must expose the requested skill root');
  skillCatalog={root:skillRoot,before,after,scope:'Native discovery only; no skill selection, model loading or method execution proof.'};
  writeFileSync(join(root,'native-skill-catalog.json'),JSON.stringify(skillCatalog,null,2));
 }
 let observedChildDefaults;
 if(childDefaults){
  const effective=await connection.request('config/read',{cwd:repo,includeLayers:false});
  observedChildDefaults={model:effective.config.agents?.default_subagent_model,reasoning:effective.config.agents?.default_subagent_reasoning_effort};
  assert.deepEqual(observedChildDefaults,{model:testModel.modelId,reasoning:'low'},'Native effective child defaults must be explicit before test inference');
  writeFileSync(join(root,'child-defaults.json'),JSON.stringify(observedChildDefaults));
 }
 const catalog=await connection.request('model/list',{limit:100,includeHidden:true});
 const selected=catalog.data.find(model=>model.model===testModel.modelId);
 assert.ok(selected?.supportedReasoningEfforts.some(effort=>effort.reasoningEffort==='low'));
 assert.ok(typeof selected.displayName==='string'&&selected.displayName.trim());
 const started=nativeGuidance?await prepareCodexThread(connection,{binding:{cli:'codex',model:testModel.modelId,reasoning:'low'},cwd:repo,prompt:nativeGuidance,workspace:process.argv.includes('--workspace'),command:{executable,args:[]}})
  :await connection.request('thread/start',{model:testModel.modelId,cwd:repo,
   config:{model_reasoning_effort:'low'},ephemeral:!materialize,historyMode:'legacy',allowProviderModelFallback:false});
 thread=started.thread.id;
 if(process.argv.includes('--steer-rejection')){
  let failure;try{await connection.request('turn/steer',{threadId:thread,expectedTurnId:'absent-turn',clientUserMessageId:randomUUID(),input:[{type:'text',text:'This input must be rejected: no native turn exists.'}]});}
  catch(error){failure={code:error.code,message:error.message};}
  assert.ok(failure,'Steering an absent turn must fail without inference');
  writeFileSync(join(root,'steer-rejection.json'),JSON.stringify(failure));
 }
 assert.equal(started.thread.cliVersion,'0.166.0','This transport proof is pinned to the inspected Windows protocol');
 assert.equal(started.model,testModel.modelId);assert.equal(started.reasoningEffort,'low');
 let workerModelObservation;
 if(process.argv.includes('--worker-model-observation')){
  assert.ok(!tui&&!testPolicy,'This metadata-only settings probe requires the native catalog and no TUI/model turn');
  assert.ok(selected.supportedReasoningEfforts.some(effort=>effort.reasoningEffort==='high'));
  const lifetime=new AbortController(),observations=[];
  const observing=observeCodexWorkerModel(connection,thread,root,(name,value)=>{
   const file=join(root,name+'.json');writeFileSync(file+'.tmp',JSON.stringify(value));renameSync(file+'.tmp',file);
   observations.push({name,value});
  },lifetime.signal);
  // Install a handler before issuing other native requests; publication errors
  // must fail this probe rather than become an unhandled rejection.
  let observationFailure;void observing.catch(error=>{observationFailure=error;});
  const wait=async(effort,request)=>{
   const until=Date.now()+3000;
   while(Date.now()<until){
    if(observationFailure)throw observationFailure;
    const snapshot=join(root,'model-selection.json');
    if(existsSync(snapshot)&&(!request||JSON.parse(readFileSync(snapshot,'utf8')).request===request)
      &&retainedNativeModel(root,thread,request)?.reasoningEffort===effort)return;
    await delay(20);
   }
   throw Error('Native worker model observation was not published: '+effort);
  };
  try{
   await wait('low');
   const request=randomUUID();requestWorkerModelRead(root,thread,request);await wait('low',request);
   const models=codexSessionModels(connection,thread,()=>lifetime.signal.throwIfAborted());
   await models.switchTo({modelId:testModel.modelId,reasoningEffort:'high'});await wait('high');
   await models.switchTo({modelId:testModel.modelId,reasoningEffort:'low'});await wait('low');
   assert.deepEqual(observations.filter(item=>item.name==='model-selection').map(item=>item.value.reasoningEffort),['low','low','high','low']);
  }finally{lifetime.abort();await observing;}
  workerModelObservation={session:thread,observations,modelTurnsStarted:turnsStarted,
   scope:'Actual native settings/readback through the production worker observer; metadata only, no TUI picker or startup cutover'};
  writeFileSync(join(root,'worker-model-observation.json'),JSON.stringify(workerModelObservation,null,2));
 }
 if(process.argv.includes('--command-temp')||process.argv.includes('--command')){
  assert.equal(started.requestedPermission,':workspace','Command probe requires the authorized bounded workspace profile');
  const temporary=join(root,'native-tmp');mkdirSync(temporary,{recursive:true});
  const command=await connection.request('command/exec',{command:[join(process.env.WINDIR,'System32/cmd.exe'),'/d','/c','echo factory-command-ok'],
   cwd:repo,permissionProfile:started.requestedPermission,...(process.argv.includes('--command-temp')?{env:{TEMP:temporary,TMP:temporary}}:{}),timeoutMs:3000});
  writeFileSync(join(root,'command-execution.json'),JSON.stringify(command,null,2));
  assert.equal(command.exitCode,0);assert.equal(command.stdout.trim(),'factory-command-ok');
 }
 if(process.argv.includes('--permissions')){
  const effective=await connection.request('config/read',{cwd:repo,includeLayers:false});
  const profiles=await connection.request('permissionProfile/list',{cwd:repo});
  const requirements=await connection.request('configRequirements/read',{});
  const policy={sandboxType:started.sandbox?.type,active:started.activePermissionProfile,approvalPolicy:started.approvalPolicy,
   configured:{sandbox:effective.config.sandbox_mode,approval:effective.config.approval_policy,
    permissions:effective.config.default_permissions,projects:effective.config.projects},
   origins:{sandbox:effective.origins?.sandbox_mode,approval:effective.origins?.approval_policy},
   profiles:profiles.data?.map(profile=>({id:profile.id,allowed:profile.allowed})),nextCursor:profiles.nextCursor,
   requirements:requirements.requirements?{allowedSandboxModes:requirements.requirements.allowedSandboxModes,allowedApprovalPolicies:requirements.requirements.allowedApprovalPolicies}:null};
  writeFileSync(join(root,'permission-policy.json'),JSON.stringify(policy,null,2));
 }
 const hooks=await readCodexHooks(connection,repo);
 writeFileSync(join(root,'hook-readiness.json'),JSON.stringify(hooks,null,2));
 if(tui)assert.equal(hooks.needsReview.length,0,'Codex requires native hook review before TUI launch; existing approvals remain unchanged');
 let checkpointRetained=false;
 if(materialize){
  const checkpoint=`Factory-owned transport qualification checkpoint. Goal: verify native TUI attachment using local /status only. Repository: ${repo}. Baseline: ${base}. Expected binding: Codex ${testModel.modelId} with low reasoning. Model inference, source edits and implementation are not authorized by this fixture. This is factory developer context, not a new human request.`;
  await connection.request('thread/inject_items',{threadId:thread,items:[{type:'message',role:'developer',content:[{type:'input_text',text:checkpoint}]}]});
  assert.ok(started.thread.path&&existsSync(started.thread.path),'Factory checkpoint must materialize the native history before TUI resume');
  const contains=value=>typeof value==='string'?value===checkpoint:Array.isArray(value)?value.some(contains)
   :value&&typeof value==='object'?Object.values(value).some(contains):false;
  checkpointRetained=readFileSync(started.thread.path,'utf8').split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)).some(contains);
  assert.ok(checkpointRetained,'Persisted native history must contain the actual factory checkpoint');
  if(nativeGuidance){
   const rows=readFileSync(started.thread.path,'utf8').trim().split('\n').map(JSON.parse);
   const message=rows.find(row=>row.type==='response_item'&&row.payload.type==='message'&&row.payload.role==='developer'
    &&row.payload.content?.some(part=>part.type==='input_text'&&part.text.includes(nativeGuidance)));
   writeFileSync(join(root,'developer-instructions.json'),JSON.stringify({retained:!!message,sha256:createHash('sha256').update(nativeGuidance).digest('hex'),
    metadata:message?.payload.internal_chat_message_metadata_passthrough,instructionSources:started.instructionSources}));
   assert.ok(message,'Native developer instructions must exist in the provider context before inference');
   if(process.argv.includes('--resume-guidance')){
   const original=readFileSync(started.thread.path),next=nativeGuidance+' Updated current assignment.';
   await connection.request('thread/unsubscribe',{threadId:thread});
   const resumed=await prepareCodexThread(connection,{binding:{cli:'codex',model:testModel.modelId,reasoning:'low'},cwd:repo,prompt:next,session:thread});
   assert.equal(realpathSync.native(resumed.thread.path),realpathSync.native(started.thread.path));
   await connection.request('thread/inject_items',{threadId:thread,items:[{type:'message',role:'developer',content:[{type:'input_text',text:'Factory resume persistence checkpoint. No inference or source changes are authorized.'}]}]});
   const current=readFileSync(resumed.thread.path);assert.ok(current.subarray(0,original.length).equals(original),'Resume must preserve the original native history prefix');
   const appended=current.subarray(original.length).toString('utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
   const configured=appended.filter(row=>row.type==='response_item'&&row.payload.type==='message'&&row.payload.role==='developer'
    &&row.payload.internal_chat_message_metadata_passthrough?.content_item_kinds?.includes('generic.developer_instructions')).at(-1);
   assert.ok(configured?.payload.content.some(part=>part.type==='input_text'&&part.text.includes(next)),'Resume must load the current instructions as new native developer context');
   writeFileSync(join(root,'resumed-developer-instructions.json'),JSON.stringify({session:thread,sha256:createHash('sha256').update(next).digest('hex'),
    nativeContext:configured.payload.internal_chat_message_metadata_passthrough,originalHistoryPreserved:true,modelTurnsStarted:turnsStarted}));
   }
  }
  const prepared=await connection.request('thread/read',{threadId:thread,includeTurns:true});
  assert.equal(prepared.thread.id,thread);assert.equal(prepared.thread.turns.length,0);
 }
 let family;
 if(process.argv.includes('--family')){family=await readCodexFamily(connection,thread);assert.deepEqual(family,{threads:[],outstanding:[]},'Fresh isolated thread must have no native descendants');writeFileSync(join(root,'native-family.json'),JSON.stringify(family));}
 const inspectIndex=process.argv.indexOf('--inspect-fixture');
 if(inspectIndex>=0){
  const subject=resolve(process.argv[inspectIndex+1]),proof=JSON.parse(readFileSync(join(subject,'proof.json'),'utf8'));
  assert.equal(proof.childProbe,true);assert.equal(proof.family.root,proof.session);
  if(process.argv.includes('--receipt-check')){
   const resumed=await connection.request('thread/resume',{threadId:proof.session,model:testModel.modelId,config:{model_reasoning_effort:'low'},excludeTurns:true});
   assert.equal(resumed.thread.id,proof.session);assert.equal(resumed.model,testModel.modelId);assert.equal(resumed.reasoningEffort,'low');
  }
  const ids=[proof.session,...proof.family.threads.map(child=>{assert.equal(child.parent,proof.session);return child.id;})],inspected=[];
  for(const threadId of ids){
   const result=await connection.request('thread/read',{threadId,includeTurns:true});assert.equal(result.thread.id,threadId);inspected.push(result.thread);
  }
  writeFileSync(join(root,'inspected-family.json'),JSON.stringify({subject,threads:inspected},null,2));
  if(process.argv.includes('--receipt-check')){
   const owner=inspected.find(item=>item.id===proof.session),latest=owner.turns.at(-1),answer=latest.items.findLast(item=>item.type==='agentMessage'&&(item.phase==null||item.phase==='final_answer'));
   const receipts=await auditCodexResultReceipts(connection,proof.session,latest.id,answer.text,proof.family.threads);
   assert.deepEqual(receipts.outstanding,[]);assert.ok(receipts.receipts.every(item=>item.state==='collected'));
   writeFileSync(join(root,'production-native-receipts.json'),JSON.stringify({subject,root:proof.session,ownerStatus:owner.status,receipts,inference:false},null,2));
  }

 }
 const nestedIndex=process.argv.indexOf('--inspect-nested-fixture');
 if(nestedIndex>=0){
  const subject=resolve(process.argv[nestedIndex+1]);
  const events=readFileSync(join(subject,'native-events.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const original=events.find(event=>event.method==='thread/started')?.params.thread;
  assert.ok(original?.id&&original.path,'The original native root identity and rollout must be retained');
  const resumed=await connection.request('thread/resume',{threadId:original.id,model:testModel.modelId,config:{model_reasoning_effort:'low'},excludeTurns:true});
  assert.equal(resumed.thread.id,original.id);assert.equal(realpathSync.native(resumed.thread.path),realpathSync.native(original.path));
  assert.equal(resumed.model,testModel.modelId);assert.equal(resumed.reasoningEffort,'low');
  const nativeFamily=await readCodexFamily(connection,original.id);assert.equal(nativeFamily.threads.length,2);assert.deepEqual(nativeFamily.outstanding,[]);
  assert.ok(nativeFamily.threads.some(child=>child.parent!==original.id),'A nested descendant is required');
  const {thread:owner}=await connection.request('thread/read',{threadId:original.id,includeTurns:true});
  const latest=owner.turns.at(-1),answer=latest.items.findLast(item=>item.type==='agentMessage'&&(item.phase==null||item.phase==='final_answer'));
  assert.equal(answer.text.trim(),'native-child-tools-ok');
  const receipts=await auditCodexResultReceipts(connection,original.id,latest.id,answer.text,nativeFamily.threads);
  assert.deepEqual(receipts.outstanding,[]);assert.equal(receipts.receipts.length,2);assert.ok(receipts.receipts.every(item=>item.state==='collected'));
  const transcript=[],role=new CodexRoleEvents(original.id,value=>transcript.push(value));
  role.bindTurn(latest.id);role.accept({method:'turn/completed',params:{threadId:original.id,turn:latest}});
  assert.equal(role.complete,true);role.publish(receipts.receipts);
  assert.deepEqual(transcript.filter(event=>event.agentId).map(event=>event.data.content),receipts.receipts.map(receipt=>receipt.content));
  assert.equal(transcript.at(-1).agentId,undefined);assert.equal(transcript.at(-1).data.content,answer.text);
  writeFileSync(join(root,'normalized-role-transcript.jsonl'),transcript.map(event=>JSON.stringify(event)).join('\n')+'\n');
  writeFileSync(join(root,'production-native-receipts.json'),JSON.stringify({subject,root:original.id,ownerStatus:owner.status,family:nativeFamily,receipts,inference:false},null,2));
 }
 let observedTui;
 if(tui){
  const ui=spawn(executable,['--remote',endpoint,'--remote-auth-token-env','HERDR_FACTORY_CODEX_TRANSPORT_TOKEN',
   '--model',testModel.modelId,'-c','model_reasoning_effort="low"','--no-alt-screen','resume',thread],
   {cwd:repo,stdio:'inherit',windowsHide:true,env:{...process.env,HERDR_FACTORY_CODEX_TRANSPORT_TOKEN:token}});
  ownership.tui={pid:ui.pid,identity:processIdentity(ui.pid)};writeFileSync(join(root,'ownership.json'),JSON.stringify(ownership));
  const uiExit=new Promise((resolve,reject)=>{ui.once('error',reject);ui.once('close',resolve);});
  const hc=defaultHerdrCorePath(),until=Date.now()+12_000;
  let statusRequested=false;
  const expectedStatus={version:'0.166.0',modelName:selected.displayName,reasoning:'low',session:thread,cwd:repo};
  while(Date.now()<until){
   const response=await run(hc,['read','--json',process.env.HC_TERMINAL_ID],{windowsHide:true,timeout:3000,maxBuffer:2*1024*1024});
   const terminal=JSON.parse(response.stdout),text=typeof terminal.text==='string'?terminal.text:'';
   if(/Hooks need review/i.test(text)){
    const hooks=await connection.request('hooks/list',{threadId:thread});
    writeFileSync(join(root,'hook-readiness.json'),JSON.stringify(hooks.data.map(entry=>({cwd:entry.cwd,
     hooks:entry.hooks.map(hook=>({key:hook.key,currentHash:hook.currentHash,trustStatus:hook.trustStatus,sourcePath:hook.sourcePath,source:hook.source,enabled:hook.enabled})),
     errors:entry.errors.length,warnings:entry.warnings.length})),null,2));
    // Inspect the selected Review hooks action; never approve or disable a user hook.
    await run(hc,['keys',process.env.HC_TERMINAL_ID,'enter'],{windowsHide:true,timeout:3000});await delay(150);
    const reviewed=await run(hc,['read','--json',process.env.HC_TERMINAL_ID],{windowsHide:true,timeout:3000,maxBuffer:2*1024*1024});
    writeFileSync(join(root,'hook-review-terminal.json'),reviewed.stdout);
    writeFileSync(join(root,'config-comparison.json'),JSON.stringify({before:originalConfig,after:configHash(),unchanged:originalConfig===configHash()}));
    throw Error('Native TUI requires hook review before rendering; no hook was trusted or disabled');
   }
   if(!statusRequested&&text.includes('>_ OpenAI Codex (v0.166.0)')&&/›/.test(text)&&!/Resuming session/.test(text)){
    // The pinned native /status command is handled locally and starts no model turn.
    await run(hc,['send','--json','--force',process.env.HC_TERMINAL_ID,'/status'],{windowsHide:true,timeout:3000});statusRequested=true;
   }
   if(statusRequested&&observesCodexStatus(terminal,expectedStatus)){
    assert.equal(ui.exitCode,null,'Native TUI must remain live while rendering its session');
    observedTui={terminal:process.env.HC_TERMINAL_ID,observedAt:new Date().toISOString(),nativeModelVisible:true,session:thread,method:'native /status card'};
    writeFileSync(join(root,'terminal.json'),JSON.stringify(terminal));break;
   }
   assert.equal(ui.exitCode,null,'Native TUI exited before rendering');await delay(150);
  }
  assert.ok(observedTui,'Native model was not observed in the actual Herdr terminal');
  if(reportDisplay){
   await connection.request('thread/inject_items',{threadId:thread,items:[{type:'message',role:'assistant',phase:'commentary',content:[{type:'output_text',text:reportMarker}]}]});
   const until=Date.now()+3000;let rendered=false;
   while(Date.now()<until){
    const response=await run(hc,['read','--json',process.env.HC_TERMINAL_ID],{windowsHide:true,timeout:3000,maxBuffer:2*1024*1024});
    writeFileSync(join(root,'report-terminal.json'),response.stdout);
    if(JSON.parse(response.stdout).text?.includes(reportMarker)){rendered=true;break;}await delay(100);
   }
   writeFileSync(join(root,'report-display.json'),JSON.stringify({marker:reportMarker,rendered,modelTurnsStarted:turnsStarted}));
   assert.ok(rendered,'Native history injection did not render the factory commentary in the attached TUI');
  }
  assert.equal(processIdentity(ui.pid),ownership.tui.identity);ui.kill();await uiExit;
 }
 const read=await connection.request('thread/read',{threadId:thread,includeTurns:tui});
 assert.equal(read.thread.id,thread);assert.equal(read.thread.model,testModel.modelId);assert.equal(read.thread.reasoningEffort,'low');
 assert.equal(read.thread.turns.length,0);assert.equal(turnsStarted,0,'Transport qualification must not consume model inference');
 assert.equal((await native(['rev-parse','HEAD'])).stdout.trim(),base);assert.equal((await native(['status','--porcelain'])).stdout.trim(),'');
 assert.equal(configHash(),originalConfig,'User provider configuration changed during qualification');
 if(materialize)await connection.request('thread/archive',{threadId:thread});
 const proof={root,userAgent:connection.userAgent,thread,model:read.thread.model,reasoning:read.thread.reasoningEffort,
  userConfig:{path:userConfig,before:originalConfig,after:configHash()},
  commandExecuted:process.argv.includes('--command')||process.argv.includes('--command-temp'),isolatedTemporary:process.argv.includes('--server-temp')?environment.TEMP:undefined,
  modelTurnsStarted:turnsStarted,observedChildDefaults,workerModelObservation,skillCatalog:skillCatalog?{root:skillCatalog.root,observed:true}:undefined,family,nativeTui:observedTui,checkpointRetained,hooksNeedingReview:hooks.needsReview.length,sourcePreserved:true,scope:'Transport metadata and optional native TUI attachment only; factory roles/controls/cutover remain unqualified'};
 writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2));
 connection.close();clearTimeout(deadline);console.log(JSON.stringify(proof));process.exit(0);
}catch(error){
 writeFileSync(join(root,'failure.json'),JSON.stringify({root,error:String(error),thread}));
 connection?.close();clearTimeout(deadline);console.error(JSON.stringify({root,failed:String(error)}));process.exit(1);
}
