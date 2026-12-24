import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {changelogSection, denied, fakePr, fixture, git, tag, version} from './fixtures/publish-public.ts';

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

function stagedCandidate(t: TestContext) {
  const f = fixture(t);
  f.setClock('2026-12-30T12:00:00Z');
  const base = git(f.bare, 'rev-parse', 'main');
  git(f.bare, 'branch', 'canary', base);
  f.put('README.md', 'staged candidate\n');
  const revision = f.commit('Prepare candidate');
  const result = f.publish(revision, '--stage');
  assert.equal(result.status, 0, result.stderr);
  f.setClock('2026-12-31T12:00:00Z');
  return {...f, base, staged: git(f.bare, 'rev-parse', 'next'), revision};
}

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

function requestingCandidate(t: TestContext, prepare: (f: ReturnType<typeof fixture>) => void = () => {}) {
  const f = fixture(t);
  f.setClock('2026-12-30T12:00:00Z');
  const base = git(f.bare, 'rev-parse', 'main');
  git(f.bare, 'branch', 'canary', base);
  mkdirSync(join(f.source, '.github/workflows'), {recursive: true});
  f.put('.github/workflows/canary-release.yml', 'name: Canary release\n');
  f.put('docs/changes/1-requested.md', '- A requested fragment.\n');
  f.put('README.md', 'staged candidate\n');
  prepare(f);
  const revision = f.commit('Prepare candidate');
  const result = f.publish(revision, '--stage');
  assert.equal(result.status, 0, result.stderr);
  f.setClock('2026-12-31T12:00:00Z');
  return {...f, base, staged: git(f.bare, 'rev-parse', 'next'), revision};
}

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

// The staged tree without its PUBLISHED marker: what a CI export of the same private commit holds.
function unmarked(bare: string, commit: string) {
  const rows = git(bare, 'ls-tree', commit).split('\n').filter(row => row && !row.endsWith('\tPUBLISHED'));
  return execFileSync('git', ['--git-dir', bare, 'mktree'], {input: rows.join('\n')+'\n', encoding: 'utf8'}).trim();
}

test('a canary reuses a passed CI run on the same tree instead of waiting for CI on next (#819)', t => {
  const f = requestingCandidate(t);
  const history = (tree: string, extra: Record<string, unknown> = {}) => writeFileSync(f.log+'.ci-history', JSON.stringify({workflow_runs: [{
    id: 730, event: 'push', head_branch: 'crucible/ci/cloud-1', head_sha: 'c'.repeat(40), status: 'completed',
    conclusion: 'success', path: '.github/workflows/ci.yml', html_url: 'https://example.test/public/actions/runs/730',
    head_commit: {id: 'c'.repeat(40), tree_id: tree}, ...extra}]}));
  const request = () => f.publish(f.revision, '--channel', 'canary', '--override-smoke', 'No smoke machine');

  // Another tree, a failed run or a pull request run proves nothing for the staged commit.
  for (const [tree, extra] of [['d'.repeat(40), {}], [unmarked(f.bare, f.staged), {conclusion: 'failure'}],
    [unmarked(f.bare, f.staged), {event: 'pull_request'}], [unmarked(f.bare, f.staged), {path: '.github/workflows/other.yml'}],
    [git(f.bare, 'rev-parse', f.staged+'^{tree}'), {}]] as const) {
    history(tree, extra);
    const refused = request();
    assert.equal(refused.status, 1, refused.stdout);
    assert.match(refused.stderr, /No CI \(ci\.yml\) run found/);
  }

  history(unmarked(f.bare, f.staged));
  writeFileSync(f.log, '');
  const planned = f.publish(f.revision, '--channel', 'canary', '--override-smoke', 'No smoke machine', '--dry-run');
  assert.equal(planned.status, 0, planned.stderr);
  assert.doesNotMatch(readFileSync(f.log, 'utf8'), /actions\/workflows\/ci\.yml\/runs/);
  const result = request();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Verified CI run 730 .*holds the same tree without the PUBLISHED marker/);
  const body = JSON.parse(git(f.bare, 'show', 'release-request/'+tag+'-canary.20261231:RELEASE-REQUEST.json'));
  assert.equal(body.ciRun, 730);
  assert.ok(body.notes.endsWith('CI: run https://example.test/public/actions/runs/730 passed on commit '+'c'.repeat(40)+
    ', which holds this release tree without the PUBLISHED marker.'), body.notes);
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

test('a reused same-tree CI run is checked for failed Windows legs too (#909, #910)', t => {
  const f = requestingCandidate(t);
  writeFileSync(f.log+'.ci-history', JSON.stringify({workflow_runs: [{
    id: 730, run_attempt: 1, event: 'push', head_branch: 'crucible/ci/cloud-1', head_sha: 'c'.repeat(40), status: 'completed',
    conclusion: 'success', path: '.github/workflows/ci.yml', html_url: 'https://example.test/public/actions/runs/730',
    head_commit: {id: 'c'.repeat(40), tree_id: unmarked(f.bare, f.staged)}}]}));
  writeFileSync(f.log+'.artifacts', JSON.stringify({artifacts: [{name: 'windows-legs-failed-1', expired: false}]}));
  const refused = f.publish(f.revision, '--channel', 'canary', '--override-smoke', 'No smoke machine');
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /CI run 730.*failed informational Windows leg/s);
  assert.match(readFileSync(f.log, 'utf8'), /actions\/runs\/730\/artifacts/);
});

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
  f.put('README.md','```powershell\nnpx "github:VAR00000/crucible#v1.0.0" setup\n```\n');
  const before = git(f.bare,'show-ref');
  const stable = f.publish(f.commit('Keep an old setup command'),'--channel','stable');
  assert.equal(stable.status,1,stable.stderr);
  assert.match(stable.stderr,/README\.md names another release in its setup command.*changelog:fold/);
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
