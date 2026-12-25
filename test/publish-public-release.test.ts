import './require-harness.ts';
import assert from 'node:assert/strict';
import {existsSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {test, type TestContext} from 'node:test';
import {fixture, git, tag, version} from './fixtures/publish-public.ts';

// `npm run publish-public -- <commit> --public <clone> --release`: one command from a private commit to the stable release.
function release(t: TestContext) {
  const f = fixture(t);
  f.put('.github/workflows/canary-release.yml', 'name: Release request\n');
  f.put('package.json', JSON.stringify({name: 'crucible', version, repository: {url: '../remote'}, crucibleReleaseCapabilities: ['stable-release-request']}));
  f.put('feature.txt', 'first\n');
  const revision = f.commit('Prepare a stable');
  f.checks(['ci', 'codeql', {name: 'suite (1)', bucket: 'skipping'}]);
  writeFileSync(f.log+'.jobs', JSON.stringify({jobs: [{name: 'upgrade', conclusion: 'success', started_at: new Date().toISOString()}]}));
  writeFileSync(f.log+'.stable-release', '');
  /** A CI export of the same private commit passed. */
  const passed = (suffix = '') => writeFileSync(f.log+'.passed-runs'+suffix, JSON.stringify({workflow_runs: [{id: 730, run_attempt: 1, event: 'push',
    head_branch: 'crucible/ci/cloud-1', head_sha: 'c'.repeat(40), status: 'completed', conclusion: 'success', path: '.github/workflows/ci.yml',
    html_url: 'https://example.test/public/actions/runs/730', head_commit: {tree_id: git(f.source, 'rev-parse', revision+'^{tree}')}}]}));
  /** The Release request workflow tags whatever main holds when the publisher asks for the release. */
  writeFileSync(f.bare+'/hooks/post-receive', `#!/bin/sh
while read -r old new ref; do case "$ref" in refs/heads/release-request/*)
  git -c user.name=Fixture -c user.email=fixture@example.invalid tag -a -m Release ${tag} "$new^" ;; esac; done\n`, {mode: 0o755});
  const publish = (...options: string[]) => f.publish(revision, '--release', ...options);
  const calls = () => existsSync(f.log) ? readFileSync(f.log, 'utf8').replaceAll('\r', '') : '';
  return {...f, revision, passed, publish, calls, stage: () => f.publish(revision, '--stage')};
}

test('one command stages, checks, merges and releases a stable version', t => {
  const f = release(t);
  f.passed();
  const result = f.publish('--message', 'Ready to share');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes('Published tag: '+tag), result.stdout);
  const main = git(f.bare, 'rev-parse', 'main'), staged = git(f.bare, 'rev-parse', 'next');
  assert.equal(git(f.bare, 'rev-parse', tag+'^{commit}'), main);
  assert.equal(git(f.bare, 'rev-parse', main+'^{tree}'), git(f.bare, 'rev-parse', staged+'^{tree}'), 'main holds exactly the staged files');
  const request = JSON.parse(git(f.bare, 'show', 'release-request/'+tag+':RELEASE-REQUEST.json'));
  assert.deepEqual([request.channel, request.tag, request.commit], ['stable', tag, main]);
  const calls = f.calls();
  assert.ok(calls.includes('/commits/'+staged+'/check-runs'), 'the staged commit is checked');
  assert.doesNotMatch(calls, /\/rerun/);
  assert.equal(calls.match(/\/pulls\n-X\nPOST/g)?.length, 1);
  assert.doesNotMatch(calls, /--branch\nmain/, 'no wait for the run on main');

  // Running it again after the release changes nothing on main.
  const again = f.publish();
  assert.equal(again.status, 0, again.stderr);
  assert.equal(git(f.bare, 'rev-parse', 'main'), main);
});

const stops: [string, (f: ReturnType<typeof release>) => void, RegExp][] = [
  ['a test fails', f => f.checks([{name: 'ci', bucket: 'fail'}, 'codeql']), /checks that did not succeed: ci \(fail\)/],
  ['the code scan fails', f => f.checks(['ci', {name: 'codeql', bucket: 'fail'}]), /checks that did not succeed: codeql \(fail\)/],
  ['the code scan did not run', f => f.checks(['ci']), /needs a passing check named codeql/],
  ['no pass counts, even after a rerun', f => { rmSync(f.log+'.passed-runs'); f.ci('next', stage(f)); }, /No usable CI pass on staged commit/],
];
function stage(f: ReturnType<typeof release>) {
  const result = f.stage();
  assert.equal(result.status, 0, result.stderr);
  return git(f.bare, 'rev-parse', 'next');
}
for (const [name, change, message] of stops) {
  test(`one command leaves public main alone when ${name}`, t => {
    const f = release(t);
    f.passed();
    change(f);
    const main = git(f.bare, 'rev-parse', 'main');
    const result = f.publish();
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, message);
    assert.equal(git(f.bare, 'rev-parse', 'main'), main);
    assert.equal(git(f.bare, 'tag'), '');
    assert.doesNotMatch(f.calls(), /\/pulls\n-X\nPOST/);
  });
}

