import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, join} from 'node:path';
import {after, before, test, type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('../scripts/publish-public.mjs', import.meta.url));
const fakeBin = mkdtempSync(join(tmpdir(), 'public-gh-'));
const fakePr = 'https://example.test/public/pull/42';
const denied = 'mock-internal-label';
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {cwd, encoding: 'utf8', stdio: 'pipe'}).trim();

before(() => {
  if (process.platform !== 'win32') {
    writeFileSync(join(fakeBin, 'gh'), `#!/bin/sh
printf '%s\\n' "$@" >> "$FAKE_GH_LOG"
if [ "$2" = create ]; then
  while [ "$1" != --head ]; do shift; done
  printf '%s\\n' "$2" > "$FAKE_GH_LOG.branch"
  printf '%s\\n' '${fakePr}'
elif [ "$2" = merge ]; then
  git --git-dir "$FAKE_GH_REMOTE" update-ref refs/heads/main "refs/heads/$(cat "$FAKE_GH_LOG.branch")"
fi
`, {mode: 0o755});
    return;
  }
  const source = join(fakeBin, 'FakeGh.cs');
  writeFileSync(source, `using System;
using System.Diagnostics;
using System.IO;
class FakeGh {
  static int Main(string[] args) {
    var log = Environment.GetEnvironmentVariable("FAKE_GH_LOG");
    File.AppendAllLines(log, args);
    if (args[1] == "create") {
      File.WriteAllText(log + ".branch", args[Array.IndexOf(args, "--head") + 1]);
      Console.WriteLine("${fakePr}");
      return 0;
    }
    if (args[1] != "merge") return 2;
    var info = new ProcessStartInfo("git", "update-ref refs/heads/main refs/heads/" + File.ReadAllText(log + ".branch"));
    info.WorkingDirectory = Environment.GetEnvironmentVariable("FAKE_GH_REMOTE");
    info.UseShellExecute = false;
    using (var git = Process.Start(info)) {
      git.WaitForExit();
      return git.ExitCode;
    }
  }
}`);
  execFileSync(join(process.env.WINDIR!, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
    ['/nologo', '/out:'+join(fakeBin, 'gh.exe'), source], {stdio: 'pipe'});
});
after(() => rmSync(fakeBin, {recursive: true, force: true}));

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'publish-public-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const source = join(root, 'working');
  const target = join(root, 'public clone');
  const bare = join(root, 'remote');
  const log = join(root, 'gh.log');
  const denylist = join(root, 'denylist.txt');
  writeFileSync(denylist, denied);
  mkdirSync(source);
  git(source, 'init', '-q', '-b', 'main');
  git(source, 'config', '--local', 'user.name', 'Working Author');
  git(source, 'config', '--local', 'user.email', 'working@example.com');
  const put = (path: string, data: string) => writeFileSync(join(source, path), data);
  const commit = (message: string) => {
    git(source, 'add', '-A');
    git(source, 'commit', '-qm', message);
    return git(source, 'rev-parse', 'HEAD');
  };
  put('README.md', 'first release\n');
  const previous = commit('First release');
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(root, 'clone', '-q', bare, target);
  git(target, 'config', '--local', 'user.name', 'Public Author');
  git(target, 'config', '--local', 'user.email', 'publisher@example.com');
  writeFileSync(join(target, 'README.md'), 'first release\n');
  writeFileSync(join(target, 'stale.txt'), 'delete this\n');
  writeFileSync(join(target, 'PUBLISHED'), previous+' 2024-01-01\n');
  git(target, 'add', '-A');
  git(target, 'commit', '-qm', 'Published baseline');
  git(target, 'push', '-qu', 'origin', 'main');
  const publish = (ref: string, ...options: string[]) => spawnSync(process.execPath, [script, ref, '--public', target, ...options], {
    cwd:source, encoding:'utf8', timeout:20_000, env:{...process.env,
      PATH:fakeBin+delimiter+process.env.PATH, FAKE_GH_LOG:log, FAKE_GH_REMOTE:bare, CRUCIBLE_PUBLIC_DENYLIST:denylist,
      GIT_AUTHOR_EMAIL:'ambient@example.org', GIT_COMMITTER_EMAIL:'ambient@example.org'},
  });
  return {source, target, bare, log, put, commit, publish};
}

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
  git(f.source, 'add', '-f', 'tracked.asset');
  const next = f.commit('Backfill data for '+('person@'+'example.biz'));
  const result = f.publish('main', '--message', 'Ready to share');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes(fakePr), result.stdout);
  const branch = 'release/'+next.slice(0, 12);
  assert.equal(git(f.target, 'branch', '--show-current'), branch);
  assert.equal(git(f.target, 'ls-tree', '-r', 'HEAD').split('\n').filter(line => !line.endsWith('\tPUBLISHED')).join('\n'),
    git(f.source, 'ls-tree', '-r', next));
  assert.equal(git(f.target, 'diff', 'HEAD', 'main', '--name-status').includes('A\tstale.txt'), true);
  assert.equal(git(f.target, 'show', '-s', '--format=%ae/%ce'), 'publisher@example.com/publisher@example.com');
  assert.match(readFileSync(join(f.target,'PUBLISHED'),'utf8'), new RegExp('^'+next+' \\d{4}-\\d{2}-\\d{2}\\r?\\n$'));
  const message = git(f.target, 'show', '-s', '--format=%B');
  assert.match(message, /^Crucible release [0-9a-f]{12}\n\nReady to share\n\n- Update the readme$/);
  assert.doesNotMatch(message, /Improve|Backfill/);
  assert.equal(git(f.bare, 'rev-parse', 'refs/heads/'+branch), git(f.target, 'rev-parse', 'HEAD'));
  assert.match(readFileSync(f.log,'utf8').replaceAll('\r',''), /pr\ncreate\n/);
});

test('dry-run logs preflight and release commands without modifying the public clone or calling gh', t => {
  const f = fixture(t);
  f.put('feature.txt', 'new\n');
  const next = f.commit('Publishable feature');
  const before = git(f.target, 'show-ref');
  const result = f.publish(next, '--dry-run', '--merge');
  assert.equal(result.status, 0, result.stderr);
  for (const command of ['archive', 'switch', 'push', 'pr create', 'pr merge', '--ff-only']) {
    assert.ok(result.stdout.includes(command), result.stdout);
  }
  assert.equal(git(f.target, 'show-ref'), before);
  assert.equal(git(f.target, 'status', '--porcelain'), '');
  assert.equal(existsSync(join(f.target,'stale.txt')), true);
  assert.equal(existsSync(f.log), false);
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

test('requests a squash merge and fast-forwards local main to the resulting remote main', t => {
  const f = fixture(t);
  f.put('feature.txt', 'new\n');
  const next = f.commit('Publishable feature');
  const result = f.publish(next, '--merge');
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(f.log, 'utf8').replaceAll('\r',''), /pr\nmerge\n[^\n]+\n--squash\n--admin\n/);
  assert.equal(git(f.target, 'branch', '--show-current'), 'main');
  assert.equal(git(f.target, 'rev-parse', 'HEAD'), git(f.bare, 'rev-parse', 'refs/heads/main'));
  assert.equal(git(f.target, 'status', '--porcelain'), '');
});
