// Every repair has to earn the next one (#1181): confirm the failure first, compare the rounds, then the Orchestrator steps in.
import '../require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import * as activities from '../../src/temporal/activities.mjs';
import {livePatchIds} from '../../src/temporal/live-patches.ts';
import {triageScenario} from './orchestrator-triage-case.mjs';

const live={reviewOptions:{livePatches:livePatchIds},roundFindings:[]},timeout=180_000;
const approach={decision:'approach',approach:'Stop tuning the loop and cache the parsed header instead.',why:'Two rounds moved nothing.'};
// How often the Developer has worked: each run adds one corner, and the old version has none.
const corners="(require('node:fs').readFileSync('feed.py','utf8').split('# corner').length-1)";
const stages=seen=>[...new Map(seen.flatMap(report=>report.events).map(event=>[event.sequence,event])).values()];

test('a check that fails once and then passes on the same candidate is reported as doubtful, and nobody repairs it',{timeout},async t=>{
  const {result,developer,verifier,triages}=await triageScenario(t,{...live,checkScript:root=>`const fs=require('node:fs'),flag=${JSON.stringify(join(root,'ran'))};
    if(!fs.existsSync(flag)){fs.writeFileSync(flag,'');console.error('socket hang up');process.exit(1);}`});
  assert.equal(result.verification.pass,true);
  assert.equal(developer.length,1);
  assert.equal(verifier.length,1);
  assert.equal(triages.length,0);
  assert.equal(result.checks.length,1);
  assert.ok(result.checks[0].flakyRetryOf);
});

const leftoverCheck=()=>`const fs=require('node:fs'),path=require('node:path');
  const common=require('node:child_process').execFileSync('git',['rev-parse','--path-format=absolute','--git-common-dir'],{encoding:'utf8'}).trim();
  if(fs.existsSync('leftover.tmp')||${corners}!==1)process.exit(0);
  fs.mkdirSync(path.join(common,'info'),{recursive:true});fs.appendFileSync(path.join(common,'info','exclude'),'leftover.tmp\\n');
  fs.writeFileSync('leftover.tmp','');console.error('a single corner is broken');process.exit(1);`;

test('a pass that only the first run\'s leftovers allow does not count: the failure is repaired',{timeout},async t=>{
  const {result,developer,triages}=await triageScenario(t,{...live,checkScript:leftoverCheck});
  assert.equal(result.verification.pass,true);
  assert.equal(developer.length,2);
  assert.match(developer[1],/failed twice on this same candidate/);
  assert.equal(triages.length,0);
});

test('a pass that no fresh checkout could confirm does not count either',{timeout},async t=>{
  let prepared=0;
  const {result,developer}=await triageScenario(t,{...live,checkScript:leftoverCheck,
    prepareCheckWorkspace:(...args)=>++prepared===2?'Cannot prepare the clean checkout: the disk is full':activities.prepareCheckWorkspace(...args)});
  assert.equal(result.verification.pass,true);
  assert.equal(developer.length,2,'the first failure stands and is repaired');
  assert.doesNotMatch(developer[1],/failed twice/);
});

test('a normal bug costs one repair, and the Developer learns that the failure is confirmed and new',{timeout},async t=>{
  const {result,developer,triages}=await triageScenario(t,{...live,checkScript:()=>`if(${corners}===1){console.error('a single corner is broken');process.exit(1);}`});
  assert.equal(result.verification.pass,true);
  assert.equal(developer.length,2);
  assert.match(developer[1],/failed twice on this same candidate/);
  assert.match(developer[1],/The old version passed unit when it ran there once, so this change is the likely cause/);
  assert.equal(triages.length,0);
  assert.deepEqual(result.repairKinds,{verifier:0,check:1,merge:0});
});

test('a failure that the old version has too is read before anyone repairs it, and is repaired when the ticket is meant to fix it',{timeout},async t=>{
  const {result,developer,triages}=await triageScenario(t,{...live,decision:{...approach,approach:'Add the second corner that the ticket asks for.'},
    checkScript:()=>`if(${corners}<2){console.error('the second corner is missing');process.exit(1);}`});
  assert.equal(result.verification.pass,true);
  assert.equal(developer.length,2);
  assert.equal(triages.length,1);
  assert.match(triages[0].reason,/^This change did not cause it: the version before fails unit in the same way\./);
  assert.match(developer[1],/Add the second corner that the ticket asks for/);
});

