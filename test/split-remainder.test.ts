import './require-harness.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { FactoryStore } from '../src/store.ts';
import type { Project } from '../src/project/project.ts';
import { openTracker } from '../src/project/tracker.ts';
import { fakeTrackerTools } from './fake-tracker.ts';
import type { DecisionRecord } from '../src/checks/orchestrator-triage.ts';
// @ts-expect-error The activities are plain JavaScript.
import { bindSplitRemainder, readTicketDecisions, recordTicketDecision } from '../src/temporal/triage-activities.mjs';

const github = { type: 'github', repo: 'acme/widgets' } as const;
const azure = { type: 'azure-devops', organization: 'https://dev.azure.com/acme', project: 'Widget Tools' } as const;
const remainder = { outcome: 'Request Feed releases for dated items', acceptance: ['capture_feed requests a release for every dated item'] };

function splitFixture(t: TestContext, tracker: Project['tracker'] = github) {
  const root = mkdtempSync(join(tmpdir(), 'hf-split-')), repo = join(root, 'repo'); mkdirSync(repo);
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore', windowsHide: true });
  const state = join(root, 'factory.sqlite'), store = new FactoryStore(state);
  const project: Project = { id: 'p', repo, target: 'main', checks: [], tracker };
  store.registerProject(project);
  const intake = store.createIntake('p', 'Capture Feed');
  store.close();
  const { env, calls } = fakeTrackerTools(root);
  const saved = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => { for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]; Object.assign(process.env, saved); });
  return { location: { state, intake: intake.id, key: 'outcome' }, repo, env, calls };
}

test('a split retry files one remainder when the first attempt crashes before create', async t => {
  const { location, calls } = splitFixture(t);
  const request = { decision: 'D-11111111', remainder };
  process.env.FAKE_TRACKER_CRASH_BEFORE_CREATE = '1';
  const failed = await bindSplitRemainder(location, request);
  assert.ok('unconfirmed' in failed);
  assert.match(failed.unconfirmed, /crashed before creating the ticket/);
  delete process.env.FAKE_TRACKER_CRASH_BEFORE_CREATE;

  const url = 'https://github.com/acme/widgets/issues/41';
  assert.deepEqual(await bindSplitRemainder(location, request), { url });
  assert.deepEqual(await bindSplitRemainder(location, request), { url });
  assert.equal(calls().filter(call => call.args.includes('create') || call.action === 'create').length, 2, 'one crashed attempt and one successful create');

  await recordTicketDecision(location, { id: request.decision, kind: 'split', title: 'Capture first', text: 'Settled by Orchestrator: split', by: 'orchestrator',
    at: new Date().toISOString(), status: 'active', remainder: { ...remainder, url } });
  const decisions: DecisionRecord[] = await readTicketDecisions(location);
  assert.equal(decisions.find(item => item.id === request.decision)!.status, 'active');
  assert.equal(decisions.find(item => item.id === request.decision)!.remainder!.url, url);
});

for (const tracker of [github, azure]) test(`a lost create acknowledgement rebinds the remainder in ${tracker.type}`, async t => {
  const { location, repo, env, calls } = splitFixture(t, tracker);
  const request = { decision: 'D-fedc4321', remainder };
  process.env.FAKE_TRACKER_LOSE_CREATE_ACK = '1';
  const lost = await bindSplitRemainder(location, request);
  assert.ok('unconfirmed' in lost);
  assert.match(lost.unconfirmed, /acknowledgement was lost/);
  delete process.env.FAKE_TRACKER_LOSE_CREATE_ACK;

  const marker = `_Split by decision ${request.decision} from outcome \`outcome\` (Crucible intake ${location.intake})._`;
  const filer = openTracker(tracker, repo, env)!;
  const otherAccount = openTracker(tracker, repo, { ...env, FAKE_TRACKER_AUTHOR: 'reviewer' })!;
  assert.ok((await filer.create({ title: 'Discussion of the split', body: `Quoting the remainder:\n> ${marker}` })).ok);
  assert.ok((await otherAccount.create({ title: 'Copied marker', body: `Found this marker:\n${marker}` })).ok);

  const url = tracker.type === 'github' ? 'https://github.com/acme/widgets/issues/41' : 'https://dev.azure.com/acme/Widget%20Tools/_workitems/edit/7';
  assert.deepEqual(await bindSplitRemainder(location, request), { url });
  const count = calls().length;
  assert.deepEqual(await bindSplitRemainder(location, request), { url });
  assert.equal(calls().length, count, 'the recovered URL was persisted');
  assert.equal(calls().filter(call => call.args.includes('create') || call.action === 'create').length, 3, 'one remainder and the two intervening tickets');
});
