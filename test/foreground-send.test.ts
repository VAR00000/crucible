import './require-harness.ts';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {appendFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,rmSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test,type TestContext} from 'node:test';
import {drainCopilotInbox,foregroundSendInbox} from '../src/superagent/copilot-chat.ts';
import {sendClaudeForeground,sendCopilotForeground,sendForeground} from '../src/superagent/foreground-send.ts';
import {processIdentity} from '../src/platform/process-identity.ts';
import {FactoryStore} from '../src/store.ts';

function fixture(t:TestContext,cli:'copilot'|'claude'|'codex'){
  const state=mkdtempSync(join(tmpdir(),'crucible-send-')),home=join(state,'copilot-home'),session=randomUUID();
  const previous=process.env.COPILOT_HOME;
  process.env.COPILOT_HOME=home;
  const store=new FactoryStore(join(state,'factory.sqlite'));
  t.after(()=>{
    store.close();
    if(previous===undefined)delete process.env.COPILOT_HOME;else process.env.COPILOT_HOME=previous;
    rmSync(state,{recursive:true,force:true,maxRetries:5});
  });
  store.registerProject({id:'p',repo:state,target:'main',checks:[]});
  const identity=processIdentity(process.pid)!;
  const owner={pid:process.pid,identity,token:randomUUID(),terminal:'pane',inputReady:true,
    ...(cli==='claude'?{childPid:process.pid,childIdentity:identity}:{})};
  const intake=store.createNativeIntake('p',{session,owner,backend:{cli,model:'model-free',reasoning:'low'}});
  const journal=join(home,'session-state',session,'events.jsonl');
  mkdirSync(join(journal,'..'),{recursive:true});
  appendFileSync(journal,JSON.stringify({type:'session.start',data:{sessionId:session}})+'\n');
  const request={intake:intake.id,session,id:randomUUID(),text:'Please also cover\nthe second case.'};
  const control=(kind?:'pause')=>{const current=store.intake(intake.id);
    store.updateIntake(intake.id,current.revision,{native:{...current.native!,temporalControl:kind?{input:'fixture',kind}:undefined}});};
  return {state,store,intake,session,journal,request,control};
}

/** Stands in for the foreground's Copilot CLI extension: it takes each request and records the session's user.message. */
function foreground(state:string,intake:string,journal:string,{refuse=false}={}){
  const sent:{id:string;text:string}[]=[];
  let running=true;
  const loop=(async()=>{
    while(running){
      await drainCopilotInbox(foregroundSendInbox(state,intake),async request=>{
        if(refuse)throw Error('The session is closing');
        sent.push(request);
        appendFileSync(journal,JSON.stringify({type:'user.message',data:{content:request.text,messageId:'message-'+sent.length,clientTurnId:request.id}})+'\n');
        return 'message-'+sent.length;
      });
      await delay(10);
    }
  })();
  return {sent,stop:async()=>{running=false;await loop;}};
}

test('send reaches a Copilot CLI foreground once per request ID and confirms it from the session journal (#786)',async t=>{
  const {state,intake,journal,request}=fixture(t,'copilot');
  const extension=foreground(state,intake.id,journal);
  t.after(()=>extension.stop());
  assert.deepEqual(await sendForeground(state,request),{id:request.id,session:request.session,status:'accepted',item:'message-1',turn:request.id});
  // Repeating the request ID reports the same receipt and never sends again.
  assert.deepEqual(await sendCopilotForeground(state,request,500,10),{id:request.id,session:request.session,status:'accepted',item:'message-1',turn:request.id});
  assert.equal(extension.sent.length,1);
  assert.deepEqual(extension.sent[0],{id:request.id,text:request.text});
  await assert.rejects(sendCopilotForeground(state,{...request,text:'other'},500,10),/bound to a different send/);
  assert.deepEqual(readdirSync(foregroundSendInbox(state,intake.id)),[]);
});

