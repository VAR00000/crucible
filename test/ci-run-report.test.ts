import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {newFailures, runTitle} from '../scripts/ci-run-report.ts';

test('the title of a run says what it tests, without links to unrelated public issues', () => {
  const log = (subject: string) => (...args: string[]) => args[0] === 'log' ? subject+'\nFix a review finding' : 'Release 1.8.3; all fixes (#1454)';
  assert.equal(runTitle(log('Repeat only failed test files (#1460)'), 'a', 'b'), 'Repeat only failed test files');
  assert.equal(runTitle(log('Fix #12 for @owner  again'), 'a', 'b'), 'Fix for owner again');
  assert.equal(runTitle(log('Name the guide (#1395) [skip ci]'), 'a', 'b'), 'Name the guide', 'GitHub starts no run for that marker');
  assert.equal(runTitle(log('unused'), 'b', 'b'), 'Release 1.8.3; all fixes', 'a commit tested as its own base');
  assert.equal(runTitle(log(''), 'a', 'b', 'Release 1.8.4'), 'Release 1.8.4');
  assert.equal(runTitle(log('x'.repeat(200)), 'a', 'b').length, 100);
});

test('a failed part is told once, with the files that failed in it', () => {
  const jobs = [{id: 1, name: 'suite (3)', status: 'completed', conclusion: 'failure'}, {id: 2, name: 'check', status: 'in_progress', conclusion: null as string | null},
    {id: 3, name: 'linux (1)', status: 'completed', conclusion: 'success'}, {id: 4, name: 'ci', status: 'completed', conclusion: 'failure'}];
  const seen = new Set<number>();
  const look = () => newFailures(() => ({jobs}), job => String(job), log => log === '1' ? {files: [], failed: ['test/a.test.ts', 'test/b.test.ts']} : undefined, 7, seen);
  const first = look();
  assert.equal(first.length, 1);
  assert.match(first[0]!, /^Failed: suite \(3\): test\/a\.test\.ts, test\/b\.test\.ts\. /);
  assert.deepEqual(look(), []);
  jobs[1]!.conclusion = 'failure';
  assert.match(look()[0]!, /^Failed: check\. /);
});
