import './require-harness.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FactoryStore } from '../src/store.ts';
import type { Project } from '../src/project.ts';
import { fakeTrackerTools } from './fake-tracker.ts';
import type { DecisionRecord } from '../src/orchestrator-triage.ts';
// @ts-expect-error The activities are plain JavaScript.
import { bindSplitRemainder, readTicketDecisions, recordTicketDecision } from '../experiments/temporal/triage-activities.mjs';

// A split's remainder is filed at most once, keyed by its decision, and the ticket is narrowed only once it is bound.
test('a split remainder is claimed before filing, filed once, and an unconfirmed claim is never filed again', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-split-')), repo = join(root, 'repo'); mkdirSync(repo);
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore', windowsHide: true });
  const state = join(root, 'factory.sqlite'), store = new FactoryStore(state);
  const project: Project = { id: 'p', repo, target: 'main', checks: [], tracker: { type: 'github', repo: 'acme/widgets' } };
  store.registerProject(project);
  const intake = store.createIntake('p', 'Capture Feed');
  store.close();
  const { env, calls } = fakeTrackerTools(root);
  const saved = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => { for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]; Object.assign(process.env, saved); });
  const location = { state, intake: intake.id, key: 'outcome' };
  const remainder = { outcome: 'Request Feed releases for dated items', acceptance: ['capture_feed requests a release for every dated item'] };
  const first = await bindSplitRemainder(location, { decision: 'D-11111111', remainder });
  assert.deepEqual(first, { url: 'https://github.com/acme/widgets/issues/41' });
  // A retried activity after a lost acknowledgement returns the same binding and files nothing new.
  assert.deepEqual(await bindSplitRemainder(location, { decision: 'D-11111111', remainder }), first);
  assert.equal(calls().filter(call => call.args.includes('create')).length, 1);
  assert.match(calls()[0]!.stdin, /Split by decision D-11111111/);
  // A claim whose filing was never confirmed is not filed a second time; the split then goes to the owner.
  process.env.FAKE_TRACKER_FAIL = 'network down';
  const failed = await bindSplitRemainder(location, { decision: 'D-22222222', remainder });
  assert.ok('unconfirmed' in failed);
  delete process.env.FAKE_TRACKER_FAIL;
  const again = await bindSplitRemainder(location, { decision: 'D-22222222', remainder });
  assert.ok('unconfirmed' in again, 'not filed again');
  assert.equal(calls().filter(call => call.args.includes('create')).length, 2, 'only the one failed attempt');
  // The decision record later completes the claim; claims without decision text are not decisions.
  await recordTicketDecision(location, { id: 'D-11111111', kind: 'split', title: 'Capture first', text: 'Settled by Orchestrator: split', by: 'orchestrator',
    at: new Date().toISOString(), status: 'active', remainder: { ...remainder, url: first.url } });
  const decisions: DecisionRecord[] = await readTicketDecisions(location);
  assert.equal(decisions.find(item => item.id === 'D-11111111')!.status, 'active');
  assert.equal(decisions.find(item => item.id === 'D-11111111')!.remainder!.url, first.url);
});
