import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {test} from 'node:test';
import {changelogSection,denied,fakePr,fixture,git,tag,version} from './fixtures/publish-public.ts';
import {stagedCandidate,requestingCandidate} from './publish-public-parts.ts';

// Continued from publish-public.test.ts, one of the longest files on Windows CI.

test('a release request is never made without green CI on the staged commit', t => {
  const f = requestingCandidate(t);
  f.ci('next', f.staged, 'completed', 'failure');
  const result = f.publish(f.revision, '--channel', 'canary', '--override-smoke', 'No smoke machine');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /CI run 620.*failure/);
  assert.equal(git(f.bare, 'branch', '--list', 'release-request/*'), '');
});

test('the release request file name is reserved in the private tree', t => {
  const f = fixture(t);
  f.put('RELEASE-REQUEST.json', '{}\n');
  const result = f.publish(f.commit('Add a request file'), '--stage');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /RELEASE-REQUEST\.json is reserved/);
});

test('the legacy urgent flag adds a note to a same-day staged canary', t => {
  const f = stagedCandidate(t);
  git(f.bare, 'tag', tag+'-canary.20261231', f.base);
  f.ci('next', f.staged);
  const reason = 'Fix the startup regression';
  const result = f.publish(f.revision, '--channel', 'canary', '--urgent-canary', reason);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.bare, 'rev-parse', tag+'-canary.20261231.2^{commit}'), f.staged);
  assert.match(readFileSync(f.log, 'utf8'), new RegExp('Urgent canary: '+reason));
});

test('every channel refuses changelog entries left under Unreleased', t => {
  const f = fixture(t);
  f.put('CHANGELOG.md','# Changelog\n\n## Unreleased\n\n- A forgotten change.\n\n## '+version+'\n\n'+changelogSection+'\n');
  const next = f.commit('Prepare a release');
  const before = git(f.target,'show-ref');
  const remote = git(f.bare,'show-ref');
  for (const options of [['--stage'], ['--channel','canary'], ['--channel','stable'], ['--channel','canary','--dry-run']]) {
    const result = f.publish(next,...options);
    assert.equal(result.status,1,result.stderr);
    assert.match(result.stderr,/entries under ## Unreleased.*## 5\.4\.3 section/);
  }
  assert.equal(git(f.target,'show-ref'),before);
  assert.equal(git(f.bare,'show-ref'),remote);
  f.put('CHANGELOG.md','# Changelog\n\n## Unreleased\n\n## '+version+'\n\n'+changelogSection+'\n');
  const empty = f.publish(f.commit('Empty the Unreleased section'),'--stage');
  assert.equal(empty.status,0,empty.stderr);
});

test('stable refuses a version without a changelog section', t => {
  const f = fixture(t);
  f.put('CHANGELOG.md','# Changelog\n');
  const next = f.commit('Prepare a release');
  const before = git(f.target,'show-ref');
  const remote = git(f.bare,'show-ref');
  for (const options of [[], ['--tag']]) {
    const result = f.publish(next,'--channel','stable',...options);
    assert.equal(result.status,1,result.stderr);
    assert.match(result.stderr,/CHANGELOG\.md.*5\.4\.3/);
  }
  assert.equal(git(f.target,'show-ref'),before);
  assert.equal(git(f.bare,'show-ref'),remote);
  assert.deepEqual(readdirSync(f.temporary),[]);
});

test('canary merge requires a changelog section for its version', t => {
  const f = fixture(t);
  f.put('CHANGELOG.md','# Changelog\n\n## 5.4.2\n\n'+changelogSection+'\n');
  const next = f.commit('Prepare a canary');
  const before = git(f.bare,'show-ref');
  const result = f.publish(next,'--channel','canary','--merge');
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/CHANGELOG\.md.*section for 5\.4\.3/);
  assert.equal(git(f.bare,'show-ref'),before);
  assert.equal(existsSync(f.log),false);
});

