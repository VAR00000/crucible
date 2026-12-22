import assert from 'node:assert/strict';
import { test } from 'node:test';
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
  assert.equal(ticketStatus({ events: repair, paused: false, target: 'main' }).step, 'Developer repairing (round 1)');
  assert.deepEqual(ticketStatus({ events: [event('Integrating')], paused: false, target: 'dev' }),
    { state: 'running', step: 'Integrating into dev', since: '2026-12-20T10:00:00.000Z', waitingOn: 'crucible' });
  assert.equal(ticketStatus({ events: [event('Waiting', { detail: 'Ticket first must deliver.' })], paused: false, target: 'main' }).waitingOn, 'goal');
  assert.deepEqual(ticketStatus({ events: [], paused: false, target: 'main' }), { state: 'running', step: 'Starting', waitingOn: 'crucible' });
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
