import {execFileSync, spawnSync} from 'node:child_process';
import {appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, dirname, join} from 'node:path';
import {after, before, type TestContext} from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';

const script = fileURLToPath(new URL('../../scripts/publish-public.mjs', import.meta.url));
const fakeBin = mkdtempSync(join(tmpdir(), 'public-gh-'));
export const fakePr = 'https://example.test/public/pull/42';
export const denied = 'mock-internal-label';
export const version = '5.4.3';
export const tag = 'v'+version;
export const changelogSection = [
  '### What changed', '', '- A **fixture** release.', '',
  '### What to do after updating', '', '- Check the fixture. <!-- doctor: steering-documents -->',
].join('\n');
export const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {cwd, encoding: 'utf8', stdio: 'pipe'}).trim();

before(() => {
  if (process.platform !== 'win32') {
    writeFileSync(join(fakeBin, 'gh'), `#!/bin/sh
printf '%s\\n' "$@" >> "$FAKE_GH_LOG"
if [ "$1" = api ]; then
  case "$2" in
    */git/ref/tags/*)
      tag=\${2##*/git/ref/tags/}
      if [ -f "$FAKE_GH_LOG.tag-late" ]; then rm "$FAKE_GH_LOG.tag-late"; echo 'HTTP 404: Not Found' >&2; exit 1; fi
      if ! git --git-dir "$FAKE_GH_REMOTE" rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
        echo 'HTTP 404: Not Found' >&2; exit 1
      fi
      printf 'refs/tags/%s\\n' "$tag" ;;
    *)
      if [ -f "$FAKE_GH_LOG.protected" ]; then printf 'true\\n'; else printf 'false\\n'; fi ;;
  esac
elif [ "$1" = run ] && [ "$2" = list ]; then
  branch=
  while [ "$1" != --commit ]; do
    if [ "$1" = --branch ]; then branch=$2; fi
    shift
  done
  sha=$2
  if [ -n "$branch" ]; then
    file="$FAKE_GH_LOG.ci.$branch.$sha"
  else
    set -- "$FAKE_GH_LOG".ci.*."$sha"
    file=$1
  fi
  if [ -f "$FAKE_GH_LOG.advance-on-run" ]; then
    git --git-dir "$FAKE_GH_REMOTE" update-ref refs/heads/canary "$(cat "$FAKE_GH_LOG.advance-on-run")"
  fi
  if [ -f "$file" ]; then
    cat "$file"
  elif [ -z "$branch" ]; then
    printf '[]\\n'
  elif [ "$FAKE_GH_AUTO_CI" = true ] && [ ! -f "$FAKE_GH_LOG.missing-ci" ]; then
    printf '[{"databaseId":620,"event":"push","headBranch":"%s","headSha":"%s","status":"completed","conclusion":"success","url":"https://example.test/public/actions/runs/620"}]\\n' "$branch" "$sha"
  else
    printf '[]\\n'
  fi
elif [ "$1" = run ] && [ "$2" = watch ]; then
  for file in "$FAKE_GH_LOG".ci.*.watched; do [ -f "$file" ] || continue; cp "$file" "\${file%.watched}" || exit; done
elif [ "$1" = release ] && [ "$2" = view ]; then
  printf '{"tagName":"%s","isDraft":false,"isPrerelease":true,"publishedAt":"2024-01-01T00:00:00Z"}\\n' "$3"
elif [ "$1" = release ] && [ "$2" = create ]; then
  if [ -f "$FAKE_GH_LOG.release-failed" ]; then exit 1; fi
  git --git-dir "$FAKE_GH_REMOTE" rev-parse --verify "refs/tags/$3^{tag}"
elif [ "$2" = checks ]; then
  case " $* " in
    *" --watch "*)
      if [ -f "$FAKE_GH_LOG.retarget" ]; then printf 'main' > "$FAKE_GH_LOG.base"; fi
      if [ -f "$FAKE_GH_LOG.failed" ]; then exit 1; fi ;;
    *)
      if [ -f "$FAKE_GH_LOG.checks-late" ]; then
        rm "$FAKE_GH_LOG.checks-late"; echo "no checks reported on the 'release' branch" >&2; exit 1
      fi
      cat "$FAKE_GH_LOG.checks" ;;
  esac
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
      var tagAt = args[1].IndexOf("/git/ref/tags/");
      if (tagAt >= 0) {
        var tagName = args[1].Substring(tagAt + "/git/ref/tags/".Length);
        if (File.Exists(log + ".tag-late")) {
          File.Delete(log + ".tag-late");
          Console.Error.WriteLine("HTTP 404: Not Found");
          return 1;
        }
        try { Git("rev-parse --verify --quiet refs/tags/" + tagName); }
        catch (Exception) { Console.Error.WriteLine("HTTP 404: Not Found"); return 1; }
        Console.WriteLine("refs/tags/" + tagName);
        return 0;
      }
      Console.WriteLine(File.Exists(log + ".protected") ? "true" : "false");
      return 0;
    }
    if (args[0] == "run" && args[1] == "list") {
      var branchIndex = Array.IndexOf(args, "--branch");
      var headBranch = branchIndex < 0 ? "" : args[branchIndex + 1];
      var headSha = args[Array.IndexOf(args, "--commit") + 1];
      var file = log + ".ci." + headBranch + "." + headSha;
      if (File.Exists(log + ".advance-on-run")) Git("update-ref refs/heads/canary " + File.ReadAllText(log + ".advance-on-run"));
      if (branchIndex < 0) {
        var matches = Directory.GetFiles(Path.GetDirectoryName(log), Path.GetFileName(log) + ".ci.*." + headSha);
        Console.WriteLine(matches.Length == 0 ? "[]" : File.ReadAllText(matches[0]));
      } else if (File.Exists(file)) Console.WriteLine(File.ReadAllText(file));
      else if (Environment.GetEnvironmentVariable("FAKE_GH_AUTO_CI") == "true" && !File.Exists(log + ".missing-ci"))
        Console.WriteLine("[{\\"databaseId\\":620,\\"event\\":\\"push\\",\\"headBranch\\":\\"" + headBranch +
          "\\",\\"headSha\\":\\"" + headSha + "\\",\\"status\\":\\"completed\\",\\"conclusion\\":\\"success\\",\\"url\\":\\"https://example.test/public/actions/runs/620\\"}]");
      else Console.WriteLine("[]");
      return 0;
    }
    if (args[0] == "run" && args[1] == "watch") {
      foreach (var file in Directory.GetFiles(Path.GetDirectoryName(log), Path.GetFileName(log) + ".ci.*.watched"))
        File.Copy(file, file.Substring(0, file.Length - ".watched".Length), true);
      return 0;
    }
    if (args[0] == "release" && args[1] == "view") {
      Console.WriteLine("{\\"tagName\\":\\"" + args[2] + "\\",\\"isDraft\\":false,\\"isPrerelease\\":true,\\"publishedAt\\":\\"2024-01-01T00:00:00Z\\"}");
      return 0;
    }
    if (args[0] == "release" && args[1] == "create") {
      if (File.Exists(log + ".release-failed")) return 1;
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
      if (Array.IndexOf(args, "--watch") >= 0) {
        if (File.Exists(log + ".retarget")) File.WriteAllText(log + ".base", "main");
        return File.Exists(log + ".failed") ? 1 : 0;
      }
      if (File.Exists(log + ".checks-late")) {
        File.Delete(log + ".checks-late");
        Console.Error.WriteLine("no checks reported on the 'release' branch");
        return 1;
      }
      Console.WriteLine(File.ReadAllText(log + ".checks"));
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

export function fixture(t: TestContext, {published = true, smoke = true} = {}) {
  const root = mkdtempSync(join(tmpdir(), 'publish-public-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const source = join(root, 'working');
  const target = join(root, 'public clone');
  const bare = join(root, 'remote').replaceAll('\\', '/');
  const origin = '../remote';
  const log = join(root, 'gh.log');
  const smokeFile = join(root, 'release-smoke.jsonl');
  const smokeDelivery = (commit:string, crucibleFaults=0, at=new Date().toISOString()) => appendFileSync(smokeFile, JSON.stringify({
    commit, at, agents:{developer:'fixture'}, durationMs:10,
    status:crucibleFaults?'failed':'delivered', crucibleFaults,
  })+'\n');
  const checks = (names:(string|{name:string,bucket:string})[]) => writeFileSync(log+'.checks',
    JSON.stringify(names.map(check=>typeof check === 'string' ? {name:check,bucket:'pass'} : check)));
  checks(['ci']);
  const ci = (branch: string, commit: string, status = 'completed', conclusion = 'success', watched = false) => {
    writeFileSync(log+'.ci.'+branch+'.'+commit+(watched ? '.watched' : ''), JSON.stringify([{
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
    const revision = git(source, 'rev-parse', 'HEAD');
    if (smoke) smokeDelivery(revision);
    return revision;
  };
  const setVersion = (value:string) => put('package.json',JSON.stringify({name:'crucible',version:value,repository:{url:origin}}));
  setVersion(version);
  put('CHANGELOG.md', '# Changelog\n\n## '+version+'\n\n'+changelogSection+'\n\n## 5.4.2\n\n'+changelogSection+'\n');
  put('README.md', 'first release\n');
  const previous = commit('First release');
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(bare, 'config', '--local', 'user.name', 'Public Author');
  git(bare, 'config', '--local', 'user.email', 'publisher@example.com');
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
      CRUCIBLE_STATE:root,
      FAKE_GH_AUTO_CI:String(options.includes('--merge')),
      TEMP:temporary, TMP:temporary, TMPDIR:temporary,
      GIT_AUTHOR_EMAIL:'ambient@example.org', GIT_COMMITTER_EMAIL:'ambient@example.org'},
  });
  const publish = (ref:string, ...options:string[]) => publishFrom(source, ref, ...options);
  return {source, target, bare, log, put, setVersion, commit, publish, publishFrom, temporary, denylist, checks, ci, setClock, smokeDelivery, smokeFile,
    prepareHotfix:()=>git(bare,'tag','v5.4.2','main')};
}
