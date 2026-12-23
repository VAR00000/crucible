import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {busyCheckEndpoint,busyCheckOutput} from '../src/checks/check-resource-output.ts';

for(const [output,busy] of [
  ['Error: unable to bind type parameter',false],
  ['Error: listen EADDRINUSE: :::7233',true],
  ['Error: address already in use',true],
  ['Error: failed to bind to port 7233',true],
] as const)test(`check contention diagnostic: ${output}`,()=>{
  assert.equal(busyCheckOutput(output),busy);
});

test('compiler and linter diagnostics are never check contention evidence',()=>{
  for(const diagnostic of [
    "error TS2304: Cannot find name 'EADDRINUSE'.",
    "src/server.ts(12,4): error TS2304: Cannot find name 'EADDRINUSE'.",
    'C:\\project\\server.ts:12:4: error: address already in use',
    'port is busy.ts:12:4: error: unexpected filename',
  ]){
    assert.equal(busyCheckOutput(diagnostic),false,diagnostic);
    assert.equal(busyCheckEndpoint(diagnostic),false,diagnostic);
  }
});
