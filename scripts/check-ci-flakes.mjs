import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {readLedger, recentOccurrences} from './ci-flake-ledger.mjs';

const ledger = readLedger();
const byFile = new Map();
for (const {file, run} of recentOccurrences(ledger.occurrences, Date.now())) {
  if (!byFile.has(file)) byFile.set(file, new Set());
  byFile.get(file).add(run);
}
const offenders = [...byFile].filter(([, runs]) => runs.size >= 3).sort(([a], [b]) => a.localeCompare(b));
if (offenders.length) {
  const {GITHUB_EVENT_NAME: event, GITHUB_EVENT_PATH: eventPath} = process.env;
  const git = (...args) => execFileSync('git', args, {encoding: 'utf8', windowsHide: true});
  const before = event === 'push' ? JSON.parse(readFileSync(eventPath, 'utf8')).before : undefined;
  // PR checkout is GitHub's merge commit, whose first parent is the tested base.
  const base = /^[a-f0-9]{40}$/i.test(before ?? '') && !/^0+$/.test(before) ? before : 'HEAD^1';
  const changed = new Set(git('diff', '--name-only', '--no-renames', '-z', base, 'HEAD', '--').split('\0'));
  const blocked = offenders.filter(([file]) => {
    // A continuation file, such as dashboard-2.test.ts, covers the sources of the first one.
    const first = file.replace(/-\d+(?=\.test\.)/, '');
    const stem = first.split('/').at(-1).replace(/\.test\.[^.]+$/, '');
    // Without a listed source, the file of the same name in src/ or one module folder below it.
    const sources = ledger.sources[file] ?? ledger.sources[first] ??
      [...changed].filter(path => /^src\/(?:[^/]+\/)?[^/]+\.(?:ts|mjs)$/.test(path) && path.replace(/^.*\/|\.[^.]+$/g, '') === stem);
    return ![file, ...sources].some(path => changed.has(path));
  });
  if (blocked.length) {
    console.error('Test files flaky in three or more hosted CI runs in the last seven days:');
    for (const [file, runs] of blocked) console.error(`  ${file} — ${runs.size} runs`);
    process.exitCode = 1;
  }
}
