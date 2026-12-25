// The first job of ci.yml: finds the CI run that already passed every test on the files of this commit, so that the
// run skips its test jobs and points to that pass. A release goes through several commits with the same files (the CI
// export, `next`, the release pull request, `main`), and tests its files once. Tests repeat when a
// public release came out since that pass or the pass is over 24 hours old. When the lookup itself fails, the tests run.
// It lives in .github/ because a CI export takes that folder from its base: a candidate never decides whether it is tested.
import {execFileSync} from 'node:child_process';
import {appendFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const ciWorkflow = '.github/workflows/ci.yml';
const marker = 'PUBLISHED';
const maxAgeMs = 24 * 3600_000;
// GitHub allows a rerun for 30 days, and a run keeps its creation time then.
const rerunWindowMs = 30 * 24 * 3600_000;
const legsFailedArtifact = 'windows-legs-failed';
// Only these branches hold commits with a PUBLISHED marker, whose date can differ between two commits of one release.
const markedBranches = ['next', 'main', 'canary'];

/** The tree of `commit` without its root PUBLISHED marker, which is also the tree of a CI export of the same private commit. */
export function unmarkedTree(git, commit) {
  const rows = git(['ls-tree', '-z', commit]).split('\0').filter(row => row && row.slice(row.indexOf('\t') + 1) !== marker);
  return git(['mktree', '-z', '--missing'], {input: rows.map(row => row + '\0').join('')}).trim();
}

const rootEntries = rows => rows.filter(row => !row.endsWith('\t'+marker)).sort().join('\n');

/**
 * The newest CI run that ran and passed every job on the files of `commit`, or undefined. Pull request runs never count,
 * because a fork can change what they run. A run that itself skipped its tests does not count either: the evidence is
 * always the run that did the testing.
 */
export function passedRun({git, github, commit, now = Date.now()}) {
  const tree = unmarkedTree(git, commit);
  const local = rootEntries(git(['ls-tree', '-z', commit]).split('\0').filter(Boolean));
  const since = new Date(now - rerunWindowMs).toISOString().slice(0, 19)+'Z';
  // Newest first, and the first usable run ends the search.
  function* candidates() {
    for (let page = 1; ; page++) {
      const runs = github('actions/workflows/ci.yml/runs?event=push&status=success&per_page=100&created=%3E%3D'+since+'&page='+page).workflow_runs;
      yield* runs;
      if (runs.length < 100) return;
    }
  }
  const holdsTree = name => {
    const remote = github('git/trees/'+name);
    return !remote.truncated && rootEntries(remote.tree.map(({mode, type, sha, path}) => `${mode} ${type} ${sha}\t${path}`)) === local;
  };
  const sameFiles = run => run.head_commit?.tree_id === tree ||
    (markedBranches.includes(run.head_branch) && !!run.head_commit?.tree_id && holdsTree(run.head_commit.tree_id));
  const own = 'v'+JSON.parse(git(['show', commit+':package.json'])).version;
  // The upgrade job installs the newest published releases, so a release published since a pass needs a new run. The
  // stable release of these very files does not: a release then never invalidates its own pass.
  const newestRelease = () => Math.max(0, ...github('releases?per_page=100')
    .filter(release => !release.draft && !(release.tag_name === own && holdsTree(own))).map(release => Date.parse(release.published_at)));
  let released;
  for (const run of candidates()) {
    // The last attempt started before the pass could count: skip it without asking for its jobs.
    if (Date.parse(run.run_started_at) <= now - maxAgeMs) continue;
    if (run.path?.split('@')[0] !== ciWorkflow || run.event !== 'push' || run.status !== 'completed' || run.conclusion !== 'success') continue;
    if (!sameFiles(run)) continue;
    // `fast` runs on manual dispatch only. A rerun lists the jobs it kept with their first start time.
    const jobs = github('actions/runs/'+run.id+'/jobs?per_page=100').jobs.filter(job => job.name !== 'fast');
    const upgrade = jobs.find(job => job.name === 'upgrade');
    if (!upgrade || jobs.some(job => job.conclusion !== 'success')) continue;
    const tested = Math.min(...jobs.map(job => Date.parse(job.started_at)));
    if (!(tested > now - maxAgeMs)) continue;
    released ??= newestRelease();
    if (!(released < tested)) continue;
    const artifacts = github('actions/runs/'+run.id+'/artifacts?per_page=100').artifacts;
    // GitHub lists the artifacts of every attempt. Only those of the upgrade job that counts matter: a rerun of the failed
    // jobs keeps that job from an earlier attempt, and a full rerun replaces it.
    if (artifacts.some(artifact => artifact.name.startsWith(legsFailedArtifact) &&
      !(Date.parse(artifact.created_at) < Date.parse(upgrade.started_at)))) continue;
    return run;
  }
}

function cli() {
  const {GITHUB_REPOSITORY: repository, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary} = process.env;
  const git = (args, {input} = {}) => execFileSync('git', args, {encoding: 'utf8', input});
  const github = path => JSON.parse(execFileSync('gh', ['api', 'repos/'+repository+'/'+path], {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024}));
  let run;
  try { run = passedRun({git, github, commit: 'HEAD'}); }
  catch (error) {
    console.log('::warning::Could not look for an earlier passed run, so every test runs. '+String(error.message).split('\n', 1)[0]);
    return;
  }
  const note = run ? `Tests skipped: [CI run ${run.id}](${run.html_url}) passed all of them on the same files.` :
    'No usable earlier pass on the same files, so every test runs.';
  console.log(note);
  if (summary) appendFileSync(summary, note+'\n');
  if (run) appendFileSync(output, 'run='+run.id+'\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) cli();
