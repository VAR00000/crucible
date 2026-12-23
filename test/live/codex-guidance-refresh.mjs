import {testModel} from '../../src/install/test-model.ts';
// Opt-in native guidance refresh: two read-only test model/Low turns in one real TUI.
import assert from 'node:assert/strict';
import {cpSync,mkdtempSync,mkdirSync,readFileSync,writeFileSync,appendFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {FactoryStore} from '../../src/store.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {attachWorkerJob,inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {findCliExecutable} from '../../src/platform/cli-runtime.ts';
import {openNativeFactory} from '../../src/frontend/native-tools.ts';
import {openCodexSession} from '../../src/agents/codex-session.ts';
import {codexInputObserver} from '../../src/frontend/codex-input.ts';
import {codexInstructionObserver} from '../../src/agents/codex-instructions.ts';
import {collectCodexRole} from '../../src/agents/codex-worker.ts';
import {CodexRoleEvents} from '../../src/agents/codex-role-events.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const owned=process.argv.includes('--owned'),root=owned?resolve(process.argv[3]):mkdtempSync(resolve('.factory/codex-guidance-refresh-'));
const run=promisify(execFile),json=file=>JSON.parse(readFileSync(file,'utf8')),hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
const hc=async(...args)=>JSON.parse((await run(core,args,{windowsHide:true,timeout:15000,maxBuffer:3*1024*1024})).stdout);
const record=(name,value)=>writeFileSync(join(root,name+'.json'),JSON.stringify(value,null,2));

if(!owned){
 let terminal,failure;
 try{
  terminal=(await hc('run','--json','--bg','--no-parent','--cwd',root,'--label','factory-guidance-refresh='+root,
   process.execPath,resolve('test/live/codex-guidance-refresh.mjs'),'--owned',root)).address;
  console.log(JSON.stringify({root,terminal}));
  let last=Date.now();
  for(;;){
   let detail;
   try{detail=await hc('get','--json',terminal);}
   catch(error){
    const ownerFile=join(root,'owner.json');let observed;
    if(existsSync(ownerFile)){
     const owner=json(ownerFile),current=processIdentity(owner.pid),members=inspectWorkerJob(owner.job);
     observed={pid:owner.pid,identity:owner.identity,current,members};
     if(current!==undefined&&current!==owner.identity)throw Error('Refresh probe owner PID was reused');
     if(current===owner.identity&&members<1)throw Error('Refresh probe owner lost its containment');
    }
    record('observation-error',{terminal,error:String(error),observed});await delay(500);continue;
   }
   if(detail.state!=='live'){
    assert.equal(detail.state,'finished');const reason=join(root,'native-failure.json');
    assert.equal(detail.exit_code,0,existsSync(reason)?json(reason).error:'Native refresh probe exited unsuccessfully');break;
   }
   if(Date.now()-last>15000){console.log(JSON.stringify({root,terminal,state:'running'}));last=Date.now();}await delay(250);
  }
  assert.ok(existsSync(join(root,'native-proof.json')));
 }catch(error){failure=error;record('failure',{error:String(error)});}
 finally{
  try{
   if(!terminal){const matches=(await hc('ls','--all','--json','--label','factory-guidance-refresh='+root)).terminals;assert.ok(matches.length<=1);terminal=matches[0]?.address;}
   if(terminal){
    let detail=await hc('get','--json',terminal);assert.equal(detail.labels?.['factory-guidance-refresh'],root);
    const owner=json(join(root,'owner.json'));assert.equal(detail.pid,owner.pid);
    if(detail.state==='live'){
     assert.equal(processIdentity(owner.pid),owner.identity);inspectWorkerJob(owner.job,true);
     for(;;){detail=await hc('get','--json',terminal);if(detail.state!=='live')break;await delay(100);}
    }
    assert.notEqual(processIdentity(owner.pid),owner.identity);assert.equal(inspectWorkerJob(owner.job),-1);
    const stopped=[{name:'owner',pid:owner.pid,identity:owner.identity}];
    for(const name of ['child','native-ui'])if(existsSync(join(root,name+'.json'))){const child=json(join(root,name+'.json'));assert.notEqual(processIdentity(child.childPid),child.childIdentity);stopped.push({name,pid:child.childPid,identity:child.childIdentity});}
    record('terminal',detail);const removed=await hc('rm','--json',terminal);assert.equal(removed.removed,terminal);
    record('cleanup-audit',{stopped,containmentAbsent:true,terminalRemoved:true});
   }
  }catch(error){failure??=error;record('cleanup-error',{error:String(error)});}
 }
 if(failure){console.error(JSON.stringify({root,error:String(failure)}));process.exitCode=1;}
 else{const proof={...json(join(root,'native-proof.json')),cleanup:json(join(root,'cleanup-audit.json'))};record('proof',proof);console.log(JSON.stringify(proof));}
}else{
 const identity=processIdentity(process.pid),job=randomUUID();assert.ok(identity);attachWorkerJob(job,process.pid,identity);record('owner',{pid:process.pid,identity,job});
 const repo=join(root,'repo'),install=join(root,'install'),state=join(root,'state');for(const directory of [repo,install,state])mkdirSync(directory);
 let session,factory,store,instructions,input,roleEvents;
 try{
  for(const folder of ['src','prompts','skills'])cpSync(join(fileURLToPath(new URL('../..',import.meta.url)),folder),join(install,folder),{recursive:true});
  const capture=await import(pathToFileURL(join(install,'src/contracts/engineering-skills.ts')).href);
  const {codexInstructionRefresh}=await import(pathToFileURL(join(install,'src/frontend/codex-instruction-refresh.ts')).href);
  const role=join(install,'prompts/roles/native-orchestrator.md'),original=readFileSync(role,'utf8'),oldMarker='old-guidance-'+randomUUID(),marker='new-guidance-'+randomUUID();
  const diagnostic=value=>`\nFixture-only read-only diagnostic: the current assignment is solely to return exactly ${JSON.stringify({message:value})}. Do not call tools, run commands, delegate, edit files, change settings or publish. Earlier diagnostic assignments are complete.\n`;
  writeFileSync(role,original+diagnostic(oldMarker));const old=capture.captureInstructions(state);
  const git=async(...args)=>(await run('git',args,{cwd:repo,windowsHide:true,timeout:5000})).stdout.trim();
  await git('init','-b','main');await git('config','user.name','Factory Proof');await git('config','user.email','factory@example.invalid');
  writeFileSync(join(repo,'README.md'),'Read-only native guidance refresh fixture.\n');await git('add','.');await git('commit','-m','baseline');
  const config=join(process.env.CODEX_HOME??join(homedir(),'.codex'),'config.toml'),factoryConfig=join(process.env.LOCALAPPDATA,'herdr-factory/config.json');
  const digest=file=>existsSync(file)?hash(readFileSync(file)):'absent',before={head:await git('rev-parse','HEAD'),provider:digest(config),factory:digest(factoryConfig)};
  record('baseline',before);
  store=new FactoryStore(join(state,'factory.sqlite'));store.registerProject({id:'p',repo,target:'main',checks:[]});
  const owner={pid:process.pid,identity,token:randomUUID(),job},backend={cli:'codex',model:testModel.modelId,reasoning:'low'};
  const intake=store.createNativeIntake('p',{session:randomUUID(),owner,backend,suppliedInstructions:old});
  const assignment=store.accept({project:'p',outcome:'Retain paused fixture assignment',acceptance:['Do not execute'],dependencies:[]});
  const paused=store.update(assignment.id,assignment.revision,'pause',{phase:'Paused',instructions:old});
  const bindingFile=join(root,'binding.json');let binding={state,project:'p',intake:intake.id,session:intake.native.session,...owner,backend,bootstrap:'Read retained context.'};
  const ownedInputs=new Set();
  session=await openCodexSession({id:job,cwd:repo,directory:root,command:{executable:findCliExecutable('codex'),args:['-c',`agents.default_subagent_model="${testModel.modelId}"`,'-c','agents.default_subagent_reasoning_effort="low"']},
   binding:backend,prompt:capture.nativeAgentPrompt(old),record,diagnostics:data=>appendFileSync(join(root,'stderr.log'),data),
   threadReady:thread=>{
    const current=store.intake(intake.id);store.updateIntake(current.id,current.revision,{native:{...current.native,session:thread}});
    binding={...binding,session:thread};writeFileSync(bindingFile,JSON.stringify(binding));factory=openNativeFactory(bindingFile);
    input=codexInputObserver(factory,thread,ownedInputs,{submit:async()=>{throw Error('Unexpected automatic inference');},error:error=>{throw error;}});
   },sessionReady:persisted=>{const current=store.intake(intake.id);store.updateIntake(current.id,current.revision,{native:{...current.native,codexSession:persisted}});},
   contextReady:source=>{instructions=codexInstructionObserver(factory,source);instructions.refresh();},
   notification:event=>{
    const item=event.params?.item;
    if(event.method==='item/started'&&item&&!['userMessage','agentMessage','reasoning','contextCompaction'].includes(item.type))throw Error('Unexpected tool activity in read-only refresh probe: '+item.type);
    input?.accept(event);instructions?.accept(event);roleEvents?.accept(event);
   }});
  const connection={request:async(method,params)=>{
   if(method==='turn/start'){const clientId=randomUUID();ownedInputs.add(clientId);appendFileSync(join(root,'factory-inputs.jsonl'),JSON.stringify({session:session.thread,clientId})+'\n');params={...params,clientUserMessageId:clientId};}
   return session.connection.request(method,params);
  }};
  const execute=async expected=>{
   const output=[];roleEvents=new CodexRoleEvents(session.thread,value=>output.push(value));
   await Promise.race([collectCodexRole(connection,session.thread,backend,roleEvents,record),session.closed.then(end=>{throw Error(`Native session ended ${end.component}: ${end.code}`);}),
    session.connection.ended.then(end=>{throw end.reason;})]);
   assert.equal(output.length,1);assert.equal(JSON.parse(output[0].data.content).message,expected);
   const deadline=Date.now()+15000;for(;;){instructions.refresh();if(store.intake(intake.id).native.loadedInstructions?.revision===store.intake(intake.id).native.suppliedInstructions.revision)break;
    if(Date.now()>deadline)throw Error('Completed native turn has no current instruction evidence');await delay(50);}
  };
  await execute(oldMarker);const originalLoaded=store.intake(intake.id).native.loadedInstructions;assert.equal(originalLoaded.transport,'developerInstructions');
  writeFileSync(role,original+diagnostic(marker));
  const refresh=codexInstructionRefresh(factory,session.connection,checkpoint=>{record('prepared-checkpoint',checkpoint);instructions.expectInjection(checkpoint);},id=>{const after=instructions.acknowledgeInjection(id);record('acknowledged-checkpoint',{id,after});});
  let refreshed;await input.atIdle(async eligible=>{refreshed=await refresh.refresh(eligible);});assert.equal(refreshed,'supplied');
  const supplied=store.intake(intake.id);assert.notEqual(supplied.native.suppliedInstructions.revision,old.revision);assert.equal(supplied.native.loadedInstructions,undefined);
  assert.deepEqual(store.get(assignment.id),paused);await execute(marker);
  const final=store.intake(intake.id),loaded=final.native.loadedInstructions;assert.equal(loaded.transport,'factoryInjection');
  assert.equal(loaded.source.checkpoint,json(join(root,'acknowledged-checkpoint.json')).id);assert.ok(loaded.source.proofOffset>loaded.source.acknowledgedAfter);
  assert.deepEqual(store.get(assignment.id),paused);assert.deepEqual(final.messages,[]);assert.equal(final.native.input,undefined);
  const events=readFileSync(join(root,'codex-events.jsonl'),'utf8').trim().split('\n').map(JSON.parse),starts=events.filter(event=>event.method==='turn/started'&&event.params.threadId===session.thread);
  assert.equal(starts.length,2);const rows=readFileSync(final.native.codexSession.path,'utf8').trim().split('\n').map(JSON.parse);
  for(const event of starts){const context=rows.findLast(row=>row.type==='turn_context'&&row.payload.turn_id===event.params.turn.id)?.payload;assert.equal(context?.model,testModel.modelId);assert.equal(context.effort,'low');}
  const usage=events.findLast(event=>event.method==='thread/tokenUsage/updated'&&event.params.threadId===session.thread)?.params.tokenUsage;
  assert.equal(await git('rev-parse','HEAD'),before.head);assert.equal(await git('status','--porcelain'),'');assert.equal(digest(config),before.provider);assert.equal(digest(factoryConfig),before.factory);
  record('native-proof',{root,session:session.thread,model:backend.model,reasoning:backend.reasoning,modelTurnsStarted:starts.length,usage,oldRevision:old.revision,newRevision:final.native.suppliedInstructions.revision,
   originalLoaded,loaded,oldMarker,marker,observedIdleRefresh:true,sourcePreserved:true,userConfigPreserved:true,pausedAssignmentPreserved:true,noHumanInputCaptured:true,
   scope:'Two actual native TUI turns and production idle refresh/loaded projection in an isolated controller. No public human controls, selected-skill execution, update visibility, dirty-edit recovery or delivered application qualified.'});
 }catch(error){record('native-failure',{error:String(error)});process.stderr.write(String(error)+'\n');process.exitCode=1;}
 finally{input?.close();instructions?.close();session?.close();factory?.close();store?.close();}
}
