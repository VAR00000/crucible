import '../require-harness.ts';
import {herdrCoreTestSkip} from '../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {answerOnce,ruling,triageScenario} from './orchestrator-triage-case.mjs';

test('a second-rejection hold survives exclusive full-check contention without an extra repair',{skip:herdrCoreTestSkip('a second-rejection hold survives exclusive full-check contention without an extra repair'),timeout:120_000},async t=>{
  let approved=false,queued=false;
  const answer=answerOnce(suggestions=>suggestions.find(item=>item.recommended));
  const countAuthors=root=>readFileSync(join(root,'developer-inputs.jsonl'),'utf8').trim().split(/\r?\n/).length;
  const {result,developer,triages}=await triageScenario(t,{autoApply:false,exclusiveFull:true,passWhen:'Settled by the owner, ruling 1',
    drive:async(handle,reports,root,{holdExclusiveCheck})=>{
      if(reports.needs&&!approved){
        assert.equal(countAuthors(root),2,'the second rejection stopped source repair');
        assert.equal(reports.needs.ask?.ruleCard?.fullRule.includes(ruling.rule),true);
        assert.equal(reports.needs.autoApply?.wouldApply,true);
        assert.equal(reports.events.filter(event=>event.stage==='CheckPassed'&&event.check?.tier==='full').length,2,'each candidate passed its full-check gate before review');
        // A sibling takes the exclusive full-check lock while the hold waits for the owner.
        await holdExclusiveCheck();
        await delay(250);
        assert.deepEqual((await handle.query('workflowReports')).needs,reports.needs);
        assert.equal(countAuthors(root),2);
        approved=await answer(handle,reports);
        return approved;
      }
      if(approved&&!queued){
        const gates=reports.events.filter(event=>event.stage==='Checking'&&event.check?.tier==='full');
        assert.ok(gates.length<=3,'one full-check gate per Developer attempt');
        const check=gates[2];
        if(!check||!existsSync(join(check.directory,'verification-queued.json')))return false;
        assert.equal(existsSync(join(check.directory,'verification-started.json')),false);
        assert.equal(reports.needs,undefined);
        assert.equal(countAuthors(root),3,'only the accepted ruling starts another Developer attempt');
        await delay(250);
        assert.equal(existsSync(join(check.directory,'verification-started.json')),false);
        assert.equal((await handle.query('workflowReports')).needs,undefined);
        assert.equal(countAuthors(root),3);
        queued=true;
        writeFileSync(join(root,'release-holder'),'continue');
      }
      return false;
    }});
  assert.ok(approved&&queued,JSON.stringify(result.delivery??result.verification??result).slice(0,1200));
  assert.equal(developer.length,3);
  assert.equal(triages.length,1);
  assert.deepEqual(result.repairKinds,{verifier:2,check:0,merge:0});
  assert.equal(result.delivery?.status,'delivered');
  assert.equal(result.integrationChecks[0]?.exitCode,0);
});