test('canary notes include changelog fragments and stable refuses them until folded', t => {
  const f = fixture(t);
  f.setClock('2026-12-31T23:30:00Z');
  f.prepareHotfix();
  f.put('CHANGELOG.md','# Changelog\n\n## '+version+'\n\n- A folded change.\n\n## 5.4.2\n\n'+changelogSection+'\n');
  f.put('docs/changes/README.md','# Changelog fragments\n');
  f.put('docs/changes/2-second.md','- The second fragment.\n');
  f.put('docs/changes/1-first.md','- The first fragment.\n- Its second entry.\n');
  const next = f.commit('Add changelog fragments');
  const before = git(f.bare,'show-ref');
  const stable = f.publish(next,'--channel','stable');
  assert.equal(stable.status,1,stable.stderr);
  assert.match(stable.stderr,/changes\/ holds changelog fragments.*changelog:fold/);
  assert.equal(git(f.bare,'show-ref'),before);
  const result = f.publish(next,'--channel','canary','--merge');
  assert.equal(result.status,0,result.stderr);
  const calls = readFileSync(f.log,'utf8').replaceAll('\r','');
  assert.ok(calls.includes('## Changelog\n\n- The first fragment.\n- Its second entry.\n- The second fragment.\n- A folded change.\n-F\n'),calls);
});

test('stable refuses a setup command that names another release', t => {
  const f = fixture(t);
  f.put('docs/INSTALL.md','```powershell\nnpx "github:VAR00000/crucible#v1.0.0" setup\n```\n');
  const before = git(f.bare,'show-ref');
  const stable = f.publish(f.commit('Keep an old setup command'),'--channel','stable');
  assert.equal(stable.status,1,stable.stderr);
  assert.match(stable.stderr,/docs\/INSTALL\.md names another release in its setup command.*changelog:fold/);
  assert.equal(git(f.bare,'show-ref'),before);
});

test('a later canary lists only the entries added since the previous canary, with the full list folded', t => {
  const f = fixture(t);
  f.prepareHotfix();
  f.put('CHANGELOG.md','# Changelog\n\n## '+version+'\n\n- A folded change.\n\n## 5.4.2\n\n'+changelogSection+'\n');
  f.put('docs/changes/1-first.md','- The first fragment.\n  It continues here.\n');
  const first = f.publish(f.commit('Publish the first canary'),'--channel','canary','--merge');
  assert.equal(first.status,0,first.stderr);
  assert.ok(readFileSync(f.log,'utf8').replaceAll('\r','').includes('## Changelog\n\n- The first fragment.\n  It continues here.\n- A folded change.\n-F\n'));
  f.put('docs/changes/2-second.md','- The second fragment.\n');
  const second = f.publish(f.commit('Publish the second canary'),'--channel','canary','--merge');
  assert.equal(second.status,0,second.stderr);
  assert.ok(readFileSync(f.log,'utf8').replaceAll('\r','').includes('## Changes since the previous canary\n\n- The second fragment.\n\n'+
    '<details>\n<summary>All changes in '+version+' so far</summary>\n\n'+
    '- The first fragment.\n  It continues here.\n- The second fragment.\n- A folded change.\n\n</details>\n-F\n'),
    readFileSync(f.log,'utf8'));
  // A canary commit without a tag was never released: the next canary still lists its entries. Point the second
  // tag at the first canary, which keeps the tag sequence and leaves the second canary commit untagged.
  const tags = git(f.bare,'tag','--list','*-canary.*').split(/\r?\n/).sort();
  git(f.bare,'tag','-f',tags.at(-1)!,tags[0]+'^{commit}');
  f.put('docs/changes/3-third.md','- The third fragment.\n');
  const third = f.publish(f.commit('Publish the third canary'),'--channel','canary','--merge');
  assert.equal(third.status,0,third.stderr);
  assert.ok(readFileSync(f.log,'utf8').replaceAll('\r','').includes('## Changes since the previous canary\n\n- The second fragment.\n'+
    '- The third fragment.\n\n<details>'),readFileSync(f.log,'utf8'));
});

