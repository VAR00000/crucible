import '../../require-harness.ts';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Client } from '@temporalio/client';
import { linuxDockerSkip } from '../../fixture-prerequisites.ts';
import { availableFixturePort, connectFixture } from '../service.mjs';

const deploy = fileURLToPath(new URL('../../../deploy', import.meta.url));
const pins = JSON.parse(readFileSync(new URL('../../../upstream.json', import.meta.url), 'utf8')).images;
/** The newest patch of the minor version before the pinned one: the oldest server an update moves from. */
const previousMinor = pins.temporalServer.tag.replace(/^(\d+)\.(\d+)\..*$/, (_all, major, minor) => `${major}.${minor - 1}`);
const pinned = ({ repository, tag, digest }) => `${repository}:${tag}@${digest}`;

/** A real deployment on the previous Temporal minor version, with one running workflow. */
async function previousDeployment(t) {
  const root = mkdtempSync(join(tmpdir(), 'hf-temporal-move-')), directory = join(root, 'state');
  const projectName = `herdr-temporal-move-${randomBytes(8).toString('hex')}`, password = randomBytes(32).toString('hex');
  const port = await availableFixturePort(), uiPort = await availableFixturePort();
  const env = { ...process.env, HERDR_TEMPORAL_DB_PASSWORD: password, HERDR_TEMPORAL_PORT: String(port), HERDR_TEMPORAL_UI_PORT: String(uiPort) };
  mkdirSync(directory);
  cpSync(deploy, join(root, 'old'), { recursive: true });
  const compose = file => readFileSync(join(root, file, 'temporal', 'compose.yaml'), 'utf8');
  const old = compose('old').replace(pinned(pins.temporalServer), `temporalio/server:${previousMinor}`)
    .replace(pinned(pins.adminTools), `temporalio/admin-tools:${previousMinor}`).replace(pinned(pins.postgres), 'postgres:16.11-alpine');
  writeFileSync(join(root, 'old', 'temporal', 'compose.yaml'), old);
  const docker = (...args) => execFileSync('docker', args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const backups = () => docker('volume', 'ls', '--quiet', '--filter', `label=dev.herdr.factory.temporal-backup=${projectName}`).split('\n').filter(Boolean);
  let connection;
  t.after(async () => {
    try { await connection?.close(); } finally {
      try { docker('compose', '--file', join(root, 'old', 'temporal', 'compose.yaml'), '--project-name', projectName, 'down', '--volumes', '--timeout', '1', '--remove-orphans'); }
      finally {
        // `down` leaves the volume when an update declared it external.
        for (const volume of [...backups(), `${projectName}_temporal-postgres`]) try { docker('volume', 'rm', volume); } catch { /* Gone already. */ }
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
  const load = async name => import(pathToFileURL(join(root, name, 'temporal', 'compose-service.mjs')).href);
  await (await load('old')).temporalCompose({ projectName, env }).ensureReady();
  connection = await connectFixture(`127.0.0.1:${port}`);
  const workflows = new Client({ connection }).workflow;
  const run = await workflows.start('MoveFixture', { workflowId: 'move-fixture', taskQueue: projectName });
  const log = [];
  /** Prepares the deployment of a release; `change` edits its compose file. */
  const release = change => {
    const name = `new-${randomBytes(4).toString('hex')}`;
    cpSync(deploy, join(root, name), { recursive: true });
    writeFileSync(join(root, name, 'temporal', 'compose.yaml'), change(compose(name)));
    return name;
  };
  return {
    projectName, directory, env, docker, backups, log,
    volume: `${projectName}_temporal-postgres`,
    async update(change = text => text) {
      return (await load(release(change))).updateTemporalDeployment({ directory, projectName, env, log: line => log.push(line), previousCompose: () => old });
    },
    /** Starts the update in a process of its own and kills it, with its Docker commands, once `reached` says so. */
    async cutOff(change, reached) {
      const script = join(root, 'cut-off.mjs');
      writeFileSync(script, `import { updateTemporalDeployment } from ${JSON.stringify(pathToFileURL(join(root, release(change), 'temporal', 'compose-service.mjs')).href)};
        await updateTemporalDeployment({ directory: ${JSON.stringify(directory)}, projectName: ${JSON.stringify(projectName)} });`);
      const child = spawn(process.execPath, [script], { env, stdio: 'ignore', detached: true });
      const closed = new Promise(resolve => child.once('exit', resolve));
      try { for (const end = Date.now() + 90_000; !reached(); await delay(200)) assert.ok(Date.now() < end && child.exitCode === null, 'the update reaches the step it is cut off at'); }
      finally { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* It ended. */ } }
      await closed;
    },
    image: service => docker('ps', '--all', '--no-trunc', '--filter', `label=com.docker.compose.project=${projectName}`,
      '--filter', `label=com.docker.compose.service=${service}`, '--format', '{{.Image}}'),
    async assertWorkflow() {
      const seen = await connection.withDeadline(Date.now() + 40_000, () => workflows.getHandle('move-fixture').describe());
      assert.equal(seen.runId, run.firstExecutionRunId);
      assert.equal(seen.status.name, 'RUNNING');
    },
  };
}

test('an update moves a running deployment to the pinned Temporal and keeps one backup', { skip: linuxDockerSkip }, async t => {
  const f = await previousDeployment(t);
  f.docker('volume', 'create', '--label', `dev.herdr.factory.temporal-backup=${f.projectName}`, `${f.projectName}-older-backup`);
  await f.update();
  assert.match(f.image('temporal'), new RegExp(`^temporalio/server:${pins.temporalServer.tag.replaceAll('.', '\\.')}`));
  await f.assertWorkflow();
  const [backup, ...more] = f.backups();
  assert.match(backup, new RegExp(`^${f.volume}-before-`));
  assert.deepEqual(more, [], 'the older backup is removed once the update worked');
  assert.equal(existsSync(join(f.directory, 'temporal-update.json')), false);
  await f.update();
  assert.deepEqual(f.backups(), [backup], 'nothing new to install makes no backup');
  await f.assertWorkflow();
});

test('a Temporal that does not start brings the previous version and its data back', { skip: linuxDockerSkip }, async t => {
  const f = await previousDeployment(t);
  // The schema step has run by then, so the data really was changed.
  await assert.rejects(f.update(text => text.replace('  temporal:\n    image: *temporal-image', '  temporal:\n    image: *temporal-image\n    entrypoint: ["/bin/false"]')),
    error => /did not start, so Temporal .+ runs again with its data from before/.test(error.message));
  assert.equal(f.image('temporal'), `temporalio/server:${previousMinor}`);
  assert.equal(f.image('postgres'), 'postgres:16.11-alpine');
  await f.assertWorkflow();
  assert.deepEqual(f.backups(), []);
  assert.equal(existsSync(join(f.directory, 'temporal-update.json')), false);
  await f.update();
  assert.match(f.image('temporal'), new RegExp(pins.temporalServer.digest));
  await f.assertWorkflow();
});

test('an update finishes a restore that a power failure cut off', { skip: linuxDockerSkip }, async t => {
  const f = await previousDeployment(t);
  const images = Object.fromEntries(['postgres', 'temporal', 'ui'].map(service => [service, f.image(service)]));
  const backup = `${f.volume}-before-power-failure`;
  for (const service of ['ui', 'temporal', 'postgres']) f.docker('stop', f.docker('ps', '--quiet', '--filter', `label=com.docker.compose.project=${f.projectName}`, '--filter', `label=com.docker.compose.service=${service}`));
  f.docker('volume', 'create', '--label', `dev.herdr.factory.temporal-backup=${f.projectName}`, backup);
  f.docker('run', '--rm', '--user', '0', '--entrypoint', 'sh', '--volume', `${f.volume}:/from`, '--volume', `${backup}:/to`, images.postgres, '-euc',
    'cp -a /from/. /to/; chown $(stat -c %u:%g /from) /to; chmod $(stat -c %a /from) /to; rm -rf /from/base /from/PG_VERSION; mkdir /from/.crucible-restore');
  writeFileSync(join(f.directory, 'temporal-update.json'), JSON.stringify({ pid: 2 ** 30, restore: { backup, images } }));
  // The copy of a killed update goes on in Docker.
  const leftover = f.docker('run', '--detach', '--name', `${f.volume}-copy`, '--entrypoint', 'sleep', images.postgres, '600');
  t.after(() => { try { f.docker('rm', '--force', leftover); } catch { /* The update removed it. */ } });
  await f.update();
  assert.match(f.log[0], /was cut off\. Putting the previous version/);
  assert.equal(f.docker('ps', '--all', '--quiet', '--no-trunc', '--filter', `id=${leftover}`), '');
  assert.equal(f.backups().filter(name => name.includes('-replaced-')).length, 1, 'the data that was found is kept too, once');
  assert.match(f.image('temporal'), new RegExp(pins.temporalServer.digest));
  await f.assertWorkflow();
});

test('an update that is cut off while the new version starts is finished by the next one', { skip: linuxDockerSkip || process.platform === 'win32' && 'It ends a POSIX process group' }, async t => {
  const f = await previousDeployment(t), file = join(f.directory, 'temporal-update.json');
  // The schema step hangs: the new server exists by then, but was never started.
  await f.cutOff(text => text.replace('        for store in temporal visibility; do', '        sleep 600\n        for store in temporal visibility; do'),
    () => existsSync(file) && readFileSync(file, 'utf8').includes('restore') && f.image('temporal').includes(pins.temporalServer.digest));
  await f.update();
  assert.match(f.image('temporal'), new RegExp(pins.temporalServer.digest));
  assert.equal(existsSync(file), false);
  await f.assertWorkflow();
});

test('a cut-off update whose backup is gone goes on with the data that is there', { skip: linuxDockerSkip }, async t => {
  const f = await previousDeployment(t);
  writeFileSync(join(f.directory, 'temporal-update.json'), JSON.stringify({ pid: 2 ** 30, restore: { backup: 'gone', images: { postgres: f.image('postgres') } } }));
  await f.update();
  assert.match(f.image('temporal'), new RegExp(pins.temporalServer.digest));
  await f.assertWorkflow();
});
