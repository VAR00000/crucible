import assert from 'node:assert/strict';
import test from 'node:test';
import {cancelledForHotfix, clearLaneForHotfix, resumeAfterHotfix, type LaneApi, type LaneRun} from '../scripts/ci-hotfix-lane.ts';

function fakeGitHub(runs: LaneRun[]) {
  const calls: string[] = [];
  const api: LaneApi = (method, path) => {
    calls.push(method+' '+path);
    const list = /^actions\/workflows\/ci\.yml\/runs\?(?:status=(\w+)&)?per_page=100$/.exec(path);
    if (method === 'GET' && list) return {workflow_runs: runs.filter(run => !list[1] || run.status === list[1])};
    const one = /^actions\/runs\/(\d+)(\/cancel|\/rerun-failed-jobs)?$/.exec(path);
    const run = runs.find(item => item.id === Number(one?.[1]));
    if (!one || !run) throw Error('Unexpected call '+method+' '+path);
    if (!one[2] && method === 'GET') return {...run};
    if (one[2] === '/cancel') Object.assign(run, {status: 'completed', conclusion: 'cancelled'});
    if (one[2] === '/rerun-failed-jobs') Object.assign(run, {status: 'queued', conclusion: null, run_attempt: (run.run_attempt ?? 1) + 1});
    return {};
  };
  return {api, calls};
}
const run = (id: number, head_branch: string, status: string, created_at: string, conclusion: string|null = null): LaneRun =>
  ({id, head_branch, status, conclusion, created_at, run_attempt: 1});

test('a hotfix export cancels only the other active candidate runs', () => {
  const runs = [run(1, 'crucible/ci/cloud-a/x', 'in_progress', '2026-12-11T09:00:00Z'),
    run(2, 'crucible/ci/cloud-b/y', 'queued', '2026-12-11T09:01:00Z'),
    run(3, 'crucible/ci/hotfix-c/z', 'queued', '2026-12-11T09:02:00Z'),
    run(4, 'next', 'in_progress', '2026-12-11T09:03:00Z'),
    run(5, 'crucible/ci/cloud-d/w', 'completed', '2026-12-11T08:00:00Z', 'success')];
  const {api} = fakeGitHub(runs);
  const lines: string[] = [];
  assert.deepEqual(clearLaneForHotfix(api, line => lines.push(line)).sort(), [1, 2]);
  assert.deepEqual(runs.map(item => item.conclusion), ['cancelled', 'cancelled', null, null, 'success']);
  assert.equal(lines.length, 2);
});

test('only a cancellation followed by a hotfix run counts as a hotfix-lane cancellation', () => {
  const runs = [run(1, 'crucible/ci/cloud-a/x', 'completed', '2026-12-11T09:00:00Z', 'cancelled'),
    run(2, 'crucible/ci/cloud-b/y', 'completed', '2026-12-11T09:10:00Z', 'cancelled'),
    run(3, 'crucible/ci/hotfix-c/z', 'in_progress', '2026-12-11T09:05:00Z'),
    run(4, 'crucible/ci/cloud-d/w', 'completed', '2026-12-11T09:00:00Z', 'failure')];
  const {api} = fakeGitHub(runs);
  assert.equal(cancelledForHotfix(api, 1), true);
  assert.equal(cancelledForHotfix(api, 2), false, 'the hotfix started before this run');
  assert.equal(cancelledForHotfix(api, 3), false);
  assert.equal(cancelledForHotfix(api, 4), false, 'a failure is never rerun by the lane');
});

test('a cancelled run waits for the hotfix, reruns its unfinished jobs and reports the new attempt', () => {
  const runs = [run(1, 'crucible/ci/cloud-a/x', 'completed', '2026-12-11T09:00:00Z', 'cancelled'),
    run(3, 'crucible/ci/hotfix-c/z', 'in_progress', '2026-12-11T09:05:00Z')];
  const {api, calls} = fakeGitHub(runs);
  let now = 0, sleeps = 0;
  const clock = {now: () => now, sleep: (ms: number) => {
    now += ms; sleeps++;
    if (sleeps === 2) Object.assign(runs[1]!, {status: 'completed', conclusion: 'success'});
    if (runs[0]!.run_attempt === 2) Object.assign(runs[0]!, {status: 'completed', conclusion: 'success'});
  }};
  assert.equal(resumeAfterHotfix(api, 1, 10_000_000, clock, () => {}), 'success');
  assert.equal(calls.filter(call => call === 'POST actions/runs/1/rerun-failed-jobs').length, 1);
  assert.ok(calls.indexOf('POST actions/runs/1/rerun-failed-jobs') > calls.lastIndexOf('GET actions/workflows/ci.yml/runs?status=in_progress&per_page=100'));
});

test('the wait for a hotfix stops at the deadline without rerunning', () => {
  const runs = [run(1, 'crucible/ci/cloud-a/x', 'completed', '2026-12-11T09:00:00Z', 'cancelled'),
    run(3, 'crucible/ci/hotfix-c/z', 'in_progress', '2026-12-11T09:05:00Z')];
  const {api, calls} = fakeGitHub(runs);
  let now = 0;
  assert.equal(resumeAfterHotfix(api, 1, 60_000, {now: () => now, sleep: ms => { now += ms; }}, () => {}), 'timed_out');
  assert.ok(!calls.some(call => call.includes('rerun')));
});
