// Opt-in native SDK configuration check. Sends no prompt and starts no delegate.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,createReadStream} from 'node:fs';
import {join,resolve,isAbsolute} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID,createHash} from 'node:crypto';
import {setTimeout} from 'node:timers/promises';
import {testDelegatePlugin,installTestDelegatePolicy,installedVersion,testModel} from './model-policy.ts';
import {QUALIFIED_BACKEND_VERSIONS} from '../../src/agents/backend-preflight.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {copyCopilotTestSettings,assertCopilotSettingsPreserved} from './copilot-settings.ts';
import {writeNativeLaunch} from '../../src/platform/native-launch-environment.ts';
import {captureInstructions} from '../../src/contracts/engineering-skills.ts';
import {nativeModelPlugin,retainedNativeModel} from '../../src/agents/native-worker-model.ts';
import {requestWorkerModelRead} from '../../src/agents/worker-model-observation.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const parentFlag=process.argv.indexOf('--proof-parent');
const proofParent=parentFlag<0?resolve('.factory'):process.argv[parentFlag+1];
assert.ok(proofParent&&isAbsolute(proofParent),'Supply an absolute native policy proof parent');
const root=mkdtempSync(join(proofParent,'child-policy-native-')),home=join(root,'home');
const plugin=join(root,'plugin'),entry=join(plugin,'com.github.copilot/extensions/policy'),id=randomUUID();
const installed=process.argv.includes('--installed');
// ARCHITECTURE.md authorizes --yolo for the existing factory foreground.
// Keep the native-default probe available without silently changing its profile.
const factoryPermissions=process.argv.includes('--factory-permissions');
const permissionArgs=factoryPermissions?['--yolo']:[];
const executableFlag=process.argv.indexOf('--copilot-executable');
const executable=executableFlag<0?'copilot.exe':process.argv[executableFlag+1];
assert.ok(executable&&(executableFlag<0||isAbsolute(executable)),'Supply an absolute pinned Copilot executable');
const isolatedAppData=process.argv.includes('--isolated-appdata')?join(root,'appdata'):undefined;
mkdirSync(home);mkdirSync(entry,{recursive:true});
if(isolatedAppData)mkdirSync(isolatedAppData);
const savedSettings=copyCopilotTestSettings(process.env.COPILOT_HOME??join(process.env.USERPROFILE,'.copilot'),home);
writeFileSync(join(root,'baseline.json'),JSON.stringify({userSettings:savedSettings}));
const nativeOverrides={COPILOT_HOME:home,COPILOT_AUTO_UPDATE:'false',COPILOT_CLI_VERSION:QUALIFIED_BACKEND_VERSIONS.copilot,
 ...(isolatedAppData?{LOCALAPPDATA:isolatedAppData}:{})};
