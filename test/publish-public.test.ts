import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {changelogSection,denied,fixture,git,tag} from './fixtures/publish-public.ts';
import {stagedCandidate,requestingCandidate} from './publish-public-parts.ts';

test('publisher CLI preflight shows the release usage without invoking hosted tools', t => {
  const f = fixture(t);
  const result = f.publish('HEAD','--unknown');
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/Usage: npm run publish-public/);
  for (const flag of ['--stage','--merge','--tag','--urgent-canary','--canary-sequence']) {
    assert.ok(result.stderr.includes(flag),result.stderr);
  }
  assert.match(result.stdout,/Published tag: none/);
  assert.equal(existsSync(f.log),false);
});

test('canary and stable publication require delivery evidence for the selected revision', t => {
  const f = fixture(t,{smoke:false});
  f.put('README.md', 'candidate\n');
  const revision = f.commit('Prepare candidate');
  f.smokeDelivery(git(f.source,'rev-parse','HEAD^'));
  f.smokeDelivery(revision,1);
  for (const channel of ['canary', 'stable']) {
    const result = f.publish(revision, '--channel', channel);
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, /No recorded smoke delivery for/);
  }
  assert.equal(existsSync(f.log), false);
  const before = readFileSync(f.smokeFile,'utf8');
  const options = ['--channel','canary','--override-smoke','Owner authorized emergency release'];
  const preview = f.publish(revision,...options,'--dry-run');
  assert.equal(preview.status,0,preview.stderr);
  assert.equal(readFileSync(f.smokeFile,'utf8'),before);
  const overridden = f.publish(revision,...options);
  assert.equal(overridden.status,0,overridden.stderr);
  assert.equal(JSON.parse(readFileSync(f.smokeFile,'utf8').trim().split('\n').at(-1)!).override,options.at(-1));
});

for (const state of ['missing', 'blank']) {
  for (const options of [['--stage'], ['--channel', 'canary'], ['--channel', 'stable']]) {
    test(`publishing with ${options.join(' ')} requires a deny-list when it is ${state}`, t => {
      const f = fixture(t);
      f.put('README.md', 'candidate\n');
      const revision = f.commit('Prepare candidate');
      if (state === 'missing') rmSync(f.denylist);
      else writeFileSync(f.denylist, ' \r\n\t\n');
      const before = git(f.bare, 'show-ref');
      const result = f.publish(revision, ...options);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /private deny-list/i);
      assert.ok(result.stderr.includes(f.denylist), result.stderr);
      assert.equal(git(f.bare, 'show-ref'), before);
      assert.equal(existsSync(f.log), false);
    });
  }
}

test('stage scans the public Git name against the private deny-list', t => {
  const f = fixture(t);
  f.put('README.md', 'candidate\n');
  git(f.target, 'config', '--local', 'user.name', denied.toUpperCase());
  const before = git(f.bare, 'show-ref');
  const result = f.publish(f.commit('Prepare candidate'), '--stage');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /git-name:1: private-denylist/);
  assert.equal(git(f.bare, 'show-ref'), before);
});

test('stage creates next from canary and repeating a revision leaves next untouched', t => {
  const f = fixture(t);
  const canary = git(f.bare, 'rev-parse', 'main');
  git(f.bare, 'branch', 'canary', canary);
  f.put('README.md', 'staged candidate\n');
  const revision = f.commit('Prepare candidate');
  const result = f.publish(revision, '--stage');
  assert.equal(result.status, 0, result.stderr);
  const staged = git(f.bare, 'rev-parse', 'next');
  assert.match(result.stdout, new RegExp(staged));
  assert.equal(git(f.bare, 'rev-parse', 'next^'), canary);
  assert.equal(git(f.bare, 'show', 'next:README.md'), 'staged candidate');
  assert.match(git(f.bare, 'show', 'next:PUBLISHED'), new RegExp('^'+revision+' '));
  assert.equal(git(f.bare, 'rev-parse', 'canary'), canary);
  assert.equal(git(f.bare, 'tag'), '');
  assert.equal(existsSync(f.log), false);

  f.setClock('2026-12-31T12:00:00Z');
  const repeated = f.publish(revision, '--stage');
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.match(repeated.stdout, new RegExp(staged));
  assert.equal(git(f.bare, 'rev-parse', 'next'), staged);
});

test('stage restarts next from canary when next is behind', t => {
  const f = fixture(t);
  git(f.bare, 'branch', 'next', 'main');
  const canary = git(f.bare, 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'Advance canary');
  git(f.bare, 'branch', 'canary', canary);
  f.put('README.md', 'staged candidate\n');
  const result = f.publish(f.commit('Prepare candidate'), '--stage');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.bare, 'rev-parse', 'next^'), canary);
});

