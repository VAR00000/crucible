// Folds the changelog fragments in docs/changes/ into the `## <package.json version>` section of CHANGELOG.md
// and deletes them, and puts that version in the docs' setup command. Run before a stable release; the publisher refuses stable
// while fragments remain.
//
//   npm run changelog:fold
import {existsSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {changelogFragmentPaths, changelogFragments, foldChangelog, isChangelogFragment, pinSetupCommand, setupCommandDocs} from '../src/install/changelog.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const {version} = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const paths = changelogFragmentPaths.filter(path => existsSync(join(root, path)))
  .flatMap(path => readdirSync(join(root, path)).map(name => path+name)).filter(isChangelogFragment);
const entries = changelogFragments(paths.map(path => ({path, text: readFileSync(join(root, path), 'utf8')})));
const changelog = join(root, 'CHANGELOG.md');
writeFileSync(changelog, foldChangelog(readFileSync(changelog, 'utf8'), version, entries));
for (const path of paths) rmSync(join(root, path));
for (const path of setupCommandDocs) writeFileSync(join(root, path), pinSetupCommand(readFileSync(join(root, path), 'utf8'), version));
console.log(paths.length ? 'Folded '+paths.length+' changelog fragments into ## '+version+'.' : 'No changelog fragments to fold.');
