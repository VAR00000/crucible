import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
 * Refuses an update that would run an older server or PostgreSQL than the existing containers (schemas only move forward).
 * The Temporal version comes from com.temporal.server.version, else from the image tag; org.opencontainers.image.version is
 * never read because older temporalio/server images inherit the base image's 1.15.x. PostgreSQL compares only the major.
 */
function refuseDowngrade(env, container, service, pinnedImage) {
  const info = inspect(env, 'container', container, 'Config');
  const labelled = versionOf(info?.Labels?.['com.temporal.server.version']);
  const running = service === 'postgres' ? versionOf(tagOf(info?.Image)) : labelled ?? versionOf(tagOf(info?.Image));
  const pinned = versionOf(tagOf(pinnedImage));
  if (!running || !pinned) return;
  const part = version => service === 'postgres' ? version.split('.')[0] : version;
  if (isNewer(part(running), part(pinned))) {
    throw new Error(`The running ${service} ${part(running)} is newer than the pinned ${part(pinned)}; refusing to downgrade it. Update Crucible to a release that pins ${part(running)} or newer, or recreate the deployment through the qualified recovery procedure.`);
  }
}

/**
 * Pull the pinned images (compose.yaml, kept equal to upstream.json) and bring every service up on them, keeping the retained PostgreSQL volume.
 * Compose recreates only services whose image changed; the schema service runs to completion before the
 * new server starts, so schema upgrades apply on their own. Running it again with nothing new changes nothing.
 */
export async function updateTemporalDeployment({ directory, projectName = defaultProject, env = process.env, log = console.log }) {
  const { run, ensureReady } = localTemporalDeployment({ directory, projectName, env });
  run('pull', '--quiet');
  if (!run('ps', '--all', '--quiet', 'temporal').trim()) {
    if (projectName !== defaultProject) throw new Error(`The Compose project ${projectName} has no Temporal containers. Run crucible setup to start them.`);
    log('Temporal images pulled; no local deployment exists yet (it starts with the Factory).');
    return;
  }
  await ensureReady();
  const config = JSON.parse(run('config', '--no-interpolate', '--format', 'json'));
  for (const service of ['temporal', 'postgres']) {
    const container = run('ps', '--all', '--quiet', service).trim();
    if (container) refuseDowngrade(env, container, service, config.services[service].image);
  }
  config.volumes[volumeKey] = { name: config.volumes[volumeKey].name, external: true };
  const password = env.HERDR_TEMPORAL_DB_PASSWORD ?? readFileSync(join(directory, 'postgres-password'), 'utf8');
  docker({ ...env, HERDR_TEMPORAL_DB_PASSWORD: password }, ['compose', '--project-directory', dirname(composeFile), '--project-name', config.name,
    '--file', '-', 'up', '--detach', '--wait', '--wait-timeout', '180', '--remove-orphans'], 300_000, JSON.stringify(config));
  log(run('ps', '--all', '--format', '{{.Service}} {{.Image}} {{.Status}}').trim());
}
