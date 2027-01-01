import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GB, admit, nextState, parallelismLine, schedulerLimits, type Load, type MachineSample, type SchedulerState } from '../src/runtime/parallelism.ts';
import { parseParallelism } from '../src/project/project.ts';

const machine = (extra: Partial<MachineSample> = {}): MachineSample => ({ cores: 4, totalMemory: 16 * GB, freeMemory: 10 * GB, cpu: 0.3, at: 0, ...extra });
const idle: Load = { tickets: 0, agents: 0, local: 0 };

test('a saved stepDownAfterSeconds from 1.5.0 is accepted and changes nothing', () => {
  const sample = machine({cpu:0.99, at:180_000}), running = {tickets:1,agents:1,local:0};
  const held:SchedulerState = {mode:'hold',changedAt:60_000,pressureSince:0};
  const saved = parseParallelism({maxLocalJobs:2,stepDownAfterSeconds:120});
  assert.deepEqual(schedulerLimits(saved, sample, running, held), schedulerLimits({maxLocalJobs:2}, sample, running, held));
  assert.throws(() => parseParallelism({maxLocalJobs:0}), /positive integer maxParallelTickets, maxAgentsPerTicket or maxLocalJobs$/);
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
  const load: Load = { tickets: 2, agents: 3, local: 1 };
  const step = (at: number, extra: Partial<MachineSample>) => {
    state = nextState(state, machine({ at, ...extra }));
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
  assert.equal(step(150_000, { cpu: 0.8 }).mode, 'hold', 'a fairly busy sample is neither pressure nor headroom');
  assert.equal(step(160_000, { cpu: 0.8 }).mode, 'hold');
  assert.equal(step(161_000, { cpu: 0.4 }).mode, 'hold');
  assert.equal(step(279_000, { cpu: 0.4 }).mode, 'hold', 'headroom must last two minutes');
  assert.equal(step(281_000, { cpu: 0.4 }).mode, 'grow');
  assert.equal(step(282_000, { freeMemory: 1.5 * GB }).mode, 'grow');
  assert.equal(step(343_000, { freeMemory: 1.5 * GB }).mode, 'hold', 'low free memory is pressure too');
});

// #1192: one Developer's own tests kept four cores 42 to 68% busy, so two minutes always below 50% never came.
test('the tests of one running agent do not keep the hold on, a machine that stays busy does', () => {
  const growsAfter = (samples: number[]) => {
    let state: SchedulerState = { mode: 'hold', changedAt: 0 };
    for (let at = 5_000; at <= 30 * 60_000; at += 5_000) {
      state = nextState(state, machine({ at, cpu: samples[at / 5_000 % samples.length]! }));
      if (state.mode === 'grow') return at;
    }
    return undefined;
  };
  assert.equal(growsAfter([0.42, 0.68, 0.47, 0.55, 0.49, 0.61, 0.44, 0.48, 0.66, 0.46, 0.49]), 125_000);
  assert.ok(growsAfter([0.45, 0.5, 0.95, 0.5, 0.6, 0.55])! <= 150_000, 'a short peak does not start the two minutes again');
  assert.equal(growsAfter([0.8]), undefined);
  assert.equal(growsAfter([0.95, 0.95, 0.55]), undefined);
  let state: SchedulerState = { mode: 'hold', changedAt: 0 };
  for (let at = 5_000; at <= 180_000; at += 5_000) {
    state = nextState(state, machine({ at, cpu: at <= 50_000 ? 0.1 : 0.95 }));
    assert.equal(state.mode, 'hold', 'a calm start does not end the hold under pressure');
  }
  const low = nextState({ mode: 'hold', changedAt: 0, headroom: { since: 0, at: 0, spare: 0 } }, machine({ at: 180_000, freeMemory: 3 * GB }));
  assert.equal(low.mode, 'hold', 'little free memory holds however idle the CPU is');
});

test('exclusive and local work stay bounded, and an idle machine always admits one', () => {
  const limits = schedulerLimits('auto', machine(), idle, undefined);
  assert.equal(admit('local', limits, { tickets: 1, agents: 1, local: 2 }).admitted, false);
  assert.equal(admit('local', limits, { tickets: 1, agents: 1, local: 1 }).admitted, true);
  const pressed = schedulerLimits('auto', machine({ cpu: 0.99, freeMemory: 0.5 * GB }), idle, { mode: 'hold', changedAt: 0 });
  assert.equal(admit('ticket', pressed, idle).admitted, true, 'nothing runs, so one ticket may start');
  assert.equal(parallelismLine(schedulerLimits('auto', machine({ cpu: 0.88 }), { tickets: 2, agents: 3, local: 1 }, { mode: 'hold', changedAt: 0 }),
    { tickets: 2, agents: 3, local: 1 }, 2, machine({ cpu: 0.88 })), 'Parallelism auto: 2 tickets running · 2 queued (CPU 88%, holding)');
});

test('the owner reads why the machine admits or holds work', () => {
  const held: SchedulerState = { mode: 'hold', changedAt: 0 };
  const why = (sample: MachineSample, state?: SchedulerState, parallelism?: Parameters<typeof schedulerLimits>[0]) => schedulerLimits(parallelism, sample, idle, state).reason;
  const calm = machine({ cores: 4, totalMemory: 16 * GB, freeMemory: 10.5 * GB, cpu: 0.2 });
  assert.equal(why(calm), 'auto; 4 cores, 10.5 of 16 GB free');
  assert.equal(why(calm, undefined, 'auto'), 'auto; 4 cores, 10.5 of 16 GB free');
  assert.equal(why(calm, undefined, { maxLocalJobs: 1 }), 'explicit caps; 4 cores, 10.5 of 16 GB free');
  assert.equal(why({ ...calm, cpu: 0.95 }, held), 'auto; holding: CPU 95%');
  assert.equal(why({ ...calm, freeMemory: 1.5 * GB }, held), 'auto; holding: 1.5 GB free');
  assert.equal(why(calm, held), 'auto; holding: pressure eased, waiting for sustained headroom');
  const limits = schedulerLimits(undefined, calm, idle, undefined);
  assert.equal(parallelismLine(limits, { ...idle, tickets: 1 }, 0, calm), 'Parallelism auto: 1 ticket running (CPU 20%)');
  assert.equal(parallelismLine({ ...limits, mode: 'hold' }, { ...idle, tickets: 2 }, 3, calm), 'Parallelism auto: 2 tickets running · 3 queued (CPU 20%, holding)');
});