const nativeEnv={...process.env,...nativeOverrides};
const run=promisify(execFile);
const version=installedVersion((await run(executable,['--no-auto-update','--version'],{windowsHide:true,timeout:30000,env:nativeEnv})).stdout);
assert.equal(version,QUALIFIED_BACKEND_VERSIONS.copilot,'Use the qualified pinned Copilot executable; never update the user installation');
let taskPolicy;
if(installed){
 const overrides={...nativeOverrides,COPILOT_EXECUTABLE:executable};
 const previous=Object.fromEntries(Object.keys(overrides).map(key=>[key,process.env[key]]));
 try{
  Object.assign(process.env,overrides);
  taskPolicy=installTestDelegatePolicy(home,root);
 }finally{for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}}
}else taskPolicy=testDelegatePlugin(root);
const explicitPolicy=process.argv.includes('--explicit-policy');
const policyArgs=installed&&!explicitPolicy?[]:['--plugin-dir',taskPolicy];
const observeWorker=process.argv.includes('--worker-observer');
const observerArgs=observeWorker?['--plugin-dir',nativeModelPlugin(root,id,captureInstructions(root))]:[];
const herdrCore=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
writeFileSync(join(plugin,'plugin.json'),JSON.stringify({$schema:'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',name:'policy',version:'0.1.0'}));
writeFileSync(join(entry,'extension.mjs'),`
  import {joinSession} from '@github/copilot-sdk/extension';
  import {writeFileSync} from 'node:fs';
    import {configureTestDelegates,assertTestModelEvents} from ${JSON.stringify(new URL('./model-policy.ts',import.meta.url).href)};
  try{
    const session=await joinSession({tools:[]});
    const configured=await configureTestDelegates(session);
    const events=await session.getEvents(),tasks=await session.rpc.tasks.list();
    assertTestModelEvents(events);
    writeFileSync(${JSON.stringify(join(root,'result.json'))},JSON.stringify({session:session.sessionId,configured,
      rootSelections:events.filter(event=>!event.agentId&&['session.start','session.model_change'].includes(event.type))
        .map(event=>({model:event.type==='session.start'?event.data?.selectedModel:event.data?.newModel,reasoning:event.data?.reasoningEffort})),
      eventTypes:events.map(event=>event.type),tasks:tasks.tasks.map(task=>({id:task.id,status:task.status})),
      settings:await session.rpc.tools.getSubagentSettings()}));
  }catch(error){writeFileSync(${JSON.stringify(join(root,'result.json'))},JSON.stringify({error:String(error)}));}
`);
const ownerEntry=join(root,'owner.mjs');
writeFileSync(ownerEntry,`import {spawnSync} from 'node:child_process';
  import {writeFileSync} from 'node:fs';
  import {attachWorkerJob} from ${JSON.stringify(new URL('../../src/platform/windows-job.ts',import.meta.url).href)};
  import {processIdentity} from ${JSON.stringify(new URL('../../src/platform/process-identity.ts',import.meta.url).href)};
  const identity=processIdentity(process.pid);attachWorkerJob(${JSON.stringify(id)},process.pid,identity);
  writeFileSync(${JSON.stringify(join(root,'owner.json'))},JSON.stringify({pid:process.pid,identity,job:${JSON.stringify(id)}}));
  const result=spawnSync(${JSON.stringify(executable)},['--no-auto-update','--session-id',${JSON.stringify(id)},'--model','${testModel.modelId}',
    '--reasoning-effort','low','--experimental',...${JSON.stringify(permissionArgs)},'--plugin-dir',${JSON.stringify(plugin)},...${JSON.stringify(policyArgs)},
    ...${JSON.stringify(observerArgs)}],
    {stdio:'inherit'});
  if(result.error)throw result.error;process.exit(result.status??1);`);
const launcher=writeNativeLaunch(join(root,'launch.mjs'),ownerEntry,[],nativeEnv);
const hc=async(...args)=>JSON.parse((await run(herdrCore,args,
  {windowsHide:true,timeout:15000,maxBuffer:1024*1024})).stdout);
