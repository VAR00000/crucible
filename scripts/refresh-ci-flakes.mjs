import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {ledgerFile, readLedger, recentOccurrences, weekMs} from './ci-flake-ledger.mjs';

const repo = 'VAR00000/crucible';
const gh = (...args) => execFileSync('gh', args, {encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024});

export function refreshFlakes(command = gh, now = Date.now()) {
  const ledger = readLedger();
  const since = new Date(now - weekMs).toISOString();
  const pages = (resource, ...params) => JSON.parse(command('api', '--method', 'GET', '--paginate', '--slurp',
    resource, '-f', 'per_page=100', ...params));
  const runs = pages(`repos/${repo}/actions/workflows/ci.yml/runs`, '-f', 'created=>=' + since)
    .flatMap(page => page.workflow_runs);
  const key = ({run, file}) => JSON.stringify([run, file]);
  const weekly = new Map(recentOccurrences(ledger.occurrences, now).map(entry => [key(entry), entry]));
  const scratch = mkdtempSync(join(tmpdir(), 'ci-flakes-'));
  try {
    for (const run of runs) {
      const artifacts = pages(`repos/${repo}/actions/runs/${run.id}/artifacts`).flatMap(page => page.artifacts)
        .filter(artifact => !artifact.expired && /^test-flakes-(?:suite|fast|linux)-\d+-attempt-\d+$/.test(artifact.name));
      if (!artifacts.length) continue;
      const destination = join(scratch, String(run.id));
      command('run', 'download', String(run.id), '--repo', repo, '--dir', destination,
        ...artifacts.flatMap(({name}) => ['--name', name]));
      for (const {name} of artifacts.sort((a, b) => a.created_at.localeCompare(b.created_at))) {
        const directory = artifacts.length === 1 ? destination : join(destination, name);
        const {flakes} = JSON.parse(readFileSync(join(directory, 'flakes.json'), 'utf8'));
        for (const {file, failures, firstError} of flakes) {
          const entry = {run: run.id, at: run.created_at, file};
          const tests = new Map((weekly.get(key(entry))?.failures ?? []).map(failure => [failure.test, failure]));
          for (const failure of failures.length ? failures : [{test: '(file failure)', error: firstError}])
            tests.set(failure.test, failure);
          weekly.set(key(entry), {...entry, failures: [...tests.values()]});
        }
      }
    }
  } finally {
    rmSync(scratch, {recursive: true, force: true});
  }
  const occurrences = recentOccurrences([...weekly.values()], now)
    .sort((a, b) => a.at.localeCompare(b.at) || a.run - b.run || a.file.localeCompare(b.file));
  const ranked = new Map();
  for (const {file, failures} of occurrences) {
    for (const {test, error} of failures ?? []) {
      const id = JSON.stringify([file, test]);
      ranked.set(id, {file, test, count: (ranked.get(id)?.count ?? 0) + 1, lastError: error});
    }
  }
  writeFileSync(ledgerFile, JSON.stringify({...ledger, occurrences}, null, 2) + '\n');
  return [...ranked.values()].sort((a, b) => b.count - a.count || a.file.localeCompare(b.file) || a.test.localeCompare(b.test));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.table(refreshFlakes());
}