test('canary notes accept fragments when the version section is still empty', t => {
  const f = fixture(t);
  f.prepareHotfix();
  f.put('CHANGELOG.md','# Changelog\n\n## '+version+'\n\n## 5.4.2\n\n'+changelogSection+'\n');
  f.put('docs/changes/1-only.md','- The only change.\n');
  const result = f.publish(f.commit('Start the version with a fragment'),'--channel','canary','--merge');
  assert.equal(result.status,0,result.stderr);
  assert.ok(readFileSync(f.log,'utf8').replaceAll('\r','').includes('## Changelog\n\n- The only change.\n-F\n'));
});

test('refuses an unrelated origin even with a valid marker chain', t => {
  const f = fixture(t);
  f.put('feature.txt','fixture\n');
  const next = f.commit('Prepare a release');
  const other = join(dirname(f.bare),'unrelated');
  git(f.target,'clone','-q','--bare',f.bare,other);
  git(f.target,'remote','set-url','origin',other);
  const before = git(f.target,'show-ref');
  const remote = git(other,'show-ref');
  const result = f.publish(next);
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/origin.*recorded public repository/i);
  assert.equal(git(f.target,'show-ref'),before);
  assert.equal(git(other,'show-ref'),remote);
  assert.equal(existsSync(f.log),false);
});

test('compares HTTPS and SSH forms as repositories before using either URL', t => {
  const f = fixture(t);
  f.put('package.json', JSON.stringify({name:'crucible',version,repository:{url:'https://EXAMPLE.invalid/owner/project.git/'}}));
  const next = f.commit('Prepare a release');
  for (const [fetch, push, transport] of [
    ['https://example.invalid/owner/project.git', 'ssh://git@Example.invalid/owner/project/', 'https'],
    ['git@Example.invalid:owner/project.git', 'https://example.invalid/owner/project/', 'ssh'],
  ] as const) {
    git(f.target, 'remote', 'set-url', 'origin', fetch);
    git(f.target, 'config', '--local', 'remote.origin.pushurl', push);
    const result = f.publish(next, '--dry-run');
    assert.equal(result.status, 1, result.stderr);
    // The test allows only file transport. The matching remote must reach Git's transport guard.
    assert.ok(result.stderr.includes(`transport '${transport}' not allowed`), result.stderr);
  }
  git(f.target, 'config', '--local', 'remote.origin.pushurl', 'https://example.invalid/owner/other');
  const wrong = f.publish(next, '--dry-run');
  assert.equal(wrong.status, 1, wrong.stderr);
  assert.match(wrong.stderr, /matching fetch and push URL/);
  assert.equal(existsSync(f.log), false);
});

test('first publication from a README-only branch requires --first-publication', t => {
  const f = fixture(t, {published: false});
  f.put('README.md', 'ready for publication\n');
  const next = f.commit('Prepare the first publication');
  const before = git(f.target, 'show-ref');
  const missing = f.publish(next);
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /PUBLISHED.*--first-publication/);
  assert.equal(git(f.target, 'show-ref'), before);
  assert.equal(existsSync(f.log), false);
  const result = f.publish(next, '--first-publication');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(fakePr));
  assert.equal(readFileSync(f.log+'.base', 'utf8').trim(), 'main');
  assert.ok(git(f.target, 'show', 'HEAD:PUBLISHED').startsWith(next+' '));
  assert.equal(git(f.bare, 'ls-tree', '--name-only', 'main'), 'README.md');
});

test('refuses the recorded origin when its current branch has no PUBLISHED marker', t => {
  const f = fixture(t);
  git(f.target,'rm','PUBLISHED');
  git(f.target,'commit','-qm','Missing marker');
  git(f.target,'push','-q','origin','main');
  f.put('feature.txt','fixture\n');
  const next = f.commit('Prepare a release');
  const before = git(f.target,'show-ref');
  const remote = git(f.bare,'show-ref');
  const result = f.publish(next);
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/PUBLISHED marker chain/i);
  const flagged = f.publish(next, '--first-publication');
  assert.equal(flagged.status, 1, flagged.stderr);
  assert.match(flagged.stderr, /PUBLISHED marker chain/i);
  assert.equal(git(f.target,'show-ref'),before);
  assert.equal(git(f.bare,'show-ref'),remote);
  assert.equal(existsSync(f.log),false);
});

