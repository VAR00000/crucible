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
const version = '5.4.3';
const tag = 'v'+version;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {cwd, encoding: 'utf8', stdio: 'pipe'}).trim();

before(() => {
  if (process.platform !== 'win32') {
    writeFileSync(join(fakeBin, 'gh'), `#!/bin/sh
printf '%s\\n' "$@" >> "$FAKE_GH_LOG"
if [ "$1" = release ] && [ "$2" = create ]; then
  git --git-dir "$FAKE_GH_REMOTE" rev-parse --verify "refs/tags/$3^{tag}"
elif [ "$2" = create ]; then
  while [ "$1" != --head ]; do shift; done
  printf '%s\\n' "$2" > "$FAKE_GH_LOG.branch"
  printf '%s\\n' '${fakePr}'
elif [ "$2" = merge ]; then
  subject=$(cat "$FAKE_GH_LOG.branch")
  merged=$(git --git-dir "$FAKE_GH_REMOTE" -c user.name=Fixture -c user.email=fixture@example.invalid commit-tree "refs/heads/$subject^{tree}" -p refs/heads/main -m Squashed) || exit
  git --git-dir "$FAKE_GH_REMOTE" update-ref refs/heads/main "$merged"
fi
`, {mode: 0o755});
    return;
  }
  const source = join(fakeBin, 'FakeGh.cs');
  writeFileSync(source, `using System;
using System.Diagnostics;
using System.IO;
class FakeGh {
  static string Git(string args) {
    var info = new ProcessStartInfo("git", args);
    info.WorkingDirectory = Environment.GetEnvironmentVariable("FAKE_GH_REMOTE");
    info.UseShellExecute = false;
    info.RedirectStandardOutput = true;
    using (var git = Process.Start(info)) {
      var output = git.StandardOutput.ReadToEnd().Trim();
      git.WaitForExit();
      if (git.ExitCode != 0) throw new Exception("Fixture git failed.");
      return output;
    }
  }
  static int Main(string[] args) {
    var log = Environment.GetEnvironmentVariable("FAKE_GH_LOG");
    File.AppendAllLines(log, args);
    if (args[0] == "release" && args[1] == "create") {
      Git("rev-parse --verify refs/tags/" + args[2] + "^{tag}");
      return 0;
    }
    if (args[0] == "pr" && args[1] == "create") {
      File.WriteAllText(log + ".branch", args[Array.IndexOf(args, "--head") + 1]);
      Console.WriteLine("${fakePr}");
      return 0;
    }
    if (args[0] != "pr" || args[1] != "merge") return 2;
    var branch = "refs/heads/" + File.ReadAllText(log + ".branch");
    var merged = Git("-c user.name=Fixture -c user.email=fixture@example.invalid commit-tree " + branch + "^{tree} -p refs/heads/main -m Squashed");
    Git("update-ref refs/heads/main " + merged);
    return 0;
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
  put('package.json', JSON.stringify({name:'crucible',version}));
  put('README.md', 'first release\n');
  const previous = commit('First release');
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(root, 'clone', '-q', bare, target);
  git(target, 'config', '--local', 'core.autocrlf', 'false');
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
    ['PUBLISHED', 'README.md', 'fixtures/backstage-guide.md', 'package.json']);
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
  assert.equal(git(f.target, 'diff', 'HEAD', 'main', '--name-status').includes('A\tstale.txt'), true);
  assert.equal(git(f.target, 'show', '-s', '--format=%ae/%ce'), 'publisher@example.com/publisher@example.com');
  assert.match(readFileSync(join(f.target,'PUBLISHED'),'utf8'), new RegExp('^'+next+' \\d{4}-\\d{2}-\\d{2}\\r?\\n$'));
  const message = git(f.target, 'show', '-s', '--format=%B');
  assert.equal(message, 'Crucible '+version+'\n\nReady to share\n\n- Update the readme');
  assert.doesNotMatch(message, /Improve|Backfill/);
  assert.equal(git(f.bare, 'rev-parse', 'refs/heads/'+branch), git(f.target, 'rev-parse', 'HEAD'));
  assert.match(readFileSync(f.log,'utf8').replaceAll('\r',''), /pr\ncreate\n[\s\S]*--title\nCrucible 5\.4\.3\n/);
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
  assert.match(result.stderr, /v5\.4\.3 already exists.*raise the version/i);
  assert.equal(git(f.target, 'show-ref'), before);
  assert.equal(git(f.target, 'status', '--porcelain'), '');
  assert.equal(existsSync(f.log), false);
});

test('dry-run logs preflight and release commands without modifying the public clone or calling gh', t => {
  const f = fixture(t);
  f.put('feature.txt', 'new\n');
  const next = f.commit('Publishable feature');
  const before = git(f.target, 'show-ref');
  const remote = git(f.bare, 'show-ref');
  const result = f.publish(next, '--dry-run', '--merge', '--message', 'Ready to share');
  assert.equal(result.status, 0, result.stderr);
  for (const command of ['archive', 'switch', 'push', 'pr create', 'pr merge', '--ff-only']) {
    assert.ok(result.stdout.includes(command), result.stdout);
  }
  assert.match(result.stdout, /--title "Crucible 5\.4\.3"/);
  assert.match(result.stdout, /Would run .*git .* tag .* v5\.4\.3 .*merged-commit/);
  assert.match(result.stdout, /Would run .*gh release create v5\.4\.3 .*--verify-tag.*--notes "Ready to share"/);
  assert.equal(git(f.target, 'show-ref'), before);
  assert.equal(git(f.bare, 'show-ref'), remote);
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

test('fast-forwards local main, tags the squash merge and creates the GitHub release', t => {
  const f = fixture(t);
  f.put('feature.txt', 'new\n');
  const next = f.commit('Publishable feature');
  const result = f.publish(next, '--merge', '--message', 'Ready to share');
  assert.equal(result.status, 0, result.stderr);
  const commands = readFileSync(f.log, 'utf8').replaceAll('\r','');
  assert.match(commands, /pr\nmerge\n[^\n]+\n--squash\n--admin\n/);
  assert.match(commands, /release\ncreate\nv5\.4\.3\n--verify-tag\n--title\nCrucible 5\.4\.3\n--notes\nReady to share\n/);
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
  f.put('feature.txt', 'new\n');
  const next = f.commit('Publishable feature');
  const published = f.publish(next, '--message', 'Manually merged');
  assert.equal(published.status, 0, published.stderr);
  const pending = f.publish(next, '--tag');
  assert.equal(pending.status, 1, pending.stderr);
  assert.match(pending.stderr, /merged.*origin\/main/i);
  const branch = 'refs/heads/release/'+next.slice(0,12);
  const tree = git(f.bare, 'rev-parse', branch+'^{tree}');
  const makeCommit = (parent: string, ...message: string[]) =>
    git(f.bare, '-c', 'user.name=Public Author', '-c', 'user.email=publisher@example.com', 'commit-tree', tree, '-p', parent, ...message);
  const merged = makeCommit('refs/heads/main', '-m', 'Crucible '+version, '-m', 'Manually merged');
  const head = makeCommit(merged, '-m', 'An unrelated empty commit');
  git(f.bare, 'update-ref', 'refs/heads/main', head);
  git(f.bare, 'update-ref', '-d', branch);
  const before = git(f.target, 'show-ref');
  const remote = git(f.bare, 'show-ref');
  const log = readFileSync(f.log,'utf8');
  const plan = f.publish(next, '--tag', '--dry-run');
  assert.equal(plan.status, 0, plan.stderr);
  assert.ok(plan.stdout.includes(tag+' '+merged), plan.stdout);
  assert.match(plan.stdout, /Would run .*gh release create v5\.4\.3 .*--notes "Manually merged"/);
  assert.equal(git(f.target, 'show-ref'), before);
  assert.equal(git(f.bare, 'show-ref'), remote);
  assert.equal(readFileSync(f.log,'utf8'), log);
  const result = f.publish(next, '--tag');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.bare, 'cat-file', '-t', 'refs/tags/'+tag), 'tag');
  assert.equal(git(f.bare, 'rev-parse', 'refs/tags/'+tag+'^{commit}'), merged);
  assert.match(readFileSync(f.log,'utf8').replaceAll('\r',''), /release\ncreate\nv5\.4\.3\n[\s\S]*--notes\nManually merged\n/);
});
