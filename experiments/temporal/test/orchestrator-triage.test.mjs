import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test} from 'node:test';
import {Client} from '@temporalio/client';
import {NativeConnection} from '@temporalio/worker';
import {createFactoryWorker} from '../create-worker.mjs';
import {GitDelivery} from '../../../src/git.ts';
import * as activities from '../activities.mjs';
import {factoryWorkflows,service} from './service.mjs';

// Three rejections of one mechanism stop source repair, and the Orchestrator triages the
// stop before the owner sees it. The fixtures print the Orchestrator's and the reviewer's structured answers; the
// runtime's own readers validate them.
export const mechanism='boundary: Feed pubDate parsing';
export const acceptance=['capture_feed requests a release for every dated item inside the window','Invariant 13: when in doubt, the item is not available'];
export const ruling={decision:'rule',title:'One accepted pubDate format',mechanism,conservative:true,
  rule:'Accept only RFC 1123 with a four-digit year and a numeric offset after collapsing whitespace; every other form is UNDATED with a reason.',
  readingPoint:'One function publication_instant(item) is the only place the feed date is read.',
  test:'A generated test through capture_feed: valid shapes dated, every mutated field undated.',
  verifier:'A finding must show a release request for text outside the format or a refused item whose text matches it.',
  narrows:'what counts as a dated item, in the direction of invariant 13 and ADR 0002',
  nowRejected:['two-digit years','named zones'],nowAccepted:[],acceptanceLinesTouched:[],invariantsTouched:[],
  verifierScope:'Judges the pubDate class by the one accepted format.'};
export const noConflict={verdict:'no-conflict',settles:'yes',conflicts:[],citations:[acceptance[1]],cases:[{finding:'F1',decided:true},{finding:'F2',decided:true},{finding:'F3',decided:true}]};

/** Runs one ticket through three rejections of the mechanism; `drive(handle,reports)` acts as the owner while it runs. */
export async function triageScenario(t,{decision=ruling,review=noConflict,passWhen='Settled by Orchestrator (conservative)',triageScript,drive,contradict=false}={}){
  const root=mkdtempSync(join(tmpdir(),'hf-triage-')),repo=join(root,'repo'),git=new GitDelivery();
  mkdirSync(repo);
  const command=(...args)=>git.command(repo,...args);
  await command('init','-b','main');await command('config','user.name','Proof');await command('config','user.email','proof@example.invalid');
  writeFileSync(join(repo,'feed.py'),'# parser');await command('add','.');await command('commit','-m','base');
  const project={id:'triage',repo,target:'main',checks:[{name:'unit',kind:'test',executable:process.execPath,args:['-e','']}],maxRepairRounds:5};
  const base=await git.target(project),id=randomUUID(),workspace=await git.create(project,id,join(root,'owner'));
  const inputs=join(root,'developer-inputs.jsonl'),verifierInputs=join(root,'verifier-inputs.jsonl');
  const common="const fs=require('node:fs'),git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();";
  const role=(name,script)=>({id:id+'-'+name,directory:join(root,name),cwd:workspace.path,executable:process.execPath,args:['-e',common+script],timeoutMs:120000});
  const author=role('developer',`fs.appendFileSync(${JSON.stringify(inputs)},JSON.stringify(fs.readFileSync(0,'utf8'))+'\\n');
    fs.appendFileSync('feed.py','# corner\\n');git('add','feed.py');git('commit','-m','repair');
    console.log(JSON.stringify({candidate:git('rev-parse','HEAD'),summary:'done',evidence:['ran']}));`);
  author.stdin='Capture Feed releases.';
  // Every review finds a new corner of the same mechanism until the expected ruling text arrives.
  // With `contradict`, the first review under the Orchestrator's ruling cites the acceptance line the decision contradicts.
  const verifier=role('verifier',`const input=fs.readFileSync(0,'utf8'),head=git('rev-parse','HEAD');fs.appendFileSync(${JSON.stringify(verifierInputs)},JSON.stringify(input)+'\\n');
    const decision=${contradict}&&input.includes('Settled by Orchestrator (conservative)')?/"decision":"(D-[0-9a-f-]+)"/.exec(input)?.[1]:undefined;
    console.log(JSON.stringify(input.includes(${JSON.stringify(passWhen)})?{candidate:head,pass:true,findings:[],evidence:['judged by the rule']}
      :{candidate:head,pass:false,findings:[decision?'Z timestamps are refused':'A new pubDate corner is accepted'],
        ledger:[{finding:1,class:${JSON.stringify(mechanism)},...(decision?{contradicts:{decision,cites:${JSON.stringify(acceptance[0])}}}:{})}],evidence:['read feed.py']}));`);
  const triages=[],reviews=[];
  const fixture=(request,script)=>({id:request.id,directory:request.directory,cwd:request.owner.cwd,executable:process.execPath,args:['-e',script],timeoutMs:120000});
  const print=value=>`console.log(${JSON.stringify(JSON.stringify(value))})`;
  const server=await service(root);t.after(()=>server.close());
  const connection=await NativeConnection.connect({address:server.address});t.after(()=>connection.close());
  const worker=await createFactoryWorker({connection,taskQueue:id,...await factoryWorkflows(),activities:{...activities,
    prepareOrchestratorTriage:async request=>{
      const real=await activities.prepareOrchestratorTriage(request);
      triages.push(real.context);
      return {context:real.context,invocation:fixture(request,triageScript?.(root)??print(decision))};
    },
    prepareRulingReview:async request=>{
      const real=await activities.prepareRulingReview(request);
      reviews.push(request);
      // The fixture reviewer stands for a Verifier on another model than the Orchestrator's.
      return {...real,independent:true,invocation:fixture(request,print(review))};
    }}});
  const client=new Client({connection:server.connection});
  const team={id:'feed',outcome:'Capture Feed releases inside the window',acceptance,directory:join(root,'team'),project};
  const route={state:join(root,'factory.sqlite'),admission:'temporal',attempt:'fixture'};
  const reviewSpec={invocation:verifier,base,project,repair:true,team,temporalRoute:route,ticket:{intake:'intake',key:'feed'}};
  const seen=[];
  const result=await worker.runUntil(async()=>{
    const handle=await client.workflow.start('invocationProof',{workflowId:id,taskQueue:id,args:[author,[],reviewSpec]});
    const ended=handle.result().then(value=>({value}));
    for(let attempt=0;attempt<2000;attempt++){
      let reports;
      try{reports=await handle.query('workflowReports');}catch{/* Starting. */}
      if(reports)seen.push(reports);
      if(reports&&await drive?.(handle,reports,root))continue;
      const done=await Promise.race([ended,delay(200).then(()=>undefined)]);
      if(done)return {...done.value,reports:await handle.query('workflowReports')};
    }
    assert.fail('the ticket did not finish');
  });
  const lines=file=>existsSync(file)?readFileSync(file,'utf8').trim().split(/\r?\n/).map(line=>JSON.parse(line)):[];
  return {result,triages,reviews,seen,developer:lines(inputs),verifier:lines(verifierInputs),root};
}

