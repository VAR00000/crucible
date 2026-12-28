import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handInStep } from '../src/checks/invariant-verdict.ts';
import { ticketStatus, type StepEvent } from '../src/work/ticket-status.ts';

// The ticket workflow serves this status in its workflowReports query (#972); the portal shows its step words.
const event = (stage: string, extra: Partial<StepEvent> = {}): StepEvent => ({ stage, directory: '/a/developer', at: '2026-12-20T10:00:00.000Z', ...extra });

test('an owner hold comes first and names its hold', () => {
  const status = ticketStatus({ events: [event('Working'), event('NeedsOwner', { at: '2026-12-20T11:00:00.000Z' })],
    needs: { id: 'h1', kind: 'recheck', reason: 'The port is busy.' }, paused: true, target: 'main' });
  assert.deepEqual(status, { state: 'waiting', step: 'Waiting for your Re-check', since: '2026-12-20T11:00:00.000Z', waitingOn: 'owner',
    hold: { id: 'h1', kind: 'recheck', reason: 'The port is busy.' } });
});

test('a pause without a hold waits on the owner, a pausing ticket on Crucible', () => {
  assert.deepEqual(ticketStatus({ events: [event('Working')], paused: true, target: 'main' }), { state: 'waiting', step: 'Paused', waitingOn: 'owner' });
  assert.deepEqual(ticketStatus({ events: [event('Working')], paused: true, pausing: true, target: 'main' }),
    { state: 'waiting', step: 'Pausing', waitingOn: 'crucible' });
});

test('a running ticket names its step and who is working', () => {
  assert.deepEqual(ticketStatus({ events: [event('Working')], paused: false, target: 'main' }),
    { state: 'running', step: 'Developer working', since: '2026-12-20T10:00:00.000Z', waitingOn: 'agent' });
  const repair = [event('Working'), event('Rejected'), event('Working', { directory: '/a/developer-repair-1' })];
  assert.equal(ticketStatus({ events: repair, paused: false, target: 'main' }).step, 'Developer repairing (repair 1)');
  assert.deepEqual(ticketStatus({ events: [event('Integrating')], paused: false, target: 'dev' }),
    { state: 'running', step: 'Integrating into dev', since: '2026-12-20T10:00:00.000Z', waitingOn: 'crucible' });
  assert.equal(ticketStatus({ events: [event('Waiting', { detail: 'Ticket first must deliver.' })], paused: false, target: 'main' }).waitingOn, 'goal');
  // The review of the whole goal has no event of its own; a hold and a pause still come first (#1137).
  assert.deepEqual(ticketStatus({ events: [event('Verified')], paused: false, finalReview: true, target: 'main' }), { state: 'running', step: 'Final review of the whole goal', waitingOn: 'agent' });
  assert.equal(ticketStatus({ events: [event('Verified')], paused: true, finalReview: true, target: 'main' }).step, 'Paused');
  assert.deepEqual(ticketStatus({ events: [], paused: false, target: 'main' }), { state: 'running', step: 'Starting', waitingOn: 'crucible' });
});

test('a Developer that takes over from an interrupted run repairs only what was sent back (#1124)', () => {
  const step = (...events: StepEvent[]) => ticketStatus({ events, paused: false, target: 'main' }).step;
  const again = event('Working', { directory: '/a/developer-resume-1-0b2d' }), twice = event('Working', { directory: '/a/developer-resume-1-0b2d-resume-2-77aa' });
  assert.equal(step(event('Working'), again), 'Developer goes on');
  assert.equal(step(event('Working'), again, twice), 'Developer goes on');
  assert.equal(step(event('Working'), event('Working', { directory: '/a/developer-invariants-1a2b3c4d', detail: handInStep(2) })), 'Developer compares its change with 2 more invariants');
  // Interrupted too often, it holds for the owner. The answer runs it again, and still nothing was rejected.
  assert.equal(step(event('Working'), event('NeedsOwner'), again), 'Developer goes on');
  // Go on after a missing folder or program has a name of its own, and an answer starts from the first name again (portal fault 317).
  assert.equal(step(event('Working'), event('Submitted'), event('NeedsOwner'), event('Working', { directory: '/a/developer-go-on-1' })), 'Developer goes on');
  assert.equal(step(event('Working'), again, event('NeedsOwner'), event('Working', { directory: '/a/developer-resume-2-77aa' })), 'Developer goes on');
  // An interrupted repair stays that repair, and the next rejection makes the next one.
  const repair = event('Working', { directory: '/a/developer-repair-1' }), repairAgain = event('Working', { directory: '/a/developer-repair-1-resume-1-0b2d' });
  assert.equal(step(event('Working'), event('Rejected'), repair, repairAgain), 'Developer repairing (repair 1)');
  assert.equal(step(event('Working'), event('Rejected'), repair, repairAgain, event('CheckFailed'), event('Working', { directory: '/a/developer-repair-2-resume-1' })),
    'Developer repairing (repair 2)');
  // Sent back first and stopped then: the run after it repairs, whatever its directory is called.
  assert.equal(step(event('Working'), event('Rejected'), event('NeedsOwner'), again), 'Developer repairing (repair 1)');
  // A submission returned without an event of its own is a repair by its name.
  assert.equal(step(event('Working'), repair), 'Developer repairing (repair 1)');
});

