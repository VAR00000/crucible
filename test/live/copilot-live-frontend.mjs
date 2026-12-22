import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {writeNativeLaunch} from '../../src/platform/native-launch-environment.ts';
import {handoverNativeFrontends} from '../../src/agents/native-handover.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {assertCopilotTestPolicy} from './copilot-test-policy.ts';
import {assertCompletedCopilotSelection} from './copilot-foreground-policy.ts';
import {cleanupCopilotForeground} from './copilot-foreground-cleanup.ts';
import {copilotForegroundReplyRendered} from './copilot-foreground-evidence.ts';
import {copilotControlEvidence} from './copilot-control-evidence.ts';

/** Native test UI lifetime; it never dispatches a source writer or takes a Runner lease. */
export function copilotLiveFrontend({store,control,directory,hc,until}){
 const policy=control.copilotPolicy,attempts=[];let active;
 const json=file=>JSON.parse(readFileSync(file,'utf8'));
 const events=()=>{
  const session=store.intake(control.intake).native?.session,file=session&&join(policy.home,'session-state',session,'events.jsonl');
  if(!file||!existsSync(file))return [];
  const lines=readFileSync(file,'utf8').split('\n');return lines.flatMap((line,index)=>{
   if(!line.trim())return [];try{return [JSON.parse(line)];}catch(error){if(index===lines.length-1)return [];throw error;}
  });
 };
 const normalize=value=>value.replace(/[^\p{L}\p{N}]+/gu,' ').trim().toLowerCase();
 const copies=text=>new Set(events().filter(event=>event.type==='assistant.message'&&!event.agentId&&event.data.content&&!event.data.toolRequests?.length
  &&normalize(event.data.content).startsWith(normalize(text))).map(event=>event.data.messageId??event.id)).size;
 async function rendered(text,name){
  const screen=await until(async()=>{const observed=await hc('read','--json','--lines','300',active.terminal);
   return copilotForegroundReplyRendered(text,observed.text??'',copies(text))?observed:undefined;});
  writeFileSync(join(directory,name+'-screen.json'),JSON.stringify(screen));
 }
 return {
  events,attempts,renderStored:rendered,
  async observeAlive(){
   if(!active)return;
   if(existsSync(active.owner)){
    let owner;try{owner=json(active.owner);}catch{return;} // Publication may still be in progress.
    assert.equal(processIdentity(owner.pid),owner.identity,'The same foreground owner must remain live');
    assert.ok(inspectWorkerJob(owner.job)>0);
   }else if(active.terminal)assert.equal((await hc('get','--json',active.terminal)).state,'live');
  },
  async launch(name){
   assert.equal(active,undefined);assertCopilotTestPolicy(policy);
   const backend=store.selection().backend;assertCompletedCopilotSelection(backend,policy);
   const boundary=events().length,attempt={name,label:control.root+':active-controls:'+name,job:randomUUID(),owner:join(directory,name+'-owner.json')};
   const request=join(directory,name+'-request.json'),entry=join(directory,name+'-entry.mjs');
   writeFileSync(request,JSON.stringify({state:control.state,project:control.project,intake:control.intake,startup:backend,startupRevision:store.selection().revision,cli:resolve('src/cli.ts')}));
   writeFileSync(entry,`import {attachWorkerJob} from ${JSON.stringify(new URL('../../src/platform/windows-job.ts',import.meta.url).href)};
    import {processIdentity} from ${JSON.stringify(new URL('../../src/platform/process-identity.ts',import.meta.url).href)};import {writeFileSync} from 'node:fs';
    const identity=processIdentity(process.pid);attachWorkerJob(${JSON.stringify(attempt.job)},process.pid,identity);
    writeFileSync(${JSON.stringify(attempt.owner)},JSON.stringify({pid:process.pid,identity,job:${JSON.stringify(attempt.job)}}));
    await import(${JSON.stringify(new URL('../../src/native-frontend-worker.ts',import.meta.url).href)});`);
   const launcher=writeNativeLaunch(join(directory,name+'-launch.mjs'),entry,[request]);active=attempt;
   attempt.terminal=(await hc('run','--json','--bg','--no-parent','--cwd',control.repo,'--label','factory-retained-status='+attempt.label,process.execPath,launcher)).address;
   await until(()=>{
    const front=store.intake(control.intake).native;
    if(!front?.owner?.inputReady||!front.owner.childPid||front.active)return;
    if(json(join(policy.policyRoot,'test-model-policy/ready.json')).session!==front.session)return;
    if(!events().slice(boundary).some(event=>event.type==='assistant.turn_end'&&!event.agentId))return;
    assert.deepEqual(front.backend,{cli:'copilot',model:testModel.modelId,reasoning:'low'});return true;
   });
   const startup=events().slice(boundary).findLast(event=>event.type==='assistant.message'&&!event.agentId&&event.data.content&&!event.data.toolRequests?.length);
   assert.ok(startup);await rendered(startup.data.content,name+'-bootstrap');
   return store.intake(control.intake).native.session;
  },
  async talk(name,prompt,expected){
   assert.ok(active);assert.notEqual(store.intake(control.intake).native?.active,true);
   const historyOffsets=new Map(store.list(control.project).map(job=>[job.id,store.history(job.id).length]));
   try{await hc('send','--json','--force',active.terminal,prompt);}
   catch(error){writeFileSync(join(directory,name+'-send-ack-error.json'),JSON.stringify({error:String(error)}));} // Never resend an ambiguous paste.
   await until(()=>{
    const front=store.intake(control.intake).native;
    if(front.input?.source!=='journal'||front.input.prompt!==prompt||!front.input.completed||front.receipt?.input!==front.input.id||front.receipt.error||front.active)return;
    const seen=events(),human=seen.findIndex(event=>event.id===front.input.event);if(human<0)return;
    const after=seen.slice(human+1),last=after.findLastIndex(event=>event.type==='assistant.message'&&!event.agentId&&event.data.content&&!event.data.toolRequests?.length);
    return last>=0&&after.slice(last+1).some(event=>event.type==='assistant.turn_end'&&!event.agentId);
   });
   const current=store.intake(control.intake),input=current.native.input;
   const appliedActions=revision=>store.list(control.project).flatMap(job=>store.history(job.id).slice(historyOffsets.get(job.id)??0)
    .filter(event=>event.details?.intake===control.intake&&event.details.intakeRevision>revision&&event.details.intakeRevision<=current.revision
     &&event.type===event.details.control?.kind+'-requested').map(event=>({job:job.id,control:event.details.control})));
   const proof=copilotControlEvidence(events(),{...expected,input,appliedActions});
   await rendered(proof.text,name);writeFileSync(join(directory,name+'-evidence.json'),JSON.stringify({input,...proof}));return {input,...proof};
  },
  async stop({waitForSelection=true}={}){
   if(!active)return;const attempt=active;
   const stopped=await cleanupCopilotForeground(attempt,hc,async owner=>{
    const front=store.intake(control.intake).native;if(!front?.owner)return;
    assert.equal(front.owner.pid,owner.pid);assert.equal(front.owner.identity,owner.identity);assert.equal(front.owner.origin,control.intake);
    if(attempt.terminal)assert.equal(front.owner.terminal,attempt.terminal);
    store.requestSelection(store.project(control.project),store.selection().backend,true);
    await handoverNativeFrontends(store,control.state,control.project);
   });
   attempts.push({name:attempt.name,terminal:attempt.terminal,...stopped});active=undefined;
   if(waitForSelection)await until(()=>!store.selection().requested);
  },
 };
}
