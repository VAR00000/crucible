import './require-harness.ts';
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {changelogFragmentDirectory, changelogFragments, fragmentNotes, foldChangelog, formatWhatsNew, isChangelogFragment, pinSetupCommand, releaseNotes, setupCommandDocs} from '../src/install/changelog.ts';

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

test('folding puts the released version in every documented setup command', () => {
  for (const path of setupCommandDocs) {
    const text = readFileSync(join(root, path), 'utf8'), pinned = pinSetupCommand(text, '98.76.54');
    assert.equal(pinned.match(/crucible#v98\.76\.54" setup/g)?.length, 1, path);
    assert.equal(pinned.match(/crucible#v(?!98\.76\.54)\d[^"]*" setup/), null, path);
  }
  assert.equal(pinSetupCommand('npx "github:VAR00000/crucible#v1.0.0" update --install', '2.0.0'), 'npx "github:VAR00000/crucible#v1.0.0" update --install');
});

// Public #51: two canaries of one version share a CHANGELOG section, so the notes between them are the fragments added in between.
test('whatsnew between two canaries lists the fragments added between their commits', t => {
  const repo = mkdtempSync(join(tmpdir(), 'hf-changelog-notes-'));
  t.after(() => rmSync(repo, {recursive: true, force: true}));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
    {cwd: repo, encoding: 'utf8'}).trim();
  git('init', '-q');
  mkdirSync(join(repo, 'changes'));
  writeFileSync(join(repo, 'changes', 'old.md'), '- Old change.\n');
  git('add', '.'); git('commit', '-q', '-m', 'first');
  const from = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'changes', 'new.md'), '- New change that\n  wraps a line.\n- Second new change.\n');
  writeFileSync(join(repo, 'changes', 'README.md'), 'Not a fragment.\n');
  git('add', '.'); git('commit', '-q', '-m', 'second');
  const to = git('rev-parse', 'HEAD');
  const sections = fragmentNotes(args => { try { return git(...args); } catch { return undefined; } }, from, to, '1.4.1-canary.20261214.2');
  assert.deepEqual(sections, [{version: '1.4.1-canary.20261214.2', changes: ['New change that wraps a line.', 'Second new change.'], actions: []}]);
  assert.deepEqual(fragmentNotes(() => undefined, from, to, '1.4.1-canary.20261214.2'), []);
  assert.match(formatWhatsNew({version: '1.4.1-canary.20261214.2', since: null, sections}), /- Second new change\./);
});

test('whatsnew without notes points at the release page for the tag', () => {
  const notes = releaseNotes([], '1.4.1-canary.20261214.2', '1.4.1-canary.20261214');
  assert.deepEqual(notes.sections, []);
  assert.match(formatWhatsNew(notes), /^No release notes for this version range\. The changes are listed at https:\/\/github\.com\/[^ ]+\/releases\/tag\/v1\.4\.1-canary\.20261214\.2\.$/);
});
