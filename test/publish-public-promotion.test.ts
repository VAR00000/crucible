import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {test} from 'node:test';
import {changelogSection, denied, fakePr, fixture, git, tag, version} from './fixtures/publish-public.ts';

function stage(f: ReturnType<typeof fixture>, revision: string) {
  const result = f.publish(revision,'--stage');
  assert.equal(result.status,0,result.stderr);
  return git(f.bare,'rev-parse','next');
}

test('a same-day canary keeps its sequence when tagged after midnight', t => {
  const f = fixture(t);
  f.setClock('2026-12-31T23:30:00Z');
  f.put('feature.txt','first\n');
  const first = f.commit('Prepare a canary');
  const ordinary = f.publish(first,'--channel','canary','--merge');
  assert.equal(ordinary.status,0,ordinary.stderr);
  const daily = 'v5.4.3-canary.20261231', sequenced = daily+'.2';
  assert.equal(git(f.bare,'tag','--list'),daily);

  const reason = 'Fix the startup regression';
  const options = ['--channel','canary','--canary-sequence',reason];

  f.put('feature.txt','urgent\n');
  const next = f.commit('Fix a regression');
  writeFileSync(f.log+'.missing-ci','');
  const pending = f.publish(next,...options,'--merge');
  assert.equal(pending.status,1,pending.stderr);
  assert.match(pending.stderr,/No CI .*run.*origin\/canary.*Rerun with --tag/);
  const merged = git(f.bare,'rev-parse','canary');
  assert.equal(git(f.bare,'show',merged+':PUBLISHED'),next+' 2026-12-31');
  assert.equal(git(f.bare,'rev-parse','refs/heads/release/canary/20261231.2'),merged);
  assert.equal(git(f.bare,'tag','--list'),daily);

  f.ci('canary',merged);
  f.setClock('2027-01-01T04:00:00Z');
  writeFileSync(f.log+'.release-failed','');
  const interrupted = f.publish(next,...options,'--tag','--json');
  assert.equal(interrupted.status,1,interrupted.stdout);
  const receiptOnFailure = JSON.parse(interrupted.stdout);
  assert.equal(receiptOnFailure.publishedTag,sequenced);
  assert.equal(receiptOnFailure.resume,'Resume with: npm run publish-public -- '+next+' --public "'+realpathSync(f.target)+
    '" --channel canary --canary-sequence "'+reason+'" --tag --json');
  assert.equal(git(f.bare,'rev-parse',sequenced+'^{commit}'),merged);
  rmSync(f.log+'.release-failed');
  const released = f.publish(next,...options,'--tag','--json','--message','Ready for canary');
  assert.equal(released.status,0,released.stderr+released.stdout);
  const receipt = JSON.parse(released.stdout);
  assert.equal(receipt.tag,sequenced);
  assert.equal(receipt.canaryTag,sequenced);
  assert.equal(receipt.stableTag,null);
  assert.equal(git(f.bare,'rev-parse',sequenced+'^{commit}'),merged);
  const calls = readFileSync(f.log,'utf8').replaceAll('\r','');
  assert.ok(calls.includes('-f\nhead=release/canary/20261231.2\n-f\ntitle=Crucible '+sequenced.slice(1)+'\n-F\nbody=@'),calls);
  assert.ok(calls.includes('api\nrepos/{owner}/{repo}/releases\n-X\nPOST\n-f\ntag_name='+sequenced+'\n-f\nname=Crucible '+sequenced.slice(1)+
    '\n-f\nbody=Ready for canary\n\nSame-day canary: '+reason+'\n\n## Changes since the previous canary\n\n'+
    'No changelog entries since the previous canary.\n\n<details>\n<summary>All changes in 5.4.3 so far</summary>\n\n'+
    changelogSection+'\n\n</details>\n-F\nprerelease=true\n-f\nmake_latest=false\n'),calls);
});

test('a protected canary merges its checked pull request without pushing to canary', t => {
  const f = fixture(t);
  const main = git(f.bare, 'rev-parse', 'main');
  git(f.bare, 'branch', 'canary', main);
  git(f.target, 'switch', '-c', 'canary', main);
  git(f.bare, 'config', '--local', 'receive.hideRefs', 'refs/heads/canary');
  writeFileSync(f.log+'.protected', '');
  f.put('feature.txt', 'fixture\n');
  const next = f.commit('Prepare a canary');
  const result = f.publish(next, '--channel', 'canary', '--merge');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.bare, 'rev-parse', 'main'), main);
  const merged = git(f.bare, 'rev-parse', 'canary');
  assert.notEqual(merged, main);
  assert.equal(git(f.bare, 'rev-parse', git(f.bare, 'tag', '--list')+'^{commit}'), merged);
  const log = readFileSync(f.log, 'utf8').replaceAll('\r', '');
  assert.match(log, /api\n[^\n]+\/pulls\n-X\nPOST\n-f\nbase=canary\n/);
  assert.match(log, /api\n[^\n]+\/pulls\/42\n--jq\n[^\n]+\napi\n[^\n]+\/pulls\/42\/merge\n-X\nPUT\n-f\nmerge_method=squash\n-f\nsha=[0-9a-f]{40}\n/);
});