let terminal,result,workerModel,launchRequested=false;
try{
  launchRequested=true;
  terminal=await hc('run','--json','--bg','--no-parent','--cwd',root,'--label','factory-native-policy='+root,process.execPath,launcher);
  console.log(JSON.stringify({root,id,terminal:terminal.address}));
  const end=Date.now()+90000;
  while((!existsSync(join(root,'result.json'))||!existsSync(join(taskPolicy,'ready.json')))&&Date.now()<end)await setTimeout(250);
  assert.ok(existsSync(join(root,'result.json'))&&existsSync(join(taskPolicy,'ready.json')),
    'Native configuration remains unavailable; inspect provider approvals without bypassing permission policy');
  result=JSON.parse(readFileSync(join(root,'result.json'),'utf8'));
  assert.equal(result.error,undefined);assert.equal(result.session,id);
  assert.ok(result.configured.includes('general-purpose'));assert.deepEqual(result.tasks,[]);
  assert.equal(existsSync(join(taskPolicy,'error.json')),false);
  assert.equal(JSON.parse(readFileSync(join(taskPolicy,'ready.json'),'utf8')).session,id);
  if(observeWorker){
    const request=randomUUID(),receipt=join(root,'model-selection.json');
    requestWorkerModelRead(root,id,request);
    const deadline=Date.now()+15000;
    while(Date.now()<deadline){
      if(existsSync(receipt)&&JSON.parse(readFileSync(receipt,'utf8')).request===request){
        workerModel=retainedNativeModel(root,id,request);
        break;
      }
      await setTimeout(100);
    }
    assert.deepEqual(workerModel,testModel,'Native worker observer did not return fresh test model/Low settings in the guarded session');
  }
}catch(error){
  writeFileSync(join(root,'failure.json'),JSON.stringify({root,version,permissionProfile:factoryPermissions?'accepted-factory':'native-default',error:String(error)}));
  throw error;
}finally{
  if(launchRequested){
    if(!terminal){
      const end=Date.now()+15000;
      do{
        const candidates=(await hc('ls','--all','--json','--label','factory-native-policy='+root)).terminals;
        assert.ok(candidates.length<=1,'Multiple terminals claim the unique fixture label');
        terminal=candidates[0];
        if(!terminal)await setTimeout(100);
      }while(!terminal&&Date.now()<end);
      assert.ok(terminal,'Native launch acknowledgment and labeled terminal are unavailable; cleanup remains unresolved');
    }
    let detail=await hc('get','--json',terminal.address);
    assert.equal(detail.labels?.['factory-native-policy'],root,'Refuse cleanup of an unrelated terminal');
    const ownerFile=join(root,'owner.json');
    const ownerDeadline=Date.now()+5000;
    while(detail.state==='live'&&!existsSync(ownerFile)&&Date.now()<ownerDeadline){await setTimeout(100);detail=await hc('get','--json',terminal.address);}
    if(detail.state==='live'){
      assert.ok(existsSync(ownerFile),'Owned native launch identity is unavailable');
      const owner=JSON.parse(readFileSync(ownerFile,'utf8'));
      assert.equal(owner.pid,detail.pid);assert.equal(owner.job,id);assert.equal(processIdentity(owner.pid),owner.identity);
    }
    inspectWorkerJob(id,true);
    const end=Date.now()+15000;
    while((detail.state==='live'||inspectWorkerJob(id)>0)&&Date.now()<end){await setTimeout(100);detail=await hc('get','--json',terminal.address);}
    assert.equal(detail.state,'finished','Owned configuration terminal must stop before proof');
    assert.equal(inspectWorkerJob(id),-1,'Owned native descendants must stop before proof');
    writeFileSync(join(root,'terminal.json'),JSON.stringify(detail));
    await hc('rm','--json',terminal.address);
    assert.ok(!(await hc('ls','--all','--json')).terminals.some(item=>item.address===terminal.address),'Owned terminal must be absent after removal');
    assertCopilotSettingsPreserved(savedSettings);
    writeFileSync(join(root,'cleanup.json'),JSON.stringify({terminal:terminal.address,terminalRemoved:true,kernelJobAbsent:inspectWorkerJob(id)===-1,userSettingsUnchanged:true}));
  }
}
const journal=join(home,'session-state',id,'events.jsonl');
const finalTypes=existsSync(journal)?readFileSync(journal,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line).type):[];
for(const type of [...result.eventTypes,...finalTypes])
  assert.ok(!['user.message','assistant.message','assistant.turn_start','subagent.started'].includes(type),'Unexpected prompt or inference activity in configuration-only fixture');
assertCopilotSettingsPreserved(savedSettings);
let executableHash;
if(executableFlag>=0){const digest=createHash('sha256');for await(const chunk of createReadStream(executable))digest.update(chunk);executableHash=digest.digest('hex');}
writeFileSync(join(root,'proof.json'),JSON.stringify({...result,installed,explicitPolicy,version,isolatedAppData,
 permissionProfile:factoryPermissions?'accepted-factory':'native-default',
 ...(executableFlag>=0?{executable,executableHash}:{}),
 ...(workerModel?{workerModel}:{}),
 terminalStopped:true,terminalRemoved:true,kernelJobAbsent:inspectWorkerJob(id)===-1,finalJournalPresent:existsSync(journal),
  scope:'Session-local settings and retained event history before any submitted prompt or task; not resolved inference-model qualification.'},null,2));
console.log('PROOF '+join(root,'proof.json'));

