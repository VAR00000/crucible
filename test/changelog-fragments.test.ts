import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {changelogFragmentDirectory, changelogFragments, foldChangelog, isChangelogFragment} from '../src/changelog.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

test('every changelog fragment in the repository holds list entries', () => {
  const paths = readdirSync(join(root, changelogFragmentDirectory)).map(name => changelogFragmentDirectory+'/'+name);
  assert.ok(paths.includes('changes/README.md'));
  assert.equal(isChangelogFragment('changes/README.md'), false);
  changelogFragments(paths.filter(isChangelogFragment).map(path => ({path, text: readFileSync(join(root, path), 'utf8')})));
});

test('fragments join in path order and refuse text that is not a list', () => {
  assert.equal(changelogFragments([{path:'changes/2-b.md',text:'- B.\r\n'},{path:'changes/1-a.md',text:'\n- A.\n- A2.\n'}]),
    '- A.\n- A2.\n- B.');
  assert.equal(changelogFragments([]), '');
  assert.throws(() => changelogFragments([{path:'changes/1-a.md',text:'A heading\n- A.'}]), /changes\/1-a\.md must hold/);
  assert.equal(isChangelogFragment('changes/nested/1-a.md'), false);
  assert.equal(isChangelogFragment('changes/1-a.txt'), false);
});

test('folding puts fragments at the top of the version section', () => {
  const markdown = '# Changelog\n\n## 1.2.3\n\n- Old.\n\n## 1.2.2\n\n- Older.\n';
  assert.equal(foldChangelog(markdown, '1.2.3', '- New.'), '# Changelog\n\n## 1.2.3\n\n- New.\n- Old.\n\n## 1.2.2\n\n- Older.\n');
  assert.equal(foldChangelog(markdown, '1.2.3', ''), markdown);
});

test('folding fills the What changed list of a stable-layout section', () => {
  const markdown = '# Changelog\n\n## 1.2.3\n\n### What changed\n\n- Old.\n\n### What to do after updating\n\nNothing to do\n';
  assert.equal(foldChangelog(markdown, '1.2.3', '- New.'),
    '# Changelog\n\n## 1.2.3\n\n### What changed\n\n- New.\n- Old.\n\n### What to do after updating\n\nNothing to do\n');
});

test('folding starts a missing or empty version section', () => {
  assert.equal(foldChangelog('# Changelog\n\n## 1.2.2\n\n- Older.\n', '1.2.3', '- New.'),
    '# Changelog\n\n## 1.2.3\n\n- New.\n\n## 1.2.2\n\n- Older.\n');
  assert.equal(foldChangelog('# Changelog\n\n## 1.2.3\n\n## 1.2.2\n\n- Older.\n', '1.2.3', '- New.'),
    '# Changelog\n\n## 1.2.3\n\n- New.\n\n## 1.2.2\n\n- Older.\n');
  assert.equal(foldChangelog('# Changelog\n', '1.2.3', '- New.'), '# Changelog\n\n## 1.2.3\n\n- New.\n');
  assert.equal(foldChangelog('# Changelog\n\n## 1.2.30\n\n- Other.\n', '1.2.3', '- New.'),
    '# Changelog\n\n## 1.2.3\n\n- New.\n\n## 1.2.30\n\n- Other.\n');
});