test('one command refuses private terms before anything is pushed', t => {
  const f = release(t);
  f.passed();
  const before = git(f.bare, 'show-ref');
  const result = f.publish('--message', 'About mock-internal-label');
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /Public scan rejected the release/);
  assert.equal(git(f.bare, 'show-ref'), before);
});

test('one command reruns the staged CI when its pass no longer counts, then releases', t => {
  const f = release(t);
  f.passed('.rerun');
  f.ci('next', stage(f));
  const result = f.publish();
  assert.equal(result.status, 0, result.stderr);
  assert.match(f.calls(), /actions\/runs\/620\/rerun\n-X\nPOST/);
  assert.equal(git(f.bare, 'rev-parse', tag+'^{commit}'), git(f.bare, 'rev-parse', 'main'));
});

test('one command continues after the merge when publishing the release failed', t => {
  const f = release(t);
  f.passed();
  writeFileSync(f.log+'.workflow-runs', JSON.stringify([{status: 'completed', conclusion: 'failure', url: 'https://example.test/runs/700'}]));
  const failed = f.publish();
  assert.equal(failed.status, 1, failed.stdout);
  assert.match(failed.stderr, /Release request workflow run https:\/\/example\.test\/runs\/700 ended with failure/);
  const main = git(f.bare, 'rev-parse', 'main');
  rmSync(f.log+'.workflow-runs');
  const resumed = f.publish();
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(git(f.bare, 'rev-parse', 'main'), main, 'nothing is merged twice');
  assert.equal(git(f.bare, 'rev-parse', tag+'^{commit}'), main);
  assert.equal(f.calls().match(/\/pulls\n-X\nPOST/g)?.length, 1);
});

test('one command retries a merge that GitHub is not ready for, and uses the pull request that is already open', t => {
  const f = release(t);
  f.passed();
  const branch = 'release/'+f.revision.slice(0, 12);
  // An earlier try pushed the branch and opened the pull request.
  git(f.bare, 'branch', branch, 'main');
  writeFileSync(f.log+'.branch', branch);
  writeFileSync(f.log+'.base', 'main');
  writeFileSync(f.log+'.open-pulls', JSON.stringify([{html_url: 'https://example.test/public/pull/42', head: {ref: branch}}]));
  writeFileSync(f.log+'.merge-late', '');
  const result = f.publish();
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(f.calls(), /\/pulls\n-X\nPOST/);
  assert.equal(git(f.bare, 'rev-parse', tag+'^{commit}'), git(f.bare, 'rev-parse', 'main'));
});

test('one command does not combine with the separate steps, a hotfix or a leg override', t => {
  const f = release(t);
  for (const options of [['--merge'], ['--tag'], ['--stage'], ['--channel', 'canary'], ['--hotfix', 'install'], ['--override-legs', 'Checked by hand']])
    assert.match(f.publish(...options).stderr, /^Usage: /);
  const planned = f.publish('--dry-run');
  assert.equal(planned.status, 0, planned.stderr);
  assert.match(planned.stdout, /Would stage the revision on next/);
  assert.match(planned.stdout, /Pull request: Crucible 5|Fetch origin\/main/);
  assert.equal(git(f.bare, 'branch', '--list', 'next'), '');
});

test('one command does not merge over a commit that lands on public main meanwhile', t => {
  const f = release(t);
  f.passed();
  const moved = git(f.bare, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit-tree', 'main^{tree}', '-p', 'main', '-m', 'Another change');
  writeFileSync(f.log+'.merge-late', moved);
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /origin\/main advanced\. Run this command again/);
  assert.equal(git(f.bare, 'rev-parse', 'main'), moved);
  assert.equal(git(f.bare, 'tag'), '');
});

test('one command does not cancel the CI of a newer candidate to repeat an old run', t => {
  const f = release(t);
  f.passed('.rerun');
  f.ci('next', stage(f));
  writeFileSync(f.log+'.workflow-runs', JSON.stringify([{sha: 'd'.repeat(40), url: 'https://example.test/runs/800'}]));
  const result = f.publish();
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /runs\/800 is testing another revision on next/);
  assert.doesNotMatch(f.calls(), /\/rerun/);
});