test('a limit nobody can meet costs no repair before the Orchestrator reads it, and the owner is asked when a new approach changes nothing',{timeout},async t=>{
  let hold;
  const {result,developer,triages,seen}=await triageScenario(t,{...live,decision:approach,
    checkScript:root=>`const fs=require('node:fs'),runs=${JSON.stringify(join(root,'old-runs'))};
      if(!${corners})fs.appendFileSync(runs,'x');
      if(!fs.existsSync(${JSON.stringify(join(root,'limit-raised'))})){
      console.error('parse '+(1.04+Math.random()/100).toFixed(4)+'x is slower than the limit 1.03x');process.exit(1);}`,
    drive:async(handle,reports,root)=>{
      if(!reports.needs||hold)return false;
      hold=reports.needs;
      assert.equal(readFileSync(join(root,'old-runs'),'utf8'),'x','the old version runs once, however often the check fails');
      writeFileSync(join(root,'limit-raised'),'');
      await handle.executeUpdate('recheck',{args:[{hold:hold.id}]});
      return true;
    }});
  assert.equal(developer.length,2,'the first work and one try with the new approach');
  assert.equal(triages.length,1);
  assert.equal(triages[0].approach,true);
  assert.match(triages[0].reason,/^This change did not cause it: the version before fails unit in the same way\./);
  assert.match(developer[1],/different approach, which changes no requirement: Stop tuning the loop/);
  assert.match(hold.reason,/Repairs stopped, because the same failure came back after a repair\. This change did not cause it: the version before fails unit in the same way\./);
  assert.equal(result.verification.pass,true,'the owner corrected the limit and asked for a re-check');
  assert.ok(stages(seen).some(event=>event.stage==='Decided'&&/a different approach/.test(event.detail)));
});

test('a second stop for the same failure keeps what the first one said has to be put right outside the ticket',{timeout},async t=>{
  const outside='Repair the opening hours on main.',holds=[];
  const {result,developer}=await triageScenario(t,{...live,decision:()=>({decision:'ask-owner',question:'Leave the old failure to another ticket?',why:'The version before fails too.',...(holds.length?{}:{outside,inRepository:true})}),
    checkScript:root=>`if(!require('node:fs').existsSync(${JSON.stringify(join(root,'fixed'))})){console.error('the shop is closed on Sundays');process.exit(1);}`,
    drive:async(handle,reports,root)=>{
      const hold=reports.needs;
      if(!hold||holds.some(item=>item.id===hold.id))return false;
      holds.push(hold);
      if(holds.length===1)await handle.signal('amend','Leave that failure to another ticket and go on.');
      else{
        writeFileSync(join(root,'fixed'),'');
        await handle.executeUpdate('recheck',{args:[{hold:hold.id}]});
      }
      return true;
    }});
  assert.equal(holds.length,2);
  assert.equal(holds[0].ask.outside,outside);
  assert.equal(holds[1].kind,'recheck');
  assert.equal(holds[1].outside,outside);
  assert.deepEqual(holds.map(hold=>hold.inRepository??hold.ask?.inRepository),[true,true],'and that a request of its own can repair it');
  assert.match(holds[1].reason,/This change did not cause it: the version before fails unit in the same way\./);
  assert.equal(developer.length,2,'the Re-check repeats the checks, not the work');
  assert.equal(result.verification.pass,true);
});