test('canary dry-run plans the daily branch and pre-release without writing files or invoking gh', t => {
  const f = fixture(t);
  f.put('feature.txt','fixture\n');
  const next = f.commit('Prepare a canary');
  const before = git(f.bare,'show-ref');
  const result = f.publish(next,'--channel','canary','--merge','--dry-run');
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/-f base=canary /);
  assert.match(result.stdout,/gh api repos\/\{owner\}\/\{repo\}\/releases -X POST -f tag_name=v5\.4\.3-canary\.\d{8} .*-F prerelease=true -f make_latest=false/);
  assert.equal(git(f.bare,'show-ref'),before);
  assert.equal(existsSync(f.log),false);
  assert.deepEqual(readdirSync(f.temporary),[]);
});

test('a canary proposal from public main prints the command to select canary', t => {
  const f = fixture(t);
  git(f.bare, 'branch', 'canary', 'main');
  f.put('feature.txt', 'fixture\n');
  const result = f.publish(f.commit('Prepare a canary'), '--channel', 'canary', '--dry-run');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /git switch canary/);
  assert.equal(git(f.target, 'branch', '--show-current'), 'main');
  assert.equal(existsSync(f.log), false);
});

test('publishes multiple canaries on one UTC day and reports the current tags', t => {
  const f = fixture(t);
  f.setClock('2026-12-31T23:30:00Z');
  f.prepareHotfix();
  const main = git(f.bare,'rev-parse','main');
  f.put('feature.txt','first\n');
  const first = f.commit('Improve a fixture');
  const result = f.publish(first,'--channel','canary','--merge');
  assert.equal(result.status,0,result.stderr);
  const daily = git(f.bare,'tag','--list','*-canary.*');
  assert.match(daily,/^v5\.4\.3-canary\.\d{8}$/);
  assert.equal(git(f.bare,'rev-parse',daily+'^{commit}'),git(f.bare,'rev-parse','canary'));
  assert.equal(git(f.bare,'rev-parse','main'),main);
  const calls = readFileSync(f.log,'utf8').replaceAll('\r','');
  assert.ok(calls.includes('-f\nbody=Crucible 5.4.3 canary (pre-release of 5.4.3)\n\n## Changelog\n\n'+
    changelogSection+'\n-F\nprerelease=true\n-f\nmake_latest=false\n'),calls);
  f.setVersion('5.4.4');
  f.put('CHANGELOG.md','# Changelog\n\n## 5.4.4\n\n'+changelogSection+'\n');
  const second = f.publish(f.commit('Publish another build'),'--channel','canary','--merge');
  assert.equal(second.status,0,second.stderr);
  const sequenced = 'v5.4.4-canary.20261231.2';
  assert.equal(git(f.bare,'rev-parse',sequenced+'^{commit}'),git(f.bare,'rev-parse','canary'));
  assert.equal(git(f.bare,'rev-parse','main'),main);
  assert.ok(second.stdout.includes('Published tag: '+sequenced));
  assert.ok(second.stdout.includes('Current stable tag: v5.4.2'));
  assert.ok(second.stdout.includes('Current canary tag: '+sequenced));
});

