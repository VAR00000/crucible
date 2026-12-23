// Model-free audit of retained native wake evidence, preserving a failed harness assertion.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdtempSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {DatabaseSync,backup} from 'node:sqlite';
import {FactoryStore} from '../../src/store.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';
import {reconcileCopilotReports} from '../../src/agents/copilot-reports.ts';
import {assertCopilotTestPolicy} from './copilot-test-policy.ts';
import {assertTestModelEvents} from './model-policy.ts';
import {copilotForegroundUsage} from './copilot-foreground-evidence.ts';

const flag=process.argv.indexOf('--fixture');assert.ok(flag>=0,'Supply the retained guarded wake fixture');
const root=resolve(process.argv[flag+1]),json=file=>JSON.parse(readFileSync(file,'utf8'));
const control=json(join(root,'control.json')),cleanup=json(join(root,'cleanup.json')),owner=json(join(root,'owner.json'));
assertCopilotTestPolicy(control.policy);assert.equal(cleanup.processesStopped,true);assert.equal(cleanup.kernelAbsent,true);
assert.notEqual(processIdentity(owner.pid),owner.identity);assert.equal(inspectWorkerJob(owner.job),-1);
const database=join(control.state,'factory.sqlite'),before=createHash('sha256').update(readFileSync(database)).digest('hex');
const source=new DatabaseSync(database,{readOnly:true}),replay=join(mkdtempSync(join(tmpdir(),'hf-wake-replay-')),'factory.sqlite');
try{await backup(source,replay);}finally{source.close();}
const store=new FactoryStore(replay);
try{
 const intake=store.intake(control.intake),native=intake.native,report=native.workflowReports.pending;
 const journal=join(control.policy.home,'session-state',native.session,'events.jsonl');
 const events=readFileSync(journal,'utf8').split('\n').flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
 assertTestModelEvents(events);
 const admissions=events.filter(event=>event.type==='user.message'&&event.data?.source==='system'&&event.data?.messageId===report.message&&event.data?.content===report.prompt);
 assert.equal(admissions.length,1);
 assert.ok(events.some(event=>event.type==='assistant.message'&&!event.agentId&&event.data?.originatingMessageId===report.message&&event.data?.content&&!event.data?.toolRequests?.length));
 assert.equal(events.filter(event=>event.type==='user.message'&&(!event.data?.source||event.data.source==='user')).length,1,'No new human message may trigger the report');
 assert.equal(native.input.kind,'bootstrap');assert.equal(store.get(control.job).phase,'Waiting');
 // Rebuild only the disconnected report state in a disposable database. The
 // actual stopped native fixture, failed assertion and source journal are immutable.
 store.updateIntake(intake.id,intake.revision,{native:{...native,owner:{pid:process.pid,identity:processIdentity(process.pid),token:report.owner},
  workflowReports:{...native.workflowReports,pending:{...report,status:'accepted',answered:false,finalTurn:undefined}}}});
 await reconcileCopilotReports(store,intake.id,{sessionId:native.session,log:async()=>{},getEvents:async()=>events});
 assert.equal(store.intake(intake.id).native.workflowReports.pending.status,'processed');
 const proof={session:native.session,report:report.id,message:report.message,systemAdmission:true,humanInputPreserved:true,
  currentParserReplay:true,cleanup,usage:copilotForegroundUsage(events),nativeSource:control.source,
  parserSource:createHash('sha256').update(readFileSync(resolve('src/agents/copilot-reports.ts'))).digest('hex'),
  limitation:'Native wake succeeded; original fixture assertion required omitted clientTurnId metadata and remains failed. Final pinned-format reconciliation is qualified by model-free retained replay, not a repeated inference run. Worker return was simulated; no full provider parity claim.'};
 writeFileSync(join(root,'replay-audit.json'),JSON.stringify(proof,null,2));console.log(JSON.stringify({audit:join(root,'replay-audit.json'),usage:proof.usage}));
}finally{store.close();}
assert.equal(createHash('sha256').update(readFileSync(database)).digest('hex'),before,'Retained native database changed during replay');
