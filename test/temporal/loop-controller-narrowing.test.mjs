import '../require-harness.ts';
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {fixtureTriageCommands,noConflict,ruling,triageScenario} from './orchestrator-triage-case.mjs';

const passWhen='Accept the fixture candidate.';
const countReviews=root=>readFileSync(join(root,'verifier-inputs.jsonl'),'utf8').trim().split('\n').length;
const countDevelopers=root=>readFileSync(join(root,'developer-inputs.jsonl'),'utf8').trim().split('\n').length;
const findings=Array.from({length:3},(_,i)=>({finding:`Independent finding ${i+1}`,class:'unclassified'}));
const kept='Capture each release title',deferred='Publish captured releases';
const scopeFindings=[
  {finding:'Publication duplicates releases',class:'state: publication retry',acceptance:deferred},
  {finding:'Publication uses the wrong destination',class:'routing: publication destination',acceptance:deferred},
];
const narrow={decision:'narrow',title:'Deliver capture',acceptance:[kept],
  remainder:{outcome:'Publish the captures',acceptance:[deferred]},separable:'Local capture works independently of publishing.',
  loss:'Captured releases stay local.'};
const trackedScope={...fixtureTriageCommands,trackedGoal:true,boundRoles:true,ticketAcceptance:[kept,deferred],
  review:{verdict:'no-conflict',permitsForbidden:'no',bounded:'yes',changesPublicBehavior:'no',settles:'yes',conflicts:[],
    citations:[kept,deferred],cases:[{finding:'F2',decided:'The follow-up verifies publication.'}]},
  passingCriteria:[{met:true,note:'Observed the captured release.'}]};

for(const owner of [false,true])test(`one ladder turn can narrow with ${owner?'owner approval':'automatic application'}`,
  {timeout:120_000},async t=>{
    const passWhen=owner?'Settled by the owner: narrow':'Settled by Orchestrator (conservative): narrow';
    let answered=false;
    const {result,triages,developer,deliveryBriefs}=await triageScenario(t,{...trackedScope,autoApply:!owner,decision:narrow,
      maxRepairRounds:owner?5:2,roundFindings:owner?[findings[0],...scopeFindings]:scopeFindings,passWhen,
      review:{...trackedScope.review,cases:[{finding:owner?'F3':'F2',decided:'The follow-up verifies publication.'}]},
      drive:owner?async(handle,{needs,controlRevision})=>{
        const answer=needs?.ask?.suggestions.find(item=>item.decision?.kind==='narrow');
        if(!answer||answered)return false;
        answered=true;
        await handle.executeUpdate('answerHold',{args:[{hold:needs.id,answer:answer.id,expectedRevision:controlRevision}]});
        return true;
      }:undefined});
    assert.deepEqual(triages.map(({stop,narrowing})=>[stop,narrowing?.rounds]),[['replan',2]]);
    assert.equal(developer.length,owner?4:3);
    assert.ok(developer.at(-1).includes(passWhen));
    assert.deepEqual(deliveryBriefs.at(-1),[kept]);
    assert.equal(result.delivery?.status,'delivered');
  });

test('a Developer ruling request can propose narrowing below the automatic trigger',{timeout:120_000},async t=>{
  const {result,triages,deliveryBriefs}=await triageScenario(t,{...trackedScope,developerAsks:true,decision:narrow,
    roundFindings:scopeFindings,passWhen:'Settled by Orchestrator (conservative): narrow',
    review:{...trackedScope.review,cases:[{finding:'F1',decided:'The follow-up verifies publication retries.'}]}});
  assert.deepEqual(triages.map(({stop,narrowing})=>[stop,narrowing?.rounds]),[['replan',1]]);
  assert.deepEqual(deliveryBriefs.at(-1),[kept]);
  assert.equal(result.delivery?.status,'delivered');
});

test('a ruling on another point goes to the owner with pending narrowing before repair',{timeout:120_000},async t=>{
  let shown=false;
  const {result,triages,developer}=await triageScenario(t,{...trackedScope,developerAsks:true,decision:ruling,
    review:noConflict,roundFindings:[{...scopeFindings[0],class:ruling.mechanism}],passWhen,
    drive:async(handle,{needs,decided},root)=>{
      if(!needs||shown)return false;
      shown=true;
      assert.equal(countDevelopers(root),2);
      assert.equal(decided?.[0]?.kind,'rule');
      assert.deepEqual(needs.narrowingRequest?.acceptance,[kept]);
      assert.deepEqual(needs.narrowingRequest?.deferred,[deferred]);
      assert.equal(needs.narrowingRequest?.by,'developer');
      assert.equal(needs.narrowing?.findings[0]?.summary,scopeFindings[0].finding);
      assert.match(needs.reason,/Narrowing option: defer "Publish captured releases"/);
      await handle.signal('amend',passWhen);
      return true;
    }});
  assert.equal(shown,true);
  assert.equal(triages.length,1);
  assert.equal(developer.length,3);
  assert.equal(result.verification.pass,true);
});

test('triage can explicitly decline a Developer narrowing request before repair',{timeout:120_000},async t=>{
  const why='Capture and publication must ship together.';
  const decline=`Orchestrator declined narrowing: ${why}`;
  const {result,triages,developer,seen}=await triageScenario(t,{...trackedScope,developerAsks:true,
    decision:{decision:'decline-narrowing',why},roundFindings:scopeFindings,passWhen:decline});
  assert.equal(triages.length,1);
  assert.equal(triages[0].narrowingRequest?.by,'developer');
  assert.equal(developer.length,3);
  assert.ok(developer.at(-1).includes(decline));
  assert.ok(seen.every(report=>!report.needs));
  assert.equal(result.verification.pass,true);
});

