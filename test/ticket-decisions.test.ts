import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InvocationOutcome, TicketRun, Verification } from '../src/temporal/invocation-types.ts';
import { dependsOnFailed, incompleteModelTurn, isEnvironmentalCheckFailure, planningFailure, repairKind, repairableCheckFailure, repairsSpent, vanishedDeveloperHold }
  from '../src/temporal/ticket-decisions.ts';

// The ticket workflow's decisions are plain functions (#971): these run without a Temporal service.
const outcome = (extra: Partial<InvocationOutcome>): InvocationOutcome => ({ state: 'completed', directory: '/tmp/run', ...extra });

test('a contribution depends on a failed one only through its declared dependencies', () => {
  const failed = [outcome({ contribution: { key: 'a', dependencies: [] } })];
  assert.equal(dependsOnFailed(outcome({ contribution: { key: 'b', dependencies: ['a'] } }), failed), true);
  assert.equal(dependsOnFailed(outcome({ contribution: { key: 'c', dependencies: ['x'] } }), failed), false);
  assert.equal(dependsOnFailed(outcome({}), failed), false);
});

test('a repair is a check, merge or Verifier repair by what failed', () => {
  assert.equal(repairKind({ checkFailure: {} as never }), 'check');
  assert.equal(repairKind({ reconciliation: {} as never }), 'merge');
  assert.equal(repairKind({}), 'verifier');
});

test('only an unexplained incomplete model response counts as an incomplete turn', () => {
  assert.equal(incompleteModelTurn(outcome({ failure: 'Error: incomplete response returned' })), true);
  assert.equal(incompleteModelTurn(outcome({ failure: 'Claude worker turn failed (max_tokens): stop' })), true);
  assert.equal(incompleteModelTurn(outcome({ failure: 'incomplete response', failureCode: 'INVOCATION_DEADLINE' })), false);
  assert.equal(incompleteModelTurn(outcome({ failure: 'incomplete response', stopRequested: true } as Partial<InvocationOutcome>)), false);
  assert.equal(incompleteModelTurn(outcome({ state: 'interrupted', failure: 'incomplete response' })), false);
  assert.equal(incompleteModelTurn(outcome({ failure: 'Tests failed' })), false);
});

test('a check failure is repairable when the check itself failed, not when it could not run', () => {
  assert.equal(repairableCheckFailure({ state: 'completed', exitCode: 1 }), true);
  assert.equal(repairableCheckFailure({ state: 'completed', exitCode: 1, failure: 'spawn failed' }), false);
  assert.equal(repairableCheckFailure({ state: 'completed', exitCode: 0 }), false);
  assert.equal(repairableCheckFailure({ state: 'interrupted', failureCode: 'INVOCATION_DEADLINE' }), false);
  assert.equal(repairableCheckFailure({ state: 'interrupted', failureCode: 'INVOCATION_DEADLINE' }, {} as never), true);
  assert.equal(repairableCheckFailure({ state: 'completed', failureCode: 'ENOENT' }, {} as never), true);
});

test('a busy port or missing exit code is environmental; a plain assertion failure is not', () => {
  assert.equal(isEnvironmentalCheckFailure({ state: 'completed' }, []), true);
  assert.equal(isEnvironmentalCheckFailure({ state: 'completed', exitCode: 1 }, ['unit failed. Its output ends:\nAssertionError: 1 !== 2']), false);
  assert.equal(isEnvironmentalCheckFailure({ state: 'completed', exitCode: 1, failureCode: 'INVOCATION_DEADLINE' }, []), false);
  assert.equal(isEnvironmentalCheckFailure({ state: 'completed', exitCode: 1, contentionExhausted: true } as never, []), true);
});

test('a stop says the repairs that were really made, and why it stops when there was none',()=>{
  const verification={base:'b',pass:false,status:'rejected',findings:['The total tests were rewritten.'],evidence:[],directory:'d'} as unknown as Verification;
  const made=(repairs:number)=>({repairs,teamRepairSequence:0}) as unknown as TicketRun;
  assert.equal(repairsSpent(made(0),verification),'The Verifier rejected it: The total tests were rewritten.');
  assert.equal(repairsSpent(made(1),verification),'Stopped after 1 repair round; the last findings remain.');
  assert.equal(repairsSpent(made(0),{...verification,checkFailure:{name:'unit',tier:'fast',stage:'candidate'}}),'The unit check fails.');
});

test('a question about an interrupted Developer names the role without the cut ticket title',()=>{
  const run=(name:string)=>({owner:{agent:{role:'developer',name}}}) as unknown as TicketRun;
  const ended={state:'interrupted'} as unknown as InvocationOutcome;
  for(const name of ['developer','Developer · Show how many of an article are in the c · 1a2b'])
    assert.match(vanishedDeveloperHold(run(name),ended).ask!.question,/^The Developer's process ended 3 times without a result, last at /);
});

test('a failed planning turn says what stopped it', () => {
  const finding = 'The intake role did not complete successfully';
  const said = (extra: Partial<InvocationOutcome>) => planningFailure(outcome({ exitCode: -1, ...extra }), finding).finding;
  assert.equal(said({ failure: 'Error: Claude worker turn failed: API Error: Connection refused (ECONNREFUSED)' }),
    `${finding}: Claude worker turn failed: API Error: Connection refused (ECONNREFUSED)`);
  assert.equal(said({ launchFailure: 'spawn claude ENOENT' }), `${finding}. It never started: spawn claude ENOENT`);
  assert.equal(said({}), finding);
});