test('a canary retargeted while checks run cannot merge into public main', t => {
  const f = fixture(t);
  f.put('feature.txt','fixture\n');
  const next = f.commit('Prepare a canary');
  const before = git(f.bare,'rev-parse','main');
  writeFileSync(f.log+'.protected','');
  writeFileSync(f.log+'.retarget','');
  const result = f.publish(next,'--channel','canary','--merge');
  assert.equal(git(f.bare,'rev-parse','main'),before);
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/pull request base.*canary/i);
  assert.doesNotMatch(readFileSync(f.log,'utf8').replaceAll('\r',''),/\/merge\n/);
  assert.equal(git(f.bare,'tag','--list'),'');
});

test('a canary pins the branch tip through the merge', t => {
  const f = fixture(t);
  f.put('feature.txt','fixture\n');
  const next = f.commit('Prepare a canary');
  const main = git(f.bare,'rev-parse','main');
  const advanced = git(f.bare,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid',
    'commit-tree','main^{tree}','-p',main,'-m','Concurrent canary change');
  writeFileSync(f.log+'.advance',advanced);
  const result = f.publish(next,'--channel','canary','--merge');
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/stale info|canary.*advanced/i);
  assert.equal(git(f.bare,'rev-parse','canary'),advanced);
  assert.equal(git(f.bare,'rev-parse','main'),main);
  assert.equal(git(f.bare,'tag','--list'),'');
});

test('stable can promote a same-day canary behind the branch tip with only private smoke evidence', t => {
  const f = fixture(t,{smoke:false});
  f.setClock('2024-01-01T01:00:00Z');
  f.put('feature.txt','first\n');
  const next = f.commit('Improve a fixture');
  f.smokeDelivery(next,0,'2023-12-31T23:59:00Z');
  const before = git(f.bare,'rev-parse','main');
  const missing = f.publish(next,'--channel','stable','--merge');
  assert.equal(missing.status,1,missing.stderr);
  assert.match(missing.stderr,/requires the verified release tree on origin\/next or in a published canary/);
  assert.equal(git(f.bare,'rev-parse','main'),before);
  const canary = f.publish(next,'--channel','canary','--merge');
  assert.equal(canary.status,0,canary.stderr);
  const canaryCommit = git(f.bare,'rev-parse','canary');
  f.put('feature.txt','second\n');
  const newer = f.commit('Prepare a newer canary');
  f.smokeDelivery(newer,0,'2024-01-01T00:30:00Z');
  const later = f.publish(newer,'--channel','canary','--merge');
  assert.equal(later.status,0,later.stderr);
  assert.notEqual(git(f.bare,'rev-parse','canary'),canaryCommit);
  git(f.target,'switch','main');
  const noCi = f.publish(next,'--channel','stable','--merge');
  assert.match(noCi.stderr,/No CI .*run found for published canary/);
  assert.equal(git(f.bare,'rev-parse','main'),before);
  f.ci('canary',canaryCommit);
  const stable = f.publish(next,'--channel','stable','--merge');
  assert.equal(stable.status,0,stable.stderr);
  assert.equal(git(f.bare,'rev-parse',tag+'^{commit}'),git(f.bare,'rev-parse','main'));
  const calls = readFileSync(f.log,'utf8').replaceAll('\r','');
  assert.match(calls,/api\n[^\n]+\/releases\/tags\/v5\.4\.3-canary\.\d{8}\n/);
  assert.match(calls,/api\n[^\n]+\/commits\/[0-9a-f]{40}\/check-runs\?per_page=100\n--jq\n[^\n]+\napi\n[^\n]+\/pulls\/42\/merge\n/);
  assert.doesNotMatch(calls,/--required/);
  assert.doesNotMatch(calls,/--admin/);
});

