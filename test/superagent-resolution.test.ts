import './require-harness.ts';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {recordOwnerHold} from '../src/superagent/superagent-actions.ts';
import {hashSuperagentToken,superagentDefaults} from '../src/superagent/superagent-queue.ts';
import {cliDouble,fixture} from './superagent-fixture.ts';

function claimedHold(t:TestContext){
  const {state,queue,superagents}=fixture(t),name='lookout',other='observer';
  const token=()=> 'sa_'+randomBytes(32).toString('base64url');
  const install=(name:string)=>{
    const secret=token();
    queue.installSuperagent({name,credential:randomUUID(),tokenHash:hashSuperagentToken(secret),tool:'codex',
      events:['needs-owner'],...superagentDefaults});
    return secret;
  };
  const secret=install(name),otherSecret=install(other);
  const run=cliDouble(state,{},secret,queue.state);
  const observe=(open:boolean)=>queue.observe({time:new Date().toISOString(),complete:true,active:['goal'],uncertain:[],candidates:open?[{
    key:'hold',stable:true,hold:'H1',holdType:'ticket',outcome:'outcome',
    event:{kind:'needs-owner',project:'sample',goal:'goal',ticket:'#42',reason:'A ticket needs a decision.'},
  }]:[]});
  observe(true);
  const id=superagents.snapshot().events[0]!.event.id;
  const command=(action:string,...args:string[])=>run(['superagent',action,id,...args],name);
  const waitArgs=(name:string)=>['watch','wait','--name',name,'--timeout','0','--no-detector-check'];
  const claim=command('claim');
  assert.equal(claim.status,0,claim.stderr);
  const input=join(state,'decision.json'),recheck=join(state,'recheck.json');
  writeFileSync(recheck,JSON.stringify({answer:'recheck',reason:'Check again.'}));
  writeFileSync(input,JSON.stringify({answer:'option-two',reason:'Use the other option.'}));
  const record=()=>recordOwnerHold(state,'goal','outcome','H1','ticket');
  const decision='Use the fixture format.';
  function resolve(recordAnswer=record()){
    recordAnswer('answer',decision);
    const log=superagents.log().find(row=>row.event===id&&row.result==='handled')!;
    return {actor:log.superagent,at:log.time,decision};
  }
  return {id,command,observe,record,resolve,input,recheck,
    wait:()=>run(waitArgs(name),name),waitAsOther:()=>cliDouble(state,{},otherSecret,queue.state)(waitArgs(other),other)};
}

test('answer, recheck and complete report who resolved a claimed hold',t=>{
  const {command,input,recheck,record,resolve,observe}=claimedHold(t);
  const recordAnswer=record();
  const inFlight=command('answer',input);
  assert.equal(inFlight.status,1,inFlight.stdout);
  assert.match(inFlight.stderr,/This event is being handled by owner since /);
  observe(false);
  const resolution=resolve(recordAnswer);
  for(const [action,...args] of [['answer',input],['answer',recheck],['complete','--reason','Checked.']] as const){
    const result=command(action,...args);
    assert.equal(result.status,1,result.stdout);
    assert.ok(result.stderr.includes(`Already resolved by ${resolution.actor} at ${resolution.at}: ${resolution.decision}`),result.stderr);
  }
});

test('a handled hold brief gives the resolver, time and decision',t=>{
  const {command,resolve}=claimedHold(t);
  const resolution=resolve();
  const brief=command('brief','--json');
  assert.equal(brief.status,0,brief.stderr);
  const report=JSON.parse(brief.stdout);
  assert.equal(report.handled,true);
  assert.deepEqual(report.resolution,resolution);
});

test('a completed scheduled event brief gives the resolver, time and reason',t=>{
  const {state,queue,superagents}=fixture(t),name='lookout',now=Date.now()-1000;
  const secret='sa_'+randomBytes(32).toString('base64url');
  queue.installSuperagent({name,credential:randomUUID(),tokenHash:hashSuperagentToken(secret),tool:'codex',
    events:['scheduled'],...superagentDefaults},now);
  superagents.addSchedule({name:'fixture',registration:name,at:new Date(now+1000).toISOString()},now);
  queue.tickSuperagent(now+1000);
  const run=cliDouble(state,{},secret,queue.state);
  const notice=run(['watch','wait','--name',name,'--timeout','0','--no-detector-check'],name);
  assert.equal(notice.status,0,notice.stderr);
  const {id,kind}=JSON.parse(notice.stdout);
  assert.equal(kind,'scheduled');
  const command=(action:string,...args:string[])=>run(['superagent',action,id,...args],name);
  const claim=command('claim');
  assert.equal(claim.status,0,claim.stderr);
  const decision='Reviewed the scheduled report.';
  const complete=command('complete','--reason',decision);
  assert.equal(complete.status,0,complete.stderr);
  const brief=command('brief','--json');
  assert.equal(brief.status,0,brief.stderr);
  const report=JSON.parse(brief.stdout);
  const audit=superagents.log().find(row=>row.event===id&&row.result==='handled')!;
  assert.equal(report.handled,true);
  assert.deepEqual(report.resolution,{actor:name,at:audit.time,decision});
});

test('only the displaced claimant receives the resolution once through watch wait',t=>{
  const {id,wait,waitAsOther,record,resolve,observe}=claimedHold(t);
  const recordAnswer=record();
  observe(false);
  const resolution=resolve(recordAnswer);
  resolve(recordAnswer);
  const notice=wait();
  assert.equal(notice.status,0,notice.stderr);
  const {kind,relatedEvent,reason,note,resolution:reported}=JSON.parse(notice.stdout);
  assert.deepEqual({kind,relatedEvent,reason,note},{kind:'hold-resolved',relatedEvent:id,reason:'Hold resolved by owner.',
    note:'Stop work on the resolved hold and end this turn.'});
  assert.deepEqual(reported,resolution);
  for(const result of [wait(),waitAsOther()]){
    assert.equal(result.status,0,result.stderr);
    assert.equal(result.stdout.trim(),'');
  }
});
