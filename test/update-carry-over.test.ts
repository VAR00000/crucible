import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {describeOpen,onceOnlyRefusal,replayOnRelease,workerProtocol,type OpenWorkflow} from '../src/install/update-carry-over.ts';

const workflow=(id:string,title?:string):OpenWorkflow=>({state:'s',address:'a',namespace:'n',workflowId:id,runId:'r-'+id,
  workflowType:'goalWorkflow',intake:'intake-'+id,...(title?{title}:{})});

test('the release replay reports each history by the line its replay script prints for that file',t=>{
  const release=mkdtempSync(join(tmpdir(),'hf-carry-over-'));
  t.after(()=>rmSync(release,{recursive:true,force:true}));
  mkdirSync(join(release,'scripts'));
  // The release's own replay script: ok for the first file, a determinism failure for the second, nothing for the third.
  writeFileSync(join(release,'scripts','replay-history.mjs'),`
    const [ok,bad]=process.argv.slice(2);
    console.log(ok+' — goalWorkflow — 12 events — replay ok');
    console.error(bad+' — goalWorkflow — 9 events — DeterminismViolationError: Nondeterminism error: no command scheduled');
    process.exitCode=1;`);
  const results=replayOnRelease(release,[workflow('a'),workflow('b'),workflow('c')].map(item=>({workflow:item,json:'{}'})));
  assert.deepEqual(results.slice(0,2).map(result=>result.error),
    [undefined,'DeterminismViolationError: Nondeterminism error: no command scheduled']);
  // A history the script printed nothing for names the exit and the script's last output.
  assert.match(results[2]?.error??'',/^The replay exited with 1: .*DeterminismViolationError/);
  assert.deepEqual(replayOnRelease(release,[]),[]);
});

test('the worker protocol comes from the release source and goals are named once by title',()=>{
  assert.equal(workerProtocol('import x;\nexport const TEMPORAL_WORKER_PROTOCOL=106;\n'),106);
  assert.equal(workerProtocol('export const OTHER=1;'),undefined);
  assert.equal(describeOpen([workflow('a','Build the shop'),{...workflow('child'),intake:'intake-a',title:'Build the shop'},workflow('b')]),
    '"Build the shop", intake-b');
  // A request still in planning is titled with its own text (its case list included).
  assert.equal(describeOpen([workflow('a','Add a points line to the receipt.\n\n```crucible-cases\n{"cases":[]}\n```'),{...workflow('b'),title:'word '.repeat(40)}]),
    `"Add a points line to the receipt.", "${'word '.repeat(20).trimEnd()}…"`);
});

test('an update that a running step holds back says how long that can take and how to go on (#1137)',()=>{
  const step=(activityType:string)=>[{activityType,attempt:2,maximumAttempts:2}];
  const short=onceOnlyRefusal([workflow('a','Build the shop'),{...workflow('b'),onceOnly:step('inspectRemoteCi')}]);
  assert.equal(short,'intake-b is running a step that would be lost if the worker stopped (inspectRemoteCi). Run update again in a few minutes.');
  // An agent that waits for its usage limit is not done in a few minutes.
  assert.match(onceOnlyRefusal([{...workflow('a','Build the shop'),onceOnly:step('executeInvocation')}]),
    /^"Build the shop" is running .* waits for a usage limit, that can take hours: crucible pause ends the wait and keeps every goal\. Then run update, and crucible resume after it\.$/);
});
