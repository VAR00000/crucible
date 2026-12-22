import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GB, admit, nextState, parallelismLine, schedulerLimits, type Load, type MachineSample, type SchedulerState } from '../src/runtime/parallelism.ts';

const machine = (extra: Partial<MachineSample> = {}): MachineSample => ({ cores: 4, totalMemory: 16 * GB, freeMemory: 10 * GB, cpu: 0.3, at: 0, ...extra });
const idle: Load = { tickets: 0, agents: 0, local: 0 };

test('ordinary leases share the local bound and an exclusive lease stops every new start', t => {
  const previous=process.env;
  process.env={...previous,CRUCIBLE_MACHINE_LEASES:'1'};
  t.after(()=>{process.env=previous;});
  const load = {...idle, local: 1, leases:{local:1,exclusive:false,draining:false}};
  const limits = schedulerLimits({maxLocalJobs:2}, machine(), load, undefined);
  assert.equal(admit('local', limits, load).admitted, false);
  assert.equal(admit('agent', limits, load).admitted, true);
  const exclusive = {...idle, leases:{local:0,exclusive:true,draining:false}};
  const stopped = schedulerLimits('auto', machine(), exclusive, undefined);
  for (const kind of ['ticket','agent','local'] as const) {
    assert.equal(stopped[kind==='ticket'?'tickets':kind==='agent'?'agents':'local'],0);
    assert.match(admit(kind, stopped, exclusive).reason!, /exclusive machine lease/);
  }
});

test('step-down is optional and begins only after the additional continuous pressure window', t => {
  const previous=process.env;
  process.env={...previous,CRUCIBLE_MACHINE_LEASES:'1'};
  t.after(()=>{process.env=previous;});
  const sample = machine({cpu:0.99, at:180_000});
  const held:SchedulerState = {mode:'hold',changedAt:60_000,pressureSince:0};
  const occupied={tickets:1,agents:1,local:0};
  assert.equal(schedulerLimits('auto', sample, idle, held).stepDown, 'resume');
  assert.equal(schedulerLimits({stepDownAfterSeconds:120}, {...sample,at:179_999}, occupied, held).stepDown, 'keep');
  assert.equal(schedulerLimits({stepDownAfterSeconds:120}, sample, occupied, held).stepDown, 'pause');
  assert.equal(schedulerLimits({stepDownAfterSeconds:120}, sample, idle, held).stepDown, 'keep');
  const calm=machine({at:300_000,cpu:0.6,freeMemory:2.5*GB});
  const recovering=nextState(held,calm,idle);
  assert.equal(schedulerLimits({stepDownAfterSeconds:120},calm,idle,recovering).stepDown,'keep');
  const recovered={...calm,at:360_000};
  assert.equal(schedulerLimits({stepDownAfterSeconds:120},recovered,idle,nextState(recovering,recovered,idle)).stepDown,'resume');
});

test('auto sizes itself from the machine: on 4 cores and 16 GB it starts from 2 tickets, 3 agents each and 2 local jobs', () => {
  const limits = schedulerLimits('auto', machine(), idle, undefined);
  assert.deepEqual([limits.tickets, limits.agentsPerTicket, limits.local, limits.mode], [2, 3, 2, 'grow']);
  assert.equal(limits.agents, 6);
  const small = schedulerLimits('auto', machine({ cores: 2, totalMemory: 8 * GB, freeMemory: 4 * GB }), idle, undefined);
  assert.deepEqual([small.tickets, small.agentsPerTicket, small.local], [1, 1, 1]);
  // Free memory bounds model-bound agents with a safety margin.
  const tight = schedulerLimits('auto', machine({ freeMemory: 3 * GB }), { tickets: 1, agents: 1, local: 0 }, undefined);
  assert.equal(tight.agents, 2, 'one running plus what 1 GB above the margin holds at 0.6 GB per agent');
  assert.deepEqual(schedulerLimits({ maxParallelTickets: 1, maxLocalJobs: 1 }, machine(), idle, undefined).tickets, 1, 'explicit caps bound auto');
});

