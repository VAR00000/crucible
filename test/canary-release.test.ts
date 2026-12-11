import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
// @ts-expect-error The release workflow script is plain JavaScript.
import {publishRequest, requestFile} from '../scripts/canary-release.mjs';

const version = '5.4.3';
const tag = 'v'+version+'-canary.20261231';
const run = (cwd: string, ...args: string[]) => execFileSync('git', args, {cwd, encoding: 'utf8', stdio: 'pipe'}).trim();

type Call = {method: string, path: string, fields?: Record<string, unknown>};

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'canary-release-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const bare = join(root, 'remote.git');
  const work = join(root, 'checkout');
  run(root, 'init', '-q', '--bare', '-b', 'main', bare);
  run(root, 'clone', '-q', bare, work);
  for (const [key, value] of [['user.name', 'Fixture'], ['user.email', 'fixture@example.invalid'], ['core.autocrlf', 'false']] as const)
    run(work, 'config', '--local', key, value);
  const put = (path: string, data: string) => writeFileSync(join(work, path), data);
  const commit = (message: string) => { run(work, 'add', '-A'); run(work, 'commit', '-qm', message); return run(work, 'rev-parse', 'HEAD'); };
  put('package.json', JSON.stringify({version}));
  put('PUBLISHED', 'a'.repeat(40)+' 2026-12-30\n');
  const base = commit('Stage the previous canary');
  run(work, 'push', '-q', 'origin', 'HEAD:main', 'HEAD:canary');
  put('README.md', 'staged\n');
  put('PUBLISHED', 'b'.repeat(40)+' 2026-12-31\n');
  const staged = commit('Stage Crucible '+version);
  run(work, 'push', '-q', 'origin', 'HEAD:next');
  const request = (fields: Record<string, unknown> = {}, extra?: () => void) => {
    run(work, 'switch', '-q', '--detach', staged);
    put(requestFile, JSON.stringify({version: 1, channel: 'canary', tag, commit: staged, title: 'Crucible '+tag.slice(1),
      notes: 'Crucible '+version+' canary\n\n## Changelog\n\n- A fixture change.', ...fields}));
    extra?.();
    const sha = commit('Request Crucible '+tag.slice(1));
    run(work, 'push', '-q', '--force', 'origin', 'HEAD:refs/heads/release-request/'+tag);
    return sha;
  };
  const calls: Call[] = [];
  const state = {ci: [{id: 7, html_url: 'https://example.test/runs/7', head_sha: staged, path: '.github/workflows/ci.yml',
    event: 'push', status: 'completed', conclusion: 'success'}] as Record<string, unknown>[], release: undefined as
    Record<string, unknown> | undefined};
  const github = (method: string, path: string, fields?: Record<string, unknown>) => {
    calls.push({method, path, ...(fields ? {fields} : {})});
    if (path.startsWith('actions/runs?head_sha=')) return {workflow_runs: state.ci};
    if (path === 'releases/tags/'+tag) return state.release;
    if (method === 'POST' && path === 'releases') return state.release = {prerelease: fields?.prerelease, html_url: 'https://example.test/r'};
    if (path === 'git/ref/heads/release-request/'+tag) {
      const sha = run(bare, 'rev-parse', '--verify', '--quiet', 'refs/heads/release-request/'+tag);
      return {object: {sha}};
    }
    if (method === 'DELETE') { run(bare, 'update-ref', '-d', 'refs/'+path.slice('git/refs/'.length)); return; }
    throw Error('Unexpected GitHub call '+method+' '+path);
  };
  const git = (args: string[], {allowFailure = false} = {}) => {
    try { return execFileSync('git', args, {cwd: work, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}); }
    catch (error) { if (allowFailure) return undefined; throw error; }
  };
  const publish = (sha: string, branch = 'release-request/'+tag) =>
    publishRequest({git, github, request: sha, branch, log: () => {}});
  return {bare, work, base, staged, request, publish, calls, state, put};
}