test('stable can ship directly from next and a repeated stable requires a patch bump', t => {
  const f = fixture(t);
  const before = git(f.bare,'rev-parse','main');
  f.put('feature.txt','first\n');
  const first = f.commit('Prepare the first stable');
  const staged = stage(f,first);
  f.ci('main',before);
  const noCi = f.publish(first,'--merge');
  assert.equal(noCi.status,1,noCi.stderr);
  assert.ok(noCi.stderr.includes('staged commit '+staged),noCi.stderr);
  assert.equal(git(f.bare,'rev-parse','main'),before);
  f.ci('next',staged);
  const stable = f.publish(first,'--merge');
  assert.equal(stable.status,0,stable.stderr);
  assert.ok(stable.stdout.includes('Published tag: '+tag));
  assert.ok(stable.stdout.includes('Current canary tag: none'));
  const released = git(f.bare,'rev-parse',tag+'^{commit}');

  f.put('feature.txt','second\n');
  const collision = f.publish(f.commit('Prepare another stable on the same version'),'--merge');
  assert.equal(collision.status,1,collision.stderr);
  assert.match(collision.stderr,/npm version patch --no-git-tag-version/);
  assert.ok(collision.stdout.includes('Published tag: none'));
  assert.ok(collision.stdout.includes('Current stable tag: '+tag));
  assert.equal(git(f.bare,'rev-parse','main'),released);
  f.setVersion('5.4.4');
  f.put('CHANGELOG.md','# Changelog\n\n## 5.4.4\n\n'+changelogSection+'\n');
  const second = f.commit('Bump the patch version');
  f.ci('next',stage(f,second));
  const bumped = f.publish(second,'--merge');
  assert.equal(bumped.status,0,bumped.stderr);
  assert.equal(git(f.bare,'rev-parse','v5.4.4^{commit}'),git(f.bare,'rev-parse','main'));
  assert.equal(git(f.bare,'rev-parse',tag+'^{commit}'),released);
});

test('a failed check keeps the stable branch and release tag unchanged and names the resume steps', t => {
  const f = fixture(t);
  f.prepareHotfix();
  f.put('feature.txt','first\n');
  const before = git(f.bare,'rev-parse','main');
  writeFileSync(f.log+'.failed','');
  const revision = f.commit('Fix installer');
  f.ci('next',stage(f,revision));
  const result = f.publish(revision,'--merge','--hotfix','install');
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/checks that did not succeed: ci \(fail\)/);
  assert.ok(result.stderr.includes('Merge the release pull request '+fakePr+' once all its checks pass, then resume with: '+
    'npm run publish-public -- '+revision+' --public "'+realpathSync(f.target)+'" --channel stable --hotfix install --tag'),result.stderr);
  assert.equal(git(f.bare,'rev-parse','main'),before);
  assert.equal(git(f.bare,'tag','--list'),'v5.4.2');
});

test('merge leaves an untagged commit when its push run has yet to start', t => {
  const f = fixture(t);
  f.prepareHotfix();
  f.put('feature.txt', 'new\n');
  const next = f.commit('Fix installer');
  f.ci('next',stage(f,next));
  writeFileSync(f.log+'.missing-ci', '');
  const result = f.publish(next, '--merge', '--hotfix', 'install');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /no CI .*run.*origin\/main.*rerun with --tag/i);
  const merged = git(f.bare, 'rev-parse', 'main');
  assert.ok(result.stderr.includes(merged), result.stderr);
  assert.equal(git(f.bare, 'tag', '--list'), 'v5.4.2');
  assert.doesNotMatch(readFileSync(f.log, 'utf8').replaceAll('\r', ''), /\/releases\n-X\nPOST\n/);
  const resume = 'npm run publish-public -- '+next+' --public "'+realpathSync(f.target)+'" --channel stable --hotfix install --tag';
  assert.ok(result.stderr.includes('Resume with: '+resume),result.stderr);
  rmSync(f.log+'.missing-ci');
  f.ci('main',merged);
  const resumed = f.publish(next,'--channel','stable','--hotfix','install','--tag');
  assert.equal(resumed.status,0,resumed.stderr);
  assert.equal(git(f.bare,'rev-parse',tag+'^{commit}'),merged);
});

test('the publisher waits for GitHub to report a new tag and the release pull request checks', t => {
  const f = fixture(t);
  f.put('feature.txt','first\n');
  writeFileSync(f.log+'.tag-late','');
  writeFileSync(f.log+'.checks-late','');
  f.checks(['check',{name:'upgrade',bucket:'skipping'},'ci']);
  const result = f.publish(f.commit('Prepare a canary'),'--channel','canary','--merge');
  assert.equal(result.status,0,result.stderr);
  const published = git(f.bare,'tag','--list');
  assert.match(published,/^v5\.4\.3-canary\.\d{8}$/);
  assert.equal(existsSync(f.log+'.tag-late'),false);
  assert.equal(existsSync(f.log+'.checks-late'),false);
  const calls = readFileSync(f.log,'utf8').replaceAll('\r','');
  const listChecks = /api\n[^\n]+\/check-runs\?per_page=100\n--jq\n[^\n]+\n/.source;
  assert.match(calls,new RegExp(listChecks+listChecks+'api\n[^\n]+/branches/canary\n'));
  assert.doesNotMatch(calls,/--required/);
  const readTag = 'api\nrepos/{owner}/{repo}/git/ref/tags/'+published+'\n--jq\n.ref\n';
  assert.ok(calls.includes(readTag+readTag+'api\nrepos/{owner}/{repo}/releases\n-X\nPOST\n-f\ntag_name='+published+'\n'),calls);
});

