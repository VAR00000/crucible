import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const defaultProject = 'herdr-factory-temporal';
const composeFile = fileURLToPath(new URL('./compose.yaml', import.meta.url));
/** Compose key of the PostgreSQL volume. Renamed from `postgres-data` when moving to temporalio/server; the old volume is left alone. */
const volumeKey = 'temporal-postgres';

function docker(env, args, timeout = 15_000, input) {
  // Tests stand in for Docker with a Node script: Windows cannot execFile a .cmd shim, and a runner's real docker.exe would win on PATH.
  const script = env?.HERDR_TEST_DOCKER_SCRIPT;
  return execFileSync(script ? process.execPath : 'docker', script ? [script, ...args] : args, {
    env, input, encoding: 'utf8', stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], timeout, windowsHide: true,
  });
}

function inspect(env, type, id, field) {
  return JSON.parse(docker(env, [type, 'inspect', '--format', '{{json .' + field + '}}', id]));
}

/** Images are pinned in upstream.json (tag plus digest); a retained volume accepts the same image repository, and PostgreSQL only within its major version. */
export function compatibleImage(service, recorded, configured) {
  const split = full => {
    const reference = typeof full === 'string' ? full.replace(/@sha256:[a-f0-9]+$/, '') : full;
    const colon = reference.lastIndexOf(':');
    return colon > reference.lastIndexOf('/') ? [reference.slice(0, colon), reference.slice(colon + 1)] : [reference, 'latest'];
  };
  if (typeof recorded !== 'string' || typeof configured !== 'string') return false;
  const [recordedRepository, recordedTag] = split(recorded), [configuredRepository, configuredTag] = split(configured);
  if (recordedRepository !== configuredRepository) return false;
  return service !== 'postgres' || recordedTag.split(/[.-]/)[0] === configuredTag.split(/[.-]/)[0];
}

function ownsPostgresVolume(labels, projectName) {
  return labels?.['com.docker.compose.project'] === projectName && labels?.['com.docker.compose.volume'] === volumeKey;
}

function mountedPostgresVolume(env, postgres) {
  const data = inspect(env, 'container', postgres, 'Mounts').find(mount => mount.Destination === '/var/lib/postgresql/data');
  return data?.Type === 'volume' ? data.Name : undefined;
}

function matchesLoopbackPort(env, temporal, port) {
  const ports = inspect(env, 'container', temporal, 'HostConfig.PortBindings')?.['7233/tcp'];
  return ports?.length === 1 && ports[0].HostIp === '127.0.0.1' && ports[0].HostPort === port;
}

async function startTemporalContainers(env, containers) {
  const deadline = Date.now() + 120_000;
  for (const container of containers) {
    const status = () => inspect(env, 'container', container, 'State');
    let current = status();
    if (!current.Running) docker(env, ['container', 'start', container]);
    while (true) {
      current = status();
      if (current.Running && current.Health?.Status === 'healthy') break;
      if (!current.Running || Date.now() >= deadline) throw new Error('Retained Temporal services did not become healthy');
      await delay(500);
    }
  }
}