test('a release request fast-forwards canary, tags the staged commit and creates the prerelease', t => {
  const f = fixture(t);
  const sha = f.request();
  assert.deepEqual(f.publish(sha), {tag, commit: f.staged});
  assert.equal(run(f.bare, 'rev-parse', 'canary'), f.staged);
  assert.equal(run(f.bare, 'rev-parse', tag+'^{commit}'), f.staged);
  assert.equal(run(f.bare, 'cat-file', '-t', tag), 'tag');
  const created = f.calls.find(call => call.method === 'POST');
  assert.deepEqual(created?.fields, {tag_name: tag, name: 'Crucible '+tag.slice(1),
    body: 'Crucible '+version+' canary\n\n## Changelog\n\n- A fixture change.', prerelease: true, make_latest: 'false'});
  assert.equal(run(f.bare, 'branch', '--list', 'release-request/*'), '');

  // Repeating the request after the release exists changes nothing.
  const again = f.request();
  f.calls.length = 0;
  f.publish(again);
  assert.equal(f.calls.some(call => call.method === 'POST'), false);
  assert.equal(run(f.bare, 'rev-parse', 'canary'), f.staged);
});

test('a release request resumes after the tag was pushed without a release or canary', t => {
  const f = fixture(t);
  run(f.bare, 'tag', tag, f.staged);
  f.publish(f.request());
  assert.equal(f.calls.filter(call => call.method === 'POST').length, 1);
  assert.equal(run(f.bare, 'rev-parse', 'canary'), f.staged);
});

const refusals: [string, (f: ReturnType<typeof fixture>) => string, RegExp][] = [
  ['changes another file', f => f.request({}, () => f.put('README.md', 'changed\n')), /may only add/],
  ['names another commit', f => f.request({commit: f.base}), /must name its parent/],
  ['asks for a stable tag', f => f.request({tag: 'v'+version}), /requested tag/],
  ['asks for another version', f => f.request({tag: 'v9.9.9-canary.20261231', title: 'Crucible 9.9.9-canary.20261231'}),
    /request branch|does not match/],
  ['changes the title', f => f.request({title: 'Crucible latest'}), /release title/],
  ['has no notes', f => f.request({notes: ' '}), /notes must not be empty/],
  ['lacks green CI', f => { f.state.ci[0]!.conclusion = 'failure'; return f.request(); }, /No successful CI/],
  ['counts only ci.yml runs', f => { f.state.ci[0]!.path = '.github/workflows/other.yml'; return f.request(); }, /No successful CI/],
  ['finds canary moved on', f => {
    const moved = run(f.bare, 'commit-tree', f.base+'^{tree}', '-p', f.base, '-m', 'Advance canary');
    run(f.bare, 'update-ref', 'refs/heads/canary', moved);
    return f.request();
  }, /canary advanced/],
  ['names a commit that is not on next', f => { run(f.bare, 'update-ref', 'refs/heads/next', f.base); return f.request(); },
    /not on origin\/next/],
  ['finds the tag on another commit', f => { run(f.bare, 'tag', tag, f.base); return f.request(); }, /already exists on another commit/],
];
for (const [name, prepare, message] of refusals) {
  test(`a release request is refused when it ${name}`, t => {
    const f = fixture(t);
    const sha = prepare(f);
    const before = run(f.bare, 'show-ref');
    assert.throws(() => f.publish(sha), message);
    assert.equal(run(f.bare, 'show-ref'), before);
    assert.equal(f.calls.some(call => call.method !== 'GET'), false);
  });
}

test('a release request is refused on a branch named for another tag', t => {
  const f = fixture(t);
  assert.throws(() => f.publish(f.request(), 'release-request/v'+version+'-canary.20270101'), /request branch must be/);
});

test('the canary release workflow runs the request script from the pushed commit', () => {
  const workflow = readFileSync(new URL('../.github/workflows/canary-release.yml', import.meta.url), 'utf8');
  assert.match(workflow, /branches: \['release-request\/\*\*'\]/);
  assert.match(workflow, /contents: write/);
  assert.match(workflow, /fetch-depth: 0/);
  assert.match(workflow, /run: node scripts\/canary-release\.mjs/);
  assert.doesNotMatch(workflow, /\$\{\{\s*github\.event\.head_commit/);
});