test('a release pull request with a failing check that is not required cannot merge', t => {
  const f = fixture(t);
  f.put('feature.txt','first\n');
  const before = git(f.bare,'rev-parse','main');
  f.checks(['ci',{name:'install',bucket:'fail'},{name:'upgrade',bucket:'pending'}]);
  const result = f.publish(f.commit('Prepare a canary'),'--channel','canary','--merge');
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/checks that did not succeed: install \(fail\), upgrade \(pending\)/);
  assert.equal(git(f.bare,'rev-parse','canary'),before);
  assert.equal(git(f.bare,'tag','--list'),'');
});

test('a canary must be newer than the latest stable release', t => {
  const f = fixture(t);
  git(f.bare,'tag',tag,'main');
  f.put('feature.txt','first\n');
  const revision = f.commit('Prepare a canary after the stable release');
  const before = git(f.bare,'show-ref');
  for (const options of [['--channel','canary','--merge'],['--stage']]) {
    const result = f.publish(revision,...options);
    assert.equal(result.status,1,result.stderr);
    assert.match(result.stderr,/Canary 5\.4\.3 is not newer than stable v5\.4\.3/);
    assert.match(result.stderr,/npm version patch --no-git-tag-version/);
    assert.match(result.stderr,/## 5\.4\.4 section to CHANGELOG\.md/);
  }
  assert.equal(git(f.bare,'show-ref'),before);
  assert.equal(existsSync(f.log),false);
});

test('a same-day canary sequence never sorts below a canary tagged on a later day', t => {
  const f = fixture(t);
  f.setClock('2026-12-09T12:00:00Z');
  git(f.bare,'tag','v5.4.3-canary.20261210','main');
  f.put('feature.txt','first\n');
  const result = f.publish(f.commit('Prepare a canary'),'--channel','canary','--merge');
  assert.equal(result.status,0,result.stderr);
  const sequenced = 'v5.4.3-canary.20261210.2';
  assert.equal(git(f.bare,'rev-parse',sequenced+'^{commit}'),git(f.bare,'rev-parse','canary'));
  assert.ok(result.stdout.includes('Published tag: '+sequenced),result.stdout);
});

test('a canary cannot merge without the aggregate required check', t => {
  const f = fixture(t);
  f.put('feature.txt','first\n');
  const before = git(f.bare,'rev-parse','main');
  f.checks(['check','install','upgrade']);
  const result = f.publish(f.commit('Prepare a canary'),'--channel','canary','--merge');
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/passing check named ci/);
  assert.equal(git(f.bare,'rev-parse','canary'),before);
  assert.equal(git(f.bare,'tag','--list'),'');
});

test('refuses a dirty export without altering the clone', t => {
  const f = fixture(t);
  f.put('payload.txt', 'private@'+'example.biz');
  const result = f.publish(f.commit('Add material'));
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /payload\.txt:1: email/);
  assert.equal(git(f.target, 'branch', '--show-current'), 'main');
  assert.equal(git(f.target, 'status', '--porcelain'), '');
  assert.equal(existsSync(f.log), false);
});

test('stage and release scan changelog-derived notes even when the changelog file has an exception', t => {
  const f = fixture(t);
  f.prepareHotfix();
  f.put('CHANGELOG.md','# Changelog\n\n## '+version+'\n\n'+changelogSection+'\n- '+denied+'\n');
  f.put('public-scan-allowlist.json',JSON.stringify([
    {path:'CHANGELOG.md',pattern:'^[m]ock-internal-label$',reason:'Permit this term in the changelog file only'},
  ]));
  const revision = f.commit('Prepare a release');
  const staged = f.publish(revision,'--stage');
  assert.equal(staged.status,1,staged.stderr);
  assert.match(staged.stderr,/release-notes:\d+: private-denylist/);
  assert.equal(git(f.bare,'branch','--list','next'),'');
  const result = f.publish(revision,'--merge','--hotfix','install');
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/release-notes:\d+: private-denylist/);
  assert.equal(git(f.bare,'tag','--list'),'v5.4.2');
  const calls = existsSync(f.log) ? readFileSync(f.log,'utf8').replaceAll('\r','') : '';
  assert.doesNotMatch(calls,/\/releases\n-X\nPOST\n/);
});

