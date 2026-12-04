// Workflows that were running under the previous workflow version must replay on the current code: the capture decision and
// contribution containment changes are versioned with patched(), so an old history keeps its old commands.
import './require-harness.ts';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
// The Temporal worker types do not compile under this project's TypeScript settings; the test needs only two calls.
const workerModule='@temporalio/worker',protoModule='@temporalio/common/lib/proto-utils';
const {Worker,bundleWorkflowCode}=await import(workerModule) as {Worker:{runReplayHistory:(options:unknown,history:unknown,id:string)=>Promise<void>};
  bundleWorkflowCode:(options:unknown)=>Promise<unknown>};
const {historyFromJSON}=await import(protoModule) as {historyFromJSON:(value:unknown)=>unknown};

const recorded = JSON.parse(gunzipSync(readFileSync(new URL('../experiments/temporal/test/fixtures/contribution-capture-legacy.history.json.gz',import.meta.url))).toString('utf8')) as
  {recordedAt:string;root:string;status:string;histories:Record<string,{events:Record<string,any>[]}>};
const silent = {log(){},trace(){},debug(){},info(){},warn(){},error(){}};

test('legacy contribution capture histories replay on the current workflows, whole and cut at an outstanding capture',async()=>{
  assert.equal(recorded.recordedAt,'legacy-contribution-capture');
  assert.equal(recorded.status,'unavailable','the old code ended the owner unavailable');
  const workflowBundle = await bundleWorkflowCode({workflowsPath:fileURLToPath(new URL('../experiments/temporal/workflows.ts',import.meta.url)),logger:silent});
  let cut = 0;
  for (const [workflowId,history] of Object.entries(recorded.histories)) {
    await Worker.runReplayHistory({workflowBundle},historyFromJSON(history),workflowId);
    // A capture that was still running at cutover completes under the new code.
    const scheduled = history.events.findIndex(event=>event.activityTaskScheduledEventAttributes?.activityType?.name==='reviewCandidate');
    if (scheduled<0) continue;
    const pending = history.events.findIndex((event,index)=>index>scheduled&&event.workflowTaskStartedEventAttributes);
    await Worker.runReplayHistory({workflowBundle},historyFromJSON({events:history.events.slice(0,pending>0?pending:scheduled+1)}),workflowId);
    cut++;
  }
  assert.equal(cut,2,'both contributors were captured');
});
