import '../require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {GitDelivery} from '../../src/project/git.ts';
import {temporalFixtureCli} from '../../src/platform/temporal-fixture-path.ts';
import {CHECK_FIXTURE_PREREQUISITE} from '../../src/contracts/temporal-evidence-signatures.ts';
import {fixtureTriageCommands,triageScenario} from './orchestrator-triage-case.mjs';

const passWhen='Accept the fixture candidate.';
const countDevelopers=root=>readFileSync(join(root,'developer-inputs.jsonl'),'utf8').trim().split('\n').length;
const skip=!existsSync(temporalFixtureCli(process.cwd()))&&'Temporal fixture CLI is unavailable';

for(const mode of ['busy endpoint','changed candidate','hung check peer','cleared check peer','unavailable check infrastructure']){
  test(`${mode} reaches one owner hold without a Developer repair`,{skip,timeout:120_000},async t=>{
    const candidates=[],checkDirectories=[];
    const peer=mode.endsWith('check peer');
    let hold,probes=0;
    const {result}=await triageScenario(t,{...fixtureTriageCommands,roundFindings:[null],passWhen,trackedGoal:true,
      environmentalCheck:true,checkTimeoutMs:1200,
      sharedChecksRunning:async()=>{probes++;return mode==='hung check peer';},
      executeCheck:async(spec,{command})=>{
        if(hold)return {state:'completed',directory:spec.directory,exitCode:0};
        candidates.push((await new GitDelivery().command(spec.cwd,'rev-parse','HEAD')).trim());
        checkDirectories.push(spec.directory);
        if(mode==='changed candidate'&&candidates.length===1)await command('commit','--allow-empty','-m','move target');
        if(mode==='unavailable check infrastructure')
          return {state:'unavailable',directory:spec.directory,failure:'check worker unavailable'};
        return {state:'completed',directory:spec.directory,exitCode:17,output:'port is busy',
          ...(peer?{checkContention:{peers:[{pid:1,identity:'fixture'}]}}:{})};
      },
      drive:async(handle,{needs},root,{triages})=>{
        if(!needs||needs.id===hold)return false;
        assert.equal(hold,undefined,'only one owner hold');
        assert.equal(needs.kind,'recheck');
        assert.match(needs.reason,mode==='unavailable check infrastructure'?/unit.*check worker unavailable/s:/unit.*exit code 17.*port is busy/s);
        assert.equal(countDevelopers(root),1);
        assert.equal(triages.length,0);
        if(mode==='changed candidate'){
          assert.equal(candidates.length,3);
          assert.notEqual(candidates[0],candidates[1]);
          assert.equal(candidates[1],candidates[2]);
        }else assert.equal(candidates.length,2);
        assert.equal(new Set(checkDirectories).size,candidates.length);
        if(mode==='hung check peer')assert.ok(probes>=2,'the peer held the resource through its wait');
        if(mode==='cleared check peer')assert.equal(probes,1,'the local retry used the automatic re-check');
        hold=needs.id;
        await handle.signal('recheck');
        return true;
      }});
    assert.ok(hold);
    assert.equal(result.repairs,0);
    assert.equal(result.repairKinds?.check??0,0);
    assert.equal(result.delivery?.status,'delivered');
  });
}

test('a restored fixture goes to the Developer before peer contention can retry the new attempt',{skip,timeout:120_000},async t=>{
  const attempts=[];
  const {result,developer,verifier}=await triageScenario(t,{...fixtureTriageCommands,roundFindings:[null],passWhen,trackedGoal:true,
    environmentalCheck:true,changedFailedCheckInputs:()=>true,sharedChecksRunning:()=>false,
    executeCheck:spec=>{
      attempts.push(spec);
      if(attempts.length===1)return {state:'completed',directory:spec.directory,exitCode:1,
        failure:'Required check fixture is missing',failureCode:CHECK_FIXTURE_PREREQUISITE};
      if(attempts.length===2)return {state:'completed',directory:spec.directory,exitCode:17,output:'port is busy',
        checkContention:{peers:[{pid:1,identity:'fixture'}]}};
      return {state:'completed',directory:spec.directory,exitCode:0};
    },
    drive:async(_handle,{needs})=>{
      assert.equal(needs,undefined);
      return false;
    }});
  assert.equal(developer.length,2);
  assert.match(developer[1],/Required check fixture is missing/);
  assert.equal(verifier.length,1);
  assert.equal(result.repairKinds?.check,1);
  assert.ok(!attempts.some(spec=>spec.id.includes('-fixture-')));
  assert.match(attempts[2].id,/-busy-/);
  assert.notEqual(attempts[0].checkAdmission.candidate,attempts[1].checkAdmission.candidate);
  assert.equal(attempts[1].checkAdmission.candidate,attempts[2].checkAdmission.candidate);
  assert.equal(result.delivery?.status,'delivered');
});

test('a contribution hands its Re-check action and failed check evidence to the parent',{skip,timeout:120_000},async t=>{
  let hold,failed=0,afterRecheck=0,candidate,base;
  const {result}=await triageScenario(t,{...fixtureTriageCommands,roundFindings:[null],passWhen,
    contributionFinding:{pass:true,checkTier:'fast',finding:'Unused',note:{}},environmentalCheck:true,
    executeCheck:spec=>{
      if(hold){afterRecheck++;return {state:'completed',directory:spec.directory,exitCode:0};}
      candidate??=spec.checkAdmission.candidate;
      base??=spec.checkAdmission.base;
      assert.equal(spec.checkAdmission.candidate,candidate);
      failed++;
      return {state:'completed',directory:spec.directory,exitCode:17,output:'Error: failed to bind to port 7233'};
    },
    drive:async(handle,{needs})=>{
      if(!needs||needs.id===hold)return false;
      assert.equal(hold,undefined);
      assert.equal(needs.kind,'recheck');
      assert.match(needs.reason,/Contribution helper:.*unit.*exit code 17.*failed to bind to port 7233/s);
      assert.match(needs.findings.join(' '),/failed to bind to port 7233/);
      assert.equal(failed,2);
      hold=needs.id;
      assert.deepEqual(await handle.executeUpdate('recheck',{args:[{hold}]}),{status:'recheck-requested'});
      return true;
    }});
  assert.ok(hold,JSON.stringify(result.verification));
  assert.ok(afterRecheck>0,'the parent acted on Re-check');
  const [contribution]=result.contributions;
  assert.equal(contribution.verification.pass,true);
  if(contribution.verification.base===base)assert.equal(contribution.verification.candidate,candidate);
  assert.equal(readFileSync(join(contribution.execution.cwd,'helper.txt'),'utf8'),'helper\n','Re-check retained the Developer result');
});

test('a type parameter binding error with a peer still goes to Developer repair',{skip,timeout:120_000},async t=>{
  let failures=0,probes=0;
  const {result}=await triageScenario(t,{...fixtureTriageCommands,roundFindings:[null,null],passWhen,trackedGoal:true,
    environmentalCheck:true,
    sharedChecksRunning:async()=>{probes++;return false;},
    executeCheck:spec=>++failures<=2
      ?{state:'completed',directory:spec.directory,exitCode:17,output:'Error: unable to bind type parameter',
        checkContention:{peers:[{pid:1,identity:'fixture'}]}}
      :{state:'completed',directory:spec.directory,exitCode:0},
    drive:async(_handle,{needs})=>{
      assert.equal(needs,undefined);
      return false;
    }});
  assert.equal(probes,0);
  assert.equal(result.repairKinds?.check,2);
  assert.equal(result.delivery?.status,'delivered');
});
