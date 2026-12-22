import '../require-harness.ts';
import {testModel} from '../../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {ApplicationFailure} from '@temporalio/common';
import {bindSplitRemainder} from '../../src/temporal/triage-activities.mjs';
import {updateFindingsLedger} from '../../src/temporal/ledger-store.mjs';
import {recordRulings} from '../../src/checks/findings-ledger.ts';
import {answerOnce,fixtureTriageCommands,noConflict,ruling,triageScenario} from './orchestrator-triage-case.mjs';

const kept='Capture each release title in the configured window';
const deferred='Automatically publish captured releases';
const findings=[
  {finding:'Publication duplicates a retried release',class:'state: publication retry',readingPoint:'retry_release',acceptance:deferred},
  {finding:'Publication sends titles to the wrong destination',class:'routing: publication destination',readingPoint:'release_destination',acceptance:deferred},
];
const proposal={decision:'narrow',title:'Deliver release capture',acceptance:[kept],
  remainder:{outcome:'Enable automatic release publication',acceptance:[deferred]},
  separable:'Local capture works independently of publication.',loss:'Captured releases stay local.',
  offByDefault:'Keep the publish_releases switch off by default.'};
const review={...noConflict,citations:[kept,deferred],cases:[{finding:'F2',decided:'The follow-up verifies destination selection before publication is enabled.'}]};
const passingCriteria=[{met:true,note:'Read the captured release title.'},{met:true,note:'Observed the publication switch off by default.'}];
const tracked={...fixtureTriageCommands,trackedGoal:true,boundRoles:true,ticketOutcome:'Capture and publish releases',ticketAcceptance:[kept,deferred],roundFindings:findings,
  decision:proposal,review,passingCriteria};
const scopeChange='Ship release capture now and do publishing in a later ticket.';
const disguised={decision:'ask-owner',question:'Ship capture first?',suggestions:[
  {label:'Ship capture now',consequence:'Publish in a future ticket',recommended:true,amendment:scopeChange},
  {label:'Continue both',consequence:'Both parts ship together',amendment:'Keep the current acceptance.'},
]};

test('distinct in-scope review rounds lead to one narrowing question and a tracked delivery',{timeout:90_000},async t=>{
  const questions=new Set();
  const {result,reviews,triages,trackerCalls,verifier,root,remainderBindings,launched,deliveryBriefs}=await triageScenario(t,{
    ...tracked,autoApply:false,decision:context=>context.previousError?proposal:disguised,passWhen:'Settled by the owner: narrow',
    drive:async(handle,reports)=>{
      const {needs}=reports;
      if(!needs||questions.has(needs.id))return false;
      questions.add(needs.id);
      assert.match(needs.ask.question,/narrow this ticket/);
      assert.match(needs.ask.ruleCard.fullRule,/Captured releases stay local/);
      assert.match(needs.ask.ruleCard.fullRule,/publish_releases.*off by default/);
      assert.equal(needs.ask.review.verdict,'no-conflict');
      const answer=needs.ask.suggestions.find(item=>item.recommended);
      assert.equal(answer.decision.kind,'narrow');
      const request={hold:needs.id,answer:answer.id,expectedRevision:reports.controlRevision};
      await assert.rejects(handle.executeUpdate('answerHold',{args:[{...request,superagentDecision:answer.amendment}]}),
        error=>/owner.*approve/.test(error.cause?.message??error.message));
      await assert.rejects(handle.executeUpdate('amendAssignment',{args:[{hold:needs.id,expectedRevision:reports.controlRevision,
        instruction:scopeChange,superagent:true}]}),error=>/offered answer/.test(error.cause?.message??error.message));
      await handle.executeUpdate('answerHold',{args:[request]});
      return true;
    },
  });
  assert.equal(questions.size,1,'triage should ask after two distinct rejections and before a third ordinary review');
  assert.equal(verifier.length,3,'two rejections and one review of the narrowed brief');
  assert.equal(triages.length,2,'triage corrects the free-text proposal before asking the owner');
  assert.equal(reviews.length,1);
  assert.deepEqual(launched.map(({cli,model})=>[cli,model]),[['codex',testModel.modelId],['codex',testModel.modelId],['claude','claude-haiku-5-5']]);
  assert.equal(remainderBindings,1);
  assert.equal(result.delivery?.status,'delivered');
  assert.deepEqual(deliveryBriefs.at(-1),[kept,proposal.offByDefault]);
  assert.equal(readFileSync(join(root,'repo','publish_releases'),'utf8').trim(),'off');
  const creates=trackerCalls.filter(call=>call.args[1]==='create');
  assert.equal(creates.length,1);
  assert.ok(creates[0].stdin.includes(deferred));
  assert.ok(creates[0].stdin.includes(findings[1].finding),'the open finding is retained in the follow-up');
  assert.ok(!creates[0].stdin.includes(findings[0].finding),'the prior candidate finding was fixed');
  const url='https://github.com/acme/widgets/issues/41';
  assert.ok(trackerCalls.some(call=>call.args[1]==='comment'&&call.args[2].endsWith('/13')&&call.stdin.includes(url)));
  assert.ok(trackerCalls.some(call=>call.args[1]==='close'&&call.args[2].endsWith('/13')));
  assert.equal(result.goal[0].status,'Delivered');
  assert.deepEqual(result.goal[0].narrowed,{title:proposal.title,loss:proposal.loss,acceptance:[kept,proposal.offByDefault],
    followUp:{outcome:proposal.remainder.outcome,url}});
  assert.match(result.reports.decided[0].approvedFor.run,/^[0-9a-f-]{36}$/);
  assert.equal(result.reports.decided[0].approvedFor.briefRevision,1);
});

