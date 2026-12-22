import {testModel} from '../../src/install/test-model.ts';
// Model-free qualification of a retained native application-context resume.
// The original attempt and its failed pre-fix assertion remain unchanged.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {homedir} from 'node:os';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {codexInstructionJournal} from '../../src/agents/codex-instructions.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {roleResult} from '../../src/checks/role-result.ts';
import {collectCodexRole} from '../../src/agents/codex-worker.ts';
import {CodexRoleEvents} from '../../src/agents/codex-role-events.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

const root=resolve(process.argv[2]),directory=join(root,'invocation');
const json=file=>JSON.parse(readFileSync(file,'utf8')),hash=value=>createHash('sha256').update(value).digest('hex');
const invocation=json(join(directory,'invocation.json')),source=json(join(directory,'native-context-source.json'));
const baseline=json(join(root,'baseline.json')),origin=json(join(root,'source.json'));
assert.deepEqual(invocation.backend,{cli:'codex',model:testModel.modelId,reasoning:'low'});
assert.equal(invocation.nativeResume.session,source.session);assert.equal(source.session,origin.session);
assert.equal(source.start,baseline.historyBytes);
const bytes=readFileSync(source.path);
assert.equal(hash(bytes.subarray(0,baseline.historyBytes)),baseline.historyHash);
const rows=bytes.toString('utf8').trim().split('\n').map(JSON.parse);
const appended=bytes.subarray(source.start).toString('utf8').trim().split('\n').map(JSON.parse);
assert.equal(appended.some(row=>row.type==='response_item'&&row.payload.role==='developer'&&row.payload.content?.some((part,index)=>
 part.text===invocation.stdin&&row.payload.internal_chat_message_metadata_passthrough?.content_item_kinds?.[index]==='unknown')),false);
const events=readFileSync(join(directory,'codex-events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
const starts=events.filter(event=>event.method==='turn/started'&&event.params.threadId===source.session);assert.equal(starts.length,1);
const start=starts[0],turn=start.params.turn.id;
assert.notEqual(turn,baseline.oldTurn);
const completed=events.findLast(event=>event.method==='turn/completed'&&event.params.threadId===source.session)?.params.turn;
assert.equal(completed?.id,turn);assert.equal(completed.status,'completed');
const context=rows.findLast(row=>row.type==='turn_context'&&row.payload.turn_id===turn)?.payload;
assert.equal(context?.model,testModel.modelId);assert.equal(context.effort,'low');
assert.equal(roleResult(directory).message,origin.marker);
const canonical=rows.findLast(row=>row.type==='response_item'&&row.payload.role==='assistant'&&row.payload.phase==='final_answer'
 &&row.metadata?.client_authored===false&&row.metadata.retained_source?.complete===true&&row.metadata.retained_source.id?.turn_id===turn);
assert.ok(canonical);assert.equal(JSON.parse(canonical.payload.content.filter(part=>part.type==='output_text').map(part=>part.text).join('')).message,origin.marker);
let evidence;
const observer=codexInstructionJournal(source,{applicationAssignment:true,validate(){},publish:value=>{evidence=value;}});
observer.accept(start);observer.refresh();observer.close();
assert.ok(evidence);assert.equal(evidence.transport,'additionalContext');assert.equal(evidence.text,invocation.stdin);
assert.equal(evidence.turn,turn);assert.equal(evidence.source.sha256,hash(invocation.stdin));
assert.ok(evidence.source.offset>source.start);assert.ok(evidence.source.proofOffset>evidence.source.offset);
const {text,...instructions}=evidence;
const family=json(join(directory,'native-family.json'));assert.deepEqual(family.threads,[],'This replay qualifies the controlled standalone owner only');
const records=new Map(),output=[],role=new CodexRoleEvents(source.session,value=>output.push(value));
let replayed=0;
const connection={async request(method,params){
 if(method==='thread/list')return {data:[],nextCursor:null};
 assert.equal(method,'turn/start');assert.equal(++replayed,1);
 assert.deepEqual(params.additionalContext,{'herdr-factory-assignment':{kind:'application',value:invocation.stdin}});
 for(const event of events)role.accept(event);
 return {turn:{id:turn}};
}};
await collectCodexRole(connection,source.session,invocation.backend,role,(name,value)=>records.set(name,value),{id:invocation.id,prompt:invocation.stdin,source,resumed:true});
const projected=records.get('native-instruction-evidence');assert.equal(projected.status,'observed');
assert.equal(projected.source.sha256,instructions.source.sha256);assert.equal(projected.turn,turn);
assert.equal(output.length,1);assert.equal(JSON.parse(output[0].data.content).message,origin.marker);
const stopped=[];
for(const name of ['started','child','native-ui']){
 const row=json(join(directory,name+'.json')),role=name==='started'?'wrapper':'child',pid=row[role+'Pid'],identity=row[role+'Identity'];
 assert.notEqual(processIdentity(pid),identity);stopped.push({name,pid,identity});
}
assert.equal(inspectWorkerJob(invocation.id),-1);
const terminal=json(join(root,'terminal.json'));assert.equal(terminal.labels['factory-invocation'],invocation.id);assert.equal(terminal.state,'finished');
const core=process.env.HERDR_CORE_PATH??defaultHerdrCorePath();
let absent;
try{absent=JSON.parse(execFileSync(core,['get','--json',terminal.address],{encoding:'utf8',windowsHide:true,timeout:5000,stdio:'pipe'}));}
catch(error){assert.equal(error.status,3);absent=JSON.parse(error.stderr);}
assert.equal(absent.error?.kind,'not_found');
const git=(...args)=>execFileSync('git',args,{cwd:invocation.cwd,encoding:'utf8',windowsHide:true,timeout:5000}).trim();
assert.equal(git('rev-parse','HEAD'),baseline.head);assert.equal(git('status','--porcelain'),baseline.status);
const config=join(process.env.CODEX_HOME??join(homedir(),'.codex'),'config.toml');
assert.equal(existsSync(config)?hash(readFileSync(config)):'absent',baseline.providerConfigHash);
const usage=events.findLast(event=>event.method==='thread/tokenUsage/updated'&&event.params.threadId===source.session)?.params.tokenUsage;
const proof={root,invocation:invocation.id,session:source.session,turn,instructions,usage,model:testModel.modelId,reasoning:'low',
 replayModelTurnsStarted:0,observedNativeTurns:1,currentCollectorReplay:true,originalHistoryPrefixPreserved:true,noUnknownAssignmentCopy:true,
 sourcePreserved:true,userConfigPreserved:true,stopped,containmentAbsent:true,terminalRemoved:true,
 readerSourceSha256:hash(readFileSync(resolve('src/agents/codex-instructions.ts'))),
 collectorSourceSha256:hash(readFileSync(resolve('src/agents/codex-worker.ts'))),
 scope:'Retained actual worker resume with changed native application context and current-reader replay. Original failed assertion remains retained. No foreground refresh, Runner-selected recovery, Verifier resume, cutover or delivered application qualified.'};
writeFileSync(join(root,'application-resume-replay.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify(proof));
