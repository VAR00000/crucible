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