test('omits private paths and the exclusion list from the selected revision', t => {
  const f = fixture(t);
  mkdirSync(join(f.source, 'fixtures', 'backstage'), {recursive: true});
  f.put('fixtures/backstage/design.md', 'Internal notes\n');
  f.put('fixtures/internal.env', 'Internal settings\n');
  f.put('fixtures/backstage-guide.md', 'Public notes\n');
  f.put('.publish-exclude', '# Private fixture paths\r\nfixtures/backstage/\r\n\r\nfixtures/internal.env\r\nfixtures/future.txt\r\n');
  const next = f.commit('Add release material');
  f.put('.publish-exclude', '# Uncommitted changes\n');

  const result = f.publish(next);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(git(f.target, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n'),
    ['CHANGELOG.md', 'PUBLISHED', 'README.md', 'fixtures/backstage-guide.md', 'package.json']);
});

test('rejects published links and literal paths that name excluded content', t => {
  const f = fixture(t);
  mkdirSync(join(f.source, 'docs', 'backstage'), {recursive: true});
  f.put('docs/backstage/guide.md', 'Internal notes\n');
  f.put('docs/backstage/setup.mjs', 'export {};\n');
  f.put('.publish-exclude', 'docs/backstage/\n');
  f.put('docs/guide.md', '# Public guide\n[Notes](./backstage/guide.md#notes)\n');
  f.put('entry.mjs', "import './docs/backstage/setup.mjs';\n");
  f.put('tasks.ps1', String.raw`Get-Content 'docs\backstage\guide.md'`);
  f.put('README.md', 'See docs/backstage.\n');

  const result = f.publish(f.commit('Add references'));
  assert.equal(result.status, 1, result.stderr);
  for (const location of ['docs/guide.md:2', 'entry.mjs:1', 'tasks.ps1:1', 'README.md:1']) {
    assert.ok(result.stderr.includes(location + ': excluded path docs/backstage'), result.stderr);
  }
  assert.equal(git(f.target, 'branch', '--show-current'), 'main');
  assert.equal(git(f.target, 'status', '--porcelain'), '');
  assert.equal(existsSync(f.log), false);
});

test('refuses an unpublished branch and a dirty or stale public main', t => {
  const f = fixture(t);
  git(f.source, 'switch', '-qc', 'feature');
  f.put('notes', 'work\n');
  const next = f.commit('Add work');
  const offMain = f.publish(next);
  assert.equal(offMain.status, 1, offMain.stderr);
  assert.match(offMain.stderr, /reachable from .*main/i);
  git(f.source, 'switch', '-q', 'main');
  git(f.source, 'merge', '--ff-only', 'feature');
  const dirtyFile = join(f.target, 'dirty');
  writeFileSync(dirtyFile, 'local data');
  const dirty = f.publish(next);
  assert.equal(dirty.status, 1, dirty.stderr);
  assert.match(dirty.stderr, /clean working tree/i);
  rmSync(dirtyFile);
  git(f.target, 'commit', '-qm', 'Local-only revision', '--allow-empty');
  const stale = f.publish(next);
  assert.equal(stale.status, 1, stale.stderr);
  assert.match(stale.stderr, /up-to-date/i);
  assert.equal(existsSync(f.log), false);
});

test('replaces the full tree, records the commit, filters notes, and opens a PR', t => {
  const f = fixture(t);
  f.put('README.md', 'updated $Format:%h$\n');
  f.commit('Update the readme\nAdditional detail stays private');
  f.put('feature.txt', 'one\n');
  f.commit('Improve '+denied);
  f.put('feature.txt', 'two\n');
  f.put('.gitignore', '*.asset\n');
  f.put('.gitattributes', '*.asset export-ignore\n*.ps1 text eol=crlf\nREADME.md export-subst\n');
  f.put('tracked.asset', 'kept despite the ignore rule\n');
  f.put('script.ps1', 'Write-Output "fixture"\n');
  const workflow = '.github/workflows/ci.yml';
  const workflowSource = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  mkdirSync(join(f.source, '.github', 'workflows'), {recursive: true});
  f.put(workflow, workflowSource);
  git(f.source, 'add', '-f', 'tracked.asset');
  const next = f.commit('Backfill data for '+('person@'+'example.biz'));
  f.put('package.json', JSON.stringify({name:'crucible',version:'9.0.0'}));
  const result = f.publish('main', '--message', 'Ready to share');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(fakePr), result.stdout);
  const branch = 'release/'+next.slice(0, 12);
  assert.equal(git(f.target, 'branch', '--show-current'), branch);
  assert.equal(git(f.target, 'ls-tree', '-r', 'HEAD').split('\n').filter(line => !line.endsWith('\tPUBLISHED')).join('\n'),
    git(f.source, 'ls-tree', '-r', next));
  assert.equal(readFileSync(join(f.target, workflow), 'utf8'), workflowSource);
  assert.equal(git(f.target, 'diff', 'HEAD', 'main', '--name-status').includes('A\tstale.txt'), true);
  assert.equal(git(f.target, 'show', '-s', '--format=%ae/%ce'), 'publisher@example.com/publisher@example.com');
  assert.match(readFileSync(join(f.target,'PUBLISHED'),'utf8'), new RegExp('^'+next+' \\d{4}-\\d{2}-\\d{2}\\r?\\n$'));
  const message = git(f.target, 'show', '-s', '--format=%B');
  assert.equal(message, 'Crucible '+version+'\n\nReady to share\n\n- Update the readme');
  assert.doesNotMatch(message, /Improve|Backfill/);
  assert.equal(git(f.bare, 'rev-parse', 'refs/heads/'+branch), git(f.target, 'rev-parse', 'HEAD'));
  assert.match(readFileSync(f.log,'utf8').replaceAll('\r',''), /\/pulls\n-X\nPOST\n[\s\S]*-f\ntitle=Crucible 5\.4\.3\n/);
  assert.equal(git(f.bare, 'tag', '--list'), '');
});