test('canary scans the public tagger email against the generic rules', t => {
  const f = stagedCandidate(t);
  f.ci('next', f.staged);
  git(f.target, 'config', '--local', 'user.email', 'publisher@'+'example.biz');
  const before = git(f.bare, 'show-ref');
  const result = f.publish(f.revision, '--channel', 'canary');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /git-email:1: email/);
  assert.equal(git(f.bare, 'show-ref'), before);
  assert.equal(existsSync(f.log), false);
});

for (const urgent of [false, true]) {
  test(`a tagged staged commit cannot consume another ${urgent ? 'urgent' : 'ordinary'} canary date`, t => {
    const f = stagedCandidate(t);
    f.ci('next', f.staged);
    const first = f.publish(f.revision, '--channel', 'canary');
    assert.equal(first.status, 0, first.stderr);
    const existing = tag+'-canary.20261231';
    const before = git(f.bare, 'show-ref');
    const calls = readFileSync(f.log, 'utf8');
    if (!urgent) f.setClock('2027-01-01T12:00:00Z');
    const options = urgent ? ['--urgent-canary', 'Fix the startup regression'] : [];
    const result = f.publish(f.revision, '--channel', 'canary', ...options);
    assert.equal(result.status, 1, result.stderr);
    assert.ok(result.stderr.includes(existing), result.stderr);
    assert.equal(git(f.bare, 'show-ref'), before);
    assert.equal(readFileSync(f.log, 'utf8'), calls);
  });
}

test('canary publishes an exact staged commit with green CI from any branch', t => {
  const f = stagedCandidate(t);
  f.ci('another-branch', f.staged);
  const result = f.publish(f.revision, '--channel', 'canary');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.bare, 'rev-parse', 'canary'), f.staged);
  assert.equal(git(f.bare, 'rev-parse', tag+'-canary.20261231^{commit}'), f.staged);
  const calls = readFileSync(f.log, 'utf8').replaceAll('\r\n', '\n');
  assert.match(calls, /\/releases\n-X\nPOST\n/);
  assert.ok(calls.includes(changelogSection));
  assert.doesNotMatch(calls, /\/pulls|(?:^|\n)--branch\n/);
  assert.equal(calls.match(/run\nlist/g)?.length, 1);
});

test('canary reports pending staged CI and watches it only with --wait', t => {
  const f = stagedCandidate(t);
  f.ci('next', f.staged, 'in_progress', '');
  const pending = f.publish(f.revision, '--channel', 'canary');
  assert.equal(pending.status, 1, pending.stderr);
  assert.match(pending.stderr, /CI run 620.*in_progress.*--wait/);
  assert.equal(git(f.bare, 'rev-parse', 'canary'), f.base);
  assert.equal(git(f.bare, 'tag'), '');
  assert.doesNotMatch(readFileSync(f.log, 'utf8'), /watch/);

  f.ci('next', f.staged, 'completed', 'success', true);
  const released = f.publish(f.revision, '--channel', 'canary', '--wait');
  assert.equal(released.status, 0, released.stderr);
  assert.match(readFileSync(f.log, 'utf8'), /watch\r?\n620/);
  assert.equal(git(f.bare, 'rev-parse', 'canary'), f.staged);
});

test('canary rejects failed CI on a staged commit', t => {
  const f = stagedCandidate(t);
  f.ci('next', f.staged, 'completed', 'failure');
  const result = f.publish(f.revision, '--channel', 'canary', '--wait');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /CI run 620.*failure/);
  assert.equal(git(f.bare, 'rev-parse', 'canary'), f.base);
  assert.equal(git(f.bare, 'tag'), '');
  assert.doesNotMatch(readFileSync(f.log, 'utf8'), /watch/);
});

test('canary rejects a staged marker on the wrong tree even with green CI', t => {
  const f = stagedCandidate(t);
  git(f.target, 'fetch', 'origin', 'next');
  git(f.target, 'switch', '--detach', 'FETCH_HEAD');
  writeFileSync(join(f.target, 'README.md'), 'different tree\n');
  git(f.target, 'commit', '-qam', 'Change the staged tree');
  const wrong = git(f.target, 'rev-parse', 'HEAD');
  git(f.target, 'push', 'origin', 'HEAD:next');
  git(f.target, 'switch', 'main');
  f.ci('next', wrong);
  const result = f.publish(f.revision, '--channel', 'canary');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /staged commit.*verified release tree/i);
  assert.equal(git(f.bare, 'rev-parse', 'canary'), f.base);
  assert.equal(git(f.bare, 'tag'), '');
  assert.equal(existsSync(f.log), false);
});