test('sequenced canary dry-run plans the next suffix across cores and includes the reason', t => {
  const f = fixture(t);
  f.setClock('2026-12-31T23:30:00Z');
  git(f.bare,'tag','v5.4.2-canary.20261231','main');
  git(f.bare,'tag','v5.4.2-canary.20261231.9','main');
  git(f.bare,'tag','v5.4.2-canary.20270101.20','main');
  f.put('feature.txt','restore upgrades\n');
  const next = f.commit('Restore canary upgrades');
  const before = git(f.bare,'show-ref');
  const reason = 'Fix a defect that stops canary upgrades';
  const options = ['--channel','canary','--merge','--dry-run','--first-publication'];
  const missing = f.publish(next,...options,'--canary-sequence');
  assert.equal(missing.status,1,missing.stderr);
  assert.match(missing.stderr,/--canary-sequence.*one nonempty line/);
  const ordinary = f.publish(next,...options);
  assert.equal(ordinary.status,0,ordinary.stderr);
  assert.match(ordinary.stdout,/-f tag_name=v5\.4\.3-canary\.20261231\.10 /);
  assert.match(ordinary.stdout,/Published tag: none/);
  const planned = f.publish(next,...options,'--canary-sequence',reason);
  assert.equal(planned.status,0,planned.stderr);
  assert.match(planned.stdout,/-f tag_name=v5\.4\.3-canary\.20261231\.10 /);
  assert.ok(planned.stdout.includes(reason));
  assert.equal(git(f.bare,'show-ref'),before);
  assert.deepEqual(readdirSync(f.temporary),[]);
});

test('stable release notes advertise sequence support from the selected snapshot', t => {
  const f = fixture(t);
  f.prepareHotfix();
  f.put('package.json',JSON.stringify({name:'crucible',version,repository:{url:'../remote'},
    crucibleReleaseCapabilities:['canary-sequence']}));
  const plan = f.publish(f.commit('Recognize sequenced canaries'),'--hotfix','install','--merge','--dry-run');
  assert.equal(plan.status,0,plan.stderr);
  assert.ok(plan.stdout.includes('Crucible '+version+'\\n<!-- crucible-capabilities: canary-sequence -->\\n\\n'));
});

test('stable accepts an owner-authorized smoke override and shows it in the release notes', t => {
  const f = fixture(t,{smoke:false});
  f.prepareHotfix();
  f.put('feature.txt','stable\n');
  const revision = f.commit('Prepare a stable release');
  const refused = f.publish(revision,'--hotfix','install','--merge','--dry-run');
  assert.equal(refused.status,1,refused.stderr);
  assert.match(refused.stderr,/No recorded smoke delivery for.*--override-smoke/s);
  const reason = 'No Windows smoke machine; full Windows CI is the evidence';
  const plan = f.publish(revision,'--hotfix','install','--merge','--dry-run','--override-smoke',reason);
  assert.equal(plan.status,0,plan.stderr);
  // The planned release body is printed JSON-escaped; the bare note line alone is printed before the notes exist.
  assert.ok(plan.stdout.includes('\\n\\nRelease smoke override: '+reason+'\\n\\n'),plan.stdout);
});

test('the legacy urgent flag accepts a scanned one-line reason even for the first canary', t => {
  const f = fixture(t);
  f.setClock('2026-12-31T23:30:00Z');
  f.put('feature.txt','urgent\n');
  const next = f.commit('Fix a fixture');
  const remote = git(f.bare,'show-ref');
  const stable = f.publish(next,'--dry-run','--urgent-canary','Fix a regression');
  assert.equal(stable.status,1,stable.stderr);
  assert.match(stable.stderr,/--urgent-canary requires --channel canary/);
  for (const reason of [[], ['   '], ['First line\nSecond line'], ['--merge']]) {
    const invalid = f.publish(next,'--channel','canary','--dry-run','--urgent-canary',...reason);
    assert.equal(invalid.status,1,invalid.stderr);
    assert.match(invalid.stderr,/--urgent-canary.*one nonempty line/);
  }
  const planned = f.publish(next,'--channel','canary','--merge','--dry-run','--urgent-canary','Fix a regression');
  assert.equal(planned.status,0,planned.stderr);
  assert.match(planned.stdout,/-f tag_name=v5\.4\.3-canary\.20261231 /);
  assert.equal(git(f.bare,'show-ref'),remote);
  const rejected = f.publish(next,'--channel','canary','--urgent-canary','Fix '+denied,'--dry-run');
  assert.equal(rejected.status,1,rejected.stderr);
  assert.match(rejected.stderr,/release-notes.*private-denylist/);
  assert.equal(existsSync(f.log),false);
  assert.deepEqual(readdirSync(f.temporary),[]);
});
