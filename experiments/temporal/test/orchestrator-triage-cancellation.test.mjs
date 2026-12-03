import '../../../test/require-harness.ts';
import {herdrCoreSkip} from '../../../test/fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {triageScenario} from './orchestrator-triage-case.mjs';

test('orchestrator triage: cancelling the triage turn stops its process',{skip:herdrCoreSkip,timeout:300_000},async t=>{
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