test('staged publication leaves a concurrently moved canary tip intact', t => {
  const f = stagedCandidate(t);
  f.ci('next', f.staged);
  const advanced = git(f.bare, 'commit-tree', 'main^{tree}', '-p', f.base, '-m', 'Advance canary');
  writeFileSync(f.log+'.advance-on-run', advanced);
  const result = f.publish(f.revision, '--channel', 'canary');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /stale info|canary.*advanced/i);
  assert.equal(git(f.bare, 'rev-parse', 'canary'), advanced);
  assert.equal(git(f.bare, 'tag'), '');
});

test('on Linux the smoke record goes to the user data folder, not into the checkout', {skip: process.platform === 'win32' && 'Windows always sets LOCALAPPDATA'}, t => {
  const f = requestingCandidate(t);
  f.ci('next', f.staged);
  const data = join(f.temporary, 'data');
  const result = f.publishWith({CRUCIBLE_STATE: undefined, HERDR_FACTORY_STATE: undefined, CRUCIBLE_DEFAULT_STATE: undefined, LOCALAPPDATA: undefined, XDG_DATA_HOME: data},
    f.revision, '--channel', 'canary', '--override-smoke', 'No Windows smoke machine');
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(join(data, 'crucible', 'release-smoke.jsonl'), 'utf8'), /No Windows smoke machine/);
  assert.equal(git(f.source, 'status', '--porcelain'), '');
});

test('a staged commit with the release workflow is published through a release request branch', t => {
  const f = requestingCandidate(t);
  f.ci('next', f.staged);
  const reason = 'No Windows smoke machine';
  const result = f.publish(f.revision, '--channel', 'canary', '--override-smoke', reason);
  assert.equal(result.status, 0, result.stderr);
  const daily = tag+'-canary.20261231', branch = 'release-request/'+daily;
  assert.match(result.stdout, new RegExp('Requested '+daily.replaceAll('.', '\\.')+' on '+branch));
  assert.match(result.stdout, /Published tag: none/);
  assert.equal(git(f.bare, 'rev-parse', 'canary'), f.base);
  assert.equal(git(f.bare, 'tag'), '');
  const request = git(f.bare, 'rev-parse', branch);
  assert.equal(git(f.bare, 'rev-parse', branch+'^'), f.staged);
  assert.equal(git(f.bare, 'diff-tree', '--no-commit-id', '--name-status', '-r', f.staged, request), 'A\tRELEASE-REQUEST.json');
  const body = JSON.parse(git(f.bare, 'show', branch+':RELEASE-REQUEST.json'));
  assert.equal(body.tag, daily);
  assert.equal(body.commit, f.staged);
  assert.equal(body.title, 'Crucible '+daily.slice(1));
  assert.ok(body.notes.includes('## Changelog\n\n- A requested fragment.\n'+changelogSection), body.notes);
  assert.ok(body.notes.includes('Release smoke override: '+reason), body.notes);
  const calls = readFileSync(f.log, 'utf8').replaceAll('\r\n', '\n');
  assert.doesNotMatch(calls, /\/releases\n-X\nPOST|\/pulls/);

  // Requesting again replaces the request branch and reruns the workflow.
  const again = f.publish(f.revision, '--channel', 'canary', '--override-smoke', reason);
  assert.equal(again.status, 0, again.stderr);
  assert.equal(git(f.bare, 'rev-parse', branch+'^'), f.staged);
});

test('the release notes carry a Tested with section from the pin file, and none without one', t => {
  const plain = requestingCandidate(t);
  plain.ci('next', plain.staged);
  assert.equal(plain.publish(plain.revision, '--channel', 'canary', '--override-smoke', 'No smoke machine').status, 0);
  assert.doesNotMatch(JSON.parse(git(plain.bare, 'show', 'release-request/'+tag+'-canary.20261231:RELEASE-REQUEST.json')).notes, /Tested with/);
});

