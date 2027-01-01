import './require-harness.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validatePlan } from '../src/work/planning.ts';

test('invalid plans cannot lose acceptance', () => {
  const acceptance = ['API documented', 'Client documented'];
  const api = { key: 'api', outcome: 'API contract', acceptance: ['Integer total'], covers: [0], dependencies: [] };
  const client = { key: 'client', outcome: 'Client example', acceptance: ['Uses API'], covers: [1], dependencies: ['api'] };
  validatePlan([api, client], acceptance);
  for (const plan of [
    [api], [],
    [api, { ...client, key: 'api' }],
    [api, { ...client, dependencies: ['missing'] }],
    [{ ...api, dependencies: ['client'] }, client],
    [api, { ...client, covers: [2] }],
    [api, { ...client, acceptance: [] }],
  ]) assert.throws(() => validatePlan(plan, acceptance), /plan/i, JSON.stringify(plan));
});

test('a refused plan names every fault of its tickets, whatever the planner sent (STATE-003)', () => {
  const ticket = { key: 'api', outcome: 'API contract', acceptance: ['Integer total'], covers: [0], dependencies: [] };
  const refusal = (plan: unknown, acceptance: string[] = ['API documented']) => {
    try { validatePlan(plan as Parameters<typeof validatePlan>[0], acceptance); } catch (error) { return (error as Error).message.replace('Plan refused. ', ''); }
    return 'accepted';
  };
  const uncovered = ' No ticket covers goal criterion 0: "API documented". Add its index to the covers of the ticket that meets it.';
  const list = 'needs acceptance: a list of at least one criterion.', keys = 'needs dependencies: a list of ticket keys, empty without any.';
  const covers = 'Ticket "api" needs covers: valid goal criterion indices, only 0.';
  for (const [change, expected] of [
    [{}, 'accepted'],
    [{ key: '  ' }, 'Ticket 1 needs a key.'],
    [{ key: 7 }, 'Ticket 1 needs a key.'],
    [{ outcome: ' ' }, 'Ticket "api" needs an outcome.'],
    [{ outcome: undefined }, 'Ticket "api" needs an outcome.'],
    [{ acceptance: 'Integer total' }, `Ticket "api" ${list}`],
    [{ acceptance: ['Integer total', ' '] }, `Ticket "api" ${list}`],
    [{ acceptance: [7, 'Integer total'] }, `Ticket "api" ${list}`],
    [{ dependencies: 'store' }, `Ticket "api" ${keys}`],
    [{ dependencies: undefined }, `Ticket "api" ${keys}`],
    [{ dependencies: [7] }, `Ticket "api" ${keys}`],
    [{ covers: [] }, covers + uncovered],
    [{ covers: 0 }, covers + uncovered],
    [{ covers: [0, -1, 1, 0.5, 'x'] }, 'Ticket "api" covers -1, 1, 0.5, "x"; valid goal criterion indices are only 0.'],
  ] as const) assert.equal(refusal([{ ...ticket, ...change }]), expected, JSON.stringify(change));
  for (const nothing of [null, undefined, 'api', 7]) assert.equal(refusal([ticket, nothing]), 'Ticket 2 is not an object.');
  for (const nothing of [[], {}, 'plan']) assert.equal(refusal(nothing), 'Plan needs independently verifiable outcomes');
  assert.equal(refusal([{ ...ticket, covers: [0, 1, 2, 3] }], ['A', 'B', 'C']), 'Ticket "api" covers 3; valid goal criterion indices are 0 to 2.');
  assert.match(refusal([ticket], []), /covers 0; valid goal criterion indices are none, because the brief has no acceptance\.$/);
  // Case and spacing do not make a second job, and a long criterion is cut.
  assert.equal(refusal([ticket, { ...ticket, key: 'twin', outcome: ' API   CONTRACT ' }]),
    'Tickets "api" and "twin" are duplicate outcomes; keep the work in one cohesive assignment.');
  assert.match(refusal([ticket], ['API documented', 'x'.repeat(200)]), /goal criterion 1: "x{160}"\./);
});
