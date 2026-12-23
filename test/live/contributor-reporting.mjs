// Attach only the foreground to an existing contributor fixture; its driver owns execution.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,mkdirSync,copyFileSync,existsSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout} from 'node:timers/promises';
import {FactoryStore,RUNNER_PROTOCOL} from '../../dist/src/store.js';
import {HerdrAdapter} from '../../dist/src/agents/herdr.js';
import {relayWorkerReports} from '../../dist/src/frontend/native-notifications.js';
import {rejectedQualityReport} from './contributor-quality.mjs';
import {assertTestPreferences,assertTestModelTree,requireTestModelSupport,installTestDelegatePolicy} from './model-policy.ts';
import {defaultHerdrCorePath} from '../../src/agents/herdr-core-path.ts';

assert.ok(process.argv[2],'Supply the existing contributor fixture');
const root=resolve(process.argv[2]),control=JSON.parse(readFileSync(join(root,'control.json'),'utf8'));
assert.equal(resolve(control.root),root);
const store=new FactoryStore(join(control.state,'factory.sqlite')),project=store.project(control.project);
assertTestPreferences(project.modelPreferences);await requireTestModelSupport();
assert.ok(store.runnerIsAlive(),'The existing driver must still own execution');
const runnerOwner=store.runnerOwner();
assert.ok(runnerOwner.protocol>=RUNNER_PROTOCOL,'Do not replace an older active driver to attach reporting');
assert.equal(store.nativeFrontends(project.id).length,0,'Preserve any existing foreground');
const before=store.get(control.job);
assert.ok(['Working','Verifying','Waiting'].includes(before.phase),'Observe an unfinished team, not a completed fixture');
const reconnect=process.argv.includes('--reconnect');
const home=join(root,'reporting-copilot');
if(!existsSync(home)){
  mkdirSync(home);copyFileSync(join(process.env.USERPROFILE,'.copilot/config.json'),join(home,'config.json'));
}
installTestDelegatePolicy(home,root);
const config=join(root,'reporting-project.json'),launcher=join(root,'reporting-launch.mjs');
writeFileSync(config,JSON.stringify(project));
writeFileSync(launcher,`process.env.COPILOT_HOME=${JSON.stringify(home)};process.env.HERDR_APP_PATH=${JSON.stringify(join(root,'no-desktop.exe'))};await import(${JSON.stringify(new URL('../../dist/src/cli.js',import.meta.url).href)});`);
const run=promisify(execFile),hc=async(...args)=>JSON.parse((await run(defaultHerdrCorePath(),args,
  {windowsHide:true,timeout:15000,maxBuffer:4*1024*1024})).stdout);
