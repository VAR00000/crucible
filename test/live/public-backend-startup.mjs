import {testModel} from '../../src/install/test-model.ts';
// Opt-in Windows public-chat startup proof. No human/model turn is submitted.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,realpathSync} from 'node:fs';
import {join,resolve,win32,dirname,delimiter} from 'node:path';
import {homedir} from 'node:os';
import {randomUUID,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {FactoryStore,RUNNER_PROTOCOL} from '../../src/store.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {observesCodexFooter} from '../../src/agents/codex-ui.ts';
import {QUALIFIED_BACKEND_VERSIONS} from '../../src/agents/backend-preflight.ts';
import {validateNativeFrontendHandover,handoverNativeFrontends} from '../../src/agents/native-handover.ts';
import {findCliExecutable} from '../../src/platform/cli-runtime.ts';
import {writeNativeTestPolicy,probeNativeTestPolicy} from './codex-test-policy.ts';
import {writeGuardedPublicCodex,assertGuardedPublicCodex} from './codex-public-policy.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const guardedMode=process.argv.includes('--guarded'),modelCutover=process.argv.includes('--model-cutover');
assert.ok(!guardedMode||!modelCutover,'The guarded public test permits only test model/Low; High metadata qualification is a separate zero-turn mode');
const root=mkdtempSync(resolve('.factory/public-backend-startup-')),repo=join(root,'repo'),state=join(root,'state'),app=join(root,'appdata');
const cli=resolve(process.argv.includes('--source')?'src/cli.ts':'dist/src/cli.js');assert.ok(existsSync(cli),'Build the factory before public startup qualification');
for(const directory of [repo,state,join(app,'herdr-factory')])mkdirSync(directory,{recursive:true});
const execute=promisify(execFile),core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
const hc=async(...args)=>JSON.parse((await execute(core,args,{windowsHide:true,timeout:15000,maxBuffer:3*1024*1024})).stdout);
const git=async(...args)=>(await execute('git',args,{cwd:repo,windowsHide:true,timeout:5000})).stdout.trim();
const json=file=>JSON.parse(readFileSync(file,'utf8')),hash=file=>existsSync(file)?createHash('sha256').update(readFileSync(file)).digest('hex'):'absent';
const canonical=path=>win32.toNamespacedPath(realpathSync.native(path)).toLowerCase();
const userConfig=join(process.env.CODEX_HOME??join(homedir(),'.codex'),'config.toml'),userFactory=join(process.env.LOCALAPPDATA,'herdr-factory/config.json');
const before={provider:hash(userConfig),factory:hash(userFactory)},binding={cli:'codex',model:testModel.modelId,reasoning:'low'};
// The changed-effort variant is metadata-only, including its initial High setting.
// It never submits human text; all actual inference remains prohibited.
const initialBinding=modelCutover?{...binding,reasoning:'high'}:binding;
const globalFile=join(app,'herdr-factory/config.json');writeFileSync(globalFile,JSON.stringify({version:1,default:initialBinding}));
const project={id:'p',repo,target:'main',checks:[{name:'baseline content',kind:'test',executable:process.execPath,
 args:['-e',`require('node:assert/strict').equal(require('node:fs').readFileSync('README.md','utf8'),'Public native startup proof. No implementation is authorized.\\n')`]}]},projectFile=join(root,'project.json');writeFileSync(projectFile,JSON.stringify(project));
let guarded,nativeTestPolicy;
if(guardedMode){
 try{
  nativeTestPolicy=writeNativeTestPolicy(root);
  guarded=await writeGuardedPublicCodex(root,nativeTestPolicy,{executable:findCliExecutable('codex'),args:[]});
  assertGuardedPublicCodex(guarded);
  writeFileSync(join(root,'public-test-policy.json'),JSON.stringify({guarded,nativeTestPolicy}));
 }catch(error){writeFileSync(join(root,'failure.json'),JSON.stringify({root,error:String(error),stage:'guard-preflight'}));throw error;}
}
const publicPath=guarded?dirname(guarded.command.executable)+delimiter+process.env.PATH:process.env.PATH;
const launchers=[];
function createLauncher(name,intake){
 const record={name,label:root+':'+name,job:randomUUID(),owner:join(root,name+'-owner.json'),file:join(root,name+'.mjs')};
 const args=[process.execPath,cli,'chat',projectFile,...(intake?[intake]:[]),'--state',state];
 writeFileSync(record.file,`
 import {attachWorkerJob} from ${JSON.stringify(new URL('../../src/platform/windows-job.ts',import.meta.url).href)};
 import {processIdentity} from ${JSON.stringify(new URL('../../src/platform/process-identity.ts',import.meta.url).href)};
 import {writeFileSync,appendFileSync} from 'node:fs';
 ${guarded?`import {assertGuardedPublicCodex} from ${JSON.stringify(new URL('./codex-public-policy.ts',import.meta.url).href)};assertGuardedPublicCodex(${JSON.stringify(guarded)});`:''}
 const identity=processIdentity(process.pid);attachWorkerJob(${JSON.stringify(record.job)},process.pid,identity);
 writeFileSync(${JSON.stringify(record.owner)},JSON.stringify({job:${JSON.stringify(record.job)},pid:process.pid,identity}));
 process.env.LOCALAPPDATA=${JSON.stringify(app)};process.env.HERDR_CORE_PATH=${JSON.stringify(core)};
 process.env.PATH=${JSON.stringify(publicPath)};
 process.env.HERDR_APP_PATH=${JSON.stringify(join(root,'no-desktop.exe'))};process.env.HERDR_FACTORY_AUTO_UPDATE='0';
 const write=process.stderr.write.bind(process.stderr);process.stderr.write=(chunk,...args)=>{appendFileSync(${JSON.stringify(join(root,name+'-stderr.log'))},chunk);return write(chunk,...args);};
 process.argv=${JSON.stringify(args)};
 await import(${JSON.stringify(pathToFileURL(cli).href)});
`);
 launchers.push(record);return record;
}
const firstLauncher=createLauncher('launch'),launcher=firstLauncher.file,launcherOwner=firstLauncher.owner;
const store=new FactoryStore(join(state,'factory.sqlite'));let terminal;
const until=async(predicate,timeout=60000)=>{const end=Date.now()+timeout;while(Date.now()<end){const value=await predicate();if(value)return value;await delay(100);}throw Error('Public startup observation remains incomplete');};
async function removeOwned(address,label,value){
 let detail=await hc('get','--json',address);assert.equal(detail.labels?.[label],value);
 if(detail.state==='live'){
  if(label==='factory-public-startup'){
   const record=launchers.find(item=>item.label===value);assert.ok(record,'Refuse unknown launcher lifetime');
   assert.ok(existsSync(record.owner));const owner=json(record.owner);
   assert.equal(owner.job,record.job);assert.equal(owner.pid,detail.pid);assert.equal(processIdentity(owner.pid),owner.identity);
   inspectWorkerJob(owner.job,true);
  }else{
   const owner=store.runnerOwner();assert.ok(owner);assert.equal(detail.pid,owner.pid);assert.equal(processIdentity(owner.pid),owner.identity);
   assert.equal(store.list().length,0,'This fixture never authorizes role work');await hc('kill','--json',address);
  }
  await until(async()=>{detail=await hc('get','--json',address);return detail.state!=='live';},15000);
 }
 assert.equal(detail.state,'finished');
 const name=label==='factory-public-startup'?launchers.find(item=>item.label===value)?.name:undefined;
 writeFileSync(join(root,name?name+'-terminal.json':'runner-terminal.json'),JSON.stringify(detail));
 await hc('rm','--json',address);
}
try{
 await git('init','-b','main');await git('config','user.name','Factory Proof');await git('config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'README.md'),'Public native startup proof. No implementation is authorized.\n');
 await git('add','.');await git('commit','-m','baseline');const base=await git('rev-parse','HEAD');
 writeFileSync(join(root,'baseline.json'),JSON.stringify({head:base,userConfigHashes:before}));
 if(guarded){
  await probeNativeTestPolicy(repo,{executable:guarded.command.executable,args:nativeTestPolicy.args},nativeTestPolicy.catalog);
  assertGuardedPublicCodex(guarded);
 }
 firstLauncher.requested=true;
 terminal=(await hc('run','--json','--bg','--no-parent','--cwd',repo,'--label','factory-public-startup='+firstLauncher.label,process.execPath,launcher)).address;
 firstLauncher.terminal=terminal;
 const intake=await until(async()=>{
  const detail=await hc('get','--json',terminal);
  if(detail.state!=='live')throw Error('Public launcher ended before native readiness');
  const intake=store.intakes(project.id).at(-1);if(!intake)return;
  const file=join(state,'native',intake.id,'foreground-ready.json');return existsSync(file)?intake:undefined;
 });
 const directory=join(state,'native',intake.id),ready=json(join(directory,'native-ui-ready.json'));
 let native=store.intake(intake.id).native,cutover;
 const settings=json(join(directory,'native-session.json'));
 assert.deepEqual(native.backend,initialBinding);assert.equal(ready.session,native.session);assert.equal(settings.model,initialBinding.model);assert.equal(settings.reasoning,initialBinding.reasoning);
 assert.equal(json(join(directory,'native-cli.json')).version,QUALIFIED_BACKEND_VERSIONS.codex);assert.equal(canonical(settings.cwd),canonical(repo));
 assert.ok(observesCodexFooter(json(join(directory,'native-ui-screen.json')),{modelId:initialBinding.model,modelName:testModel.modelId.toUpperCase(),reasoning:initialBinding.reasoning,session:native.session}));
 assert.equal(store.runnerIsAlive(),true);assert.equal(store.runnerOwner().protocol,RUNNER_PROTOCOL);
 for(const tuple of Object.values(store.selection().backend.configuration.roles))assert.deepEqual(tuple,initialBinding);
 assert.equal(store.selection().requested,undefined);assert.equal(store.nativeFrontends(project.id).length,1);
 const requestFiles=(await import('node:fs')).readdirSync(join(state,'native')).filter(name=>/^startup-.*\.json$/.test(name));assert.equal(requestFiles.length,1);
 assert.equal(json(join(state,'native',requestFiles[0])).startupRevision,store.selection().revision);
 assert.ok(inspectWorkerJob(native.owner.job)>0);
 const owner=json(launcherOwner),detail=await hc('get','--json',terminal);assert.equal(owner.pid,detail.pid);assert.notEqual(native.owner.pid,owner.pid);
 writeFileSync(join(root,'screen.json'),JSON.stringify(await hc('read','--json',terminal)));
 if(modelCutover){
  const previous=native,revision=store.selection().revision,messages=store.intake(intake.id).messages;
  const history=readFileSync(previous.codexSession.path),previousEvents=readFileSync(join(directory,'codex-events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(previousEvents.filter(event=>event.method==='turn/started').length,0);assert.equal(store.list().length,0);
  assert.equal(previous.input,undefined);
  for(const name of ['frontend-owner','child','native-ui','native-session','foreground-ready','native-ui-ready'])
   if(existsSync(join(directory,name+'.json')))writeFileSync(join(root,'before-'+name+'.json'),readFileSync(join(directory,name+'.json')));
  writeFileSync(globalFile,JSON.stringify({version:1,default:binding}));
  const replacement=createLauncher('replacement',intake.id);
  replacement.requested=true;
  replacement.terminal=(await hc('run','--json','--bg','--no-parent','--cwd',repo,'--label','factory-public-startup='+replacement.label,process.execPath,replacement.file)).address;
  terminal=replacement.terminal;
  await until(async()=>{
   if((await hc('get','--json',terminal)).state!=='live')throw Error('Replacement public launcher ended before readiness');
   const current=store.intake(intake.id).native,readyFile=join(directory,'foreground-ready.json');
   return current?.owner?.token!==previous.owner.token&&existsSync(readyFile)&&json(readyFile).terminal===terminal;
  });
  native=store.intake(intake.id).native;
  assert.equal(native.session,previous.session);assert.equal(canonical(native.codexSession.path),canonical(previous.codexSession.path));
  assert.ok(readFileSync(native.codexSession.path).subarray(0,history.length).equals(history),'Earlier native history must be retained byte-for-byte');
  assert.deepEqual(native.backend,binding);assert.deepEqual(store.intake(intake.id).messages,messages);
  assert.equal(store.selection().requested,undefined);assert.ok(store.selection().revision>revision);
  for(const tuple of Object.values(store.selection().backend.configuration.roles))assert.deepEqual(tuple,binding);
  const selected=json(join(directory,'native-session.json'));assert.equal(selected.model,binding.model);assert.equal(selected.reasoning,binding.reasoning);
  assert.equal(json(join(directory,'native-cli.json')).version,QUALIFIED_BACKEND_VERSIONS.codex);assert.equal(canonical(selected.cwd),canonical(repo));
  assert.ok(observesCodexFooter(json(join(directory,'native-ui-screen.json')),{modelId:binding.model,modelName:testModel.modelId.toUpperCase(),reasoning:binding.reasoning,session:native.session}));
  assert.equal(inspectWorkerJob(previous.owner.job),-1);assert.notEqual(processIdentity(previous.owner.pid),previous.owner.identity);
  await until(async()=>inspectWorkerJob(firstLauncher.job)===-1&&(await hc('get','--json',firstLauncher.terminal)).state==='finished',15000);
  assert.notEqual(processIdentity(owner.pid),owner.identity);
  assert.equal((await hc('get','--json',firstLauncher.terminal)).state,'finished');
  assert.equal(store.nativeFrontends(project.id).length,1);assert.equal(store.list().length,0);
  writeFileSync(join(root,'replacement-screen.json'),JSON.stringify(await hc('read','--json',terminal)));
  cutover={from:initialBinding,to:binding,sameSession:true,previousOwnerStopped:true,historyPrefixPreserved:true,publicStartup:true};
  // No textual shutdown command: this variant must never submit model input.
  assert.equal(processIdentity(native.owner.pid),native.owner.identity);inspectWorkerJob(native.owner.job,true);
 }else{
  try{await hc('send','--json','--force',terminal,'/quit');}catch(error){writeFileSync(join(root,'quit-ack-error.json'),JSON.stringify({error:String(error)}));}
 }
 const finished=await until(async()=>{const detail=await hc('get','--json',terminal);return detail.state==='finished'?detail:undefined;},15000);
 if(modelCutover)assert.notEqual(finished.exit_code,0);else assert.equal(finished.exit_code,0);
 for(const record of launchers)assert.equal(inspectWorkerJob(record.job),-1);
 assert.equal(inspectWorkerJob(native.owner.job),-1);assert.notEqual(processIdentity(native.owner.pid),native.owner.identity);
 const events=readFileSync(join(directory,'codex-events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
 assert.equal(events.filter(event=>event.method==='turn/started').length,0);assert.equal(store.list().length,0);
 assert.equal(await git('rev-parse','HEAD'),base);assert.equal(await git('status','--porcelain'),'');
 assert.equal(hash(userConfig),before.provider);assert.equal(hash(userFactory),before.factory);
 if(guarded)assertGuardedPublicCodex(guarded);
 const proof={root,session:native.session,model:binding.model,reasoning:binding.reasoning,modelTurnsStarted:0,cutover,guardedPublicLauncher:guarded,nativeTestPolicy,
  publicChatStartup:true,entrypoint:cli,coldRunnerReady:true,dedicatedForeground:true,sourcePreserved:true,userConfigPreserved:true,
  foregroundJobStopped:true,launcherJobStopped:true,scope:modelCutover?'Actual zero-turn public startup High-to-Low effort cutover, live foreground interruption, same native history and verified requested status. No inference, active human controls, provider switch, children or delivery qualified.':'Actual public chat with isolated global configuration, native Codex status, cold Runner and normal closure. No human controls, switching provider, child work or delivery qualified.'};
 writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify(proof));
}catch(error){writeFileSync(join(root,'failure.json'),JSON.stringify({root,error:String(error)}));console.error(JSON.stringify({root,error:String(error)}));process.exitCode=1;}
finally{
 const errors=[];
 try{
  if(store.intakes(project.id).some(intake=>intake.native?.owner)){
   validateNativeFrontendHandover(store,state,project.id);
   const selected=store.selection();
   store.requestSelection(store.project(project.id),selected.requestedBackend??selected.backend,true);
   await handoverNativeFrontends(store,state,project.id);
  }
 }catch(error){errors.push(error);}
 for(const record of launchers)if(record.requested){
  try{
   const candidates=await until(async()=>{
    const found=(await hc('ls','--all','--json','--label','factory-public-startup='+record.label)).terminals;
    return found.length?found:undefined;
   },15000);
   for(const candidate of candidates){
    try{await removeOwned(candidate.address,'factory-public-startup',record.label);}catch(error){errors.push(error);}
   }
  }catch(error){errors.push(error);}
 }
 try{
  for(const item of (await hc('ls','--all','--json','--label','factory-state='+state)).terminals){
   try{await removeOwned(item.address,'factory-state',state);}catch(error){errors.push(error);}
  }
 }catch(error){errors.push(error);}
 finally{store.close();}
 if(errors.length){
  writeFileSync(join(root,'cleanup-failure.json'),JSON.stringify({errors:errors.map(String)}));
  throw new AggregateError(errors,'Public startup fixture cleanup remains unresolved');
 }
}
