// Refreshes test/fixtures/predecessor-latest from a published release tag, so activate-2.test.ts runs the newest
// release's activator under this installer (#875). The upgrade CI job warns when the snapshot is older than the
// newest published release.
//   node scripts/refresh-predecessor.mjs <tag>
import {execFileSync} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {releaseVersion} from '../src/contracts/release-version.ts';

const [tag] = process.argv.slice(2);
if (!tag || !releaseVersion(tag) || releaseVersion(tag).tag !== tag) {
  console.error('Usage: node scripts/refresh-predecessor.mjs v<version>');
  process.exit(2);
}
const root = fileURLToPath(new URL('../', import.meta.url));
const {repository} = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const git = args => execFileSync('git', args, {cwd:root, encoding:'utf8', windowsHide:true, maxBuffer:16 * 1024 * 1024});
git(['fetch', '--quiet', '--no-tags', '--depth=1', repository.url, 'refs/tags/'+tag]);
const commit = git(['rev-parse', '--verify', 'FETCH_HEAD^{commit}']).trim();
const snapshot = join(root, 'test', 'fixtures', 'predecessor-latest');
// The activator and the dashboard launcher it loads; activate-2.test.ts supplies the rest of src/ from this tree.
const files = [['scripts/activate.mjs', 'scripts/activate.mjs'], ['src/dashboard-launch.ts', 'src/dashboard-launch.ts.txt']];
for (const [source, target] of files) {
  mkdirSync(join(snapshot, target, '..'), {recursive:true});
  writeFileSync(join(snapshot, target), git(['show', commit+':'+source]));
}
writeFileSync(join(snapshot, 'TAG'), tag+'\n');
console.log('Refreshed test/fixtures/predecessor-latest from '+tag+' ('+commit.slice(0, 12)+'). Run test/activate-2.test.ts on Windows CI.');
