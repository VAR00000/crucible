import {spawnSync} from 'node:child_process';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {shardTimingFiles, suiteFiles} from '../test/full-suite.ts';

const repository = 'VAR00000/crucible';
const root = fileURLToPath(new URL('../', import.meta.url));

/** Seconds per test file in one shard's job log, from the first attempt that passed: a stopped or failed one does not show how long the file takes. */
export function logTimings(log) {
  const timings = new Map();
  for (const line of log.split(/\r?\n/)) {
    const match = /^(?:\d{4}-\S+Z )?(?:Retry )?(?:ok|skip)\s+(test\/\S+)  \d+\/\d+ pass, .* ([\d.]+) s$/.exec(line);
    if (match && !timings.has(match[1])) timings.set(match[1], Number(match[2]));
  }
  return timings;
}

/** The median seconds of each inventory file over the logs of several runs. A file that no run timed, such as a private one, is left out. */
export function mergeTimings(inventory, logs) {
  const samples = new Map(inventory.map(file => [file, []]));
  for (const log of logs) for (const [file, seconds] of logTimings(log)) samples.get(file)?.push(seconds);
  return Object.fromEntries(inventory.toSorted().flatMap(file => {
    const seconds = samples.get(file).sort((a, b) => a - b);
    return seconds.length ? [[file, Math.round(seconds[Math.floor((seconds.length - 1) / 2)])]] : [];
  }));
}

function api(path) {
  const result = spawnSync('gh', ['api', path], {encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true});
  if (result.status !== 0) throw Error(`Could not read ${path}: ${result.stderr || result.error?.message}`);
  return result.stdout;
}

if (import.meta.main) {
  const runs = process.argv.slice(2);
  if (!runs.length || !runs.every(run => /^\d+$/.test(run)))
    throw Error('Usage: node scripts/refresh-ci-test-durations.mjs <green CI run id> [more run ids]');
  const logs = {win32: [], linux: []};
  for (const run of runs) {
    const {jobs} = JSON.parse(api(`repos/${repository}/actions/runs/${run}/jobs?per_page=100`));
    for (const {id, name} of jobs) {
      const platform = /^suite \(/.test(name) ? 'win32' : /^linux \(/.test(name) ? 'linux' : undefined;
      if (platform) logs[platform].push(api(`repos/${repository}/actions/jobs/${id}/logs`));
    }
  }
  const inventory = suiteFiles(root);
  for (const [platform, file] of Object.entries(shardTimingFiles)) {
    const timings = mergeTimings(inventory, logs[platform]);
    // An empty or partial set of logs would silently unbalance every later run.
    const missing = inventory.filter(name => !(name in timings));
    if (missing.length > inventory.length / 10) throw Error(`The ${platform} logs time only ${inventory.length - missing.length} of ${inventory.length} files`);
    writeFileSync(join(root, file), JSON.stringify(timings, null, 2) + '\n');
    console.log(`${file}: ${inventory.length - missing.length} files${missing.length ? `, not timed: ${missing.join(', ')}` : ''}`);
  }
}