test('refuses a version tag already on the public remote before changing the clone', t => {
  const f = fixture(t);
  f.put('feature.txt', 'new\n');
  const next = f.commit('Publishable feature');
  git(f.bare, '-c', 'user.name=Public Author', '-c', 'user.email=publisher@example.com', 'tag', '-a', tag, '-m', 'Previous release');
  const before = git(f.target, 'show-ref');
  const result = f.publish(next, '--merge');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /v5\.4\.3 already exists.*npm version patch --no-git-tag-version/i);
  assert.equal(git(f.target, 'show-ref'), before);
  assert.equal(git(f.target, 'status', '--porcelain'), '');
  assert.equal(existsSync(f.log), false);
});

test('dry-run logs preflight and release commands without modifying the public clone or calling gh', t => {
  const f = fixture(t);
  f.prepareHotfix();
  f.put('feature.txt', 'new\n');
  const next = f.commit('Publishable feature');
  const before = git(f.target, 'show-ref');
  const remote = git(f.bare, 'show-ref');
  const result = f.publish(next, '--dry-run', '--merge', '--hotfix', 'install', '--message', 'Ready to share');
  assert.equal(result.status, 0, result.stderr);
  for (const command of ['archive', 'switch', 'push', '/pulls -X POST', '/merge -X PUT', '--ff-only']) {
    assert.ok(result.stdout.includes(command), result.stdout);
  }
  assert.match(result.stdout, /"title=Crucible 5\.4\.3"/);
  assert.match(result.stdout, /Would run .*git .* tag .* v5\.4\.3 .*merged-commit/);
  assert.ok(result.stdout.includes('gh api repos/{owner}/{repo}/releases -X POST -f tag_name=v5.4.3 -f "name=Crucible 5.4.3" -f '+
    JSON.stringify('body=Ready to share\n\n## Changelog\n\n'+changelogSection)+' -F prerelease=false -f make_latest=true'), result.stdout);
  assert.equal(git(f.target, 'show-ref'), before);
  assert.equal(git(f.bare, 'show-ref'), remote);
  assert.equal(git(f.target, 'status', '--porcelain'), '');
  assert.equal(existsSync(join(f.target,'stale.txt')), true);
  assert.equal(existsSync(f.log), false);
});

test('dry-run refuses missing blobs without lazy-fetching Git objects', t => {
  const f = fixture(t);
  f.put('feature.txt','fixture\n');
  const next = f.commit('Prepare a release');
  const partial = join(dirname(f.source),'partial');
  git(f.source,'config','--local','uploadpack.allowFilter','true');
  git(f.source,'clone','-q','--no-local','--filter=blob:none','--no-checkout',f.source,partial);
  git(partial,'show','HEAD:package.json');
  const before = git(partial,'count-objects','-v');
  const result = f.publishFrom(partial,next,'--dry-run');
  assert.equal(git(partial,'count-objects','-v'),before);
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/Could not read committed blob/);
  assert.deepEqual(readdirSync(f.temporary),[]);
});

test('requires a clone-local identity even when Git has ambient credentials', t => {
  const f = fixture(t);
  f.put('feature.txt', 'new\n');
  git(f.target, 'config', '--local', '--unset', 'user.email');
  const result = f.publish(f.commit('Publishable feature'));
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /Configure a local Git name and email/);
  assert.equal(existsSync(f.log), false);
});

test('fast-forwards local main, tags the squash merge and creates the GitHub release', t => {
  const f = fixture(t);
  f.prepareHotfix();
  f.put('feature.txt', 'new\n');
  const next = f.commit('Publishable feature');
  f.ci('next',stage(f,next));
  const result = f.publish(next, '--merge', '--hotfix', 'install', '--message', 'Ready to share');
  assert.equal(result.status, 0, result.stderr);
  const commands = readFileSync(f.log, 'utf8').replaceAll('\r','');
  assert.match(commands, /\/pulls\/42\/merge\n-X\nPUT\n-f\nmerge_method=squash\n-f\nsha=[0-9a-f]{40}\n/);
  assert.ok(commands.includes('api\nrepos/{owner}/{repo}/releases\n-X\nPOST\n-f\ntag_name=v5.4.3\n-f\nname=Crucible 5.4.3\n-f\nbody='+
    'Ready to share\n\n## Changelog\n\n'+changelogSection+'\n-F\nprerelease=false\n-f\nmake_latest=true\n'), commands);
  assert.equal(git(f.target, 'branch', '--show-current'), 'main');
  const main = git(f.bare, 'rev-parse', 'refs/heads/main');
  assert.equal(git(f.target, 'rev-parse', 'HEAD'), main);
  assert.notEqual(git(f.bare, 'rev-parse', 'refs/heads/release/'+next.slice(0,12)), main);
  assert.equal(git(f.bare, 'cat-file', '-t', 'refs/tags/'+tag), 'tag');
  assert.equal(git(f.bare, 'rev-parse', 'refs/tags/'+tag+'^{commit}'), main);
  assert.equal(git(f.target, 'status', '--porcelain'), '');
});

