import {testModel} from '../../src/install/test-model.ts';
// Model-free audit/replay of the original native refresh attempt.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync,appendFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {FactoryStore} from '../../src/store.ts';
import {openNativeFactory} from '../../src/frontend/native-tools.ts';
import {nativeAgentPrompt} from '../../src/contracts/engineering-skills.ts';
import {codexInstructionObserver,codexInstructionBoundary} from '../../src/agents/codex-instructions.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const original=resolve(process.argv[2]),root=mkdtempSync(resolve('.factory/codex-guidance-replay-'));
const json=file=>JSON.parse(readFileSync(file,'utf8')),hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const binding=json(join(original,'binding.json')),checkpoint=json(join(original,'prepared-checkpoint.json')),ack=json(join(original,'acknowledged-checkpoint.json'));
assert.equal(ack.id,checkpoint.id);assert.equal(json(join(original,'native-failure.json')).error,'Error: Completed native turn has no current instruction evidence');
const dbFile=join(original,'state/factory.sqlite'),dbHash=hash(readFileSync(dbFile)),db=new DatabaseSync(dbFile,{readOnly:true});
const retained=JSON.parse(db.prepare('SELECT document FROM intakes WHERE id=?').get(binding.intake).document);
const jobs=db.prepare('SELECT document FROM jobs').all();assert.equal(jobs.length,1);
const paused=JSON.parse(jobs[0].document);db.close();
assert.deepEqual(retained.messages,[]);assert.equal(retained.native.input,undefined);
assert.equal(paused.phase,'Paused');assert.ok(paused.instructions);const old=paused.instructions,next=retained.native.suppliedInstructions;
assert.notEqual(old.revision,next.revision);
const oldPrompt=nativeAgentPrompt(old),prompt=nativeAgentPrompt(next);assert.equal(hash(prompt),checkpoint.sha256);
const bytes=readFileSync(retained.native.codexSession.path),records=[];let offset=0;assert.equal(bytes.at(-1),10);
for(const line of bytes.toString('utf8').split('\n')){const length=Buffer.byteLength(line+'\n');if(line)records.push({row:JSON.parse(line),start:offset,end:offset+length});offset+=length;}
const events=readFileSync(join(original,'codex-events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
const starts=events.filter(event=>event.method==='turn/started'&&event.params.threadId===binding.session);assert.equal(starts.length,2);
const finals=starts.map(event=>{
 const id=event.params.turn.id,context=records.findLast(({row})=>row.type==='turn_context'&&row.payload.turn_id===id)?.row.payload;
 assert.equal(context?.model,testModel.modelId);assert.equal(context.effort,'low');
 const completed=events.findLast(event=>event.method==='turn/completed'&&event.params.threadId===binding.session&&event.params.turn.id===id);
 assert.equal(completed?.params.turn.status,'completed');
 const final=records.findLast(({row})=>row.type==='response_item'&&row.payload.role==='assistant'&&row.payload.phase==='final_answer'
  &&row.metadata?.client_authored===false&&row.metadata.retained_source?.complete===true&&row.metadata.retained_source.id?.turn_id===id);
 assert.ok(final);return {...final,message:JSON.parse(final.row.payload.content.filter(part=>part.type==='output_text').map(part=>part.text).join('')).message};
});
assert.notEqual(finals[0].message,finals[1].message);assert.ok(oldPrompt.includes(JSON.stringify({message:finals[0].message})));
assert.ok(prompt.includes(JSON.stringify({message:finals[1].message})));assert.ok(!prompt.includes(finals[0].message));
const envelope=`<herdr-factory-guidance id="${checkpoint.id}">\n${prompt}\n</herdr-factory-guidance>`;
const injected=records.find(({row})=>row.type==='response_item'&&row.payload.role==='developer'&&row.payload.content?.some(part=>part.text===envelope));assert.ok(injected);
assert.equal(injected.row.metadata?.client_authored,undefined,'This retained counterexample requires native omitted metadata');
assert.ok(injected.start>=finals[0].end);assert.ok(finals[1].start>injected.end);
const newContext=records.find(({row})=>row.type==='turn_context'&&row.payload.turn_id===starts[1].params.turn.id);assert.ok(newContext.start>=injected.end);
assert.deepEqual(json(join(original,'native-family.json')).threads,[]);
const session=binding.session,file=join(root,'rollout.jsonl');writeFileSync(file,bytes.subarray(0,finals[0].end));
execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
const store=new FactoryStore(join(root,'factory.sqlite'));let factory;
try{
 store.registerProject({id:'p',repo:root,target:'main',checks:[]});const owner={pid:process.pid,identity:processIdentity(process.pid),token:randomUUID()};assert.ok(owner.identity);
 const intake=store.createNativeIntake('p',{session,owner,backend:binding.backend,suppliedInstructions:old,codexSession:{id:session,path:file}});
 const replayBinding=join(root,'binding.json');writeFileSync(replayBinding,JSON.stringify({state:root,project:'p',intake:intake.id,session,...owner,backend:binding.backend,bootstrap:'Read-only retained evidence replay.'}));
 factory=openNativeFactory(replayBinding);const observer=codexInstructionObserver(factory,{session,path:file,start:0,identity:codexInstructionBoundary(file).identity});
 observer.accept(starts[0]);assert.equal(store.intake(intake.id).native.loadedInstructions?.revision,old.revision);
 observer.expectInjection(checkpoint);appendFileSync(file,bytes.subarray(finals[0].end,injected.end));observer.refresh();assert.equal(store.intake(intake.id).native.loadedInstructions,undefined);
 const current=store.intake(intake.id);store.updateIntake(current.id,current.revision,{native:{...current.native,suppliedInstructions:next}});
 const after=observer.acknowledgeInjection(checkpoint.id);assert.equal(after,injected.end);
 appendFileSync(file,bytes.subarray(injected.end));observer.accept(starts[1]);observer.refresh();observer.close();
 const loaded=store.intake(intake.id).native.loadedInstructions;assert.equal(loaded.revision,next.revision);assert.equal(loaded.transport,'factoryInjection');
 assert.equal(loaded.source.checkpoint,checkpoint.id);assert.equal(loaded.source.sha256,checkpoint.sha256);assert.ok(loaded.source.proofOffset>loaded.source.acknowledgedAfter);
 assert.deepEqual(store.intake(intake.id).messages,[]);assert.equal(store.list().length,0);
 const originalOwner=json(join(original,'owner.json')),stopped=[{name:'owner',pid:originalOwner.pid,identity:originalOwner.identity}];
 for(const name of ['child','native-ui']){const row=json(join(original,name+'.json'));stopped.push({name,pid:row.childPid,identity:row.childIdentity});}
 for(const process of stopped)assert.notEqual(processIdentity(process.pid),process.identity);assert.equal(inspectWorkerJob(originalOwner.job),-1);
 const terminal=json(join(original,'terminal.json'));assert.equal(terminal.state,'finished');assert.equal(terminal.exit_code,1);
 assert.equal(terminal.labels['factory-guidance-refresh'],original);
 const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();let absent;
 try{absent=JSON.parse(execFileSync(core,['get','--json',terminal.address],{encoding:'utf8',windowsHide:true,timeout:5000,stdio:'pipe'}));}
 catch(error){assert.equal(error.status,3);absent=JSON.parse(error.stderr);}assert.equal(absent.error?.kind,'not_found');
 assert.equal(hash(readFileSync(dbFile)),dbHash);assert.ok(readFileSync(retained.native.codexSession.path).equals(bytes));
 const usage=events.findLast(event=>event.method==='thread/tokenUsage/updated'&&event.params.threadId===session)?.params.tokenUsage;
 const proof={root,original,session,observedNativeTurns:2,replayModelTurnsStarted:0,oldRevision:old.revision,newRevision:next.revision,loaded,
  actualIdleRefresh:true,actualChangedMarker:true,originalFixtureFailed:true,originalDatabaseReadOnly:true,originalHistoryUnchanged:true,
  acknowledgmentReplayBoundary:'Reconstructed at the retained owned message end. The original acknowledgment byte offset was not recorded; this replay does not verify that original exact boundary.',
  userConfigurationBeforeHashRetained:false,usage,stopped,containmentAbsent:true,terminalRemoved:true,
  readerSourceSha256:hash(readFileSync(resolve('src/agents/codex-instructions.ts'))),
  scope:'Actual two-turn production idle refresh changed the native result; corrected reader replay recognizes retained owned guidance. Original failed fixture retained. No fresh final-parser run, public human controls, visible refresh notice, skills, cutover or delivery qualified.'};
 writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify(proof));
}finally{factory?.close();store.close();}
