import assert from 'node:assert/strict';
import test from 'node:test';
import {cancelledForHotfix, clearLaneForHotfix, resumeAfterHotfix, type LaneApi, type LaneRun} from '../scripts/ci-hotfix-lane.ts';

function fakeGitHub(runs: LaneRun[], jobsOf: Record<number, {conclusion: string|null}[]> = {}) {
  const calls: string[] = [];
  const api: LaneApi = (method, path) => {
    calls.push(method+' '+path);
    const list = /^actions\/workflows\/ci\.yml\/runs\?(?:status=(\w+)&)?per_page=100$/.exec(path);
    if (method === 'GET' && list) return {workflow_runs: runs.filter(run => !list[1] || run.status === list[1])};
    const jobs = /^actions\/runs\/(\d+)\/jobs\?per_page=100$/.exec(path);
    if (method === 'GET' && jobs) return {jobs: jobsOf[Number(jobs[1])] ?? [{conclusion: 'success'}, {conclusion: 'cancelled'}]};
    const one = /^actions\/runs\/(\d+)(\/cancel|\/rerun-failed-jobs|\/rerun)?$/.exec(path);
    const run = runs.find(item => item.id === Number(one?.[1]));
    if (!one || !run) throw Error('Unexpected call '+method+' '+path);
    if (!one[2] && method === 'GET') return {...run};
    if (one[2] === '/cancel') Object.assign(run, {status: 'completed', conclusion: 'cancelled'});
    if (one[2]?.startsWith('/rerun')) Object.assign(run, {status: 'queued', conclusion: null, run_attempt: (run.run_attempt ?? 1) + 1});
    return {};
  };
  return {api, calls};
}
const run = (id: number, head_branch: string, status: string, created_at: string, conclusion: string|null = null,
  updated_at = created_at): LaneRun => ({id, head_branch, status, conclusion, created_at, updated_at, run_attempt: 1});
const stillClock = () => {
  let now = Date.parse('2026-12-11T12:00:00Z');
  return {now: () => now, sleep: (ms: number) => { now += ms; }};
};

test('a hotfix export cancels only the other active container export runs', () => {
  const runs = [run(1, 'crucible/ci/cloud-a/x', 'in_progress', '2026-12-11T09:00:00Z'),
    run(6, 'crucible/ci/runner-check/v', 'in_progress', '2026-12-11T09:00:00Z'),
    run(2, 'crucible/ci/cloud-b/y', 'queued', '2026-12-11T09:01:00Z'),
    run(3, 'crucible/ci/hotfix-c/z', 'queued', '2026-12-11T09:02:00Z'),
    run(4, 'next', 'in_progress', '2026-12-11T09:03:00Z'),
    run(5, 'crucible/ci/cloud-d/w', 'completed', '2026-12-11T08:00:00Z', 'success')];
  const {api} = fakeGitHub(runs);
  const lines: string[] = [];
  assert.deepEqual(clearLaneForHotfix(api, line => lines.push(line)).sort(), [1, 2]);
  assert.deepEqual(runs.map(item => item.conclusion), ['cancelled', null, 'cancelled', null, null, 'success']);
  assert.equal(lines.length, 2);
});

test('only a cancellation followed soon by a hotfix run, with no failed job, counts as a hotfix-lane cancellation', () => {
  const runs = [run(1, 'crucible/ci/cloud-a/x', 'completed', '2026-12-11T09:00:00Z', 'cancelled', '2026-12-11T09:04:00Z'),
    run(2, 'crucible/ci/cloud-b/y', 'completed', '2026-12-11T09:10:00Z', 'cancelled', '2026-12-11T09:12:00Z'),
    run(3, 'crucible/ci/hotfix-c/z', 'in_progress', '2026-12-11T09:05:00Z'),
    run(4, 'crucible/ci/cloud-d/w', 'completed', '2026-12-11T09:00:00Z', 'failure'),
    run(5, 'crucible/ci/cloud-e/v', 'completed', '2026-12-11T09:00:00Z', 'cancelled', '2026-12-11T09:04:00Z'),
    run(7, 'crucible/ci/cloud-f/u', 'completed', '2026-12-11T08:00:00Z', 'cancelled', '2026-12-11T08:10:00Z'),
    run(8, 'crucible/ci/runner/t', 'completed', '2026-12-11T09:00:00Z', 'cancelled', '2026-12-11T09:04:00Z')];
  const {api} = fakeGitHub(runs, {5: [{conclusion: 'failure'}, {conclusion: 'cancelled'}]});
  assert.equal(cancelledForHotfix(api, 1, stillClock(), 1), true);
  assert.equal(cancelledForHotfix(api, 2, stillClock(), 1), false, 'the hotfix started before this run');
  assert.equal(cancelledForHotfix(api, 3, stillClock(), 1), false);
  assert.equal(cancelledForHotfix(api, 4, stillClock(), 1), false, 'a failed run is never resumed');
  assert.equal(cancelledForHotfix(api, 5, stillClock(), 1), false, 'a cancelled run with a failed job is never resumed');
  assert.equal(cancelledForHotfix(api, 7, stillClock(), 1), false, 'the hotfix came long after this cancellation');
  assert.equal(cancelledForHotfix(api, 8, stillClock(), 1), false, 'Runner check runs are not in the lane');
});

test('a cancelled export waits for a hotfix run that is still being exported', () => {
  const runs = [run(1, 'crucible/ci/cloud-a/x', 'completed', '2026-12-11T09:00:00Z', 'cancelled', '2026-12-11T09:04:00Z')];
  const {api} = fakeGitHub(runs);
  let now = Date.parse('2026-12-11T09:04:30Z'), sleeps = 0;
  const clock = {now: () => now, sleep: (ms: number) => {
    now += ms;
    if (++sleeps === 3) runs.push(run(3, 'crucible/ci/hotfix-c/z', 'queued', '2026-12-11T09:06:00Z'));
  }};
  assert.equal(cancelledForHotfix(api, 1, clock, 30_000), true);
  const {api: quiet} = fakeGitHub([{...runs[0]!}]);
  let later = Date.parse('2026-12-11T09:04:30Z');
  assert.equal(cancelledForHotfix(quiet, 1, {now: () => later, sleep: ms => { later += ms; }}, 60_000), false);
  assert.ok(later >= Date.parse('2026-12-11T09:19:00Z'), 'it gives up once the push window closes');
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

test('a run that a hotfix cancelled while it waited in line starts again from the beginning', () => {
  const runs = [run(1, 'crucible/ci/cloud-a/x', 'pending', '2026-12-11T09:00:00Z')];
  const {api, calls} = fakeGitHub(runs, {1: []});
  assert.deepEqual(clearLaneForHotfix(api, () => {}), [1]);
  assert.equal(resumeAfterHotfix(api, 1, 10_000_000, {now: () => 0, sleep: () => { Object.assign(runs[0]!, {status: 'completed', conclusion: 'success'}); }}, () => {}), 'success');
  assert.ok(calls.includes('POST actions/runs/1/rerun') && !calls.includes('POST actions/runs/1/rerun-failed-jobs'));
});
