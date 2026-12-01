import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RepairBudget } from '../src/repair-budget.ts';

test('only source rejections spend the budget; merges and check failures have their own bounds', () => {
  const budget = new RepairBudget(2);
  assert.equal(budget.reject('check', 'a'), false, 'a check failure costs nothing');
  assert.equal(budget.reject('check', 'a'), false, 'nor does an unchanged answer to it');
  assert.equal(budget.reject('merge', 'm1', 'a'), false);
  assert.equal(budget.reject('check', 'm1', 'm1'), false, 'the Runner merge is not a source change');
  assert.equal(budget.reject('verifier', 'b'), false, 'a source change after a check failure is charged, then the rejection: 2 of 2');
  assert.equal(budget.reject('verifier', 'c'), true);
  assert.deepEqual(budget.kinds, { verifier: 2, check: 3, merge: 1 });
});

test('an amendment restarts the merge limit and the round ceiling, not only the source budget', () => {
  const merges = new RepairBudget(2);
  assert.equal(merges.reject('merge', 'a'), false);
  assert.equal(merges.reject('merge', 'b'), false);
  merges.amend();
  assert.equal(merges.reject('merge', 'c'), false, 'the merge limit counts under the current brief');
  assert.equal(merges.reject('merge', 'd'), false);
  assert.equal(merges.reject('merge', 'e'), true);
  const ceiling = new RepairBudget(1);
  for (let round = 0; round < 6; round++) assert.equal(ceiling.reject('check', 'a'), false);
  ceiling.amend();
  assert.equal(ceiling.reject('check', 'a'), false, 'the 3 x max + 3 ceiling restarts with the amended brief');
  for (let round = 0; round < 5; round++) ceiling.reject('check', 'a');
  assert.equal(ceiling.reject('check', 'a'), true, 'the ceiling still binds under one brief');
  assert.deepEqual(ceiling.kinds, { verifier: 0, check: 13, merge: 0 }, 'lifetime counts continue');
});