test('a check start observed outside the workflow updates the record the readers share', async () => {
  const {mkdtempSync, writeFileSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {observeTemporalCheckStarts} = await import('../src/work/temporal-workflow-reports.ts');
  const directory = mkdtempSync(join(tmpdir(), 'hf-check-start-'));
  const startedAt = '2026-12-20T10:05:00.000Z';
  writeFileSync(join(directory, 'verification-started.json'), JSON.stringify({id: 'check-1', startedAt}));
  writeFileSync(join(directory, 'child.json'), JSON.stringify({id: 'check-1', childPid: 4242}));
  const checking = {sequence: 2, revision: 0, invocation: 'check-1', directory, stage: 'Checking', at: '2026-12-20T10:00:00.000Z',
    check: {phase: 'candidate' as const, position: 1, total: 2}};
  const events = [{sequence: 1, revision: 0, invocation: 'dev', directory: '/a/developer', stage: 'Working', at: '2026-12-20T09:00:00.000Z'}, checking];
  const status = ticketStatus({events, paused: false, target: 'main'});
  assert.equal(status.step, 'Check 1 of 2 queued');
  const observed = observeTemporalCheckStarts({events, revision: 0, paused: false, status});
  assert.deepEqual(observed.status, {...status, step: 'Check 1 of 2 running', since: startedAt});
  // A step that is not queued keeps its own time.
  const other = {...status, step: 'Check 1 of 2 running'};
  assert.deepEqual(observeTemporalCheckStarts({events, revision: 0, paused: false, status: other}).status, other);
});

test('a review that waits for a place on the machine reads queued until its Verifier runs (#1124)', async () => {
  const {mkdirSync, mkdtempSync, rmSync, writeFileSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {observeTemporalCheckStarts} = await import('../src/work/temporal-workflow-reports.ts');
  const root = mkdtempSync(join(tmpdir(), 'hf-verifier-start-')), directory = join(root, 'verifier');
  try {
    const review = {sequence: 2, revision: 0, invocation: 'ver', directory, stage: 'Verifying', at: '2026-12-20T10:00:00.000Z'};
    const events = [{sequence: 1, revision: 0, invocation: 'dev', directory: join(root, 'developer'), stage: 'Working', at: '2026-12-20T09:00:00.000Z'}, review];
    const status = ticketStatus({events, paused: false, target: 'main'});
    assert.equal(status.step, 'Verifier reviewing');
    const step = (active?: {id: string; directory: string}[], of = events) =>
      observeTemporalCheckStarts({events: of, revision: 0, paused: false, status}, active).status;
    // The review runs in its own workflow, so the ticket's events never say that it is queued. The runs that execute now tell.
    const queued = {...status, step: 'Verifier queued', waitingOn: 'crucible'}, elsewhere = {id: 'other', directory: join(root, 'other')};
    assert.deepEqual(step([elsewhere]), queued);
    assert.deepEqual(step([elsewhere, {id: 'ver', directory}]), status);
    assert.deepEqual(step(), status, 'without the runs nothing is known about the wait');
    // A Copilot Verifier whose process vanished waits and runs again under the same event, in a directory of its own.
    mkdirSync(directory);
    writeFileSync(join(directory, 'started.json'), JSON.stringify({id: 'ver', startedAt: '2026-12-20T10:03:00.000Z'}));
    assert.deepEqual(step([]), queued);
    assert.deepEqual(step([{id: 'again', directory: directory + '-resume-1-again'}]), status);
    // Of two first Verifiers one reviews while the other waits.
    assert.deepEqual(step([{id: 'ver', directory}], [...events, {...review, sequence: 3, invocation: 'second', directory: directory + '-pass-2'}]), status);
    // A review that has ended waits for nothing, and a hold keeps its own words.
    writeFileSync(join(directory, 'result.json'), '{}');
    assert.deepEqual(step([]), status);
    rmSync(directory, {recursive: true});
    const hold = ticketStatus({events, needs: {kind: 'decision', reason: 'Which port?'}, paused: false, target: 'main'});
    assert.deepEqual(observeTemporalCheckStarts({events, revision: 0, paused: false, status: hold}, []).status, hold);
  } finally { rmSync(root, {recursive: true, force: true}); }
});
