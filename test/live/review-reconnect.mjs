// Reopen an already completed autonomous-review fixture without rerunning its work.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout} from 'node:timers/promises';
import {FactoryStore} from '../../dist/src/store.js';
import {GitDelivery} from '../../dist/src/project/git.js';
import {verifiedResult} from '../../dist/src/work/assignment-result.js';
import {assertTestPreferences,assertTestModelTree,requireTestModelSupport,installTestDelegatePolicy} from './model-policy.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

assert.ok(process.argv[2],'Supply a completed autonomous-review fixture directory');
const root=resolve(process.argv[2]),control=JSON.parse(readFileSync(join(root,'control.json'),'utf8'));
assert.equal(resolve(control.root),root);
const proof=JSON.parse(readFileSync(join(root,'durable-proof.json'),'utf8'));
const project=JSON.parse(readFileSync(join(root,'project.json'),'utf8'));
assertTestPreferences(project.modelPreferences);assertTestModelTree(root);
await requireTestModelSupport();
const store=new FactoryStore(join(control.state,'factory.sqlite')),git=new GitDelivery();
const run=promisify(execFile),hc=async(...args)=>JSON.parse((await run(defaultHerdrCorePath(),args,
  {windowsHide:true,timeout:15000,maxBuffer:4*1024*1024})).stdout);
const current=()=>store.intake(control.intake);
const jobs=()=>store.conversationAssignments(current());
const session=current().native.session;
const journal=()=>readFileSync(join(control.home,'session-state',session,'events.jsonl'),'utf8')
  .split('\n').filter(Boolean).map(JSON.parse);
const reports=()=>journal().filter(event=>['session.info','session.warning'].includes(event.type)).map(event=>event.data.message??'');
let terminal,failure,stopped=false;
try{
  assert.equal(store.goalStatus(control.intake).phase,'Completed','Observe the existing run until completed; do not replace active work');
  assert.equal((await hc('get','--json',control.terminal)).state,'finished','The original fixture must finish its cleanup before reconnect');
  installTestDelegatePolicy(control.home,root);
  const before=jobs();
  assert.ok(before.length&&before.filter(job=>job.phase!=='Cancelled').every(job=>job.effect==='result'&&verifiedResult(job)));
  const retained=JSON.stringify(before),native=current().native.delegations;
  const history=journal(),oldEvents=history.length,oldReports=reports().length;
  terminal=await hc('run','--json','--bg','--no-parent','--cwd',control.repo,process.execPath,join(root,'launch.mjs'),
    'chat',join(root,'project.json'),control.intake,'--native','--state',control.state);
  console.log(JSON.stringify({root,reopened:terminal.address}));
  const deadline=Date.now()+360000;
  while(true){
    const observed=await hc('get','--json',terminal.address);
    assert.notEqual(observed.state,'finished','Reopened foreground exited before reporting retained results');
    assert.equal(current().native.session,session,'Reopening must preserve the native conversation identity');
    const messages=reports().slice(oldReports);
    const reported=before.filter(job=>job.phase==='Completed').every(job=>messages.some(message=>message.includes(job.result.fingerprint)
      &&message.includes('Completed.')&&message.includes(job.result.summary)&&message.includes(job.verification.directory)));
    if(reported&&current().native.input?.completed&&observed.status?.state==='idle')break;
    assert.ok(Date.now()<deadline,'Reopened conversation did not report completed durable results');
    await setTimeout(300);
  }
  assert.equal(JSON.stringify(jobs()),retained,'Reopening must preserve completed assignments and verification evidence');
  assert.deepEqual(journal().slice(0,oldEvents),history,'Reopening must preserve the existing conversation history');
  assert.deepEqual(current().native.delegations,native,'Reopening must not repeat native review delegates');
  assert.equal(journal().slice(oldEvents).filter(event=>event.type==='subagent.started').length,0);
  assert.equal(await git.command(control.repo,'rev-parse','HEAD'),proof.candidate);
  assert.equal(await git.command(control.repo,'status','--porcelain'),'');
  assertTestModelTree(root);
  await hc('kill','--json',terminal.address);
  assert.equal((await hc('get','--json',terminal.address)).state,'finished');
  stopped=true;
  writeFileSync(join(root,'reconnect-proof.json'),JSON.stringify({root,session,retainedEventCount:oldEvents,candidate:proof.candidate,assignments:before.map(job=>job.id),
    reports:reports().slice(oldReports),sourceUnchanged:true,assignmentsUnchanged:true,terminalStopped:true,
    scope:'Completed durable review foreground reconnect; no replayed assignment or native delegate.'},null,2));
  console.log('PROOF '+join(root,'reconnect-proof.json'));
}catch(error){failure=error;throw error;}finally{
  try{
    if(terminal&&!stopped){
      await hc('kill','--json',terminal.address);
      assert.equal((await hc('get','--json',terminal.address)).state,'finished','Owned reconnect terminal must stop after failure');
    }
  }catch(error){
    if(failure)throw new AggregateError([failure,error],'Reconnect check failed and terminal cleanup could not be verified');
    throw error;
  }finally{store.close();}
}
