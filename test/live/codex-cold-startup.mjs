import {testModel} from '../../src/install/test-model.ts';
// Opt-in, zero-turn public default startup. Never sends composer input.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,existsSync,copyFileSync,rmSync,constants} from 'node:fs';
import {join,resolve,relative,dirname,delimiter} from 'node:path';
import {homedir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {FactoryStore} from '../../src/store.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob,stopOwnedProcess,workerJobMembership} from '../../src/platform/windows-job.ts';
import {writeNativeLaunch} from '../../src/platform/native-launch-environment.ts';
import {prepareCodebaseMemory,codebaseMemoryCacheRoot,codebaseMemoryRuntimeRoot} from '../../src/memory/codebase-memory.ts';
import {writeNativeTestPolicy} from './codex-test-policy.ts';
import {writeGuardedPublicCodex,assertGuardedPublicCodex} from './codex-public-policy.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const execute=promisify(execFile),option=name=>process.argv[process.argv.indexOf(name)+1];
assert.ok(process.argv.includes('--codex'),'Supply --codex with the qualified absolute native executable');
// Native build tools still encounter MAX_PATH in factory worktrees.
const root=mkdtempSync(join(homedir(),'AppData/Local/Temp/hf-cold-')),repo=join(root,'repo'),home=join(root,'home'),app=join(root,'app'),state=join(root,'state');
for(const path of [repo,home,app,state])mkdirSync(path);
const hash=path=>existsSync(path)?createHash('sha256').update(readFileSync(path)).digest('hex'):null;
const userHome=process.env.CODEX_HOME??join(homedir(),'.codex');
const settings=[join(userHome,'config.toml'),join(process.env.LOCALAPPDATA,'herdr-factory/config.json')].map(path=>({path,sha256:hash(path)}));
const policy=writeNativeTestPolicy(root);
const catalogCache=join(userHome,'models_cache.json');
if(existsSync(catalogCache))copyFileSync(catalogCache,join(home,'models_cache.json'));
const nativeAuthentication=join(home,'auth.json');
writeFileSync(join(home,'config.toml'),`model = "${testModel.modelId}"\nmodel_reasoning_effort = "low"\n`);
mkdirSync(join(app,'herdr-factory'));
writeFileSync(join(app,'herdr-factory/config.json'),JSON.stringify({version:1,default:{cli:'codex',model:testModel.modelId,reasoning:'low'}}));
const memory=await prepareCodebaseMemory(repo);assert.equal(memory.status,'ready',memory.reason);
const memoryTarget=join(app,'Programs/codebase-memory-mcp/0.12.1/codebase-memory-mcp.exe');mkdirSync(dirname(memoryTarget),{recursive:true});copyFileSync(memory.executable,memoryTarget);
const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
const herdrApp=process.env.HERDR_APP_PATH??join(process.env.LOCALAPPDATA,'Programs/herdr-app/herdr-app.exe');
const environment={...process.env,CODEX_HOME:home,LOCALAPPDATA:app,HERDR_FACTORY_AUTO_UPDATE:'0',
 HERDR_CORE_PATH:core,HERDR_APP_PATH:herdrApp,
 // Native foreground cold start, using the supported account memory daemon.
 CBM_CACHE_DIR:codebaseMemoryCacheRoot(),CBM_RUNTIME_DIR:process.argv.includes('--isolated-runtime')?app:codebaseMemoryRuntimeRoot()};
const guard=await writeGuardedPublicCodex(root,policy,{executable:resolve(option('--codex')),args:[]},environment,
 {executable:memoryTarget,workspace:repo,cache:codebaseMemoryCacheRoot(environment),runtime:codebaseMemoryRuntimeRoot(environment)});
environment.PATH=dirname(guard.command.executable)+delimiter+process.env.PATH;
const validate=()=>{assertGuardedPublicCodex(guard);for(const item of settings)assert.equal(hash(item.path),item.sha256,'Normal settings changed');};
const git=async(...args)=>(await execute('git',args,{cwd:repo,windowsHide:true,timeout:10000})).stdout.trim();
await git('init','-b','main');await git('config','user.name','Factory Zero Turn');await git('config','user.email','fixture@example.invalid');
writeFileSync(join(repo,'package.json'),JSON.stringify({name:'cold-startup-fixture',private:true,scripts:{test:'node --test'}}));
await git('add','.');await git('commit','-m','cold startup fixture');
const baseline=await git('rev-parse','HEAD');
const sourcePaths=['src','prompts/roles'].flatMap(directory=>readdirSync(directory,{recursive:true,withFileTypes:true})
 .filter(entry=>entry.isFile()).map(entry=>join(entry.parentPath,entry.name)));
sourcePaths.push('src/install/test-model.ts','test/live/codex-cold-startup.mjs','test/live/codex-public-policy.ts','test/live/codex-public-policy.cs','test/live/codex-test-policy.ts');
const sources=sourcePaths.sort().map(path=>({path:resolve(path),sha256:hash(resolve(path))}));
const sourceDigest=createHash('sha256').update(JSON.stringify(sources.map(({path,sha256})=>[relative('.',path),sha256]))).digest('hex');
const hc=async(...args)=>JSON.parse((await execute(core,args,{windowsHide:true,timeout:15000,maxBuffer:4*1024*1024})).stdout);
const store=new FactoryStore(join(state,'factory.sqlite')),job=randomUUID(),ownerPath=join(root,'launcher-owner.json');
const cli=resolve('src/cli.ts'),entry=join(root,'entry.mjs'),launcher=join(root,'launch.mjs'),observations=[];
writeFileSync(entry,`import {writeFileSync} from 'node:fs';import {attachWorkerJob} from ${JSON.stringify(pathToFileURL(resolve('src/platform/windows-job.ts')).href)};import {processIdentity} from ${JSON.stringify(pathToFileURL(resolve('src/platform/process-identity.ts')).href)};attachWorkerJob(${JSON.stringify(job)},process.pid,processIdentity(process.pid));writeFileSync(${JSON.stringify(ownerPath)},JSON.stringify({pid:process.pid,identity:processIdentity(process.pid),job:${JSON.stringify(job)}}));process.argv=${JSON.stringify([process.execPath,cli,'--state',state,'--yolo'])};await import(${JSON.stringify(pathToFileURL(cli).href)});`);
writeNativeLaunch(launcher,entry,[],environment);
console.log(JSON.stringify({root,stage:'prepared'}));
let terminal,outcome;
const owners=[],events=(settled=false)=>store.intakes().flatMap(intake=>{
 const file=join(state,'native',intake.id,'codex-events.jsonl');if(!existsSync(file))return [];
 const text=readFileSync(file,'utf8'),boundary=text.lastIndexOf('\n')+1;
 if(settled&&text.slice(boundary).trim())throw Error('Native event journal ended with an incomplete record');
 return text.slice(0,boundary).split(/\r?\n/).filter(Boolean).map(JSON.parse);
});
try{
 validate();
 if(process.argv.includes('--use-installed-auth'))copyFileSync(join(userHome,'auth.json'),nativeAuthentication,constants.COPYFILE_EXCL);
 terminal=(await hc('run','--json','--bg','--no-parent','--cwd',repo,'--label','factory-cold-startup='+root,process.execPath,launcher)).address;
 const deadline=Date.now()+120000;
 while(Date.now()<deadline){
  validate();assert.equal(events().filter(e=>e.method==='turn/started').length,0,'No inference authorized');
  const intake=store.intakes().at(-1),directory=intake&&join(state,'native',intake.id);
  if(directory&&existsSync(join(directory,'foreground-ready.json'))){
   const ready=JSON.parse(readFileSync(join(directory,'foreground-ready.json'))),ui=JSON.parse(readFileSync(join(directory,'native-ui-ready.json')));
   assert.equal(ready.session,intake.native.session);assert.equal(ui.session,ready.session);assert.equal(ui.terminal,ready.terminal);
   assert.equal(ui.terminal,intake.native.owner.terminal);
   const tuple=JSON.parse(readFileSync(join(directory,'native-session.json')));assert.equal(tuple.version,'0.166.0');assert.equal(tuple.model,testModel.modelId);assert.equal(tuple.reasoning,'low');
   const memoryState=events().filter(e=>e.method==='mcpServer/startupStatus/updated'&&e.params?.threadId===ready.session&&e.params?.name==='herdr_factory_codebase_memory_mcp').at(-1)?.params;
   if(memoryState?.status==='failed'||memoryState?.status==='cancelled')throw Error('Native memory startup failed before cleanup: '+JSON.stringify(memoryState));
   if(memoryState?.status==='ready'){
    const checkpoint=JSON.parse(readFileSync(join(directory,'native-checkpoint-outcome.json')));
    assert.equal(checkpoint.session,ready.session);assert.equal(checkpoint.invocation,intake.native.owner.job);
    const reconciliationFile=join(directory,'native-checkpoint-reconciliation.json');
    const reconciliation=existsSync(reconciliationFile)?JSON.parse(readFileSync(reconciliationFile)):undefined;
    if(checkpoint.status!=='acknowledged'){
     assert.equal(checkpoint.status,'unconfirmed');assert.equal(checkpoint.cause,'deadline');assert.equal(reconciliation?.status,'persisted');
     assert.equal(reconciliation.session,ready.session);assert.equal(reconciliation.invocation,checkpoint.invocation);
    }
    const guidance=JSON.parse(readFileSync(join(directory,'native-guidance.json')));
    const source=JSON.parse(readFileSync(join(directory,'native-context-source.json'))),journal=readFileSync(source.path,'utf8');
    const checkpoints=journal.trim().split(/\r?\n/).map(JSON.parse).filter(record=>record.type==='response_item'&&record.payload?.role==='developer')
     .flatMap(record=>record.payload.content??[]).filter(content=>content.text?.includes('Factory session persistence checkpoint.'));
    assert.equal(checkpoints.length,1,'Exactly one machine checkpoint must be persisted');
    assert.ok(checkpoints[0].text.endsWith(JSON.stringify({invocation:checkpoint.invocation,guidanceSha256:guidance.sha256})));
    if(reconciliation){
     assert.equal(reconciliation.path,source.path);assert.equal(reconciliation.identity,source.identity);
     assert.equal(reconciliation.guidanceSha256,guidance.sha256);
     assert.ok(reconciliation.checkpointStart>=(reconciliation.boundary?.offset??0));
     const record=JSON.parse(Buffer.from(journal).subarray(reconciliation.checkpointStart,reconciliation.checkpointEnd).toString('utf8'));
     assert.equal(record.payload.content[0].text,checkpoints[0].text);
    }
    outcome={status:'ready',session:ready.session,terminal:ready.terminal,directory,memory:memoryState,
     checkpoint:{...checkpoint,...(reconciliation?{reconciliation}:{}),guidanceSha256:guidance.sha256,sha256:createHash('sha256').update(checkpoints[0].text).digest('hex'),rolloutSha256:hash(source.path)}};break;
   }
  }
  const detail=await hc('get','--json',terminal);
  if(detail.state!=='live')throw Error('Default startup exited before foreground readiness: '+detail.exit_code);
  await new Promise(resolve=>setTimeout(resolve,250));
 }
 assert.ok(outcome,'Default startup readiness deadline elapsed');
 assert.equal(await git('rev-parse','HEAD'),baseline);assert.equal(await git('status','--porcelain'),'');
}catch(error){outcome={status:'failed',error:String(error)};process.exitCode=1;}
finally{
 // Physical owners, not process names or a stale ancestry traversal.
 const errors=[],shutdownErrors=[];
 const fail=error=>{errors.push(String(error));process.exitCode=1;};
 for(const intake of store.intakes())if(intake.native?.owner)owners.push(intake.native.owner);
 const runner=store.runnerOwner();if(runner)owners.push(runner);
 try{
  if(existsSync(ownerPath))owners.push(JSON.parse(readFileSync(ownerPath)));
  observations.push({stage:'before-cleanup',events:events()});
  for(const intake of store.intakes())if(intake.native?.owner){
   for(const name of ['child','native-ui']){
    const file=join(state,'native',intake.id,name+'.json');if(!existsSync(file))continue;
    const child=JSON.parse(readFileSync(file));
    if(processIdentity(child.childPid)===child.childIdentity)assert.equal(workerJobMembership(intake.native.owner.job,child.childPid,child.childIdentity),'owned');
    owners.push({pid:child.childPid,identity:child.childIdentity,kind:name});
   }
  }
 }catch(error){fail(error);}
 // Diagnostics must never prevent stopping the independently established owners.
 for(const id of new Set([job,...owners.map(owner=>owner.job).filter(Boolean)])){
  try{if(inspectWorkerJob(id)>0)inspectWorkerJob(id,true);}
  catch(error){shutdownErrors.push(String(error));fail(error);}
 }
 for(const owner of owners){
  try{if(processIdentity(owner.pid)===owner.identity)stopOwnedProcess(owner.pid,owner.identity);}
  catch(error){shutdownErrors.push(String(error));fail(error);}
 }
 const deadline=Date.now()+15000;
 while(owners.some(owner=>processIdentity(owner.pid)===owner.identity)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,100));
 try{for(const owner of owners){assert.notEqual(processIdentity(owner.pid),owner.identity);if(owner.job)assert.equal(inspectWorkerJob(owner.job),-1);}assert.equal(inspectWorkerJob(job),-1);}
 catch(error){shutdownErrors.push(String(error));fail(error);}
 try{rmSync(nativeAuthentication,{force:true});}catch(error){fail(error);}
 let nativeEvents=[],turnsStarted=null;
 try{nativeEvents=events(true);turnsStarted=nativeEvents.filter(e=>e.method==='turn/started').length;assert.equal(turnsStarted,0);}
 catch(error){fail(error);}
 try{if(terminal){const detail=await hc('get','--json',terminal);assert.notEqual(detail.state,'live');writeFileSync(join(root,'screen.json'),JSON.stringify(await hc('read','--json',terminal)));await hc('rm','--json',terminal);}}
 catch(error){fail(error);}
 try{validate();for(const source of sources)assert.equal(hash(source.path),source.sha256,'Runtime or fixture source changed');}
 catch(error){fail(error);}
 if(errors.length)outcome={...outcome,status:'failed',errors};
 const cleanup=shutdownErrors.length?'unconfirmed':'stopped';
 const proof={sourceDigest,root,baseline,outcome,guard,sources,settings,owners,turnsStarted,cleanup,
  mcp:nativeEvents.filter(e=>e.method==='mcpServer/startupStatus/updated'),observations};
 writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify({root,outcome,turnsStarted,cleanup}));store.close();
}
