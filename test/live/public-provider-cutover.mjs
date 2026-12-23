import {testModel} from '../../src/install/test-model.ts';
// Opt-in public Codex -> Copilot -> Codex startup qualification. Prepare without inference first.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,copyFileSync,realpathSync,appendFileSync} from 'node:fs';
import {join,resolve,dirname,delimiter,isAbsolute,win32} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {FactoryStore} from '../../src/store.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {findCliExecutable} from '../../src/platform/cli-runtime.ts';
import {QUALIFIED_BACKEND_VERSIONS} from '../../src/agents/backend-preflight.ts';
import {validateNativeFrontendHandover,handoverNativeFrontends} from '../../src/agents/native-handover.ts';
import {writeNativeTestPolicy,probeNativeTestPolicy} from './codex-test-policy.ts';
import {writeGuardedPublicCodex} from './codex-public-policy.ts';
import {assertCopilotSettingsPreserved} from './copilot-settings.ts';
import {assertTestJournal} from './model-policy.ts';
import {nativeBootstrap,nativeStopContinuation} from '../../src/agents/native-journal.ts';
import {publicPolicyDigest as digest,validatePublicProviderPolicy,claimPublicProviderRun,publicProviderLauncherSource} from './public-provider-policy.ts';
import {observeTestResources} from './resource-observer.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const execute=promisify(execFile),json=file=>JSON.parse(readFileSync(file,'utf8'));
const canonical=path=>win32.toNamespacedPath(realpathSync.native(path)).toLowerCase();
const binding=cli=>({cli,model:testModel.modelId,reasoning:'low'}),resume=process.argv.indexOf('--resume');
let control;
if(resume>=0){assert.ok(process.argv[resume+1]);control=json(join(resolve(process.argv[resume+1]),'control.json'));}
else{
 assert.ok(process.argv.includes('--prepare-only'),'Prepare the guarded fixture first; inference requires an explicit --resume');
 const option=process.argv.indexOf('--copilot-executable'),copilot=process.argv[option+1];
 assert.ok(option>=0&&copilot&&isAbsolute(copilot),'Supply the absolute qualified pinned Copilot executable');
 const root=mkdtempSync(resolve('.factory/public-provider-cutover-')),repo=join(root,'repo'),state=join(root,'state');
 mkdirSync(repo);mkdirSync(state);
 // This existing native probe submits no prompt/task and closes its contained session before returning.
 const preflight=await execute(process.execPath,[fileURLToPath(new URL('./native-delegate-policy.mjs',import.meta.url)),
  '--installed','--isolated-appdata','--factory-permissions','--copilot-executable',copilot],{windowsHide:true,maxBuffer:1024*1024});
 const proofFile=preflight.stdout.split(/\r?\n/).find(line=>line.startsWith('PROOF '))?.slice(6);
 assert.ok(proofFile&&isAbsolute(proofFile),'Native Copilot policy did not publish a completed proof');
 const proof=json(proofFile),policyRoot=dirname(proofFile),home=join(policyRoot,'home'),app=proof.isolatedAppData;
 assert.equal(app,join(policyRoot,'appdata'));assert.equal(proof.executable,copilot);
 assert.equal(proof.version,QUALIFIED_BACKEND_VERSIONS.copilot);assert.equal(proof.permissionProfile,'accepted-factory');
 assert.equal(proof.installed,true);assert.equal(proof.terminalRemoved,true);assert.equal(proof.kernelJobAbsent,true);
 assert.deepEqual(proof.tasks,[]);assert.ok(proof.rootSelections?.length);
 for(const tuple of proof.rootSelections)assert.deepEqual(tuple,{model:testModel.modelId,reasoning:'low'});
 const agents=Object.values(proof.settings.subagents.agents);assert.ok(agents.length);
 for(const agent of agents)assert.ok(agent.model===testModel.modelId&&agent.modelPolicy==='required'&&agent.effortLevel==='low');
 assert.ok(proof.eventTypes.every(type=>!['assistant.message','assistant.turn_start','subagent.started'].includes(type)));
 const userSettings=json(join(policyRoot,'baseline.json')).userSettings;assertCopilotSettingsPreserved(userSettings);
 const installed=join(home,'installed-plugins/_direct/test-model-policy'),plugin=join(policyRoot,'test-model-policy');
 const files=[proofFile,join(plugin,'plugin.json'),join(plugin,'com.github.copilot/extensions/test-model-policy/extension.mjs'),
  join(installed,'plugin.json'),join(installed,'com.github.copilot/extensions/test-model-policy/extension.mjs'),
  fileURLToPath(new URL('./model-policy.ts',import.meta.url)),fileURLToPath(new URL('./copilot-settings.ts',import.meta.url)),
  fileURLToPath(new URL('./public-provider-policy.ts',import.meta.url))]
  .map(path=>({path,sha256:digest(path)}));
 assert.equal(digest(copilot),proof.executableHash);
 const nativeTestPolicy=writeNativeTestPolicy(root),guarded=await writeGuardedPublicCodex(root,nativeTestPolicy,{executable:findCliExecutable('codex'),args:[]});
 const cli=resolve('src/cli.ts'),core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
 const userCodex=join(process.env.CODEX_HOME??join(homedir(),'.codex'),'config.toml'),userFactory=join(process.env.LOCALAPPDATA,'herdr-factory/config.json');
 const providerHashes=[userCodex,userFactory].map(path=>({path,sha256:existsSync(path)?digest(path):null}));
 const git=async(...args)=>(await execute('git',args,{cwd:repo,windowsHide:true,timeout:10000})).stdout.trim();
 await git('init','-b','main');await git('config','user.name','Factory Proof');await git('config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'README.md'),'Public provider restart qualification. No implementation is authorized.\n');
 await git('add','.');await git('commit','-m','public startup baseline');
 const project={id:'public-provider-cutover',repo,target:'main',checks:[{name:'baseline content',kind:'test',executable:process.execPath,
  args:['-e',`require('node:assert/strict').equal(require('node:fs').readFileSync('README.md','utf8'),'Public provider restart qualification. No implementation is authorized.\\n')`]}]};
 const projectFile=join(root,'project.json');writeFileSync(projectFile,JSON.stringify(project));
 mkdirSync(join(app,'herdr-factory'),{recursive:true});
 control={root,repo,state,app,home,cli,core,project:project.id,projectFile,base:await git('rev-parse','HEAD'),guarded,nativeTestPolicy,
  copilot:{executable:copilot,sha256:proof.executableHash,files,userSettings,policyRoot},providerHashes};
 writeFileSync(join(root,'control.json'),JSON.stringify(control,null,2));
}

const validatePolicy=()=>validatePublicProviderPolicy(control);
validatePolicy();
if(process.argv.includes('--prepare-only')){
 await probeNativeTestPolicy(control.repo,{executable:control.guarded.command.executable,args:control.nativeTestPolicy.args},control.nativeTestPolicy.catalog);
 validatePolicy();console.log(JSON.stringify({root:control.root,prepared:true,modelTurnsStarted:0}));process.exit(0);
}
// Reject historical/repeated drivers before opening the store or acquiring cleanup authority.
assert.equal(existsSync(join(control.root,'run-started.json')),false,'This fixture was already attempted; inspect retained state rather than starting duplicate inference');
claimPublicProviderRun(control.root);
const {root,repo,state,app,home,core}=control,globalFile=join(app,'herdr-factory/config.json');
const publicPath=[dirname(control.guarded.command.executable),dirname(control.copilot.executable),process.env.PATH].join(delimiter);
const store=new FactoryStore(join(state,'factory.sqlite')),launchers=[],stages=[],removed=[];
const resources=observeTestResources(join(root,'resource-health.jsonl'),()=>store.nativeFrontends(control.project).map(intake=>({
 provider:intake.native.backend.cli,pid:intake.native.owner.pid,alive:processIdentity(intake.native.owner.pid)===intake.native.owner.identity,
 active:!!intake.native.active,jobMembers:inspectWorkerJob(intake.native.owner.job)})));
const hc=async(...args)=>JSON.parse((await execute(core,args,{windowsHide:true,timeout:15000,maxBuffer:3*1024*1024})).stdout);
const until=async(predicate,timeout=60000,ongoing)=>{
 let end=Date.now()+timeout;
 while(true){
  const value=await predicate();if(value)return value;
  if(Date.now()>=end){
   if(!ongoing?.())throw Error('Public provider startup observation is incomplete');
   appendFileSync(join(root,'observations.jsonl'),JSON.stringify({at:new Date().toISOString(),kind:'same-live-launcher-pending'})+'\n');end=Date.now()+timeout;
  }
  await delay(500);
 }
};
const launcherAlive=item=>{
 if(!existsSync(item.owner))return false;const owner=json(item.owner);
 return owner.job===item.job&&processIdentity(owner.pid)===owner.identity&&inspectWorkerJob(owner.job)>0;
};
const git=async(...args)=>(await execute('git',args,{cwd:repo,windowsHide:true,timeout:10000})).stdout.trim();
function copilotEvidence(file){
 assertTestJournal(file);
 const events=readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
 const inputs=events.filter(event=>event.type==='user.message'&&!event.agentId).map(event=>({
  source:event.data?.source??'user',bootstrap:event.data?.content===nativeBootstrap,continuation:event.data?.content===nativeStopContinuation,
  sha256:typeof event.data?.content==='string'?createHash('sha256').update(event.data.content).digest('hex'):null}));
 const humanChannel=inputs.filter(input=>input.source==='user');
 assert.equal(humanChannel.filter(input=>input.bootstrap).length,1,'This scenario submits one initial bootstrap');
 assert.ok(humanChannel.every(input=>input.bootstrap||input.continuation),'Unexpected human input changes this qualification scope');
 const usage=new Map(events.filter(event=>event.type==='session.usage_record'&&typeof event.data?.usage?.apiCallId==='string')
  .map(event=>[event.data.usage.apiCallId,event.data.usage]));
 const sum=key=>usage.size&&[...usage.values()].every(row=>typeof row[key]==='number'&&Number.isFinite(row[key]))
  ?[...usage.values()].reduce((total,row)=>total+row[key],0):null;
 return {rootTurns:events.filter(event=>event.type==='assistant.turn_start'&&!event.agentId).length,
  totalTurns:events.filter(event=>event.type==='assistant.turn_start').length,inputs,
  usage:{available:usage.size>0,calls:usage.size,input:sum('inputTokens'),cached:sum('cacheReadTokens'),output:sum('outputTokens')}};
}
function launcher(name,intake,provider){
 const item={name,label:root+':'+name,job:randomUUID(),owner:join(root,name+'-owner.json'),file:join(root,name+'.mjs'),requested:false};
 const args=[process.execPath,control.cli,'chat',control.projectFile,...(intake?[intake]:[]),'--state',state];
 writeFileSync(item.file,publicProviderLauncherSource(control,item,args,publicPath,binding(provider)));
 launchers.push(item);writeFileSync(join(root,'launchers.json'),JSON.stringify(launchers));return item;
}
async function removeLauncher(item){
 const candidates=await until(async()=>{const found=(await hc('ls','--all','--json','--label','factory-public-provider='+item.label)).terminals;return found.length?found:undefined;},15000);
 for(const candidate of candidates){
  let detail=await hc('get','--json',candidate.address);assert.equal(detail.labels?.['factory-public-provider'],item.label);
  if(detail.state==='live'){
   await until(async()=>existsSync(item.owner),5000);const owner=json(item.owner);
   assert.equal(owner.job,item.job);assert.equal(owner.pid,detail.pid);assert.equal(processIdentity(owner.pid),owner.identity);inspectWorkerJob(item.job,true);
   detail=await until(async()=>{const current=await hc('get','--json',candidate.address);return current.state==='finished'?current:undefined;},15000);
  }
  assert.equal(detail.state,'finished');assert.equal(inspectWorkerJob(item.job),-1);
  writeFileSync(join(root,item.name+'-terminal.json'),JSON.stringify(detail));await hc('rm','--json',candidate.address);removed.push(candidate.address);
 }
}
let intakeId,copilot,resourceEvidence;
try{
 for(const [index,provider] of ['codex','copilot','codex'].entries()){
  validatePolicy();const selected=binding(provider),previous=intakeId?store.intake(intakeId).native:undefined;
  const messages=intakeId?store.intake(intakeId).messages:[],revision=store.selection().revision;
  writeFileSync(globalFile,JSON.stringify({version:1,default:selected}));
  // Recheck the actual workspace catalog before every possible native Codex launch.
  await probeNativeTestPolicy(repo,{executable:control.guarded.command.executable,args:control.nativeTestPolicy.args},control.nativeTestPolicy.catalog);
  validatePolicy();
  const current=launcher('stage-'+index,intakeId,provider);current.requested=true;writeFileSync(join(root,'launchers.json'),JSON.stringify(launchers));
  current.terminal=(await hc('run','--json','--bg','--no-parent','--cwd',repo,'--label','factory-public-provider='+current.label,process.execPath,current.file)).address;
  await until(async()=>{
   let terminal;
   try{terminal=await hc('get','--json',current.terminal);}
   catch(error){if(launcherAlive(current))return;throw error;}
   if(terminal.state!=='live')throw Error('Public provider launcher exited before readiness');
   const intake=intakeId?store.intake(intakeId):store.intakes(control.project).at(-1),native=intake?.native;
   if(!native?.owner?.inputReady||native.owner.token===previous?.owner.token)return;
   if(native.backend?.cli!==provider||processIdentity(native.owner.pid)!==native.owner.identity||inspectWorkerJob(native.owner.job)<=0)return;
   if(provider==='codex'){
    const ready=join(state,'native',intake.id,'foreground-ready.json');if(!existsSync(ready)||json(ready).session!==native.session)return;
   }else{
    if(!native.owner.childPid||processIdentity(native.owner.childPid)!==native.owner.childIdentity)return;
    const ready=join(control.copilot.policyRoot,'test-model-policy/ready.json'),journal=join(home,'session-state',native.session,'events.jsonl');
    if(!existsSync(ready)||json(ready).session!==native.session||!existsSync(journal))return;
    const events=readFileSync(journal,'utf8').split(/\r?\n/).filter(Boolean).flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
    if(native.active||!events.some(event=>event.type==='assistant.turn_end'&&!event.agentId))return;
    assertTestJournal(journal);
   }
   intakeId=intake.id;return intake;
  },120000,()=>launcherAlive(current));
  const intake=store.intake(intakeId),native=intake.native;
  if(provider==='copilot')copilot=copilotEvidence(join(home,'session-state',native.session,'events.jsonl'));
  assert.deepEqual(native.backend,selected);assert.equal(store.selection().requested,undefined);
  for(const tuple of Object.values(store.selection().backend.configuration.roles))assert.deepEqual(tuple,selected);
  const command=store.selection().backend.commands[provider];assert.ok(command);assert.deepEqual(command.args,[]);
  assert.equal(canonical(command.executable),canonical(provider==='codex'?control.guarded.command.executable:control.copilot.executable));
  assert.equal(store.list().length,0,'Bootstrap must not authorize implementation');assert.equal(store.nativeFrontends(control.project).length,1);
  assert.deepEqual(intake.messages.slice(0,messages.length),messages,'Earlier factory conversation must survive provider switching');
  if(previous){
   assert.ok(store.selection().revision>revision);assert.notEqual(native.session,previous.session,'A different provider requires a new native session');
   assert.equal(inspectWorkerJob(previous.owner.job),-1);assert.notEqual(processIdentity(previous.owner.pid),previous.owner.identity);
   await until(async()=>inspectWorkerJob(launchers[index-1].job)===-1,15000);
  }
  if(provider==='codex'){
   const events=readFileSync(join(state,'native',intakeId,'codex-events.jsonl'),'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse);
   assert.equal(events.filter(event=>event.method==='turn/started').length,0,'This scenario submits no Codex prompt');
  }
  assert.equal(await git('rev-parse','HEAD'),control.base);assert.equal(await git('status','--porcelain'),'');validatePolicy();
  writeFileSync(join(root,'stage-'+index+'-native.json'),JSON.stringify(native));
  writeFileSync(join(root,'stage-'+index+'-screen.json'),JSON.stringify(await hc('read','--json',current.terminal)));
  for(const name of provider==='copilot'?['frontend-owner']:['frontend-owner','native-session','child','native-ui','foreground-ready','native-ui-ready']){
   const file=join(state,'native',intakeId,name+'.json');if(existsSync(file))copyFileSync(file,join(root,'stage-'+index+'-'+name+'.json'));
  }
  const history=provider==='codex'?native.codexSession.path:join(home,'session-state',native.session,'events.jsonl'),bytes=readFileSync(history);
  stages.push({index,provider,session:native.session,intake:intakeId,owner:native.owner,
   history:{path:history,length:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}});writeFileSync(join(root,'stages.json'),JSON.stringify(stages));
 }
}catch(error){writeFileSync(join(root,'failure.json'),JSON.stringify({error:String(error)}));process.exitCode=1;}
finally{
 const errors=[];
 try{
  if(store.nativeFrontends(control.project).length){
   assert.equal(store.list().length,0);validateNativeFrontendHandover(store,state,control.project);
   const selected=store.selection();store.requestSelection(store.project(control.project),selected.requestedBackend??selected.backend,true);
   await handoverNativeFrontends(store,state,control.project);
  }
 }catch(error){errors.push(error);}
 for(const item of launchers)if(item.requested)try{await removeLauncher(item);}catch(error){errors.push(error);}
 try{
  for(const item of (await hc('ls','--all','--json','--label','factory-state='+state)).terminals){
   let detail=await hc('get','--json',item.address);assert.equal(detail.labels?.['factory-state'],state);
   if(detail.state==='live'){
    const owner=store.runnerOwner();assert.ok(owner);assert.equal(detail.pid,owner.pid);assert.equal(processIdentity(owner.pid),owner.identity);
    assert.equal(store.list().length,0);await hc('kill','--json',item.address);
    detail=await until(async()=>{const current=await hc('get','--json',item.address);return current.state==='finished'?current:undefined;},15000);
   }
   writeFileSync(join(root,'runner-terminal.json'),JSON.stringify(detail));await hc('rm','--json',item.address);removed.push(item.address);
  }
 }catch(error){errors.push(error);}
 try{
  assert.equal(store.runnerIsAlive(),false);validatePolicy();
  for(const stage of stages){assert.equal(inspectWorkerJob(stage.owner.job),-1);assert.notEqual(processIdentity(stage.owner.pid),stage.owner.identity);}
  const terminals=(await hc('ls','--all','--json')).terminals;
  assert.ok(removed.every(address=>!terminals.some(item=>item.address===address)),'Removed fixture terminals must be absent');
  writeFileSync(join(root,'cleanup.json'),JSON.stringify({removed,runnerStopped:true,recordedNativeJobsStopped:true,userSettingsPreserved:true}));
 }catch(error){errors.push(error);}
 finally{resourceEvidence=resources.stop();store.close();}
 if(errors.length){writeFileSync(join(root,'cleanup-failure.json'),JSON.stringify({errors:errors.map(String)}));throw new AggregateError(errors,'Public provider cutover cleanup remains unresolved');}
}
if(!process.exitCode){
 assert.equal(stages.length,3);assert.notEqual(stages[0].session,stages[2].session,'Returning from a different provider starts a new native session');
 for(const stage of stages){
  assert.equal(inspectWorkerJob(stage.owner.job),-1);assert.notEqual(processIdentity(stage.owner.pid),stage.owner.identity);
  assert.equal(createHash('sha256').update(readFileSync(stage.history.path).subarray(0,stage.history.length)).digest('hex'),stage.history.sha256,'Earlier native history must remain intact');
 }
 copilot=copilotEvidence(stages.find(stage=>stage.provider==='copilot').history.path);
 const proof={root,stages,copilot,resources:resourceEvidence,publicChatStartup:true,sourcePreserved:true,userSettingsPreserved:true,
  scope:'Actual public Codex -> Copilot -> Codex startup with one submitted Copilot bootstrap, observed native turn/input/usage counts, exact Low policy and stopped previous owners. No human correction/control sequence, coding or delivery qualified.'};
 writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify({root,passed:true,scope:proof.scope}));
}