test('pressure sustained for a window holds admission, headroom sustained longer grows it again, with no flapping', () => {
  let state: SchedulerState | undefined;
  const step = (at: number, extra: Partial<MachineSample>, load: Load = { tickets: 2, agents: 3, local: 1 }) => {
    state = nextState(state, machine({ at, ...extra }), load);
    return schedulerLimits('auto', machine({ at, ...extra }), load, state);
  };
  assert.equal(step(0, { cpu: 0.95 }).mode, 'grow', 'a spike alone changes nothing');
  assert.equal(step(30_000, { cpu: 0.3 }).mode, 'grow');
  assert.equal(step(40_000, { cpu: 0.9 }).mode, 'grow', 'the window restarts after a calm sample');
  const held = step(101_000, { cpu: 0.9 });
  assert.equal(held.mode, 'hold');
  assert.equal(held.tickets, 2, 'running work is never cut to rebalance');
  const one: Load = { tickets: 1, agents: 1, local: 0 };
  assert.equal(admit('ticket', schedulerLimits('auto', machine({ cpu: 0.3 }), one, undefined), one).admitted, true);
  assert.equal(admit('ticket', schedulerLimits('auto', machine({ cpu: 0.9 }), one, { mode: 'hold', changedAt: 0 }), one).admitted, false,
    'pressure holds a second ticket that the machine would otherwise take');
  assert.equal(admit('ticket', held, { tickets: 2, agents: 3, local: 1 }).admitted, false);
  assert.match(admit('ticket', held, { tickets: 2, agents: 3, local: 1 }).reason!, /machine limit/);
  assert.equal(step(150_000, { cpu: 0.5 }).mode, 'hold', 'a moderate sample is neither pressure nor headroom');
  assert.equal(step(160_000, { cpu: 0.4 }).mode, 'hold');
  assert.equal(step(250_000, { cpu: 0.4 }).mode, 'hold', 'headroom must last two minutes');
  assert.equal(step(281_000, { cpu: 0.4 }).mode, 'grow');
  assert.equal(step(282_000, { freeMemory: 1.5 * GB }).mode, 'grow');
  assert.equal(step(343_000, { freeMemory: 1.5 * GB }).mode, 'hold', 'low free memory is pressure too');
  assert.equal(step(344_000, { cpu: 0.3 }, { ...idle, slowChecks: 1 }).mode, 'hold', 'a check far over its median is pressure');
});

test('exclusive and local work stay bounded, provider waits lower that backend, and an idle machine always admits one', () => {
  const limits = schedulerLimits('auto', machine(), idle, undefined);
  assert.equal(admit('local', limits, { tickets: 1, agents: 1, local: 2 }).admitted, false);
  assert.equal(admit('local', limits, { tickets: 1, agents: 1, local: 1 }).admitted, true);
  assert.equal(admit('agent', limits, { tickets: 1, agents: 1, local: 0, waitingByBackend: { codex: 1 } }, 'codex').admitted, false);
  assert.equal(admit('agent', limits, { tickets: 1, agents: 1, local: 0, waitingByBackend: { codex: 1 } }, 'claude').admitted, true);
  const pressed = schedulerLimits('auto', machine({ cpu: 0.99, freeMemory: 0.5 * GB }), idle, { mode: 'hold', changedAt: 0 });
  assert.equal(admit('ticket', pressed, idle).admitted, true, 'nothing runs, so one ticket may start');
  assert.equal(parallelismLine(schedulerLimits('auto', machine({ cpu: 0.88 }), { tickets: 2, agents: 3, local: 1 }, { mode: 'hold', changedAt: 0 }),
    { tickets: 2, agents: 3, local: 1 }, 2, machine({ cpu: 0.88 })), 'Parallelism auto: 3 agents, 1 check running · 2 queued (CPU 88%, holding)');
});