test('a later failure of the same check for another reason does not take over what the first question said',{timeout},async t=>{
  const holds=[];
  const {result}=await triageScenario(t,{...live,decision:()=>({decision:'ask-owner',question:'What now?',why:'It fails.',...(holds.length?{}:{outside:'Repair the opening hours on main.'})}),
    checkScript:root=>`const fs=require('node:fs');if(!fs.existsSync(${JSON.stringify(join(root,'fixed'))})){
      console.error(${corners}&&!fs.existsSync(${JSON.stringify(join(root,'answered'))})?'the shop is closed on Sundays':'the price list is missing');process.exit(1);}`,
    drive:async(handle,reports,root)=>{
      const hold=reports.needs;
      if(!hold||holds.some(item=>item.id===hold.id))return false;
      holds.push(hold);
      if(holds.length===1){
        writeFileSync(join(root,'answered'),'');
        await handle.signal('amend','The opening hours are repaired, go on.');
      }else{
        writeFileSync(join(root,'fixed'),'');
        await handle.executeUpdate('recheck',{args:[{hold:hold.id}]});
      }
      return true;
    }});
  assert.equal(holds.length,2);
  assert.equal(holds[0].ask.outside,'Repair the opening hours on main.');
  assert.match(holds[1].reason,/This change did not cause it: the version before fails unit in the same way\./);
  assert.equal(holds[1].outside,undefined);
  assert.equal(result.verification.pass,true);
});

test('after two failed repairs the Developer names the assumption they shared',{timeout},async t=>{
  const checkScript=()=>`if(${corners}<4){console.error('corner '+${corners}+' of 4 is broken');process.exit(1);}`;
  const {result,developer}=await triageScenario(t,{...live,decision:approach,checkScript});
  assert.equal(result.verification.pass,true);
  assert.deepEqual(developer.map(input=>/`Shared assumption: …`/.test(input)),[false,false,false,true]);
  assert.match(developer[3],/Stop tuning the loop/,'beside the approach that the Orchestrator chose');
  const older=await triageScenario(t,{...live,reviewOptions:{livePatches:livePatchIds.filter(id=>id!=='shared-assumption')},decision:approach,checkScript});
  assert.equal(older.developer.length,4);
  assert.doesNotMatch(older.developer.join(''),/Shared assumption/,'a ticket from before the update keeps its input');
});

test('a failure that only the change has stops when a repair leaves it as it was',{timeout},async t=>{
  const {developer,triages}=await triageScenario(t,{...live,decision:{decision:'ask-owner',question:'Drop the corner?',suggestions:[
    {label:'Drop',consequence:'No corner',recommended:true,why:'Simple',amendment:'drop it'},{label:'Keep',consequence:'Corner',amendment:'keep it'}]},
  checkScript:root=>`const fs=require('node:fs');if(!fs.existsSync(${JSON.stringify(join(root,'fixed'))})&&${corners}){console.error('no corners allowed');process.exit(1);}`,
  drive:async(handle,reports,root)=>{
    if(!reports.needs||existsSync(join(root,'fixed')))return false;
    writeFileSync(join(root,'fixed'),'');
    await handle.executeUpdate('recheck',{args:[{hold:reports.needs.id}]});
    return true;
  }});
  assert.equal(developer.length,2);
  assert.match(triages[0].reason,/^Repairs stopped, because the same failure came back after a repair\. The old version passed unit when it ran there once/);
});

test('a review that rejects the same unchanged work again goes to the Orchestrator, not to another repair',{timeout},async t=>{
  const finding={finding:'The window is ignored'};
  const {result,triages,seen}=await triageScenario(t,{...live,unchangedDuringRepair:true,
    roundFindings:[{...finding,class:'criterion: a'},{...finding,class:'criterion: b',readingPoint:'elsewhere'},{...finding,class:'criterion: c',readingPoint:'a third place'}]});
  assert.equal(triages.length,1);
  assert.match(triages[0].reason,/the last repair changed no code/);
  assert.equal(stages(seen).filter(event=>event.stage==='Verifying').length>=2,true);
  assert.equal(result.verification.pass,true,'the owner took the proposed rule');
});

test('a ticket that started before the update keeps its old repair path',{timeout},async t=>{
  const {result,developer,triages}=await triageScenario(t,{roundFindings:[],checkScript:()=>`const text=require('node:fs').readFileSync('feed.py','utf8');
    if(text.split('# corner').length<4){console.error('a corner is missing');process.exit(1);}`});
  assert.equal(result.verification.pass,true);
  assert.equal(developer.length,3);
  assert.equal(triages.length,0);
  assert.doesNotMatch(developer[1],/failed twice/);
});