/** Answers the current owner question once with the answer `pick` chooses, through the same update the dashboard uses. */
export const answerOnce=pick=>{
  let answered=false;
  return async(handle,reports)=>{
    if(answered||!reports.needs?.ask)return false;
    answered=true;
    const answer=pick(reports.needs.ask.suggestions);
    await handle.executeUpdate('answerHold',{args:[{hold:reports.needs.id,answer:answer.id,expectedRevision:reports.controlRevision}]});
    return true;
  };
};

test('orchestrator triage: a conservative ruling the reviewer clears is applied without the owner',{timeout:300_000},async t=>{
  const {result,triages,reviews,seen,developer}=await triageScenario(t);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,1500));
  assert.equal(triages.length,1);
  assert.equal(triages[0].stop,'replan');
  assert.equal(triages[0].recurringClass,mechanism);
  assert.equal(reviews.length,1,'an independent reviewer judged the ruling');
  assert.ok(seen.every(reports=>!reports.needs),'the owner was never asked');
  const [decided]=result.reports.decided;
  assert.equal(decided.title,'One accepted pubDate format');
  assert.equal(decided.status,'active');
  assert.equal(decided.by,'orchestrator');
  assert.deepEqual(decided.impact.nowRejected,['two-digit years','named zones']);
  assert.equal(decided.review.verdict,'no-conflict');
  assert.deepEqual(decided.review.overrules,[],'the decision records which earlier findings it overrules');
  assert.match(decided.id,/^D-/);
  assert.equal(developer.length,4,'three rejected rounds, then one repair under the ruling');
  assert.match(developer.at(-1),/Settled by Orchestrator \(conservative\), ruling 1 for "boundary: Feed pubDate parsing"/);
  assert.ok(result.reports.events.some(event=>event.stage==='Decided'&&/Orchestrator decided: One accepted pubDate format/.test(event.detail)));
});

test('orchestrator triage: a weakening ruling becomes one owner question, answered by hold and answer id',{timeout:300_000},async t=>{
  const {result,reviews,seen,developer}=await triageScenario(t,{
    decision:{...ruling,rule:'Drop the acceptance criterion that every dated item inside the window is requested; best effort is enough.'},
    passWhen:'Settled by the owner, ruling 1',drive:answerOnce(suggestions=>suggestions.find(item=>item.recommended))});
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,1500));
  assert.equal(reviews.length,0,'a ruling the validator refuses is never offered for automatic review');
  const asked=seen.find(reports=>reports.needs?.ask).needs;
  assert.equal(asked.kind,'replan');
  assert.match(asked.ask.why,/weaken/);
  assert.ok(asked.ask.suggestions.every(item=>item.id&&item.amendment));
  assert.match(developer.at(-1),/Settled by the owner, ruling 1/);
  assert.equal(result.reports.decided[0].by,'owner');
});

