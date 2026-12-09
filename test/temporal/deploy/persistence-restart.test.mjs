import '../../require-harness.ts';
import {dockerCiSkip} from '../../fixture-prerequisites.ts';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { persistenceFixture } from '../../fixtures/temporal/persistence-fixture.mjs';

test('Temporal preserves a running execution when stopped services restart or the frontend is replaced', {skip: dockerCiSkip}, async t => {
  const { options, compose, stop, phase, restart, assertRetainedExecution } = await persistenceFixture(t);
  const before = compose('ps', '--quiet');
  phase('Initial deployment');

  stop();
  assert.equal(await restart({ address: '127.0.0.1:1' }), false);
  assert.equal(await restart({ directory: join(options.directory, 'missing') }), false);
  assert.equal(compose('ps', '--quiet').trim(), '');
  assert.equal(await restart(), true);
  assert.equal(compose('ps', '--quiet'), before);
  await assertRetainedExecution();
  phase('Stopped deployment recovery');

  const retainedPostgres = compose('ps', '--quiet', 'postgres');
  stop('temporal');
  compose('rm', '--force', 'temporal');
  assert.equal(await restart(), true);
  assert.equal(compose('ps', '--quiet', 'postgres'), retainedPostgres);
  await assertRetainedExecution();
  phase('Frontend-only recreation');
});
