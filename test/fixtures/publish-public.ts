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
    */releases/tags/*)
      prerelease=true; if [ -f "$FAKE_GH_LOG.stable-release" ]; then prerelease=false; fi
      printf '{"tagName":"%s","isDraft":false,"isPrerelease":%s,"publishedAt":"2024-01-01T00:00:00Z"}\\n' "\${2##*/releases/tags/}" "$prerelease" ;;
    */actions/workflows/ci.yml/runs*)
      if [ -f "$FAKE_GH_LOG.passed-runs" ]; then cat "$FAKE_GH_LOG.passed-runs"; else printf '{"workflow_runs":[]}\\n'; fi ;;
    */actions/runs/*/jobs*) cat "$FAKE_GH_LOG.jobs" ;;
    */actions/runs/*/rerun)
      if [ -f "$FAKE_GH_LOG.passed-runs.rerun" ]; then mv "$FAKE_GH_LOG.passed-runs.rerun" "$FAKE_GH_LOG.passed-runs"; fi ;;
    */releases\\?*) printf '[]\\n' ;;
    */pulls\\?*) if [ -f "$FAKE_GH_LOG.open-pulls" ]; then cat "$FAKE_GH_LOG.open-pulls"; else printf '[]\\n'; fi ;;
    */actions/runs/*/artifacts*)
      if [ -f "$FAKE_GH_LOG.artifacts-failed" ]; then echo 'HTTP 500: Server Error' >&2; exit 1; fi
      if [ -f "$FAKE_GH_LOG.artifacts" ]; then cat "$FAKE_GH_LOG.artifacts"; else printf '{"artifacts":[]}\\n'; fi ;;
    */actions/runs/*) printf '{"run_attempt":2,"status":"completed"}\\n' ;;
    */actions/runs*)
      if [ -f "$FAKE_GH_LOG.workflow-runs" ]; then cat "$FAKE_GH_LOG.workflow-runs"; else printf '[]\\n'; fi ;;
    */releases)
      if [ -f "$FAKE_GH_LOG.release-failed" ]; then exit 1; fi
      for arg in "$@"; do case "$arg" in tag_name=*) tag=\${arg#tag_name=} ;; esac; done
      git --git-dir "$FAKE_GH_REMOTE" rev-parse --verify "refs/tags/$tag^{tag}" ;;
    */pulls)
      for arg in "$@"; do
        case "$arg" in
          base=*) printf '%s\\n' "\${arg#base=}" > "$FAKE_GH_LOG.base" ;;
          head=*) printf '%s\\n' "\${arg#head=}" > "$FAKE_GH_LOG.branch" ;;
        esac
      done
      printf '%s\\n' '${fakePr}' ;;
    */check-runs*)
      if [ -f "$FAKE_GH_LOG.checks-late" ]; then rm "$FAKE_GH_LOG.checks-late"; printf '[]\\n'; exit 0; fi
      if [ -f "$FAKE_GH_LOG.retarget" ]; then printf 'main' > "$FAKE_GH_LOG.base"; fi
      if [ -f "$FAKE_GH_LOG.failed" ]; then printf '[{"name":"ci","bucket":"fail"}]\\n'; else cat "$FAKE_GH_LOG.checks"; fi ;;
    */pulls/*/merge)
      if [ -f "$FAKE_GH_LOG.merge-late" ]; then
        # A commit named in the file lands on main while GitHub is not ready.
        moved=$(cat "$FAKE_GH_LOG.merge-late"); rm "$FAKE_GH_LOG.merge-late"
        if [ -n "$moved" ]; then git --git-dir "$FAKE_GH_REMOTE" update-ref refs/heads/main "$moved"; fi
        echo 'HTTP 405: Not mergeable yet' >&2; exit 1
      fi
      subject=$(cat "$FAKE_GH_LOG.branch")
      base="refs/heads/$(cat "$FAKE_GH_LOG.base")"
      merged=$(git --git-dir "$FAKE_GH_REMOTE" -c user.name=Fixture -c user.email=fixture@example.invalid commit-tree "refs/heads/$subject^{tree}" -p "$base" -m Squashed) || exit
      git --git-dir "$FAKE_GH_REMOTE" update-ref "$base" "$merged" ;;
    */pulls/*)
      base=$(cat "$FAKE_GH_LOG.base")
      head=$(git --git-dir "$FAKE_GH_REMOTE" rev-parse "refs/heads/$(cat "$FAKE_GH_LOG.branch")")
      printf '{"baseRefName":"%s","headRefOid":"%s","state":"OPEN"}\\n' "$base" "$head"
      if [ -f "$FAKE_GH_LOG.advance" ]; then
        git --git-dir "$FAKE_GH_REMOTE" update-ref refs/heads/canary "$(cat "$FAKE_GH_LOG.advance")"
      fi ;;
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
      var releaseAt = args[1].IndexOf("/releases/tags/");
      if (releaseAt >= 0) {
        Console.WriteLine("{\\"tagName\\":\\"" + args[1].Substring(releaseAt + "/releases/tags/".Length) +
          "\\",\\"isDraft\\":false,\\"isPrerelease\\":" + (File.Exists(log + ".stable-release") ? "false" : "true") +
          ",\\"publishedAt\\":\\"2024-01-01T00:00:00Z\\"}");
        return 0;
      }
      if (args[1].Contains("/actions/workflows/ci.yml/runs")) {
        Console.WriteLine(File.Exists(log + ".passed-runs") ? File.ReadAllText(log + ".passed-runs") : "{\\"workflow_runs\\":[]}");
        return 0;
      }
      if (args[1].Contains("/actions/runs/") && args[1].Contains("/jobs")) {
        Console.WriteLine(File.ReadAllText(log + ".jobs"));
        return 0;
      }
      if (args[1].Contains("/actions/runs/") && args[1].EndsWith("/rerun")) {
        if (File.Exists(log + ".passed-runs.rerun")) File.Copy(log + ".passed-runs.rerun", log + ".passed-runs", true);
        return 0;
      }
      if (args[1].Contains("/releases?")) { Console.WriteLine("[]"); return 0; }
      if (args[1].Contains("/pulls?")) {
        Console.WriteLine(File.Exists(log + ".open-pulls") ? File.ReadAllText(log + ".open-pulls") : "[]");
        return 0;
      }
      if (args[1].Contains("/actions/runs/") && args[1].Contains("/artifacts")) {
        if (File.Exists(log + ".artifacts-failed")) { Console.Error.WriteLine("HTTP 500: Server Error"); return 1; }
        Console.WriteLine(File.Exists(log + ".artifacts") ? File.ReadAllText(log + ".artifacts") : "{\\"artifacts\\":[]}");
        return 0;
      }
      if (args[1].Contains("/actions/runs/")) { Console.WriteLine("{\\"run_attempt\\":2,\\"status\\":\\"completed\\"}"); return 0; }
      if (args[1].Contains("/actions/runs")) {
        Console.WriteLine(File.Exists(log + ".workflow-runs") ? File.ReadAllText(log + ".workflow-runs") : "[]");
        return 0;
      }
      if (args[1].EndsWith("/releases")) {
        if (File.Exists(log + ".release-failed")) return 1;
        Git("rev-parse --verify refs/tags/" + Field(args, "tag_name=") + "^{tag}");
        return 0;
      }
      if (args[1].EndsWith("/pulls")) {
        File.WriteAllText(log + ".branch", Field(args, "head="));
        File.WriteAllText(log + ".base", Field(args, "base="));
        Console.WriteLine("${fakePr}");
        return 0;
      }
      if (args[1].Contains("/check-runs")) {
        if (File.Exists(log + ".checks-late")) {
          File.Delete(log + ".checks-late");
          Console.WriteLine("[]");
          return 0;
        }
        if (File.Exists(log + ".retarget")) File.WriteAllText(log + ".base", "main");
        Console.WriteLine(File.Exists(log + ".failed") ? "[{\\"name\\":\\"ci\\",\\"bucket\\":\\"fail\\"}]" : File.ReadAllText(log + ".checks"));
        return 0;
      }
      if (args[1].Contains("/pulls/") && args[1].EndsWith("/merge")) {
        if (File.Exists(log + ".merge-late")) {
          var moved = File.ReadAllText(log + ".merge-late");
          File.Delete(log + ".merge-late");
          if (moved != "") Git("update-ref refs/heads/main " + moved);
          Console.Error.WriteLine("HTTP 405: Not mergeable yet");
          return 1;
        }
        var branch = "refs/heads/" + File.ReadAllText(log + ".branch");
        var parent = "refs/heads/" + File.ReadAllText(log + ".base");
        var merged = Git("-c user.name=Fixture -c user.email=fixture@example.invalid commit-tree " + branch + "^{tree} -p " + parent + " -m Squashed");
        Git("update-ref " + parent + " " + merged);
        return 0;
      }
      if (args[1].Contains("/pulls/")) {
        var branchName = File.ReadAllText(log + ".base");
        var head = Git("rev-parse refs/heads/" + File.ReadAllText(log + ".branch"));
        Console.WriteLine("{\\"baseRefName\\":\\"" + branchName + "\\",\\"headRefOid\\":\\"" + head + "\\",\\"state\\":\\"OPEN\\"}");
        if (File.Exists(log + ".advance")) Git("update-ref refs/heads/canary " + File.ReadAllText(log + ".advance"));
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
    return 2;
  }
  static string Field(string[] args, string prefix) {
    foreach (var arg in args) if (arg.StartsWith(prefix)) return arg.Substring(prefix.Length);
    return "";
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
  const ci = (branch: string, commit: string, status = 'completed', conclusion = 'success', watched = false, attempt = 1) => {
    writeFileSync(log+'.ci.'+branch+'.'+commit+(watched ? '.watched' : ''), JSON.stringify([{
      attempt, databaseId: 620, event: 'push', headBranch: branch, headSha: commit, status, conclusion,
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
  const put = (path: string, data: string) => {
    mkdirSync(dirname(join(source, path)), {recursive: true});
    writeFileSync(join(source, path), data);
  };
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
  const run = (cwd:string, environment:NodeJS.ProcessEnv, ref:string, options:string[]) => spawnSync(process.execPath, [
    ...(existsSync(clock) ? ['--import', pathToFileURL(clock).href] : []), script, ref, '--public', target, ...options,
  ], {
    cwd, encoding:'utf8', timeout:60_000, env:{...process.env, GIT_ALLOW_PROTOCOL:'file',
      PATH:fakeBin+delimiter+process.env.PATH, FAKE_GH_LOG:log, FAKE_GH_REMOTE:bare, CRUCIBLE_PUBLIC_DENYLIST:denylist,
      CRUCIBLE_STATE:root,
      FAKE_GH_AUTO_CI:String(options.includes('--merge')),
      TEMP:temporary, TMP:temporary, TMPDIR:temporary,
      GIT_AUTHOR_EMAIL:'ambient@example.org', GIT_COMMITTER_EMAIL:'ambient@example.org', ...environment},
  });
  const publishFrom = (cwd:string, ref:string, ...options:string[]) => run(cwd, {}, ref, options);
  const publish = (ref:string, ...options:string[]) => publishFrom(source, ref, ...options);
  const publishWith = (environment:NodeJS.ProcessEnv, ref:string, ...options:string[]) => run(source, environment, ref, options);
  return {source, target, bare, log, put, setVersion, commit, publish, publishFrom, publishWith, temporary, denylist, checks, ci, setClock, smokeDelivery, smokeFile,
    prepareHotfix:()=>git(bare,'tag','v5.4.2','main')};
}
