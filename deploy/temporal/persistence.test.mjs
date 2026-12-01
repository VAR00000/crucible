import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { Client, WorkflowNotFoundError } from '@temporalio/client';
import { connectWorker } from '../../experiments/temporal/worker-startup.mjs';
import * as deployment from './compose-service.mjs';

async function availablePort() {
  const socket = createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

test('recovery refuses a retained volume that disappears before Compose startup', {
  skip: process.platform === 'win32' && 'The Docker fault injection uses a POSIX executable wrapper',
}, async () => {
  const projectName = `herdr-temporal-race-${randomBytes(8).toString('hex')}`;
  const directory = mkdtempSync(join(tmpdir(), 'hf-temporal-volume-race-'));
  const env = { ...process.env, HERDR_TEMPORAL_DB_PASSWORD: 'disposable-volume-race', HERDR_TEMPORAL_PORT: String(await availablePort()), HERDR_TEMPORAL_UI_PORT: '' };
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

test('routine startup refuses to recreate containers against a differently pinned volume', async () => {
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

test('Temporal preserves a running execution through database outage and service recreation', async () => {
  const project = `herdr-temporal-test-${randomBytes(8).toString('hex')}`;
  const directory = mkdtempSync(join(tmpdir(), 'hf-temporal-credentials-'));
  const port = await availablePort();
  const env = { ...process.env, HERDR_TEMPORAL_PORT: String(port), HERDR_TEMPORAL_UI_PORT: '' };
  delete env.HERDR_TEMPORAL_DB_PASSWORD;
  const options = { projectName: project, directory, env };
  const { localTemporalDeployment, restartRetainedTemporalDeployment } = deployment;
  const { run: compose, ensureReady: start } = localTemporalDeployment(options);
  const credentialPath = join(directory, 'postgres-password');
  const credential = readFileSync(credentialPath, 'utf8');
  const temporal = (...args) => compose(
    // The server image has no CLI; the admin-tools image of the namespace service does.
    'run', '--rm', '--no-deps', '-T', '--entrypoint', 'temporal', 'namespace', '--address', 'temporal:7233', '--command-timeout', '5s', ...args,
  );

  try {
    const endpoint = await start();
    assert.match(endpoint, /^127[.]0[.]0[.]1:[0-9]+$/);
    const before = compose('ps', '--quiet');
    assert.equal(await localTemporalDeployment(options).ensureReady(), endpoint, 'healthy frontend endpoint should be reused');
    assert.ok(readFileSync(credentialPath, 'utf8') === credential, 'the retained credential must not rotate');
    assert.throws(() => localTemporalDeployment({ ...options, directory: join(directory, 'missing') }),
      /Existing Temporal deployment needs its retained PostgreSQL credential/);
    assert.equal(compose('ps', '--quiet'), before, 'healthy services should be reused');

    const startWorkflow = workflowId => temporal('workflow', 'start', '--workflow-id', workflowId,
      '--type', 'PersistenceFixture', '--task-queue', project);
    const readExecution = workflowId => JSON.parse(
      temporal('workflow', 'describe', '--workflow-id', workflowId, '--output', 'json'),
    ).workflowExecutionInfo;
    const workflowId = 'persistence-fixture';
    startWorkflow(workflowId);
    const original = readExecution(workflowId);
    assert.ok(original.execution.runId);
    assert.equal(original.status, 'WORKFLOW_EXECUTION_STATUS_RUNNING');

    compose('stop');
    assert.equal(await restartRetainedTemporalDeployment({ ...options, address: '127.0.0.1:1' }), false);
    assert.equal(await restartRetainedTemporalDeployment({ ...options, address: endpoint, directory: join(directory, 'missing') }), false);
    assert.equal(compose('ps', '--quiet').trim(), '');
    assert.equal(await restartRetainedTemporalDeployment({ ...options, address: endpoint }), true);
    assert.equal(compose('ps', '--quiet'), before);
    assert.deepEqual(readExecution(workflowId).execution, original.execution);

    const temporalContainer = compose('ps', '--quiet', 'temporal').trim();
    const temporalStartedAt = () => execFileSync(
      'docker', ['inspect', '--format', '{{.State.StartedAt}}', temporalContainer], { encoding: 'utf8' },
    );
    const startedAt = temporalStartedAt();
    const duringOutage = 'blocked-during-postgres-outage';
    compose('stop', 'postgres');
    assert.equal(compose('ps', '--quiet', 'temporal').trim(), temporalContainer);
    assert.throws(() => startWorkflow(duringOutage), error => Number.isInteger(error.status) && error.status !== 0);
    await assert.rejects(async () => {
      const connection = await connectWorker(endpoint, 'default');
      await connection.close();
    }, /DEADLINE_EXCEEDED|UNAVAILABLE|CANCELLED/);
    let recoveries = 0;
    const recover = async () => {
      recoveries++;
      return restartRetainedTemporalDeployment({ ...options, address: endpoint });
    };
    const describe = (connection, runId) => connection.withDeadline(Date.now() + 4_000, () =>
      new Client({ connection }).workflow.getHandle(workflowId, runId, { followRuns: false }).describe());
    const recovered = await connectWorker(endpoint, 'default', recover, async connection => {
      const observed = await describe(connection, original.execution.runId);
      assert.equal(observed.runId, original.execution.runId);
      return { workflowId, runId: observed.runId };
    });
    try {
      await assert.rejects(recovered.withDeadline(Date.now() + 20_000, () =>
        new Client({ connection: recovered }).workflow.getHandle(duringOutage).describe()), WorkflowNotFoundError);
    } finally { await recovered.close(); }
    assert.equal(recoveries, 1);
    await assert.rejects(connectWorker(endpoint, 'default', recover, connection =>
      describe(connection, '00000000-0000-0000-0000-000000000001')), WorkflowNotFoundError);
    assert.equal(recoveries, 1, 'missing history cannot request local service recovery');
    assert.equal(temporalStartedAt(), startedAt, 'Temporal should recover database access without restarting');
    assert.deepEqual(readExecution(workflowId).execution, original.execution);
    startWorkflow(duringOutage);
    assert.ok(readExecution(duringOutage).execution.runId);

    compose('down');
    assert.equal(await restartRetainedTemporalDeployment({ ...options, address: '127.0.0.1:1' }), false);
    assert.equal(await restartRetainedTemporalDeployment({ ...options, address: endpoint,
      directory: join(directory, 'missing') }), false);
    assert.equal(compose('ps', '--all', '--quiet').trim(), '');
    assert.throws(() => localTemporalDeployment({ ...options, directory: join(directory, 'missing') }),
      /Existing Temporal deployment needs its retained PostgreSQL credential/);
    const readRecovered = await connectWorker(endpoint, 'default', recover, async connection => {
      const observed = await describe(connection, original.execution.runId);
      assert.equal(observed.runId, original.execution.runId);
      return { workflowId, runId: observed.runId };
    });
    await readRecovered.close();
    assert.equal(recoveries, 2);
    assert.notEqual(compose('ps', '--quiet'), before);
    assert.deepEqual(readExecution(workflowId).execution, original.execution);
    assert.equal(readExecution(workflowId).status, original.status);

    const retainedPostgres = compose('ps', '--quiet', 'postgres');
    compose('rm', '--stop', '--force', 'temporal');
    assert.equal(await restartRetainedTemporalDeployment({ ...options, address: endpoint }), true);
    assert.equal(compose('ps', '--quiet', 'postgres'), retainedPostgres);
    assert.deepEqual(readExecution(workflowId).execution, original.execution);

    compose('down', '--volumes');
    assert.equal(await restartRetainedTemporalDeployment({ ...options, address: endpoint }), false);
    assert.equal(compose('ps', '--all', '--quiet').trim(), '', 'Recovery must not provision an empty deployment');
  } finally {
    try { compose('down', '--volumes'); }
    finally { rmSync(directory, { recursive: true, force: true }); }
  }
});