test('a staged pin file adds its Tested with section to the release request notes', t => {
  const pins = readFileSync(new URL('../upstream.json', import.meta.url), 'utf8');
  const f = requestingCandidate(t, x => x.put('upstream.json', pins));
  f.ci('next', f.staged);
  const result = f.publish(f.revision, '--channel', 'canary', '--override-smoke', 'No smoke machine');
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(git(f.bare, 'show', 'release-request/'+tag+'-canary.20261231:RELEASE-REQUEST.json'));
  assert.match(body.notes, /\n\n## Tested with\n\nPinned: Temporal server 1\.33\.0, admin-tools 1\.33\.0, UI 2\.61\.0, PostgreSQL 16\.16-alpine; Codebase Memory 0\.13\.0; Temporal CLI 1\.10\.0; Herdr Core 0\.1\.23\./);
});

test('a pending release request for another staged commit is never replaced', t => {
  const f = requestingCandidate(t);
  f.ci('next', f.staged);
  const branch = 'release-request/'+tag+'-canary.20261231';
  git(f.target, 'fetch', '-q', 'origin', 'next');
  git(f.target, 'switch', '-q', '--detach', 'FETCH_HEAD');
  writeFileSync(join(f.target, 'RELEASE-REQUEST.json'), JSON.stringify({commit: f.base})+'\n');
  git(f.target, 'add', 'RELEASE-REQUEST.json');
  git(f.target, 'commit', '-qm', 'Other request');
  git(f.target, 'push', '-q', 'origin', 'HEAD:refs/heads/'+branch);
  git(f.target, 'switch', '-q', 'main');
  const before = git(f.bare, 'rev-parse', branch);
  const result = f.publish(f.revision, '--channel', 'canary', '--override-smoke', 'No smoke machine');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /already requests .* for another commit/);
  assert.equal(git(f.bare, 'rev-parse', branch), before);
});

test('a release request with --tag --wait resumes and reports the release the workflow created', t => {
  const f = requestingCandidate(t);
  f.ci('next', f.staged);
  const daily = tag+'-canary.20261231';
  git(f.bare, 'update-ref', 'refs/heads/canary', f.staged);
  git(f.bare, 'tag', '-a', '-m', 'Crucible '+daily.slice(1), daily, f.staged);
  const result = f.publish(f.revision, '--channel', 'canary', '--override-smoke', 'No smoke machine', '--tag', '--wait');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp('Published tag: '+daily.replaceAll('.', '\\.')));
  assert.equal(git(f.bare, 'rev-parse', 'release-request/'+daily+'^'), f.staged);
});

test('a release request refuses a CI run whose informational Windows leg failed unless the owner overrides it (#909, #910)', t => {
  const f = requestingCandidate(t);
  f.ci('next', f.staged);
  const artifacts = (...names: [string, boolean?][]) => writeFileSync(f.log+'.artifacts',
    JSON.stringify({artifacts: names.map(([name, expired = false]) => ({name, expired}))}));
  const request = (...extra: string[]) => f.publish(f.revision, '--channel', 'canary', '--override-smoke', 'No smoke machine', ...extra);
  const branches = () => git(f.bare, 'branch', '--list', 'release-request/*');
  // The upgrade job's report step uploads this per-attempt artifact when a continue-on-error leg failed.
  artifacts(['coverage-report'], ['windows-legs-failed-1', true]);
  const refused = request();
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /CI run 620.*failed informational Windows leg.*--override-legs/s);
  assert.match(readFileSync(f.log, 'utf8').replaceAll('\r', ''), /actions\/runs\/620\/artifacts\?per_page=100/);
  assert.equal(branches(), '');
  assert.equal(request('--override-legs', ' ').status, 1, 'an empty reason is no override');
  const allowed = request('--override-legs', 'Runner image regression, owner checked the leg by hand');
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.match(allowed.stdout, /Windows leg override on CI run 620.*owner checked/);
  const [branch] = branches().split('\n').map(name => name.replace(/^[* ]+/, ''));
  assert.match(JSON.parse(git(f.bare, 'show', branch+':RELEASE-REQUEST.json')).notes, /Windows leg override: Runner image regression/);
});

test('a release request fails closed when the artifacts of the CI run cannot be listed, and a green rerun is not blocked by an older attempt (#909, #910)', t => {
  const f = requestingCandidate(t);
  const request = (...extra: string[]) => f.publish(f.revision, '--channel', 'canary', '--override-smoke', 'No smoke machine', ...extra);
  const branches = () => git(f.bare, 'branch', '--list', 'release-request/*');
  f.ci('next', f.staged);
  writeFileSync(f.log+'.artifacts-failed', '');
  const failed = request();
  assert.equal(failed.status, 1, failed.stdout);
  assert.match(failed.stderr, /ould not list artifacts of CI run 620; retry, or pass --override-legs/);
  assert.equal(branches(), '');
  rmSync(f.log+'.artifacts-failed');
  writeFileSync(f.log+'.artifacts', 'not json');
  assert.match(request().stderr, /ould not list artifacts of CI run 620/);
  rmSync(f.log+'.artifacts');
  // Attempt 1 failed a leg; attempt 2 of the same run is green, so only its own artifact name counts.
  writeFileSync(f.log+'.artifacts', JSON.stringify({artifacts: [{name: 'windows-legs-failed-1', expired: false}]}));
  f.ci('next', f.staged, 'completed', 'success', false, 2);
  const rerun = request();
  assert.equal(rerun.status, 0, rerun.stderr);
  assert.notEqual(branches(), '');
});
