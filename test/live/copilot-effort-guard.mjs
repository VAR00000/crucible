import {testModel} from '../../src/install/test-model.ts';
// Opt-in zero-inference qualification before a same-provider effort-continuation fixture.
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve,dirname,delimiter} from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {HerdrAdapter} from '../../src/agents/herdr.ts';
import {GitDelivery} from '../../src/project/git.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {prepareCopilotTestPolicy,assertCopilotTestPolicy} from './copilot-test-policy.ts';
import {copilotEffortPlugin} from './copilot-effort-plugin.ts';
import {writeCopilotMetadataGate} from './copilot-metadata-gate.ts';
import {publicPolicyDigest} from './public-provider-policy.ts';
import {observeTestResources} from './resource-observer.ts';
import {assertNoCopilotModelWork} from './copilot-effort-evidence.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const json=file=>JSON.parse(readFileSync(file,'utf8'));
const rows=(file,allowIncompleteTail=false)=>{
 if(!existsSync(file))return [];
 const text=readFileSync(file,'utf8'),lines=text.split('\n');
 if(allowIncompleteTail&&!text.endsWith('\n'))lines.pop();
 return lines.filter(line=>line.trim()).map(JSON.parse);
};
const option=process.argv.indexOf('--copilot-executable');assert.ok(option>=0&&process.argv[option+1],'Supply the pinned qualified Copilot executable');
const root=mkdtempSync(resolve('.factory/copilot-effort-guard-')),repo=join(root,'repo'),core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
mkdirSync(repo);let phase='preparation',active;
writeFileSync(join(root,'driver-owner.json'),JSON.stringify({pid:process.pid,identity:processIdentity(process.pid)}));
console.log(JSON.stringify({root,phase}));
const resources=observeTestResources(join(root,'resources.jsonl'),()=>({phase,invocation:active?.id}));
const git=new GitDelivery(),execution=new HerdrAdapter(),run=promisify(execFile);
const hc=async(...args)=>JSON.parse((await run(core,args,{windowsHide:true,timeout:15000,maxBuffer:2*1024*1024})).stdout);
const sources=['src/invocation-worker.ts','src/agents/native-worker-model.ts','src/agents/worker-model-observation.ts','src/agents/herdr.ts','src/platform/native-launch-environment.ts',
 'src/platform/process-identity.ts','src/platform/windows-job.ts','test/live/copilot-effort-plugin.ts','test/live/copilot-metadata-gate.ts','test/live/copilot-effort-evidence.ts','test/live/copilot-effort-guard.mjs'];