test('a Copilot CLI foreground that does not take or refuses a message leaves the request ID free (#786)',async t=>{
  const {state,intake,journal,request,control}=fixture(t,'copilot');
  const idle=await sendCopilotForeground(state,request,200,10);
  assert.equal(idle.status,'pending');
  assert.match((idle as {reason:string}).reason,/did not take the message/);
  assert.equal(existsSync(join(foregroundSendInbox(state,intake.id),request.id+'.json')),false,'the request was withdrawn');
  const refusing=foreground(state,intake.id,journal,{refuse:true});
  const refused=await sendCopilotForeground(state,request,2000,10);
  await refusing.stop();
  assert.equal(refused.status,'pending');
  assert.match((refused as {reason:string}).reason,/refused the message: The session is closing/);
  control('pause');
  assert.deepEqual(await sendCopilotForeground(state,request,200,10),{id:request.id,session:request.session,status:'pending',reason:'The Factory foreground is on hold.'});
  control();
  const extension=foreground(state,intake.id,journal);
  t.after(()=>extension.stop());
  assert.equal((await sendCopilotForeground(state,request,2000,10)).status,'accepted');
  // Another session ID is not this foreground.
  const other={...request,id:randomUUID(),session:randomUUID()};
  assert.deepEqual(await sendCopilotForeground(state,other,200,10),{id:other.id,session:other.session,status:'pending',reason:'The requested foreground is unavailable.'});
});

test('send reaches a Claude Code foreground by its current session name and keeps the request ID bound (#786)',async t=>{
  const {state,request,session,store,intake}=fixture(t,'claude');
  const sends:{name:string;text:string;id?:string}[]=[];
  let failure:string|undefined;
  const options={send:async(name:string,text:string,_signal:AbortSignal,id?:string)=>{sends.push({name,text,id});return failure;},
    lookup:async()=>[{id:session,name:'Orchestrator · renamed'}]};
  // A failure before SendMessage ran frees the request ID.
  failure='Claude Code session Orchestrator · renamed not found.';
  assert.deepEqual(await sendClaudeForeground(state,request,5000,options),{id:request.id,session,status:'pending',reason:failure});
  failure=undefined;
  assert.deepEqual(await sendClaudeForeground(state,request,5000,options),{id:request.id,session,status:'accepted'});
  assert.deepEqual(await sendClaudeForeground(state,request,5000,options),{id:request.id,session,status:'accepted'});
  assert.deepEqual(sends.map(item=>item.name),['Orchestrator · renamed','Orchestrator · renamed']);
  assert.equal(sends[1]!.text,request.text);
  // A held message can arrive once approved, and an unconfirmed one may have arrived, so their IDs never send again.
  for(const outcome of ['Message held by permission mode.','Claude Code did not confirm delivery.','Chat send timed out or stopped.']){
    const bound={...request,id:randomUUID()};
    failure=outcome;
    const first=await sendClaudeForeground(state,bound,5000,options);
    assert.equal(first.status,'timed-out',outcome);
    assert.match((first as {reason:string}).reason,/may still arrive/);
    failure=undefined;
    assert.equal((await sendClaudeForeground(state,bound,5000,options)).status,'timed-out',outcome);
  }
  assert.equal(sends.length,5);
  const unlisted=await sendClaudeForeground(state,{...request,id:randomUUID()},5000,{...options,lookup:async()=>[]});
  assert.match((unlisted as {reason:string}).reason,/listing does not show the foreground/);
  // The foreground's own Claude Code process must still run.
  const current=store.intake(intake.id);
  store.updateIntake(intake.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,childIdentity:'1'}}});
  assert.match((await sendClaudeForeground(state,{...request,id:randomUUID()},5000,options) as {reason:string}).reason,/foreground is unavailable/);
});

test('a Copilot send claim that never wrote its request frees the ID once stale (#786)',async t=>{
  const {state,request}=fixture(t,'copilot');
  const claim=join(state,'native','send-attempts',request.id+'.json');
  mkdirSync(join(claim,'..'),{recursive:true});
  writeFileSync(claim,JSON.stringify({intake:request.intake,session:request.session,cli:'copilot',
    sha256:createHash('sha256').update(request.text).digest('hex')}));
  assert.equal((await sendCopilotForeground(state,request,100,10)).status,'timed-out','a fresh claim may still be writing');
  const old=new Date(Date.now()-120_000);
  utimesSync(claim,old,old);
  const freed=await sendCopilotForeground(state,request,100,10);
  assert.equal(freed.status,'pending');
  assert.match((freed as {reason:string}).reason,/never reached the foreground/);
  assert.equal(existsSync(claim),false);
});

test('send to a Codex foreground keeps the Codex path (#786)',async t=>{
  const {state,request}=fixture(t,'codex');
  // Without a Codex foreground binding, the Codex sender reports the foreground as unavailable.
  assert.deepEqual(await sendForeground(state,request),{id:request.id,session:request.session,status:'pending',reason:'The requested foreground is unavailable.'});
});