test('orchestrator triage: cancelling the triage turn stops its process',{timeout:300_000},async t=>{
  let amended=false;
  const {result}=await triageScenario(t,{passWhen:'Owner: keep the acceptance as written.',
    // The Orchestrator's turn takes long; the owner amends meanwhile.
    triageScript:root=>`require('node:fs').writeFileSync(${JSON.stringify(join(root,'triage.pid'))},String(process.pid));setTimeout(()=>{},120000);`,
    drive:async(handle,reports,root)=>{
      const pid=join(root,'triage.pid');
      if(amended||!existsSync(pid))return false;
      amended=true;
      await handle.signal('amend','Owner: keep the acceptance as written.');
      const triage=Number(readFileSync(pid,'utf8'));
      const alive=()=>{try{process.kill(triage,0);return true;}catch{return false;}};
      for(let wait=0;wait<150&&alive();wait++)await delay(200);
      assert.equal(alive(),false,'the triage process was stopped');
      return true;
    }});
  assert.equal(amended,true);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
});

test('orchestrator triage: a ruling the reviewer objects to goes to the owner with the objection shown',{timeout:300_000},async t=>{
  // The review-1 case: acceptance also requires Z timestamps; classifying them as undated passes the text validator.
  const objection={verdict:'conflict',settles:'yes',conflicts:[{source:'acceptance',line:acceptance[0],why:'Z timestamps are dated items the acceptance requires; the ruling refuses them'}],citations:[acceptance[0]],cases:[]};
  const {result,reviews,seen,developer}=await triageScenario(t,{review:objection,
    decision:{...ruling,rule:'A dated observation has a numeric offset. Classify Z observations as undated. Judge release requests only for dated observations.'},
    passWhen:'Owner: keep the acceptance as written.',drive:answerOnce(suggestions=>suggestions.find(item=>!item.recommended))});
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
  assert.equal(reviews.length,1);
  const asked=seen.find(reports=>reports.needs?.ask).needs.ask;
  assert.match(asked.why,/Z timestamps are dated items/);
  assert.equal(asked.review.verdict,'conflict');
  assert.match(asked.suggestions.find(item=>item.recommended).why,/Z timestamps/);
  assert.equal(result.reports.decided,undefined,'nothing was decided without the owner');
  assert.doesNotMatch(developer.at(-1),/Classify Z observations/);
});

test('orchestrator triage: Override revokes the decision by id, restores the brief and returns the ticket to the owner',{timeout:300_000},async t=>{
  let revoked=false,answered=false;
  const {result,developer}=await triageScenario(t,{passWhen:'Owner: keep the acceptance as written.',
    drive:async(handle,reports)=>{
      const active=reports.decided?.find(item=>item.status==='active');
      if(!revoked&&active){
        revoked=true;
        await handle.executeUpdate('revokeDecision',{args:[{decision:active.id,expectedRevision:reports.controlRevision}]});
        return true;
      }
      if(revoked&&!answered&&reports.needs?.ask){
        answered=true;
        assert.match(reports.needs.reason,/revoked decision D-/);
        const keep=reports.needs.ask.suggestions.find(item=>item.label==='Keep the acceptance');
        await handle.executeUpdate('answerHold',{args:[{hold:reports.needs.id,answer:keep.id,expectedRevision:reports.controlRevision}]});
        return true;
      }
      return false;
    }});
  assert.equal(revoked&&answered,true);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
  const [decision]=result.reports.decided;
  assert.equal(decision.status,'revoked');
  assert.ok(decision.revokedAt);
  assert.doesNotMatch(developer.at(-1),/Settled by Orchestrator/,'the effective brief no longer contains the revoked ruling');
  assert.match(developer.at(-1),/Owner: keep the acceptance as written\./);
});

test('orchestrator triage: a Verifier that cites a contradicted line sends the decision to the owner, not to another ruling',{timeout:300_000},async t=>{
  const {result,triages,seen,verifier}=await triageScenario(t,{passWhen:'Owner: decision',contradict:true,
    drive:answerOnce(suggestions=>suggestions.find(item=>item.label==='Keep the decision'))});
  assert.ok(verifier.some(input=>/Settled by Orchestrator/.test(input)),'the Verifier reviewed under the ruling');
  assert.equal(triages.length,1,'no second automatic ruling');
  const asked=seen.find(reports=>reports.needs?.ask).needs;
  assert.match(asked.reason,/contradicts "capture_feed requests a release/);
  assert.equal(asked.ask.suggestions[0].revoke,result.reports.decided[0].id);
  assert.equal(result.verification.pass,true,JSON.stringify(result.verification).slice(0,800));
});