const hashes=Object.fromEntries(sources.map(file=>[resolve(file),publicPolicyDigest(file)]));
const validateSources=()=>{for(const [file,sha256] of Object.entries(hashes))assert.equal(publicPolicyDigest(file),sha256,'Bound guard source changed');};
let policy,gate,proof,failure;
try{
 await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Factory Test');await git.command(repo,'config','user.email','factory@example.invalid');
 writeFileSync(join(repo,'draft.txt'),'Retained controlled draft.\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','metadata guard baseline');
 const base=await git.command(repo,'rev-parse','HEAD');
 policy=await prepareCopilotTestPolicy(resolve(process.argv[option+1]));
 process.env.HERDR_CORE_PATH=core;process.env.COPILOT_HOME=policy.home;process.env.LOCALAPPDATA=policy.app;
 process.env.COPILOT_AUTO_UPDATE='false';process.env.COPILOT_CLI_VERSION='1.0.105';process.env.PATH=dirname(policy.executable)+delimiter+process.env.PATH;
 process.env.HERDR_APP_PATH=join(root,'no-desktop.exe');
 const plugin=copilotEffortPlugin(root,'metadata',repo),pluginFiles=[join(plugin,'plugin.json'),join(plugin,'com.github.copilot/extensions/effort-probe/extension.mjs')]
  .map(path=>({path,sha256:publicPolicyDigest(path)}));
 const gates=[];
 // Actual native admission: bind every metadata entry to its expected session/effort.
 const validate=currentGate=>{
  validateSources();assertCopilotTestPolicy(policy);assert.deepEqual(currentGate.native,{executable:policy.executable,args:[]});
  assert.equal(currentGate.nativeHash,policy.sha256);
  for(const file of [...currentGate.files,...pluginFiles])assert.equal(publicPolicyDigest(file.path),file.sha256);
 };
 const observed=[];
 for(const effort of process.argv.includes('--high-only')?['high']:['low','high']){
  phase='metadata-'+effort;console.log(JSON.stringify({root,phase}));const id=randomUUID(),directory=join(root,phase+'-'+id);
  gate=writeCopilotMetadataGate(join(root,'metadata-gate-'+id),{executable:policy.executable,args:[]},{session:id,reasoning:effort});
  gates.push(gate);validate(gate);
  const prefix=['--no-auto-update','--plugin-dir',join(policy.policyRoot,'test-model-policy'),'--plugin-dir',plugin];
  const command={executable:gate.command.executable,args:[...gate.command.args,...prefix]};
  const spec={id,directory,cwd:repo,executable:command.executable,args:[...command.args,'--model',testModel.modelId,'--reasoning-effort',effort,'--no-ask-user','--yolo'],
   backend:{cli:'copilot',model:testModel.modelId,reasoning:effort},backendCommand:command,nativeCopilot:true,modelObservation:1,
   stdin:'Controlled no-inference qualification. No implementation, source changes or remote operation is authorized.',timeoutMs:0};
  active=spec;let handle;
  try{
   handle=await execution.launch(spec);
   const wait=async predicate=>{
    const until=Date.now()+90000;
    while(!predicate()&&Date.now()<until){
     const diagnostic=join(root,'metadata-join-error-'+id+'.json');
     assert.equal(existsSync(diagnostic),false,'Native guard diagnostic failed; inspect '+diagnostic);
     assert.equal((await execution.observe(handle)).state,'running','Native metadata owner exited before observation');await delay(250);
    }
    assert.ok(predicate(),'Native metadata guard observation is unavailable');
   };
   const joined=join(root,'metadata-joined-'+id+'.json'),prompt=join(root,'metadata-prompt-'+id+'.json');
   await wait(()=>existsSync(joined)&&existsSync(gate.receipt)&&json(gate.receipt).session===id);
   const actual=json(joined);assert.equal(actual.session,id);assert.deepEqual({modelId:actual.choice.modelId,reasoningEffort:actual.choice.reasoningEffort},
    {modelId:testModel.modelId,reasoningEffort:effort});
   assert.equal(processIdentity(actual.pid),actual.identity);
   let blockingAcknowledgment;
   if(effort==='low'){
    const controlledPrompt='Controlled metadata prompt-block qualification '+randomUUID()+'. Do not execute a model turn.';
    const promptSha256=createHash('sha256').update(controlledPrompt).digest('hex');
    await hc('send','--json','--force',handle.address,controlledPrompt);
    const eventFile=join(root,'metadata-events-'+id+'.jsonl');
    const acknowledgment=()=>rows(eventFile,true).find(event=>event.type==='session.warning'&&!event.agentId
     &&event.data?.warningType==='policy_blocked'&&event.data.message?.includes(promptSha256));
    await wait(()=>existsSync(prompt)&&!!acknowledgment());
    assert.equal(json(prompt).allowed,false);assert.equal(json(prompt).promptSha256,promptSha256);
    blockingAcknowledgment=acknowledgment();assert.ok(blockingAcknowledgment);
   }else assert.equal(existsSync(prompt),false,'High metadata must receive no prompt');
   const launch=json(gate.receipt),child=json(join(directory,'child.json'));
   assert.equal(launch.wrapperPid,child.childPid);assert.equal(launch.wrapperIdentity,child.childIdentity);
   assert.equal(launch.initialPromptRemoved,true);assert.equal(launch.reasoning,effort);
   await execution.stop(handle);
   assert.notEqual((await execution.observe(handle)).state,'running');assert.equal(inspectWorkerJob(id),-1);
   validate(gate);
   for(const [pid,identity] of [[launch.wrapperPid,launch.wrapperIdentity],[launch.nativePid,launch.nativeIdentity],[actual.pid,actual.identity]])
    assert.notEqual(processIdentity(pid),identity);
   const events=[...actual.events,...rows(join(root,'metadata-events-'+id+'.jsonl'))];
   const nativeJournal=join(policy.home,'session-state',id,'events.jsonl');events.push(...rows(nativeJournal));
   assert.ok(events.some(event=>event.type==='session.start'&&event.data?.sessionId===id));
   assertNoCopilotModelWork(events);
   assert.equal(readFileSync(join(directory,'stdout.log'),'utf8'),'');
   assert.equal(existsSync(join(directory,'native-checkpoint.json')),false);
   observed.push({id,directory,effort,launch,joined:actual,submittedPrompt:effort==='low',blocked:effort==='low'?json(prompt):undefined,
    blockingAcknowledgment,eventTypes:[...new Set(events.map(event=>event.type))],modelTurns:0,groupAbsent:true,ownedProcessesStopped:true});
   const terminal=await hc('get','--json',handle.address);assert.equal(terminal.labels?.['factory-invocation'],id);assert.equal(terminal.state,'finished');
   await hc('rm','--json',handle.address);
  }finally{
   handle=handle??await execution.find(spec)??{id,directory,address:'retained:'+id};
   await execution.stop(handle);assert.equal(inspectWorkerJob(id),-1);active=undefined;
  }
 }
 validate(gate);assert.equal(await git.command(repo,'rev-parse','HEAD'),base);assert.equal(await git.command(repo,'status','--porcelain'),'');
 proof={root,repo,policy,gates,plugin,pluginFiles,sources:hashes,base,observed,modelTurns:0,
  scope:process.argv.includes('--high-only')?'Fresh no-prompt High metadata only. No new Low prompt-block, resumed-history or factory continuation qualification.':
   'Native Low prompt blocking and fresh no-prompt High metadata only. No resumed-history or factory continuation qualification.'};
}catch(error){failure=error;}
finally{
 if(active){try{await execution.stop(await execution.find(active)??{id:active.id,directory:active.directory,address:'retained:'+active.id});}catch(error){failure=new AggregateError([failure,error].filter(Boolean),'Guard cleanup failed');}}
 const summary=resources.stop();writeFileSync(join(root,'resource-summary.json'),JSON.stringify(summary));
 if(summary.errors.length)failure=new AggregateError([failure,...summary.errors].filter(Boolean),'Guard resource observation is unavailable');
}
if(failure){writeFileSync(join(root,'failure.json'),JSON.stringify({error:String(failure)}));throw failure;}
writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2),{flag:'wx'});console.log(JSON.stringify({root,modelTurns:0,scope:proof.scope}));