const current=()=>store.intake(control.intake);
let terminal;
let reconnectEvidence;
const team=()=>[store.get(control.job),...store.descendants(control.job)];
const activeMember=async()=>{
  for(const job of team())if(job.invocation?.handle&&['developer','verifier'].includes(job.invocation.kind)
    &&(await new HerdrAdapter().observe(job.invocation.handle)).state==='running')return job;
};
const observedQuality=[];
const wait=async(check)=>{while(!await check()){
  for(const job of [store.get(control.job),...store.descendants(control.job)])
    if(job.invocation?.kind==='quality'||job.quality)observedQuality.push({job:job.id,candidate:job.candidate,quality:job.quality,invocation:job.invocation?.kind==='quality'?job.invocation.spec.id:undefined});
  assert.notEqual((await hc('get','--json',terminal.address)).state,'finished','Foreground exited before reporting completed');
  await setTimeout(300);
}};
const journal=()=>readFileSync(join(home,'session-state',current().native.session,'events.jsonl'),'utf8').split('\n').filter(Boolean).map(JSON.parse);
const reports=()=>journal().filter(e=>['session.info','session.warning'].includes(e.type)).map(e=>e.data.message??'');
try{
  terminal=await hc('run','--json','--bg','--no-parent','--cwd',control.repo,process.execPath,launcher,
    'chat',config,control.intake,'--native','--state',control.state);
  writeFileSync(join(root,'reporting-control.json'),JSON.stringify({root,home,terminal:terminal.address}));
  console.log(JSON.stringify({root,terminal:terminal.address}));
  await wait(async()=>current().native?.input?.completed&&(await hc('get','--json',terminal.address)).status?.state==='idle');
  assert.deepEqual(store.runnerOwner(),runnerOwner,'Foreground attachment must preserve the existing runner');
  const owner=store.get(control.job);
  let active;
  await wait(async()=>{active=await activeMember();return !!active;});
  const histories=new Map([owner,...store.descendants(owner.id)].map(job=>[job.id,store.history(job.id).length]));
  const beforeQuestion=journal().length;
  const prompt='What is the team doing now, which methods are in use, and what has actually been verified? Status only; keep the existing work going.';
  await hc('send','--json','--force',terminal.address,prompt);
  await wait(()=>current().native?.input?.prompt===prompt&&current().native.input.completed);
  const statusEvents=()=>journal().slice(beforeQuestion).filter(e=>e.type==='assistant.message'&&!e.agentId&&e.data.content);
  await wait(async()=>statusEvents().length>0
    &&journal().slice(beforeQuestion).some(event=>event.type==='assistant.turn_end'&&!event.agentId)
    &&(await hc('get','--json',terminal.address)).status?.state==='idle');
  assert.equal(store.get(owner.id).generation,owner.generation,'Status must preserve owner generation');
  for(const [id,length]of histories)
    assert.ok(store.history(id).slice(length).every(e=>!/(amend|pause|cancel|control-request)/.test(e.type)),
      'A status question must not issue controls to the owner or descendants');
  const activeAfter=store.get(active.id);
  assert.ok(activeAfter.invocation?.spec.id===active.invocation.spec.id
    ||activeAfter.development?.some(d=>d.invocation===active.invocation.spec.id)
    ||activeAfter.verification?.invocation===active.invocation.spec.id,'Status must preserve or naturally collect the current invocation');
  const answer=statusEvents().at(-1).data.content;
  if(reconnect){
    let survivor;
    await wait(async()=>{
      assert.notEqual(store.get(control.job).phase,'Delivered','Reconnect requires an active team');
      if(store.descendants(control.job).length<2)return false;
      survivor=await activeMember();return !!survivor;
    });
    const retained=team(),session=current().native.session,history=journal(),reportCount=reports().length;
    const lengths=new Map(retained.map(job=>[job.id,store.history(job.id).length]));
    const expected=new Map(retained.map(job=>[job.id,new Set()])),reportSnapshots=[];
    const captureExpected=async()=>{
      const sample={at:new Date().toISOString(),jobs:team().map(job=>({id:job.id,phase:job.phase,candidate:job.candidate,invocation:job.invocation?.spec.id})),messages:[]};
      await relayWorkerReports(store,control.intake,new Map(),async message=>{
        const matching=retained.filter(job=>message.includes(job.id.slice(0,8)));
        if(matching.length)sample.messages.push(message);
        for(const job of matching)expected.get(job.id).add(message);
      });
      const previous=reportSnapshots.at(-1);
      if(!previous||JSON.stringify([previous.jobs,previous.messages])!==JSON.stringify([sample.jobs,sample.messages]))reportSnapshots.push(sample);
    };
    await captureExpected();
    const closedTerminal=terminal.address;
    await hc('kill','--json',closedTerminal);
    assert.equal((await hc('get','--json',closedTerminal)).state,'finished');
    assert.equal((await new HerdrAdapter().observe(survivor.invocation.handle)).state,'running',
      'An actual durable worker must survive foreground closure');
    terminal=await hc('run','--json','--bg','--no-parent','--cwd',control.repo,process.execPath,launcher,
      'chat',config,control.intake,'--native','--state',control.state);
    writeFileSync(join(root,'reporting-control.json'),JSON.stringify({root,home,terminal:terminal.address,closedTerminal}));
    await wait(async()=>{
      await captureExpected();
      return current().native?.input?.completed&&(await hc('get','--json',terminal.address)).status?.state==='idle'
        &&retained.every(job=>reports().slice(reportCount).some(message=>expected.get(job.id).has(message)));
    });
    assert.equal(current().native.session,session,'Reconnect must preserve the conversation identity');
    assert.deepEqual(journal().slice(0,history.length),history,'Reconnect must preserve prior messages');
    assert.deepEqual(store.runnerOwner(),runnerOwner,'Reconnect must preserve the driver');
    for(const message of reports().slice(reportCount))for(const job of retained)if(message.includes(job.id.slice(0,8)))
      assert.ok(expected.get(job.id).has(message),'Reconnect must not replay obsolete assignment notifications');
    for(const job of retained){
      assert.equal(store.get(job.id).generation,job.generation,'Reconnect must preserve assignment generations');
      assert.ok(store.history(job.id).slice(lengths.get(job.id)).every(event=>!/(amend|pause|cancel|control-request)/.test(event.type)),
        'Reconnect must not control the team');
    }
    const survivorAfter=store.get(survivor.id),invocation=survivor.invocation.spec.id;
    assert.ok(survivorAfter.invocation?.spec.id===invocation
      ||survivorAfter.development?.some(record=>record.invocation===invocation)
      ||survivorAfter.verification?.invocation===invocation,
      'Reconnect must retain or naturally collect the exact surviving invocation');
    assert.ok(store.history(survivor.id).slice(lengths.get(survivor.id)).every(event=>
      event.details?.invocation!==invocation||!/(interrupt|timeout|launch-failed)/.test(event.type)),
      'Reconnect must not interrupt and replace the surviving invocation');
    reconnectEvidence={session,closedTerminal,reopenedTerminal:terminal.address,
      survivingAssignment:survivor.id,survivingInvocation:survivor.invocation.spec.id,
      retainedEventCount:history.length,assignments:retained.map(job=>({id:job.id,generation:job.generation})),
      reports:reports().slice(reportCount),reportSnapshots};
    writeFileSync(join(root,'active-reconnect-evidence.json'),JSON.stringify(reconnectEvidence,null,2));
  }
  await wait(()=>store.get(control.job).phase==='Delivered');
  await wait(()=>reports().some(message=>message.includes('Delivered')&&message.includes(store.get(control.job).deliveredCommit)));
  const messages=reports(),jobs=[store.get(control.job),...store.descendants(control.job)];
  assert.equal(new Set(jobs.map(job=>job.id.slice(0,8))).size,jobs.length);
  for(const job of jobs)assert.ok(messages.some(message=>message.includes(job.id.slice(0,8))&&message.includes(job.candidate)),
    'Main conversation must identify each actual assignment and its returned candidate');
  assert.ok(messages.some(message=>/Guidance supplied:.*(?:implement|tdd|code-review)/.test(message)),'Main conversation must identify supplied engineering methods');
  assert.ok(messages.some(message=>message.startsWith('Quality measurement')&&observedQuality.some(sample=>
    sample.candidate&&message.includes(sample.job.slice(0,8))&&message.includes(sample.candidate))),
    'Quality notification must match observed measurement activity or retained candidate-bound evidence');
  let qualityRepairEvidence;
  if(control.combinedQuality){
    const delivered=store.get(control.job),history=store.history(control.job);
    const rejection=history.find(event=>event.type==='quality-rejected'&&event.details.feedback?.some(finding=>
      finding.includes('Structural duplication')&&finding.includes('alpha.py')&&finding.includes('beta.py')));
    assert.ok(rejection,'Seeded combined duplication must actually fail');
    const repairIndex=messages.findIndex(message=>message.includes(delivered.id.slice(0,8))&&message.includes('Structural duplication')
      &&message.includes('alpha.py')&&message.includes('beta.py')&&/repair/i.test(message));
    assert.ok(repairIndex>=0,'The main conversation must report the actual duplication repair');
    const measuredIndex=messages.findIndex((message,index)=>index>repairIndex&&message.startsWith('Quality measurement')
      &&message.includes(delivered.id.slice(0,8))&&message.includes(delivered.deliveredCommit));
    assert.ok(measuredIndex>repairIndex,'The repaired candidate must receive a fresh visible measurement');
    const deliveredIndex=messages.findIndex((message,index)=>index>measuredIndex&&message.includes('Delivered')&&message.includes(delivered.deliveredCommit));
    assert.ok(deliveredIndex>measuredIndex,'Verified delivery must follow repair and fresh measurement');
    const rejectedReport=rejectedQualityReport(rejection);assert.equal(rejectedReport.status,'failed');
    qualityRepairEvidence={rejected:rejectedReport.candidate,repaired:delivered.deliveredCommit,
      rejectionDirectory:rejection.details.directory,messages:[messages[repairIndex],messages[measuredIndex],messages[deliveredIndex]]};
  }
  assertTestModelTree(root);
  await hc('kill','--json',terminal.address);
  assert.equal((await hc('get','--json',terminal.address)).state,'finished');
  writeFileSync(join(root,'reporting-proof.json'),JSON.stringify({root,session:current().native.session,answer,
    statusInvocation:active.invocation.spec.id,statusAssignment:active.id,reconnectEvidence,commit:store.get(control.job).deliveredCommit,messages,
    assignments:jobs.map(j=>({id:j.id,phase:j.phase,candidate:j.candidate})),observedQuality,qualityRepairEvidence,
    scope:'Foreground status and multi-contributor completion reporting; existing driver retains execution authority.'},null,2));
  console.log('PROOF '+join(root,'reporting-proof.json'));
}finally{
  if(terminal&&(await hc('get','--json',terminal.address)).state!=='finished')await hc('kill','--json',terminal.address);
  store.close();
}