test('tag finds the manually merged release after main advances', t => {
  const f = fixture(t);
  f.prepareHotfix();
  f.put('feature.txt', 'new\n');
  const next = f.commit('Publishable feature');
  f.ci('next',stage(f,next));
  const published = f.publish(next, '--message', 'Manually merged');
  assert.equal(published.status, 0, published.stderr);
  const pending = f.publish(next, '--tag');
  assert.equal(pending.status, 1, pending.stderr);
  assert.match(pending.stderr, /merged.*origin\/main/i);
  const branch = 'refs/heads/release/'+next.slice(0,12);
  const tree = git(f.bare, 'rev-parse', branch+'^{tree}');
  const merged = git(f.bare, '-c', 'user.name=Public Author', '-c', 'user.email=publisher@example.com',
    'commit-tree', tree, '-p', 'refs/heads/main', '-m', 'Crucible '+version, '-m', 'Manually merged');
  git(f.bare, 'update-ref', 'refs/heads/main', merged);
  git(f.bare, 'update-ref', '-d', branch);
  git(f.target,'fetch','origin','main');
  git(f.target,'switch','--detach','FETCH_HEAD');
  writeFileSync(join(f.target,'CHANGELOG.md'),'# Changelog\n\n## '+version+'\n\nA later edit.\n');
  git(f.target,'add','CHANGELOG.md');
  git(f.target,'commit','-qm','Edit the changelog after merging the release');
  const head = git(f.target,'rev-parse','HEAD');
  git(f.target,'push','origin','HEAD:main');
  const before = git(f.target, 'show-ref');
  const remote = git(f.bare, 'show-ref');
  const log = readFileSync(f.log,'utf8');
  const plan = f.publish(next, '--tag', '--hotfix','install','--dry-run');
  assert.equal(plan.status, 0, plan.stderr);
  assert.ok(plan.stdout.includes(tag+' '+merged), plan.stdout);
  const notes = 'Crucible '+version+'\n\n## Changelog\n\n'+changelogSection;
  assert.ok(plan.stdout.includes('-f '+JSON.stringify('body='+notes)), plan.stdout);
  assert.equal(git(f.target, 'show-ref'), before);
  assert.equal(git(f.bare, 'show-ref'), remote);
  assert.equal(readFileSync(f.log,'utf8'), log);
  writeFileSync(f.log+'.failed', '');
  f.ci('main', head);
  const missing = f.publish(next, '--tag', '--hotfix', 'install');
  assert.equal(missing.status, 1, missing.stderr);
  assert.ok(missing.stderr.includes(merged), missing.stderr);
  assert.match(missing.stderr, /no CI .*run.*origin\/main/i);
  assert.equal(git(f.bare, 'show-ref'), remote);
  f.ci('main', merged);
  // A stable promotion refuses a run whose current attempt failed an informational Windows leg, even with an expired artifact (#909, #910).
  writeFileSync(f.log+'.artifacts', JSON.stringify({artifacts: [{name: 'windows-legs-failed-1', expired: true}]}));
  const legs = f.publish(next, '--tag','--hotfix','install');
  assert.equal(legs.status, 1, legs.stdout);
  assert.match(legs.stderr, /CI run 620.*failed informational Windows leg.*--override-legs/s);
  assert.equal(git(f.bare, 'tag', '--list', tag), '');
  rmSync(f.log+'.artifacts');
  const result = f.publish(next, '--tag','--hotfix','install');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.bare, 'cat-file', '-t', 'refs/tags/'+tag), 'tag');
  assert.equal(git(f.bare, 'rev-parse', 'refs/tags/'+tag+'^{commit}'), merged);
  const calls = readFileSync(f.log, 'utf8').slice(log.length).replaceAll('\r', '');
  assert.ok(calls.includes('--workflow\nci.yml\n--branch\nmain\n--commit\n'+merged+'\n--event\npush\n'), calls);
  assert.doesNotMatch(calls, /\/check-runs|\/pulls\/\d/);
  assert.ok(calls.includes('-f\nbody='+notes+'\n-F\nprerelease=false\n-f\nmake_latest=true\n'), calls);
});