test('a PASS on the full acceptance records the pending request as moot',{timeout:120_000},async t=>{
  const releaseCheck=Promise.withResolvers();
  let checking=false,requested=false,handle;
  const {result,deliveryBriefs}=await triageScenario(t,{...trackedScope,roundFindings:[scopeFindings[0]],
    executeCheck:async invocation=>{
      if(invocation.directory.includes('-repair-1')){
        checking=true;
        await releaseCheck.promise;
      }
      return fixtureTriageCommands.executeCheck(invocation);
    },
    drive:async outcome=>{
      if(!checking||requested)return false;
      handle=outcome;
      requested=true;
      try{await handle.executeUpdate('requestNarrowing');}
      finally{releaseCheck.resolve();}
      return true;
    }});
  assert.equal(requested,true);
  assert.deepEqual(deliveryBriefs.at(-1),[kept,deferred]);
  assert.equal(result.delivery?.status,'delivered');
  const {narrowingDisposition}=(await handle.describe()).memo;
  assert.equal(narrowingDisposition?.kind,'moot');
  assert.equal(narrowingDisposition.candidate,result.verification.candidate);
  assert.equal(narrowingDisposition.request.by,'owner');
});

test('an automatic re-check retains pending narrowing for the next owner hold',{timeout:120_000},async t=>{
  const releaseTriage=Promise.withResolvers();
  let triaging=false,requested=false,shown=false,attempts,checks=0,checksBeforeRecheck;
  const {result,triages}=await triageScenario(t,{...trackedScope,passWhen,roundFindings:[scopeFindings[0]],
    environmentalCheck:'AssertionError: the fixture check still fails',unchangedDuringRepair:true,
    decision:async()=>{
      if(triaging)return {decision:'ask-owner',question:'Continue the fixture?',why:'Publication still needs a decision.'};
      triaging=true;
      await releaseTriage.promise;
      return {decision:'recheck',why:'Retry the fixture port.'};
    },
    executeCheck:invocation=>{
      checks++;
      return fixtureTriageCommands.executeCheck(invocation);
    },
    drive:async(handle,{needs},root)=>{
      if(triaging&&!requested){
        requested=true;
        attempts=countDevelopers(root);
        assert.ok(attempts<=3,'an unchanged failing candidate uses one check repair before reaching triage');
        checksBeforeRecheck=checks;
        try{await handle.executeUpdate('requestNarrowing');}
        finally{releaseTriage.resolve();}
        return true;
      }
      if(!needs||checks===checksBeforeRecheck||shown)return false;
      shown=true;
      assert.equal(countDevelopers(root),attempts,'no Developer repair between the re-check and owner hold');
      assert.equal(needs.narrowingRequest?.by,'owner');
      assert.deepEqual(needs.narrowingRequest?.deferred,[deferred]);
      writeFileSync(join(root,'environment-ready'),'ready');
      await handle.signal('amend',passWhen);
      return true;
    }});
  assert.equal(shown,true);
  assert.equal(triages[0]?.stop,'recheck');
  assert.equal(result.delivery?.status,'delivered');
});

test('the first rejection after a check hold reopens carries pending narrowing to the owner',{timeout:120_000},async t=>{
  const holds=new Set();
  let attempts;
  const {result,triages}=await triageScenario(t,{...trackedScope,autoApply:false,passWhen,narrowingRounds:1,
    environmentalCheck:true,unchangedDuringRepair:true,roundFindings:[null,scopeFindings[0]],
    decision:{decision:'ask-owner',question:'Restore the check environment?',why:'The fixture port is busy.'},
    drive:async(handle,{needs},root)=>{
      if(!needs||holds.has(needs.id))return false;
      holds.add(needs.id);
      if(holds.size===1){
        assert.equal(needs.kind,'recheck');
        attempts=countDevelopers(root);
        await handle.signal('amend','Reopen the check.');
      }else{
        assert.equal(needs.kind,'decision');
        assert.equal(needs.narrowing?.findings[0]?.summary,scopeFindings[0].finding);
        assert.match(needs.reason,/Narrowing option: defer "Publish captured releases"/);
        assert.equal(countDevelopers(root),attempts+1);
        writeFileSync(join(root,'environment-ready'),'ready');
        await handle.signal('amend',passWhen);
      }
      return true;
    }});
  assert.equal(holds.size,2);
  assert.equal(triages.length,0);
  assert.equal(result.verification.pass,true);
});

test('narrowing evidence goes to the owner when triage has already run',{timeout:120_000},async t=>{
  const holds=new Set();
  const {result,triages}=await triageScenario(t,{...trackedScope,autoApply:false,passWhen,
    decision:{decision:'ask-owner',question:'Continue the fixture?',why:'The initial findings need an owner answer.'},
    roundFindings:[...findings.slice(0,3),...scopeFindings],passingCriteria:undefined,
    drive:async(handle,{needs,controlRevision},root)=>{
      if(!needs||holds.has(needs.id))return false;
      holds.add(needs.id);
      if(holds.size===1){
        assert.equal(countReviews(root),3);
        await handle.executeUpdate('answerHold',{args:[{hold:needs.id,answer:needs.ask.suggestions[0].id,expectedRevision:controlRevision}]});
      }else{
        assert.equal(countReviews(root),5);
        assert.equal(needs.kind,'decision');
        assert.deepEqual(needs.narrowing?.findings.map(({acceptance})=>acceptance),[deferred]);
        assert.match(needs.reason,/Publish captured releases/);
        await handle.signal('amend',passWhen);
      }
      return true;
    }});
  assert.equal(triages.length,1);
  assert.equal(holds.size,2);
  assert.equal(result.verification.pass,true);
});
