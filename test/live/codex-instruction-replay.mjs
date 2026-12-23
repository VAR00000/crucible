// Model-free replay of retained native foreground evidence. Original state is read-only.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {FactoryStore} from '../../src/store.ts';
import {openNativeFactory} from '../../src/frontend/native-tools.ts';
import {nativeAgentPrompt} from '../../src/contracts/engineering-skills.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {codexInstructionBoundary,codexInstructionObserver} from '../../src/agents/codex-instructions.ts';

const original=resolve(process.argv[2]),root=mkdtempSync(resolve('.factory/codex-instruction-replay-'));
const json=file=>JSON.parse(readFileSync(file,'utf8')),hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const sourceDb=new DatabaseSync(join(original,'state/factory.sqlite'),{readOnly:true});
let factory,store;
try{
 const id=json(join(original,'first-session.json')).intake;
 const retained=JSON.parse(sourceDb.prepare('SELECT document FROM intakes WHERE id = ?').get(id).document),native=retained.native;
 assert.equal(native.backend.cli,'codex');assert.ok(native.codexSession?.path);assert.ok(native.suppliedInstructions);
 const bytes=readFileSync(native.codexSession.path),end=bytes.lastIndexOf(10),rows=bytes.subarray(0,end+1).toString('utf8').trim().split('\n').map(JSON.parse);
 const expected=nativeAgentPrompt(native.suppliedInstructions).trim();
 const unknown=rows.some(row=>row.type==='response_item'&&row.payload.role==='developer'
  &&row.payload.internal_chat_message_metadata_passthrough?.content_item_kinds?.includes('unknown')
  &&row.payload.content?.some(part=>part.type==='input_text'&&part.text.trim()===expected));
 assert.equal(unknown,true,'This negative replay requires the exact factory guidance retained as unclassified history');
 const events=readFileSync(join(original,'state/native',id,'codex-events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
 const turn=events.findLast(event=>event.method==='turn/started'&&event.params.threadId===native.session);
 assert.ok(turn);const responses=rows.filter(row=>row.type==='response_item'&&row.payload.role==='assistant'
  &&row.metadata?.client_authored===false&&row.metadata.retained_source?.complete===true&&row.metadata.retained_source.id?.turn_id===turn.params.turn.id);
 assert.ok(responses.length>0,'The actual canonical model response must not be absent from this negative case');
 execFileSync('git',['init','-b','main'],{cwd:root,windowsHide:true,stdio:'ignore'});
 const file=join(root,'retained-native-snapshot.jsonl');writeFileSync(file,bytes);
 store=new FactoryStore(join(root,'factory.sqlite'));store.registerProject({id:'p',repo:root,target:'main',checks:[]});
 const owner={pid:process.pid,identity:processIdentity(process.pid),token:randomUUID()};assert.ok(owner.identity);
 const intake=store.createNativeIntake('p',{session:native.session,owner,backend:native.backend,suppliedInstructions:native.suppliedInstructions,codexSession:{id:native.session,path:file}});
 const binding=join(root,'binding.json');writeFileSync(binding,JSON.stringify({state:root,project:'p',intake:intake.id,session:native.session,...owner,backend:native.backend,bootstrap:'Read-only observation replay.'}));
 factory=openNativeFactory(binding);
 const observer=codexInstructionObserver(factory,{session:native.session,path:file,start:0,identity:codexInstructionBoundary(file).identity});
 observer.accept(turn);observer.refresh();observer.close();
 const observed=store.intake(intake.id);assert.equal(observed.native.loadedInstructions?.revision,undefined);
 assert.deepEqual(observed.messages,[]);assert.equal(observed.native.input,undefined);assert.equal(store.list().length,0);
 assert.ok(readFileSync(native.codexSession.path).subarray(0,bytes.length).equals(bytes),'Original native history prefix changed during read-only replay');
 const proof={root,original,session:native.session,turn:turn.params.turn.id,sourceBytesHash:hash(bytes),canonicalResponses:responses.length,
  snapshotRevision:native.suppliedInstructions.revision,observerSourceSha256:hash(readFileSync(new URL('../../src/agents/codex-instructions.ts',import.meta.url))),
  matchingHistoryOnlyGuidance:true,loadedRevision:null,originalDatabaseReadOnly:true,originalHistoryPrefixPreserved:true,noHumanInputOrJobsCreated:true,modelTurnsStarted:0,
  scope:'Negative replay: matching unclassified guidance plus actual canonical model output cannot establish a loaded native revision. No fresh inference or provider parity qualified.'};
 writeFileSync(join(root,'proof.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify(proof));
}catch(error){writeFileSync(join(root,'failure.json'),JSON.stringify({root,error:String(error)}));console.error(JSON.stringify({root,error:String(error)}));process.exitCode=1;}
finally{factory?.close();store?.close();sourceDb.close();}
