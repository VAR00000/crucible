import './require-harness.ts';
import assert from 'node:assert/strict';
import {readdirSync} from 'node:fs';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import * as suite from './full-suite.ts';
import {testLeaseKind} from './test-lease.ts';

const root = fileURLToPath(new URL('../', import.meta.url));

test('full and fast suites lease exclusively, while focused tests choose by resource use', () => {
  assert.equal(testLeaseKind(true,[]),'suite');
  assert.equal(testLeaseKind(false,['test/parallelism.test.ts']),undefined);
  assert.equal(testLeaseKind(false,['test\\temporal\\parallel-source.test.mjs']),'scenario');
  assert.equal(testLeaseKind(false,['test/dashboard-browser-desktop.test.ts']),'browser');
  assert.equal(testLeaseKind(false,['test/dashboard.test.ts']),undefined);
  assert.equal(testLeaseKind(false,['test/dashboard-browser.test.ts','test/dispatch-slots.test.ts']),'suite');
});

test('one through eight shards partition every file in the complete suite exactly once', () => {
  const files = suite.suiteFiles(root);
  const filesIn = (directory: string, suffix: string) => readdirSync(new URL('../' + directory, import.meta.url))
    .filter(name => name.endsWith(suffix)).map(name => directory + '/' + name);
  assert.deepEqual(files.toSorted(), [
    ...filesIn('test', '.test.ts'),
    ...filesIn('test/temporal', '.test.mjs'),
    ...filesIn('test/temporal/deploy', '.test.mjs'),
    'test/test_preserved_tests.py',
  ].sort());

  const pools=suite.suitePools(files.filter(file=>!file.endsWith('.py')));
  assert.ok(pools.unit.includes('test/full-suite.test.ts'));
  assert.ok(pools.temporal.includes('test/temporal/goal-history-replay.test.mjs'));
  assert.ok(pools.serial.includes('test/temporal/deploy/persistence.test.mjs'));
  assert.ok(pools.serial.includes('test/machine-leases.test.ts'),'lease tests launch nested Windows harnesses');
  assert.ok(pools.serial.includes('test/superagent-waking.test.ts'));

  const timings = Object.fromEntries(files.filter((_, index) => index % 4 === 0)
    .map((file, index) => [file, index * 3 + 1]));
  for (const previous of [{}, timings]) {
    for (let count = 1; count <= 8; count++) {
      const actual = Array.from({length: count}, (_, index) =>
        suite.shardFiles(files, {index: index + 1, count}, previous));
      assert.deepEqual(actual.flat().sort(), files.toSorted(), `partition with ${count} shards`);
    }
  }
});

test('shards balance recorded durations and resolve ties by file name', () => {
  const files = ['f', 'd', 'a', 'e', 'b', 'c'];
  const previous = {a: 9, b: 8, c: 7, d: 6, e: 5, f: 4};
  const first = {index: 1, count: 2};
  const second = {index: 2, count: 2};
  assert.deepEqual(suite.shardFiles(files, first, previous), ['a', 'd', 'e']);
  assert.deepEqual(suite.shardFiles(files.toReversed(), second, previous), ['b', 'c', 'f']);
  assert.deepEqual(suite.shardFiles(files, first, {}), ['a', 'c', 'e']);
  assert.deepEqual(suite.shardFiles(files, second, {}), ['b', 'd', 'f']);
});

test('shard indexes are one-based and bounded by the shard count', () => {
  assert.deepEqual(suite.parseSuiteShard('2/6'), {index: 2, count: 6});
  for (const invalid of ['0/6', '1/0', '7/6', '1.5/6', '1', '1/9007199254740992']) {
    assert.throws(() => suite.parseSuiteShard(invalid), /--shard/);
  }
});
