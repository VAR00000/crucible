import assert from 'node:assert/strict';
import {test} from 'node:test';
import {Ledger, formatTotal, inDateRange, normalizeLabel, sortByDate, subtotal, totalsByCategory} from './ledger.mjs';

const first = {id:'a', label:'Tea', category:'food', cents:350, date:'2026-02-01'};
const second = {id:'b', label:'Bus', category:'travel', cents:200, date:'2026-02-02'};
const third = {id:'c', label:'Coffee', category:'food', cents:200, date:'2026-02-03'};

test('display and empty totals', () => {
  assert.equal(normalizeLabel(' Tea '), 'Tea');
  assert.equal(formatTotal(105), '$1.05');
  assert.equal(subtotal([]), 0);
});

test('summaries and ordering', () => {
  assert.equal(subtotal([first,second,third]), 750);
  assert.deepEqual([...totalsByCategory([first,second,third])], [['food',550],['travel',200]]);
  assert.deepEqual(inDateRange([first,second,third], '2026-01-31', '2026-02-04'), [first,second,third]);
  assert.deepEqual(sortByDate([third,first,second]), [first,second,third]);
});

test('ledger keeps entries in insertion order and rejects duplicate IDs', () => {
  const ledger = new Ledger();
  ledger.add(first);
  ledger.add(second);
  assert.throws(() => ledger.add(first), /Duplicate ID/);
  assert.deepEqual(ledger.entries(), [first,second]);
  assert.equal(ledger.balance(), 550);
});
