import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {realpathSync,readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import type {Invocation} from '../../src/agents/herdr.ts';
import type {CopilotTestPolicy} from './copilot-test-policy.ts';
import {assertTestLaunch,assertTestModelEvents} from './model-policy.ts';
import {processIdentity} from '../../src/platform/process-identity.ts';
import {inspectWorkerJob} from '../../src/platform/windows-job.ts';

/** Test-only role boundary; ordinary configured checks never start a model. */
export function assertCopilotCodingInvocation(invocation:Invocation,policy:Pick<CopilotTestPolicy,'executable'|'policyRoot'>){
 if(!invocation.nativeCopilot&&!invocation.backend&&!invocation.backendCommand&&!invocation.agent)return;
 assert.equal(invocation.nativeCopilot,true,'Model-backed coding tests require the configured native Copilot boundary');
 assertTestLaunch(invocation.args);
 assert.deepEqual(invocation.backend,{cli:'copilot',model:testModel.modelId,reasoning:'low'});
 assert.deepEqual(invocation.backendCommand?.args,['--no-auto-update','--plugin-dir',join(policy.policyRoot,'test-model-policy')]);
 assert.deepEqual(invocation.args.slice(0,invocation.backendCommand.args.length),invocation.backendCommand.args,
  'Actual native arguments must load the captured test policy');
 const canonical=(path:string)=>{const value=realpathSync.native(path);return process.platform==='win32'?value.toLowerCase():value;};
 assert.equal(canonical(invocation.executable),canonical(policy.executable));
 assert.equal(canonical(invocation.backendCommand!.executable),canonical(policy.executable));
}

/** A stopped pre-checkpoint attempt is retained separately, never called a passing inference run. */
export function assertStoppedCopilotAttempt(directory:string,policy:Pick<CopilotTestPolicy,'executable'|'policyRoot'|'home'>,
 proof:{id:string;session:string;journalLength:number;journalHash:string}){
 const json=(path:string)=>JSON.parse(readFileSync(path,'utf8')),spec=json(join(directory,'invocation.json')) as Invocation;
 assertCopilotCodingInvocation(spec,policy);assert.equal(spec.id,proof.id);assert.equal(spec.nativeResume?.provider,'copilot');
 assert.equal(spec.nativeResume?.session,proof.session);assert.equal(inspectWorkerJob(spec.id),-1);
 assert.equal(existsSync(join(directory,'native-checkpoint.json')),false);assert.equal(existsSync(join(directory,'native-session.json')),false);
 assert.equal(readFileSync(join(directory,'stdout.log'),'utf8'),'');
 const started=json(join(directory,'started.json'));
 for(const [file,kind] of [['started.json','wrapper'],['child.json','child']]){
  const owner=json(join(directory,file!));assert.equal(owner.id,spec.id);
  assert.ok(Number.isSafeInteger(owner[kind!+'Pid'])&&/^\d+$/.test(owner[kind!+'Identity']));
  assert.notEqual(processIdentity(owner[kind!+'Pid']),owner[kind!+'Identity']);
 }
 const expected=realpathSync.native(join(policy.home,'session-state',proof.session,'events.jsonl')).toLowerCase();
 assert.equal(realpathSync.native(spec.nativeResume!.path).toLowerCase(),expected);
 const bytes=readFileSync(spec.nativeResume!.path);assert.ok(Number.isSafeInteger(proof.journalLength)&&proof.journalLength>0&&proof.journalLength<=bytes.length);
 const prefix=bytes.subarray(0,proof.journalLength);assert.equal(createHash('sha256').update(prefix).digest('hex'),proof.journalHash);
 const events=prefix.toString('utf8').trim().split('\n').map(line=>JSON.parse(line));assertTestModelEvents(events);
 const starts=events.filter(event=>event.type==='session.start'&&!event.agentId);assert.equal(starts.length,1);
 assert.equal(starts[0].data.sessionId,proof.session);
 assert.equal(realpathSync.native(starts[0].data.context.cwd).toLowerCase(),realpathSync.native(spec.cwd).toLowerCase());
 const began=Date.parse(started.startedAt);assert.ok(Number.isFinite(began));
 assert.ok(events.every(event=>Number.isFinite(Date.parse(event.timestamp))&&Date.parse(event.timestamp)<began));
 const all=bytes.toString('utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.ok(!all.some(event=>event.type==='user.message'&&event.data?.content?.includes(spec.id)),'No assignment request for the excluded attempt may be present');
}