test('tag refuses a non-green canary push run and names it before publishing', t => {
  const f = fixture(t, {published: false});
  f.put('feature.txt', 'fixture\n');
  const next = f.commit('Prepare a canary');
  const proposed = f.publish(next, '--channel', 'canary', '--first-publication');
  assert.equal(proposed.status, 0, proposed.stderr);
  const branch = 'refs/heads/' + git(f.target, 'branch', '--show-current');
  const merged = git(f.bare, '-c', 'user.name=Public Author', '-c', 'user.email=publisher@example.com',
    'commit-tree', branch+'^{tree}', '-p', 'canary', '-m', 'Squashed canary');
  git(f.bare, 'update-ref', 'refs/heads/canary', merged);
  git(f.bare, 'update-ref', '-d', branch);
  git(f.target, 'switch', 'main');
  writeFileSync(f.log+'.failed', '');
  for (const [status, conclusion] of [['in_progress', ''], ['completed', 'failure'], ['completed', 'cancelled'], ['completed', 'skipped']] as const) {
    f.ci('canary', merged, status, conclusion);
    const result = f.publish(next, '--channel', 'canary', '--tag');
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /CI run.*620/);
    assert.ok(result.stderr.includes(conclusion || status), result.stderr);
    assert.equal(git(f.bare, 'tag', '--list'), '');
  }
  assert.doesNotMatch(readFileSync(f.log, 'utf8').replaceAll('\r', ''), /\/releases\n-X\nPOST\n/);

  f.ci('canary', merged);
  const result = f.publish(next, '--channel', 'canary', '--tag', '--json', '--message', 'Ready for canary');
  assert.equal(result.status, 0, result.stderr);
  const daily = git(f.bare, 'tag', '--list');
  assert.match(daily, /^v5\.4\.3-canary\.\d{8}$/);
  assert.equal(git(f.bare, 'rev-parse', daily+'^{commit}'), merged);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.status, 'released');
  assert.equal(receipt.tag, daily);
  assert.equal(receipt.channel, 'canary');
  assert.equal(receipt.commit, merged);
  assert.equal(receipt.ciRun.databaseId, 620);
  const calls = readFileSync(f.log, 'utf8').replaceAll('\r', '');
  assert.doesNotMatch(calls, /\/check-runs|\/pulls\/\d/);
  assert.ok(calls.includes('-f\nbody=Ready for canary\n\n## Changelog\n\n'+
    changelogSection+'\n-F\nprerelease=true\n-f\nmake_latest=false\n'), calls);
});

test('stable with the release request workflow requests the tag and release for the merged commit', t => {
  const f = fixture(t);
  mkdirSync(join(f.source, '.github/workflows'), {recursive: true});
  f.put('.github/workflows/canary-release.yml', 'name: Release request\n');
  f.put('package.json', JSON.stringify({name:'crucible', version, repository:{url:'../remote'},
    crucibleReleaseCapabilities:['stable-release-request']}));
  f.put('feature.txt', 'first\n');
  const revision = f.commit('Prepare a stable with release requests');
  f.ci('next', stage(f, revision));
  writeFileSync(f.log+'.workflow-runs', JSON.stringify([{status:'completed', conclusion:'failure',
    url:'https://example.test/public/actions/runs/700'}]));
  const failed = f.publish(revision, '--merge');
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /Release request workflow run https:\/\/example\.test\/public\/actions\/runs\/700 ended with failure/);
  const merged = git(f.bare, 'rev-parse', 'main');
  const branch = 'release-request/'+tag;
  assert.equal(git(f.bare, 'rev-parse', branch+'^'), merged);
  const request = JSON.parse(git(f.bare, 'show', branch+':RELEASE-REQUEST.json'));
  assert.equal(request.channel, 'stable');
  assert.equal(request.tag, tag);
  assert.equal(request.commit, merged);
  assert.ok(request.notes.includes(changelogSection), request.notes);
  assert.equal(git(f.bare, 'tag'), '');
  assert.doesNotMatch(readFileSync(f.log, 'utf8').replaceAll('\r', ''), /\/releases\n-X\nPOST/);

  // The workflow tagged and released it on a rerun: --tag reports the release.
  rmSync(f.log+'.workflow-runs');
  writeFileSync(f.log+'.stable-release', '');
  git(f.bare, 'tag', '-a', '-m', 'Crucible '+version, tag, merged);
  f.ci('main', merged);
  const resumed = f.publish(revision, '--tag');
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.ok(resumed.stdout.includes('Published tag: '+tag), resumed.stdout);
  assert.doesNotMatch(readFileSync(f.log, 'utf8').replaceAll('\r', ''), /\/releases\n-X\nPOST/);
});

test('stable without the release request capability still tags and releases directly', t => {
  const f = fixture(t);
  mkdirSync(join(f.source, '.github/workflows'), {recursive: true});
  f.put('.github/workflows/canary-release.yml', 'name: Release request\n');
  f.put('feature.txt', 'first\n');
  const revision = f.commit('Prepare a stable without the capability');
  f.ci('next', stage(f, revision));
  const result = f.publish(revision, '--merge');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.bare, 'rev-parse', tag+'^{commit}'), git(f.bare, 'rev-parse', 'main'));
  assert.equal(git(f.bare, 'branch', '--list', 'release-request/*'), '');
});
