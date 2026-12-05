import {readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {shardTimingFile, suiteFiles} from '../test/full-suite.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const [directory, output = join(root, shardTimingFile)] = process.argv.slice(2);
if (!directory || process.argv.length > 4)
  throw Error('Usage: node scripts/refresh-ci-test-durations.mjs <report-directory> [output-file]');

const inventory = suiteFiles(root).toSorted();
const expected = new Set(inventory);
const timings = new Map();
const reports = readdirSync(directory, {recursive: true, withFileTypes: true})
  .filter(entry => entry.isFile() && /^full-suite-shard-\d+-of-\d+-latest-file-seconds\.json$/.test(entry.name));
if (!reports.length) throw Error('No full-suite shard timing reports found');
for (const {parentPath, name: report} of reports) {
  const data = JSON.parse(readFileSync(join(parentPath, report), 'utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Invalid timing report ' + report);
  for (const [file, seconds] of Object.entries(data)) {
    if (!expected.has(file) || !Number.isFinite(seconds) || seconds < 0)
      throw Error('Invalid timing for ' + file + ' in ' + report);
    if (timings.has(file)) throw Error('Duplicate timing for ' + file);
    timings.set(file, seconds);
  }
}
for (const file of inventory) if (!timings.has(file)) throw Error('Missing timing for ' + file);
writeFileSync(output, JSON.stringify(Object.fromEntries(inventory.map(file => [file, timings.get(file)])), null, 2) + '\n');
