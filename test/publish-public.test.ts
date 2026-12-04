import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, dirname, join} from 'node:path';
import {after, before, test, type TestContext} from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';

const script = fileURLToPath(new URL('../scripts/publish-public.mjs', import.meta.url));
const fakeBin = mkdtempSync(join(tmpdir(), 'public-gh-'));
const fakePr = 'https://example.test/public/pull/42';
const denied = 'mock-internal-label';
const version = '5.4.3';
const tag = 'v'+version;
const changelogSection = [
  '### What changed', '', '- A **fixture** release.', '',
  '### What to do after updating', '', '- Check the fixture. <!-- doctor: steering-documents -->',
].join('\n');
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {cwd, encoding: 'utf8', stdio: 'pipe'}).trim();

before(() => {
  if (process.platform !== 'win32') {
    writeFileSync(join(fakeBin, 'gh'), `#!/bin/sh
printf '%s\\n' "$@" >> "$FAKE_GH_LOG"
if [ "$1" = api ]; then
  if [ -f "$FAKE_GH_LOG.protected" ]; then printf 'true\\n'; else printf 'false\\n'; fi
elif [ "$1" = run ] && [ "$2" = list ]; then
  while [ "$1" != --branch ]; do shift; done
  branch=$2
  while [ "$1" != --commit ]; do shift; done
  sha=$2
  file="$FAKE_GH_LOG.ci.$branch.$sha"
  if [ -f "$file" ]; then
    cat "$file"
  elif [ "$FAKE_GH_AUTO_CI" = true ] && [ ! -f "$FAKE_GH_LOG.missing-ci" ]; then
    printf '[{"databaseId":620,"event":"push","headBranch":"%s","headSha":"%s","status":"completed","conclusion":"success","url":"https://example.test/public/actions/runs/620"}]\\n' "$branch" "$sha"
  else
    printf '[]\\n'
  fi
elif [ "$1" = release ] && [ "$2" = view ]; then
  printf '{"tagName":"%s","isDraft":false,"isPrerelease":true,"publishedAt":"2024-01-01T00:00:00Z"}\\n' "$3"
elif [ "$1" = release ] && [ "$2" = create ]; then
  git --git-dir "$FAKE_GH_REMOTE" rev-parse --verify "refs/tags/$3^{tag}"
elif [ "$2" = checks ]; then
  if [ -f "$FAKE_GH_LOG.failed" ]; then exit 1; fi
  for option in "$@"; do
    if [ "$option" = --watch ] && [ -f "$FAKE_GH_LOG.retarget" ]; then
      printf 'main' > "$FAKE_GH_LOG.base"
    fi
    if [ "$option" = --json ]; then
      cat "$FAKE_GH_LOG.checks"
      exit
    fi
  done
elif [ "$2" = create ]; then
  while [ "$1" != --base ]; do shift; done
  printf '%s\\n' "$2" > "$FAKE_GH_LOG.base"
  while [ "$1" != --head ]; do shift; done
  printf '%s\\n' "$2" > "$FAKE_GH_LOG.branch"
  printf '%s\\n' '${fakePr}'
elif [ "$2" = view ]; then
  base=$(cat "$FAKE_GH_LOG.base")
  baseOid=$(git --git-dir "$FAKE_GH_REMOTE" rev-parse "refs/heads/$base")
  head=$(git --git-dir "$FAKE_GH_REMOTE" rev-parse "refs/heads/$(cat "$FAKE_GH_LOG.branch")")
  printf '{"baseRefName":"%s","baseRefOid":"%s","headRefOid":"%s","state":"OPEN"}\\n' "$base" "$baseOid" "$head"
  if [ -f "$FAKE_GH_LOG.advance" ]; then
    git --git-dir "$FAKE_GH_REMOTE" update-ref refs/heads/canary "$(cat "$FAKE_GH_LOG.advance")"
  fi
elif [ "$2" = merge ]; then
  subject=$(cat "$FAKE_GH_LOG.branch")
  base="refs/heads/$(cat "$FAKE_GH_LOG.base")"
  merged=$(git --git-dir "$FAKE_GH_REMOTE" -c user.name=Fixture -c user.email=fixture@example.invalid commit-tree "refs/heads/$subject^{tree}" -p "$base" -m Squashed) || exit
  git --git-dir "$FAKE_GH_REMOTE" update-ref "$base" "$merged"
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
    if (args[0] == "api") {
      Console.WriteLine(File.Exists(log + ".protected") ? "true" : "false");
      return 0;
    }
    if (args[0] == "run" && args[1] == "list") {
      var headBranch = args[Array.IndexOf(args, "--branch") + 1];
      var headSha = args[Array.IndexOf(args, "--commit") + 1];
      var file = log + ".ci." + headBranch + "." + headSha;
      if (File.Exists(file)) Console.WriteLine(File.ReadAllText(file));
      else if (Environment.GetEnvironmentVariable("FAKE_GH_AUTO_CI") == "true" && !File.Exists(log + ".missing-ci"))
        Console.WriteLine("[{\\"databaseId\\":620,\\"event\\":\\"push\\",\\"headBranch\\":\\"" + headBranch +
          "\\",\\"headSha\\":\\"" + headSha + "\\",\\"status\\":\\"completed\\",\\"conclusion\\":\\"success\\",\\"url\\":\\"https://example.test/public/actions/runs/620\\"}]");
      else Console.WriteLine("[]");
      return 0;
    }
    if (args[0] == "release" && args[1] == "view") {
      Console.WriteLine("{\\"tagName\\":\\"" + args[2] + "\\",\\"isDraft\\":false,\\"isPrerelease\\":true,\\"publishedAt\\":\\"2024-01-01T00:00:00Z\\"}");
      return 0;
    }
    if (args[0] == "release" && args[1] == "create") {
      Git("rev-parse --verify refs/tags/" + args[2] + "^{tag}");
      return 0;
    }
    if (args[0] == "pr" && args[1] == "create") {
      File.WriteAllText(log + ".branch", args[Array.IndexOf(args, "--head") + 1]);
      File.WriteAllText(log + ".base", args[Array.IndexOf(args, "--base") + 1]);
      Console.WriteLine("${fakePr}");
      return 0;
    }
    if (args[0] == "pr" && args[1] == "checks") {
      if (File.Exists(log + ".failed")) return 1;
      if (Array.IndexOf(args, "--watch") >= 0 && File.Exists(log + ".retarget")) File.WriteAllText(log + ".base", "main");
      if (Array.IndexOf(args, "--json") >= 0) Console.WriteLine(File.ReadAllText(log + ".checks"));
      return 0;
    }
    if (args[0] == "pr" && args[1] == "view") {
      var branchName = File.ReadAllText(log + ".base");
      var baseOid = Git("rev-parse refs/heads/" + branchName);
      var head = Git("rev-parse refs/heads/" + File.ReadAllText(log + ".branch"));
      Console.WriteLine("{\\\"baseRefName\\\":\\\"" + branchName + "\\\",\\\"baseRefOid\\\":\\\"" + baseOid + "\\\",\\\"headRefOid\\\":\\\"" + head + "\\\",\\\"state\\\":\\\"OPEN\\\"}");
      if (File.Exists(log + ".advance")) Git("update-ref refs/heads/canary " + File.ReadAllText(log + ".advance"));
      return 0;
    }
    if (args[0] != "pr" || args[1] != "merge") return 2;
    var branch = "refs/heads/" + File.ReadAllText(log + ".branch");
    var parent = "refs/heads/" + File.ReadAllText(log + ".base");
    var merged = Git("-c user.name=Fixture -c user.email=fixture@example.invalid commit-tree " + branch + "^{tree} -p " + parent + " -m Squashed");
    Git("update-ref " + parent + " " + merged);
    return 0;
  }
}`);
  execFileSync(join(process.env.WINDIR!, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
    ['/nologo', '/out:'+join(fakeBin, 'gh.exe'), source], {stdio: 'pipe'});
});
after(() => rmSync(fakeBin, {recursive: true, force: true}));

function fixture(t: TestContext, {published = true} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'publish-public-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const source = join(root, 'working');
  const target = join(root, 'public clone');
  const bare = join(root, 'remote').replaceAll('\\', '/');
  const origin = '../remote';
  const log = join(root, 'gh.log');
  const checks = (names:string[]) => writeFileSync(log+'.checks',JSON.stringify(names.map(name=>({name,bucket:'pass'}))));
  checks(['ci']);
  const ci = (branch: string, commit: string, status = 'completed', conclusion = 'success') => {
    writeFileSync(log+'.ci.'+branch+'.'+commit, JSON.stringify([{
      databaseId: 620, event: 'push', headBranch: branch, headSha: commit, status, conclusion,
      url: 'https://example.test/public/actions/runs/620',
    }]));
  };
  const temporary = join(root, 'scratch');
  mkdirSync(temporary);
  const denylist = join(root, 'denylist.txt');
  writeFileSync(denylist, denied);
  mkdirSync(source);
  git(source, 'init', '-q', '-b', 'main');
  git(source, 'config', '--local', 'core.autocrlf', 'false');
  git(source, 'config', '--local', 'user.name', 'Working Author');
  git(source, 'config', '--local', 'user.email', 'working@example.com');
  const put = (path: string, data: string) => writeFileSync(join(source, path), data);
  const commit = (message: string) => {
    git(source, 'add', '-A');
    git(source, 'commit', '-qm', message);
    return git(source, 'rev-parse', 'HEAD');
  };
  const setVersion = (value:string) => put('package.json',JSON.stringify({name:'crucible',version:value,repository:{url:origin}}));
  setVersion(version);
  put('CHANGELOG.md', '# Changelog\n\n## '+version+'\n\n'+changelogSection+'\n\n## 5.4.2\n\n'+changelogSection+'\n');
  put('README.md', 'first release\n');
  const previous = commit('First release');
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(root, 'clone', '-q', bare, target);
  git(target, 'remote', 'set-url', 'origin', origin);
  git(target, 'config', '--local', 'core.autocrlf', 'false');
  git(target, 'config', '--local', 'user.name', 'Public Author');
  git(target, 'config', '--local', 'user.email', 'publisher@example.com');
  writeFileSync(join(target, 'README.md'), 'first release\n');
  if (published) {
    writeFileSync(join(target, 'stale.txt'), 'delete this\n');
    writeFileSync(join(target, 'PUBLISHED'), previous+' 2024-01-01\n');
  }
  git(target, 'add', '-A');
  git(target, 'commit', '-qm', 'Published baseline');
  git(target, 'push', '-qu', 'origin', 'main');
  const clock = join(root, 'clock.mjs');
  const setClock = (time:string) => writeFileSync(clock, `
    import {mock} from 'node:test';
    mock.timers.enable({apis:['Date'],now:new Date(${JSON.stringify(time)})});
  `);
  const publishFrom = (cwd:string, ref:string, ...options:string[]) => spawnSync(process.execPath, [
    ...(existsSync(clock) ? ['--import', pathToFileURL(clock).href] : []), script, ref, '--public', target, ...options,
  ], {
    cwd, encoding:'utf8', timeout:20_000, env:{...process.env, GIT_ALLOW_PROTOCOL:'file',
      PATH:fakeBin+delimiter+process.env.PATH, FAKE_GH_LOG:log, FAKE_GH_REMOTE:bare, CRUCIBLE_PUBLIC_DENYLIST:denylist,
      FAKE_GH_AUTO_CI:String(options.includes('--merge')),
      TEMP:temporary, TMP:temporary, TMPDIR:temporary,
      GIT_AUTHOR_EMAIL:'ambient@example.org', GIT_COMMITTER_EMAIL:'ambient@example.org'},
  });
  const publish = (ref:string, ...options:string[]) => publishFrom(source, ref, ...options);
  return {source, target, bare, log, put, setVersion, commit, publish, publishFrom, temporary, checks, ci, setClock,
    prepareHotfix:()=>git(bare,'tag','v5.4.2','main')};
}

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
  assert.match(result.stdout,/--base canary/);
  assert.match(result.stdout,/gh release create v5\.4\.3-canary\.\d{8} .*--prerelease --latest=false/);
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

test('publishes a canary without changing main and refuses another canary on the same UTC day', t => {
  const f = fixture(t);
  const main = git(f.bare,'rev-parse','main');
  f.put('feature.txt','first\n');
  const first = f.commit('Improve a fixture');
  const result = f.publish(first,'--channel','canary','--merge');
  assert.equal(result.status,0,result.stderr);
  const daily = git(f.bare,'tag','--list');
  assert.match(daily,/^v5\.4\.3-canary\.\d{8}$/);
  assert.equal(git(f.bare,'rev-parse',daily+'^{commit}'),git(f.bare,'rev-parse','canary'));
  assert.equal(git(f.bare,'rev-parse','main'),main);
  const calls = readFileSync(f.log,'utf8').replaceAll('\r','');
  assert.ok(calls.includes('--notes\nCrucible 5.4.3 canary (pre-release of 5.4.3)\n\n## Changelog\n\n'+
    changelogSection+'\n--prerelease\n--latest=false\n'),calls);
  f.setVersion('5.4.4');
  f.put('CHANGELOG.md','# Changelog\n\n## 5.4.4\n\n'+changelogSection+'\n');
  const duplicate = f.publish(f.commit('Try another build'),'--channel','canary','--merge');
  assert.equal(duplicate.status,1,duplicate.stderr);
  assert.match(duplicate.stderr,/Canary .*already exists/);
  assert.ok(duplicate.stderr.includes(daily),duplicate.stderr);
});

test('urgent canary requires a one-line reason, the canary channel and a tag for today on origin', t => {
  const f = fixture(t);
  f.setClock('2026-12-31T23:30:00Z');
  f.put('feature.txt','urgent\n');
  const next = f.commit('Fix a fixture');
  const tag = 'v5.4.3-canary.20261231';
  git(f.target,'tag',tag,'main');
  const remote = git(f.bare,'show-ref');
  const stable = f.publish(next,'--dry-run','--urgent-canary','Fix a regression');
  assert.equal(stable.status,1,stable.stderr);
  assert.match(stable.stderr,/--urgent-canary requires --channel canary/);
  for (const reason of [[], ['   '], ['First line\nSecond line'], ['--merge']]) {
    const invalid = f.publish(next,'--channel','canary','--dry-run','--urgent-canary',...reason);
    assert.equal(invalid.status,1,invalid.stderr);
    assert.match(invalid.stderr,/--urgent-canary.*one nonempty line/);
  }
  const missing = f.publish(next,'--channel','canary','--urgent-canary','Fix a regression');
  assert.equal(missing.status,1,missing.stderr);
  assert.match(missing.stderr,/--urgent-canary requires a canary for 2026-12-31 on origin/);
  assert.equal(git(f.bare,'show-ref'),remote);
  git(f.bare,'tag',tag,'main');
  const rejected = f.publish(next,'--channel','canary','--urgent-canary','Fix '+denied,'--dry-run');
  assert.equal(rejected.status,1,rejected.stderr);
  assert.match(rejected.stderr,/release-notes.*private-denylist/);
  assert.equal(existsSync(f.log),false);
  assert.deepEqual(readdirSync(f.temporary),[]);
});

test('urgent canary uses tomorrow in UTC and keeps that date when tagging after CI', t => {
  const f = fixture(t);
  f.setClock('2026-12-31T23:30:00Z');
  f.put('feature.txt','first\n');
  const first = f.commit('Prepare a canary');
  const ordinary = f.publish(first,'--channel','canary','--merge');
  assert.equal(ordinary.status,0,ordinary.stderr);
  const daily = 'v5.4.3-canary.20261231', early = 'v5.4.3-canary.20270101';
  assert.equal(git(f.bare,'tag','--list'),daily);

  const reason = 'Fix the startup regression';
  const options = ['--channel','canary','--urgent-canary',reason];
  const wrongDate = f.publish(first,...options,'--tag');
  assert.equal(wrongDate.status,1,wrongDate.stderr);
  assert.match(wrongDate.stderr,/dated 2026-12-31.*requires 2027-01-01/);

  f.put('feature.txt','urgent\n');
  const next = f.commit('Fix a regression');
  writeFileSync(f.log+'.missing-ci','');
  const pending = f.publish(next,...options,'--merge');
  assert.equal(pending.status,1,pending.stderr);
  assert.match(pending.stderr,/No CI .*run.*origin\/canary.*Rerun with --tag/);
  const merged = git(f.bare,'rev-parse','canary');
  assert.equal(git(f.bare,'show',merged+':PUBLISHED'),next+' 2027-01-01');
  assert.equal(git(f.bare,'rev-parse','refs/heads/release/canary/20270101'),merged);
  assert.equal(git(f.bare,'tag','--list'),daily);

  f.ci('canary',merged);
  const released = f.publish(next,...options,'--tag','--json','--message','Ready for canary');
  assert.equal(released.status,0,released.stderr+released.stdout);
  assert.equal(JSON.parse(released.stdout).tag,early);
  assert.equal(git(f.bare,'rev-parse',early+'^{commit}'),merged);
  const calls = readFileSync(f.log,'utf8').replaceAll('\r','');
  assert.ok(calls.includes('--head\nrelease/canary/20270101\n--title\nCrucible '+early.slice(1)+'\n--body-file\n'),calls);
  assert.ok(calls.includes('release\ncreate\n'+early+'\n--verify-tag\n--title\nCrucible '+early.slice(1)+
    '\n--notes\nReady for canary\n\nUrgent canary, published a day early: '+reason+'\n\n## Changelog\n\n'+
    changelogSection+'\n--prerelease\n--latest=false\n'),calls);

  f.setVersion('5.4.4');
  const later = f.commit('Prepare the next canary');
  const taken = /Canary for 2027-01-01 already exists on origin as v5\.4\.3-canary\.20270101/;
  const duplicate = f.publish(later,...options);
  assert.equal(duplicate.status,1,duplicate.stderr);
  assert.match(duplicate.stderr,taken);
  f.setClock('2027-01-01T04:00:00Z');
  const nextDay = f.publish(later,'--channel','canary');
  assert.equal(nextDay.status,1,nextDay.stderr);
  assert.match(nextDay.stderr,taken);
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
  assert.match(log, /pr\ncreate\n--base\ncanary\n/);
  assert.match(log, /pr\nview\n[^\n]+\n--json\n[^\n]+\npr\nmerge\n[^\n]+\n--squash\n--match-head-commit\n/);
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
  assert.doesNotMatch(readFileSync(f.log,'utf8').replaceAll('\r',''),/pr\nmerge\n/);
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

test('stable can promote the exact aged canary and waits for required pull request checks', t => {
  const f = fixture(t);
  f.put('feature.txt','first\n');
  const next = f.commit('Improve a fixture');
  const before = git(f.bare,'rev-parse','main');
  const missing = f.publish(next,'--channel','stable','--merge');
  assert.equal(missing.status,1,missing.stderr);
  assert.match(missing.stderr,/requires the same tree in a published canary/);
  assert.equal(git(f.bare,'rev-parse','main'),before);
  const canary = f.publish(next,'--channel','canary','--merge');
  assert.equal(canary.status,0,canary.stderr);
  git(f.target,'switch','main');
  const stable = f.publish(next,'--channel','stable','--merge');
  assert.equal(stable.status,0,stable.stderr);
  assert.equal(git(f.bare,'rev-parse',tag+'^{commit}'),git(f.bare,'rev-parse','main'));
  const calls = readFileSync(f.log,'utf8').replaceAll('\r','');
  assert.match(calls,/release\nview\nv5\.4\.3-canary\.\d{8}/);
  assert.match(calls,/pr\nchecks\n[^\n]+\n--required\n--watch\npr\nchecks\n[^\n]+\n--required\n--json\nname,bucket\npr\nmerge/);
  assert.doesNotMatch(calls,/--admin/);
});

test('a failed required check keeps the stable branch and release tag unchanged', t => {
  const f = fixture(t);
  f.prepareHotfix();
  f.put('feature.txt','first\n');
  const before = git(f.bare,'rev-parse','main');
  writeFileSync(f.log+'.failed','');
  const result = f.publish(f.commit('Fix installer'),'--merge','--hotfix','install');
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/gh pr failed/);
  assert.equal(git(f.bare,'rev-parse','main'),before);
  assert.equal(git(f.bare,'tag','--list'),'v5.4.2');
});

test('merge leaves an untagged commit when its push run has yet to start', t => {
  const f = fixture(t);
  f.prepareHotfix();
  f.put('feature.txt', 'new\n');
  const next = f.commit('Fix installer');
  writeFileSync(f.log+'.missing-ci', '');
  const result = f.publish(next, '--merge', '--hotfix', 'install');
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /no CI .*run.*origin\/main.*rerun with --tag/i);
  const merged = git(f.bare, 'rev-parse', 'main');
  assert.ok(result.stderr.includes(merged), result.stderr);
  assert.equal(git(f.bare, 'tag', '--list'), 'v5.4.2');
  assert.doesNotMatch(readFileSync(f.log, 'utf8').replaceAll('\r', ''), /release\ncreate\n/);
});

test('a canary cannot merge without the aggregate required check', t => {
  const f = fixture(t);
  f.put('feature.txt','first\n');
  const before = git(f.bare,'rev-parse','main');
  f.checks(['check','install','upgrade']);
  const result = f.publish(f.commit('Prepare a canary'),'--channel','canary','--merge');
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/required check named ci/);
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

test('scans changelog-derived release notes even when the changelog file has an exception', t => {
  const f = fixture(t);
  f.prepareHotfix();
  f.put('CHANGELOG.md','# Changelog\n\n## '+version+'\n\n'+changelogSection+'\n- '+denied+'\n');
  f.put('public-scan-allowlist.json',JSON.stringify([
    {path:'CHANGELOG.md',pattern:'^[m]ock-internal-label$',reason:'Permit this term in the changelog file only'},
  ]));
  const result = f.publish(f.commit('Prepare a release'),'--merge','--hotfix','install');
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/release-notes:\d+: private-denylist/);
  assert.equal(git(f.bare,'tag','--list'),'v5.4.2');
  const calls = existsSync(f.log) ? readFileSync(f.log,'utf8').replaceAll('\r','') : '';
  assert.doesNotMatch(calls,/release\ncreate\n/);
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
  f.prepareHotfix();
  f.put('feature.txt', 'new\n');
  const next = f.commit('Publishable feature');
  const before = git(f.target, 'show-ref');
  const remote = git(f.bare, 'show-ref');
  const result = f.publish(next, '--dry-run', '--merge', '--hotfix', 'install', '--message', 'Ready to share');
  assert.equal(result.status, 0, result.stderr);
  for (const command of ['archive', 'switch', 'push', 'pr create', 'pr merge', '--ff-only']) {
    assert.ok(result.stdout.includes(command), result.stdout);
  }
  assert.match(result.stdout, /--title "Crucible 5\.4\.3"/);
  assert.match(result.stdout, /Would run .*git .* tag .* v5\.4\.3 .*merged-commit/);
  assert.ok(result.stdout.includes('gh release create v5.4.3 --verify-tag --title "Crucible 5.4.3" --notes '+
    JSON.stringify('Ready to share\n\n## Changelog\n\n'+changelogSection)), result.stdout);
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
  const result = f.publish(next, '--merge', '--hotfix', 'install', '--message', 'Ready to share');
  assert.equal(result.status, 0, result.stderr);
  const commands = readFileSync(f.log, 'utf8').replaceAll('\r','');
  assert.match(commands, /pr\nmerge\n[^\n]+\n--squash\n--match-head-commit\n/);
  assert.ok(commands.includes('release\ncreate\nv5.4.3\n--verify-tag\n--title\nCrucible 5.4.3\n--notes\n'+
    'Ready to share\n\n## Changelog\n\n'+changelogSection+'\n--latest\n'), commands);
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
  assert.ok(plan.stdout.includes('--notes '+JSON.stringify(notes)), plan.stdout);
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
  const result = f.publish(next, '--tag','--hotfix','install');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(f.bare, 'cat-file', '-t', 'refs/tags/'+tag), 'tag');
  assert.equal(git(f.bare, 'rev-parse', 'refs/tags/'+tag+'^{commit}'), merged);
  const calls = readFileSync(f.log, 'utf8').slice(log.length).replaceAll('\r', '');
  assert.ok(calls.includes('--workflow\nci.yml\n--branch\nmain\n--commit\n'+merged+'\n--event\npush\n'), calls);
  assert.doesNotMatch(calls, /pr\n(?:list|checks)\n/);
  assert.ok(calls.includes('--notes\n'+notes+'\n--latest\n'), calls);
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
  assert.doesNotMatch(readFileSync(f.log, 'utf8').replaceAll('\r', ''), /release\ncreate\n/);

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
  assert.doesNotMatch(calls, /pr\n(?:list|checks)\n/);
  assert.ok(calls.includes('--notes\nReady for canary\n\n## Changelog\n\n'+
    changelogSection+'\n--prerelease\n--latest=false\n'), calls);
});
