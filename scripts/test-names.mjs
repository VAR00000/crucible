import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Read the harness's per-file TAP logs, including skipped and failed tests.
// Compare occurrences across files so split files keep the same names.
function tapInventory(directory) {
  const files = {}, incomplete = [];
  for (const log of readdirSync(directory).sort()) {
    const path = /^(test_temporal_deploy|test_temporal|experiments_temporal_test|deploy_temporal|test)_(.+\.test\.(?:ts|mjs))\.log$/.exec(log);
    if (!path) continue;
    const file = path[1].replaceAll('_', '/') + '/' + path[2];
    const output = readFileSync(join(directory, log), 'utf8');
    const names = [];
    for (const match of output.matchAll(/^( *)(?:not )?ok \d+ - (.+?)(?: # (?:SKIP|TODO|EXPECTED FAILURE)\b[^\r\n]*)?\r?\n\1  ---\r?\n(?:(?:\1  [^\r\n]+)\r?\n)*?\1  type: 'test'\r?$/gm)) {
      names.push(match[2].replace(/\\([\\#])/g, '$1'));
    }
    files[file] = names;
    const count = [...output.matchAll(/^# tests (\d+)\r?$/gm)].at(-1);
    if (!count || names.length !== Number(count[1])) incomplete.push(file);
  }
  if (!Object.keys(files).length) throw Error(`No per-file harness TAP logs in ${directory}`);
  return { files, incomplete };
}

function inventory(input) {
  if (statSync(input).isDirectory()) return tapInventory(input);
  const { names: files, incomplete } = JSON.parse(readFileSync(input, 'utf8'));
  if (!files || !Object.keys(files).length || !Object.values(files).every(names =>
    Array.isArray(names) && names.every(name => typeof name === 'string')) || !Array.isArray(incomplete)) {
    throw Error(`Invalid test name inventory in ${input}`);
  }
  return { files, incomplete };
}

function occurrences({ files }) {
  const names = new Map();
  for (const [file, tests] of Object.entries(files)) {
    for (const name of tests) {
      if (!names.has(name)) names.set(name, []);
      names.get(name).push(file);
    }
  }
  return names;
}

function difference(before, after) {
  return [...before].flatMap(([name, files]) => {
    const count = files.length - (after.get(name)?.length ?? 0);
    return count > 0 ? [{ name, count, files }] : [];
  });
}

function summary(inventory) {
  return {
    files: Object.keys(inventory.files).length,
    tests: Object.values(inventory.files).reduce((total, names) => total + names.length, 0),
    uniqueNames: occurrences(inventory).size,
    incomplete: inventory.incomplete,
  };
}

const [baselineInput, candidateInput, ...extra] = process.argv.slice(2);
if (!baselineInput || extra.length) throw Error('Usage: node scripts/test-names.mjs <suite-logs-or-inventory> [<comparison>]');
const baseline = inventory(baselineInput);
if (!candidateInput) {
  console.log(JSON.stringify({ ...summary(baseline), names: baseline.files }, null, 2));
  process.exitCode = Number(baseline.incomplete.length > 0);
} else {
  const candidate = inventory(candidateInput);
  const before = occurrences(baseline), after = occurrences(candidate);
  const missing = difference(before, after), added = difference(after, before);
  console.log(JSON.stringify({ before: summary(baseline), after: summary(candidate), missing, added }, null, 2));
  process.exitCode = Number(Boolean(missing.length || baseline.incomplete.length || candidate.incomplete.length));
}