test('the owner can request early narrowing and approve the proposal it brings (#970)',{timeout:90_000},async t=>{
  let requested=false,approved=false;
  const {result,reviews,triages,verifier,trackerCalls}=await triageScenario(t,{
    ...tracked,narrowingRounds:4,passWhen:'Settled by the owner: narrow',
    review:{...noConflict,citations:[kept,deferred],cases:[{finding:'F1',decided:'The follow-up verifies publication retries.'},
      {finding:'F2',decided:'The follow-up verifies publication destination.'}]},
    drive:async(handle,reports,root,{intake,address})=>{
      const proposal=reports.needs?.ask?.suggestions.find(item=>item.recommended&&item.decision?.kind==='narrow');
      if(proposal&&!approved){
        approved=true;
        await handle.executeUpdate('answerHold',{args:[{hold:reports.needs.id,answer:proposal.id,expectedRevision:reports.controlRevision}]});
        return true;
      }
      if(requested)return false;
      requested=true;
      const cli=fileURLToPath(new URL('../../src/cli.ts',import.meta.url));
      const {stdout}=await promisify(execFile)(process.execPath,[cli,'narrow','--intake',intake,'feed','--state',root],
        {windowsHide:true,timeout:10_000,env:{...process.env,HERDR_TEMPORAL_ADDRESS:address}});
      assert.deepEqual(JSON.parse(stdout),{status:'narrowing-requested'});
      return true;
    },
  });
  assert.ok(requested);
  const rounds=triages[0]?.narrowing.rounds;
  assert.ok(rounds>0&&rounds<4,'manual consideration happens below the configured threshold');
  assert.ok(approved,'the owner approved the narrowing');
  assert.equal(verifier.length,rounds+1);
  assert.equal(reviews.length,0,'no ruling review runs');
  assert.equal(result.goal[0].status,'Delivered');
  assert.ok(result.goal[0].narrowed.followUp.url);
  assert.equal(trackerCalls.filter(call=>call.args[1]==='create').length,1);
});

