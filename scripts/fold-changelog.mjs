// Folds the changelog fragments in changes/ into the `## <package.json version>` section of CHANGELOG.md
// and deletes them. Run before a stable release; the publisher refuses stable while fragments remain.
//
//   npm run changelog:fold
import {readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {changelogFragmentDirectory, changelogFragments, foldChangelog, isChangelogFragment} from '../src/install/changelog.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const {version} = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const paths = readdirSync(join(root, changelogFragmentDirectory)).map(name => changelogFragmentDirectory+'/'+name)
  .filter(isChangelogFragment);
const entries = changelogFragments(paths.map(path => ({path, text: readFileSync(join(root, path), 'utf8')})));
const changelog = join(root, 'CHANGELOG.md');
writeFileSync(changelog, foldChangelog(readFileSync(changelog, 'utf8'), version, entries));
for (const path of paths) rmSync(join(root, path));
console.log(paths.length ? 'Folded '+paths.length+' changelog fragments into ## '+version+'.' : 'No changelog fragments to fold.');