export function temporalCompose({ projectName, env = process.env } = {}) {
  const run = (...args) => docker(env,
    ['compose', '--file', composeFile, ...(projectName ? ['--project-name', projectName] : []), ...args], 180_000);

  async function ensureReady({ recoveryPort } = {}) {
    const services = ['postgres', 'temporal'];
    const containers = services.map(name => run('ps', '--all', '--quiet', name).trim());
    const [postgres, temporal] = containers;
    if (recoveryPort && (containers.some(id => id && !/^[a-f0-9]{64}$/.test(id)) ||
        (temporal && !matchesLoopbackPort(env, temporal, recoveryPort)))) return;
    if (containers.every(Boolean)) {
      if (recoveryPort) {
        const volume = mountedPostgresVolume(env, postgres);
        if (!volume || !ownsPostgresVolume(inspect(env, 'volume', volume, 'Labels'), projectName)) return;
      }
      const ui = run('ps', '--all', '--quiet', 'ui').trim();
      await startTemporalContainers(env, ui ? [...containers, ui] : containers);
    } else {
      const config = JSON.parse(run('config', '--no-interpolate', '--format', 'json'));
      const volume = config.volumes[volumeKey].name;
      const volumes = docker(env, ['volume', 'ls', '--quiet', '--filter', `name=${volume}`]).split(/\r?\n/);
      const exists = volumes.includes(volume);
      const labels = exists ? inspect(env, 'volume', volume, 'Labels') : undefined;
      if (recoveryPort && (labels?.['dev.herdr.factory.temporal-port'] !== recoveryPort ||
          (postgres && mountedPostgresVolume(env, postgres) !== volume))) return;
      if (exists || containers.some(Boolean)) {
        const pinsMatch = ownsPostgresVolume(labels, config.name) && services.every((name, index) => {
          const image = config.services[name].image;
          const container = containers[index];
          return compatibleImage(name, labels[`dev.herdr.factory.${name}-image`], image) &&
            (!container || compatibleImage(name, inspect(env, 'container', container, 'Config.Image'), image));
        });
        if (!pinsMatch) {
          if (recoveryPort) return;
          throw new Error('Retained Temporal volume images are missing or incompatible; use the qualified infrastructure recovery procedure');
        }
      }
      const up = ['up', '--detach', '--wait', '--wait-timeout', '180', '--no-recreate', '--pull', 'missing'];
      if (exists) {
        // Require the inspected volume to exist when Compose resolves the deployment.
        config.volumes[volumeKey] = { name: volume, external: true };
        docker(env, ['compose', '--project-directory', dirname(composeFile), '--project-name', config.name, '--file', '-', ...up],
          300_000, JSON.stringify(config));
      } else {
        docker(env, ['compose', '--file', composeFile, ...(projectName ? ['--project-name', projectName] : []), ...up], 300_000);
      }
    }
    const endpoint = run('port', 'temporal', '7233').trim();
    const port = Number(/^127\.0\.0\.1:(\d+)$/.exec(endpoint)?.[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('Temporal Compose did not publish a valid local frontend endpoint');
    }
    if (recoveryPort && endpoint !== `127.0.0.1:${recoveryPort}`) {
      throw new Error('Retained Temporal frontend endpoint changed during recovery');
    }
    return endpoint;
  }

  return { run, ensureReady };
}

export async function restartRetainedTemporalDeployment({ address, directory, projectName = defaultProject, env = process.env }) {
  const port = /^127\.0\.0\.1:([1-9]\d{0,4})$/.exec(address)?.[1];
  if (!port || Number(port) > 65535) return false;
  let password = env.HERDR_TEMPORAL_DB_PASSWORD;
  if (!password) {
    try { password = readFileSync(join(directory, 'postgres-password'), 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('Retained Temporal PostgreSQL credential is invalid');
  }
  // An update has stopped the server to copy its data; starting it now would change that data under the copy.
  // One that was cut off has to be finished by an update, because its data may be half exchanged.
  if (directory && readUpdate(directory)) return false;
  const retainedEnv = { ...env, HERDR_TEMPORAL_DB_PASSWORD: password, HERDR_TEMPORAL_PORT: port };
  const { ensureReady } = temporalCompose({ projectName, env: retainedEnv });
  try {
    return (await ensureReady({ recoveryPort: port })) === address;
  } catch (error) {
    // A retained loopback address can belong to an external deployment.
    // Preserve the endpoint failure if there is no local Compose executable.
    if (error.code === 'ENOENT' && error.path === 'docker') return false;
    throw error;
  }
}

export function localTemporalDeployment({ directory, projectName = defaultProject, env = process.env }) {
  if (env.HERDR_TEMPORAL_DB_PASSWORD) return temporalCompose({ projectName, env });
  const file = join(directory, 'postgres-password');
  let password;
  try { password = readFileSync(file, 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const existing = temporalCompose({ projectName, env: { ...env, HERDR_TEMPORAL_DB_PASSWORD: 'inventory-only' } });
    const volumes = docker(env, ['volume', 'ls', '--quiet',
      '--filter', 'label=com.docker.compose.project=' + projectName,
      '--filter', 'label=com.docker.compose.volume=' + volumeKey]);
    if (existing.run('ps', '--all', '--quiet').trim() || volumes.trim()) {
      throw new Error('Existing Temporal deployment needs its retained PostgreSQL credential');
    }
    mkdirSync(directory, { recursive: true });
    try { writeFileSync(file, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 }); }
    catch (writeError) { if (writeError.code !== 'EEXIST') throw writeError; }
    password = readFileSync(file, 'utf8');
  }
  if (!/^[a-f0-9]{64}$/.test(password)) throw new Error('Retained Temporal PostgreSQL credential is invalid');
  return temporalCompose({ projectName, env: { ...env, HERDR_TEMPORAL_DB_PASSWORD: password } });
}

const versionOf = text => /^v?(\d+(?:\.\d+)*)/.exec(String(text ?? ''))?.[1];
const tagOf = reference => {
  const bare = String(reference ?? '').replace(/@sha256:[a-f0-9]+$/, ''), colon = bare.lastIndexOf(':');
  return colon > bare.lastIndexOf('/') ? bare.slice(colon + 1) : undefined;
};
function isNewer(candidate, pin) {
  const a = candidate.split('.').map(Number), b = pin.split('.').map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference) return difference > 0;
  }
  return false;
}

/**
 * Why the running server or PostgreSQL cannot move to the pinned image, or undefined when it can. Schemas only move forward,
 * Temporal supports an upgrade of one minor version at a time, and a PostgreSQL major needs a manual migration.
 * The Temporal version comes from com.temporal.server.version, else from the image tag; org.opencontainers.image.version is
 * never read because older temporalio/server images inherit the base image's 1.15.x. PostgreSQL compares only the major.
 */
export function moveRefusal(service, info, pinnedImage) {
  const labelled = versionOf(info?.Labels?.['com.temporal.server.version']);
  const running = service === 'postgres' ? versionOf(tagOf(info?.Image)) : labelled ?? versionOf(tagOf(info?.Image));
  const pinned = versionOf(tagOf(pinnedImage));
  if (!running || !pinned) return;
  const part = version => service === 'postgres' ? version.split('.')[0] : version;
  if (isNewer(part(running), part(pinned)))
    return `The running ${service} ${part(running)} is newer than the pinned ${part(pinned)}; refusing to downgrade it. Update Crucible to a release that pins ${part(running)} or newer, or recreate the deployment through the qualified recovery procedure.`;
  if (service === 'postgres') {
    if (part(running) !== part(pinned)) return `PostgreSQL ${part(running)} cannot move to ${part(pinned)} by itself; a new major version needs a manual data migration.`;
    return;
  }
  const [major, minor] = running.split('.').map(Number), [pinnedMajor, pinnedMinor] = pinned.split('.').map(Number);
  if (minor !== undefined && (major !== pinnedMajor || pinnedMinor - minor > 1))
    return `Temporal ${running} cannot move straight to ${pinned}: Temporal supports one minor version at a time.`;
}

/** Also read by src/install/update-tools.ts: while it exists, an update of this deployment still has to be finished. */
const updateFile = directory => join(directory, 'temporal-update.json');

function readUpdate(directory) {
  try { return JSON.parse(readFileSync(updateFile(directory), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
}

/** Whether an update of this deployment runs or was cut off. Only an update may start its containers then: anything else would change data that is copied or put back. */
export const updateUnfinished = directory => !!directory && !!readUpdate(directory);

function updateUnderWay(directory) {
  const update = readUpdate(directory);
  if (!update) return false;
  // A process number from before a restart of the computer, or an old one, can belong to another program by now.
  const age = Date.now() - statSync(updateFile(directory)).mtimeMs;
  if (age > Math.min(uptime() * 1000, 2 * 3_600_000)) return false;
  try { process.kill(update.pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

const backupLabel = 'dev.herdr.factory.temporal-backup';

/** Copies a stopped PostgreSQL volume inside Docker, so no host path or file permission is involved. */
function copyVolume(env, name, image, from, to, script) {
  // A copy goes on in Docker when the update that started it is killed.
  try { docker(env, ['rm', '--force', name], 60_000); } catch { /* None is left. */ }
  docker(env, ['run', '--rm', '--name', name, '--network', 'none', '--user', '0', '--entrypoint', 'sh', '--volume', `${from}:/from:ro`, '--volume', `${to}:/to`,
    image, '-euc', script], 1_800_000);
}

/**
 * Pull the pinned images (compose.yaml, kept equal to upstream.json) and bring every service up on them, keeping the retained PostgreSQL volume.
 * Compose recreates only services whose image changed; the schema service runs to completion before the
 * new server starts, so schema upgrades apply on their own. Running it again with nothing new changes nothing.
 * When an image changes, the stopped database is copied to a backup volume first. If the new versions do not become healthy,
 * that copy, the previous images and `previousCompose(images)`, the compose file that started them, come back.
 * The backup of the last update that worked is kept.
 */
export async function updateTemporalDeployment({ directory, projectName = defaultProject, env = process.env, log = console.log, previousCompose = () => undefined }) {
  const { run, ensureReady } = localTemporalDeployment({ directory, projectName, env });
  const password = env.HERDR_TEMPORAL_DB_PASSWORD ?? (existsSync(join(directory, 'postgres-password')) ? readFileSync(join(directory, 'postgres-password'), 'utf8') : undefined);
  const composeEnv = { ...env, HERDR_TEMPORAL_DB_PASSWORD: password };
  const readConfig = text => {
    const args = ['config', '--no-interpolate', '--format', 'json'];
    const config = JSON.parse(text === undefined ? run(...args) : docker(composeEnv, ['compose', '--project-directory', dirname(composeFile),
      ...(projectName ? ['--project-name', projectName] : []), '--file', '-', ...args], 60_000, text));
    // External: Compose would otherwise offer to recreate a volume whose labels name other images.
    config.volumes[volumeKey] = { name: config.volumes[volumeKey].name, external: true };
    return config;
  };
  const up = (config, ...args) => docker(composeEnv, ['compose', '--project-directory', dirname(composeFile), '--project-name', config.name,
    '--file', '-', 'up', '--detach', '--wait', '--wait-timeout', '180', ...args], 300_000, JSON.stringify(config));
  const record = value => {
    mkdirSync(directory, { recursive: true });
    const temporary = updateFile(directory) + '.tmp';
    writeFileSync(temporary, JSON.stringify({ pid: process.pid, ...value }), { flush: true });
    renameSync(temporary, updateFile(directory));
  };
  const finished = () => rmSync(updateFile(directory), { force: true });
  const containerOf = service => run('ps', '--all', '--quiet', service).trim();

  const backups = () => docker(env, ['volume', 'ls', '--quiet', '--filter', `label=${backupLabel}=${projectName}`]).split(/\r?\n/).filter(Boolean);
  const removeVolume = name => {
    try { docker(env, ['volume', 'rm', name], 120_000); } catch (error) { log(`The Docker volume ${name} could not be removed: ${error.message}`); }
  };

  /** Brings the previous version and its data back. `copied`: an earlier try exchanged the data already, so only the start is left. */
  function restore({ backup, images, compose, copied, kept }) {
    const config = readConfig(compose), volume = config.volumes[volumeKey].name;
    if (!copied) {
      run('rm', '--stop', '--force');
      // The copy is complete before the first old file goes, and an interrupted exchange leaves a folder that PostgreSQL refuses to start on.
      copyVolume(env, `${volume}-copy`, images.postgres, backup, volume, 'test -f /from/PG_VERSION; rm -rf /to/.crucible-restore; mkdir /to/.crucible-restore; cp -a /from/. /to/.crucible-restore/; ' +
        'find /to -mindepth 1 -maxdepth 1 ! -name .crucible-restore -exec rm -rf {} +; ' +
        'find /to/.crucible-restore -mindepth 1 -maxdepth 1 -exec mv {} /to/ ";"; rmdir /to/.crucible-restore; chown $(stat -c %u:%g /from) /to; chmod $(stat -c %a /from) /to; sync');
    }
    record({ restore: { backup, images, compose, kept, copied: true } });
    // The previous server needs no schema step: its schema came back with the data.
    delete config.services.schema;
    delete config.services.namespace;
    for (const [service, image] of Object.entries(images)) config.services[service].image = image;
    config.services.temporal.depends_on = { postgres: { condition: 'service_healthy' } };
    if (images.ui) config.services.ui.depends_on = { temporal: { condition: 'service_healthy' } };
    else delete config.services.ui;
    up(config);
    finished();
    removeVolume(backup);
  }

  /** Whether the new server came up after all, for example with Docker after a power failure. Its data is then newer than the backup. */
  async function movedOn({ backup, copied }) {
    if (copied) return false;
    // Without the backup there is nothing to go back to: go on with the data that is there.
    if (!backups().includes(backup)) return true;
    const container = containerOf('temporal');
    if (!container || inspect(env, 'container', container, 'Config').Image !== readConfig().services.temporal.image) return false;
    try { await ensureReady(); return true; } catch { return false; }
  }

  function saveVolume(config, image, name) {
    docker(env, ['volume', 'create', '--label', `${backupLabel}=${projectName}`, name]);
    copyVolume(env, `${config.volumes[volumeKey].name}-copy`, image, config.volumes[volumeKey].name, name,
      'cp -a /from/. /to/; chown $(stat -c %u:%g /from) /to; chmod $(stat -c %a /from) /to; sync');
  }

  const unfinished = readUpdate(directory);
  let kept;
  if (unfinished && unfinished.pid !== process.pid && updateUnderWay(directory))
    throw new Error('Another update of this Temporal deployment is running.');
  if (unfinished?.restore && !await movedOn(unfinished.restore)) {
    log('An earlier update of Temporal was cut off. Putting the previous version and its data back first.');
    kept = unfinished.restore.kept;
    if (!unfinished.restore.copied && !kept) {
      // Nobody watched these files since: keep them too, until the update after this one. Only one copy, however often this is tried.
      const config = readConfig(), found = `${config.volumes[volumeKey].name}-replaced-${Date.now()}`;
      run('stop', '--timeout', '60');
      try {
        saveVolume(config, unfinished.restore.images.postgres, found);
        kept = found;
        record({ restore: { ...unfinished.restore, kept } });
        log(`The data found now is kept in the Docker volume ${kept}.`);
      } catch (error) {
        removeVolume(found);
        log(`The data found now could not be kept as well. ${detail(error)}`);
      }
    }
    // Looked up again: this checkout may find the right file where the one that was cut off did not.
    const { images, compose } = unfinished.restore;
    restore({ ...unfinished.restore, kept, compose: previousCompose(Object.values(images)) ?? compose });
  }
  run('pull', '--quiet');
  if (!unfinished && !containerOf('temporal')) {
    if (projectName !== defaultProject) throw new Error(`The Compose project ${projectName} has no Temporal containers. Run crucible setup to start them.`);
    log('Temporal images pulled; no local deployment exists yet (it starts with the Factory).');
    return;
  }
  await ensureReady();
  const config = readConfig(), volume = config.volumes[volumeKey].name, images = {}, versions = {};
  for (const service of ['temporal', 'postgres', 'ui']) {
    const container = containerOf(service);
    if (!container) continue;
    const info = inspect(env, 'container', container, 'Config');
    const refusal = service !== 'ui' && moveRefusal(service, info, config.services[service].image);
    if (refusal) throw new Error(refusal);
    images[service] = info.Image;
    if (service === 'temporal') versions.from = versionOf(info.Labels?.['com.temporal.server.version']) ?? tagOf(info.Image);
  }
  versions.to = tagOf(config.services.temporal.image);
  if (Object.entries(images).every(([service, image]) => image === config.services[service].image)) {
    up(config, '--remove-orphans');
    finished();
    log(run('ps', '--all', '--format', '{{.Service}} {{.Image}} {{.Status}}').trim());
    return;
  }

  const backup = `${volume}-before-${versions.to}-${Date.now()}`;
  record({});
  try {
    run('stop', '--timeout', '60', 'ui', 'temporal');
    run('stop', '--timeout', '60', 'postgres');
    saveVolume(config, images.postgres, backup);
  } catch (error) {
    // Nothing has changed yet: the stopped containers go on with their own data.
    try { docker(env, ['volume', 'rm', backup], 120_000); } catch { /* It may not exist. */ }
    await ensureReady();
    finished();
    throw new Error(`The Temporal data could not be backed up, so Temporal ${versions.from} was left as it is. ${detail(error)}`, { cause: error });
  }
  log(`Backed up the Temporal data to the Docker volume ${backup}.`);
  const before = { backup, images, compose: previousCompose(Object.values(images)) };
  // From here on the data may change: a run that is cut off has to bring the backup back.
  record({ restore: before });
  try { up(config, '--remove-orphans'); }
  catch (error) {
    try { restore(before); }
    catch (failure) {
      throw new Error(`Temporal ${versions.to} did not start, and Temporal ${versions.from} could not be put back. Its data is safe in the Docker volume ${backup}. ` +
        `Fix the cause and run this update again; it puts the data back first. ${detail(failure)}`, { cause: error });
    }
    throw new Error(`Temporal ${versions.to} did not start, so Temporal ${versions.from} runs again with its data from before. ${detail(error)}`, { cause: error });
  }
  finished();
  // Only now is an older backup out of date.
  for (const old of backups()) if (old !== backup && old !== kept) removeVolume(old);
  log(run('ps', '--all', '--format', '{{.Service}} {{.Image}} {{.Status}}').trim());
}

const detail = error => String(error.stderr || error.message).trim().split(/\r?\n/).slice(-3).join(' ');