test('a later ruling on a rerun keeps the new brief of the same ticket',{timeout:90_000},async t=>{
  const added='Report failed publication attempts';
  const ticketAcceptance=[kept,deferred,added];
  const previous={id:'D-01234567',kind:'narrow',status:'active',by:'owner',at:'2026-12-01T10:00:00Z',title:'Capture only',
    text:'Settled by the owner: narrow this ticket to "Capture only".\nThis ticket\'s acceptance is now:\n- '+kept+'\nThe remainder is a separate ticket',
    narrowing:{loss:'Publication stays off.',acceptance:[kept]},remainder:{...proposal.remainder,url:'https://github.com/acme/widgets/issues/39'}};
  const {result,deliveryBriefs,trackerCalls,triages,verifier}=await triageScenario(t,{...tracked,autoApply:false,ticketAcceptance,roundFindings:undefined,
    decision:ruling,review:{...noConflict,cases:noConflict.cases.map((item,index)=>({...item,finding:`F${index+2}`}))},
    passWhen:'Settled by the owner, ruling',passingCriteria:ticketAcceptance.map(()=>({met:true,note:'Checked the current behavior.'})),
    seedTicket:async(store,project,ticket)=>{
      const old=store.createIntake(project.id,'Capture titles and publish',{project,brief:{outcome:'Capture titles and publish',acceptance:[kept,deferred]}});
      assert.ok(store.claimTicket({intake:old.id,outcome:'old',title:'Capture titles and publish',ticket}));
      await updateFindingsLedger({state:store.filename,intake:old.id,key:'old'},ledger=>({
        ledger:{...recordRulings(ledger,[previous.text],1,'previous-run',{by:'owner',decision:previous.id}),decisions:[previous]},
      }));
    },
    drive:answerOnce(suggestions=>suggestions.find(item=>item.decision?.kind==='rule')),
  });
  assert.equal(result.goal[0].status,'Delivered');
  assert.equal(result.goal[0].narrowed,undefined);
  assert.deepEqual(deliveryBriefs[0].slice(0,3),ticketAcceptance);
  assert.ok(result.reports.decided.every(item=>item.id!==previous.id));
  assert.doesNotMatch(triages[0].ledger,/Capture only/);
  assert.doesNotMatch(verifier.at(-1),/Capture only/);
  const closed=trackerCalls.find(call=>call.args[1]==='close');
  assert.ok(closed);
  const settlement=trackerCalls.find(call=>call.args[1]==='comment'&&call.stdin.startsWith('Delivered by Crucible'));
  assert.ok(settlement);
  assert.doesNotMatch(settlement.stdin,/Capture only/);
});

test('a lost worker acknowledgement recovers the owner-approved follow-up before delivery',{timeout:90_000},async t=>{
  const requests=[];
  const {result,remainderBindings,trackerCalls}=await triageScenario(t,{...tracked,autoApply:false,passWhen:'Settled by the owner: narrow',
    bindRemainder:async(location,request)=>{
      requests.push(request.decision);
      if(requests.length>1)return bindSplitRemainder(location,request);
      process.env.FAKE_TRACKER_LOSE_CREATE_ACK='1';
      try{await bindSplitRemainder(location,{...request,retryUnconfirmed:undefined});}
      finally{delete process.env.FAKE_TRACKER_LOSE_CREATE_ACK;}
      throw ApplicationFailure.retryable('The worker stopped before recording the filed issue');
    },drive:answerOnce(suggestions=>suggestions.find(item=>item.decision?.kind==='narrow')),
  });
  assert.equal(result.goal[0].status,'Delivered');
  assert.equal(remainderBindings,2);
  assert.equal(requests[0],requests[1]);
  assert.equal(trackerCalls.filter(call=>call.args[1]==='create').length,1);
  assert.equal(result.goal[0].narrowed.followUp.url,'https://github.com/acme/widgets/issues/41');
});

test('an approved narrowing still needs a final passing result for every kept criterion',{timeout:90_000},async t=>{
  const {result,trackerCalls}=await triageScenario(t,{...tracked,passWhen:'Settled by the owner: narrow',
    roundFindings:[{...findings[0],acceptance:kept,finding:'Capture omits eligible releases'},findings[1]],
    passingCriteria:[{met:false,note:'The final candidate did not establish release capture.'},passingCriteria[1]],
  });
  assert.equal(result.verification.pass,false);
  assert.match(result.verification.findings[0],/final.*acceptance|current acceptance/i);
  assert.equal(result.goal[0].status,'Blocked');
  assert.equal(trackerCalls.filter(call=>call.args[1]==='close').length,0);
});
