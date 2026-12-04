import '../../require-harness.ts';
import {dockerCiSkip} from '../../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { connectWorker } from '../../../src/temporal/worker-startup.mjs';
import { localTemporalDeployment } from '../../../deploy/temporal/compose-service.mjs';
import { persistenceFixture } from '../../fixtures/temporal/persistence-fixture.mjs';

test('Temporal recreates its services against a retained volume and refuses to recover a removed volume', {skip: dockerCiSkip}, async t => {
  const { options, compose, address, down, phase, verify, restart, assertRetainedExecution } = await persistenceFixture(t);
  const before = compose('ps', '--quiet');
  const missing = { directory: join(options.directory, 'missing') };
  const wrongPort = { address: '127.0.0.1:1' };
  phase('Initial deployment');

  down();
  assert.equal(await restart(wrongPort), false);
  assert.equal(await restart(missing), false);
  assert.equal(compose('ps', '--all', '--quiet').trim(), '');
  assert.throws(() => localTemporalDeployment({ ...options, ...missing }),
    /Existing Temporal deployment needs its retained PostgreSQL credential/);
  let recoveries = 0;
  const recovered = await connectWorker(address, 'default', () => { recoveries++; return restart(); }, verify);
  await recovered.close();
  assert.equal(recoveries, 1);
  assert.notEqual(compose('ps', '--quiet'), before);
  await assertRetainedExecution();
  phase('Full service recreation');

  down('--volumes');
  assert.equal(await restart(), false);
  assert.equal(compose('ps', '--all', '--quiet').trim(), '', 'Recovery must not provision an empty deployment');
  phase('Volume removal and recovery refusal');
});
