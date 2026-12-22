import '../../require-harness.ts';
import assert from 'node:assert/strict';
import {dockerCiSkip} from '../../fixture-prerequisites.ts';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { Client, WorkflowNotFoundError } from '@temporalio/client';
import { connectWorker } from '../../../src/temporal/worker-startup.mjs';
import { availableFixturePort } from '../service.mjs';
import { readbackUnavailable } from '../../../src/work/temporal-rpc.ts';
import * as deployment from '../../../deploy/temporal/compose-service.mjs';
import { persistenceFixture } from '../../fixtures/temporal/persistence-fixture.mjs';

test('recovery refuses a retained volume that disappears before Compose startup', {
  skip: dockerCiSkip || process.platform === 'win32' && 'The Docker fault injection uses a POSIX executable wrapper',
}, async () => {
  const projectName = `herdr-temporal-race-${randomBytes(8).toString('hex')}`;
  const directory = mkdtempSync(join(tmpdir(), 'hf-temporal-volume-race-'));
  const env = { ...process.env, HERDR_TEMPORAL_DB_PASSWORD: 'disposable-volume-race', HERDR_TEMPORAL_PORT: String(await availableFixturePort()), HERDR_TEMPORAL_UI_PORT: '' };
  const { run } = deployment.temporalCompose({ projectName, env });
  try {
    const config = JSON.parse(run('config', '--no-interpolate', '--format', 'json'));
    const volume = config.volumes['temporal-postgres'].name;
    const docker = execFileSync('sh', ['-c', 'command -v docker'], { encoding: 'utf8' }).trim();
    const labels = { 'com.docker.compose.project': projectName, 'com.docker.compose.volume': 'temporal-postgres',
      'dev.herdr.factory.temporal-port': env.HERDR_TEMPORAL_PORT,
      'dev.herdr.factory.temporal-image': config.services.temporal.image,
      'dev.herdr.factory.postgres-image': config.services.postgres.image };
    execFileSync(docker, ['volume', 'create', ...Object.entries(labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]), volume]);
    writeFileSync(join(directory, 'docker'), `#!${process.execPath}
const { execFileSync, spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args[0] === 'compose' && args.includes('up')) {
  execFileSync(${JSON.stringify(docker)}, ['volume', 'rm', ${JSON.stringify(volume)}]);
}
const child = spawnSync(${JSON.stringify(docker)}, args, { stdio: 'inherit' });
process.exit(child.status ?? 1);
`, { mode: 0o700 });
    await assert.rejects(deployment.restartRetainedTemporalDeployment({ projectName,
      address: `127.0.0.1:${env.HERDR_TEMPORAL_PORT}`, env: { ...env, PATH: `${directory}:${env.PATH}` } }),
    error => error.message.includes(volume) && /external volume .+ not found|declared as external, but could not be found/.test(error.message));
    assert.equal(run('ps', '--all', '--quiet').trim(), '');
    assert.equal(execFileSync(docker, ['volume', 'ls', '--quiet', '--filter', `name=${volume}`], { encoding: 'utf8' }).trim(), '');
  } finally {
    try { run('down', '--volumes'); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  }
});

test('routine startup refuses to recreate containers against a differently pinned volume', {skip: dockerCiSkip}, async () => {
  const projectName = `herdr-temporal-pins-${randomBytes(8).toString('hex')}`;
  const volume = `${projectName}_temporal-postgres`;
  const env = { ...process.env, HERDR_TEMPORAL_DB_PASSWORD: 'disposable-pin-fixture', HERDR_TEMPORAL_PORT: '0', HERDR_TEMPORAL_UI_PORT: '' };
  const docker = (...args) => execFileSync('docker', args, { env, encoding: 'utf8' }).trim();
  const { run, ensureReady } = deployment.temporalCompose({ projectName, env });
  docker('volume', 'create', '--label', `com.docker.compose.project=${projectName}`,
    '--label', 'com.docker.compose.volume=temporal-postgres',
    '--label', 'dev.herdr.factory.postgres-image=postgres:15-alpine',
    '--label', 'dev.herdr.factory.temporal-image=temporalio/auto-setup:1.29',
    '--label', 'dev.herdr.factory.temporal-port=7233', volume);
  try {
    await assert.rejects(async () => ensureReady(), /Retained Temporal volume images are missing or incompatible/);
    assert.equal(await deployment.restartRetainedTemporalDeployment({ projectName, env, address: '127.0.0.1:7233' }), false);
    assert.equal(run('ps', '--all', '--quiet').trim(), '', 'Routine startup must leave missing containers absent');
    assert.equal(JSON.parse(docker('volume', 'inspect', '--format', '{{json .Labels}}', volume))['dev.herdr.factory.postgres-image'],
      'postgres:15-alpine');
  } finally { run('down', '--volumes'); }
});

test('Temporal preserves a running execution through a PostgreSQL outage', {skip: dockerCiSkip}, async t => {
  const { options, compose, address, stop, phase, workflowId, original, startWorkflow, readExecution,
    describe, verify, restart } = await persistenceFixture(t);
  const credentialPath = join(options.directory, 'postgres-password');
  const credential = readFileSync(credentialPath, 'utf8');
  const before = compose('ps', '--quiet');
  assert.equal(await deployment.localTemporalDeployment(options).ensureReady(), address, 'healthy frontend endpoint should be reused');
  assert.equal(readFileSync(credentialPath, 'utf8'), credential, 'the retained credential must not rotate');
  assert.throws(() => deployment.localTemporalDeployment({ ...options, directory: join(options.directory, 'missing') }),
    /Existing Temporal deployment needs its retained PostgreSQL credential/);
  assert.equal(compose('ps', '--quiet'), before, 'healthy services should be reused');
  phase('Initial deployment and reuse');

  const temporalContainer = compose('ps', '--quiet', 'temporal').trim();
  const temporalStartedAt = () => execFileSync(
    'docker', ['inspect', '--format', '{{.State.StartedAt}}', temporalContainer], { encoding: 'utf8' },
  );
  const startedAt = temporalStartedAt();
  const duringOutage = 'blocked-during-postgres-outage';
  stop('postgres');
  assert.equal(compose('ps', '--quiet', 'temporal').trim(), temporalContainer);
  await Promise.all([
    assert.rejects(startWorkflow(duringOutage), readbackUnavailable),
    assert.rejects(async () => {
      const connection = await connectWorker(address, 'default', undefined, verify);
      await connection.close();
    }, readbackUnavailable),
  ]);
  let recoveries = 0;
  const recover = () => { recoveries++; return restart(); };
  const recovered = await connectWorker(address, 'default', recover, verify);
  try {
    await assert.rejects(recovered.withDeadline(Date.now() + 20_000, () =>
      new Client({ connection: recovered }).workflow.getHandle(duringOutage).describe()), WorkflowNotFoundError);
  } finally { await recovered.close(); }
  assert.equal(recoveries, 1);
  await assert.rejects(connectWorker(address, 'default', recover, connection =>
    describe(connection, '00000000-0000-0000-0000-000000000001')), WorkflowNotFoundError);
  assert.equal(recoveries, 1, 'missing history cannot request local service recovery');
  assert.equal(temporalStartedAt(), startedAt, 'Temporal should recover database access without restarting');
  assert.deepEqual((await readExecution(workflowId)).execution, original.execution);
  await startWorkflow(duringOutage);
  assert.ok((await readExecution(duringOutage)).execution.runId);
  phase('PostgreSQL outage and recovery');
});
