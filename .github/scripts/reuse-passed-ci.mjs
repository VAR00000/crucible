// The first job of ci.yml: finds the CI run that already passed every test on the files of this commit, so that the
// run skips its test jobs and points to that pass. A release goes through several commits with the same files (the CI
// export, `next`, the release pull request, `main`), and tests its files once. Tests repeat when a
// public release came out since that pass or the pass is over 24 hours old. When the lookup itself fails, the tests run.
// When only test files that nothing else uses differ from an earlier run, only those files and what failed there run again;
// everything else keeps the earlier result.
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
// A run that kept jobs of an earlier one names it in this artifact.
const carriedArtifact = 'carried-from-';
const testFile = /^test\/(?:temporal\/(?:deploy\/)?)?[^/]+\.test\.(?:ts|mjs)$/;
const shardJob = /^(suite|linux) \((\d+)\)$/;
const pythonFile = 'test/test_preserved_tests.py';
const leanStep = /^Require Lean verification/, suiteStep = /^Run full suite shard/, leanFiles = ['test/lean.test.ts', 'test/temporal/lean-delivery.test.mjs'];
// They name test files without reading them, or belong to the type check, which always runs.
const listings = [':!*.json', ':!*.md', ':!test/full-suite*', ':!*test-changed*'];

/** The tree of `commit` without its root PUBLISHED marker, which is also the tree of a CI export of the same private commit. */
export function unmarkedTree(git, commit) {
  const rows = git(['ls-tree', '-z', commit]).split('\0').filter(row => row && row.slice(row.indexOf('\t') + 1) !== marker);
  return git(['mktree', '-z', '--missing'], {input: rows.map(row => row + '\0').join('')}).trim();
}

const earliest = jobs => Math.min(...jobs.map(job => Date.parse(job.started_at)));
// `fast` runs on manual dispatch only. A rerun lists the jobs it kept with their first start time.
const jobsOf = (github, id) => github('actions/runs/'+id+'/jobs?per_page=100').jobs.filter(job => job.name !== 'fast');
const artifactsOf = (github, id) => github('actions/runs/'+id+'/artifacts?per_page=100').artifacts;
// GitHub lists the artifacts of every attempt. Only those of the upgrade job that counts matter: a rerun of the failed
// jobs keeps that job from an earlier attempt, and a full rerun replaces it.
const legFailed = (artifacts, upgrade) => artifacts.some(artifact => artifact.name.startsWith(legsFailedArtifact) &&
  !(Date.parse(artifact.created_at) < Date.parse(upgrade.started_at)));

// The upgrade job installs the newest published releases, so a release published since a pass needs a new run. The
// stable release of these very files does not: a release then never invalidates its own pass.
const newestRelease = (github, isOwn) => Math.max(0, ...github('releases?per_page=100')
  .filter(release => !release.draft && !isOwn(release.tag_name)).map(release => Date.parse(release.published_at)));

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
  let released;
  for (const run of candidates()) {
    // The last attempt started before the pass could count: skip it without asking for its jobs.
    if (Date.parse(run.run_started_at) <= now - maxAgeMs) continue;
    if (run.path?.split('@')[0] !== ciWorkflow || run.event !== 'push' || run.status !== 'completed' || run.conclusion !== 'success') continue;
    if (!sameFiles(run)) continue;
    const ran = jobsOf(github, run.id), artifacts = artifactsOf(github, run.id);
    const from = artifacts.find(artifact => artifact.name.startsWith(carriedArtifact))?.name.slice(carriedArtifact.length);
    // Its gate accepted a skipped job only when the earlier run passed it. The age of that evidence counts too.
    const earlier = from ? jobsOf(github, from).filter(job => job.conclusion === 'success') : [];
    const jobs = ran.map(job => from && job.conclusion === 'skipped' ? earlier.find(({name}) => name === job.name) ?? job : job);
    const upgrade = jobs.find(job => job.name === 'upgrade');
    if (!upgrade || jobs.some(job => job.conclusion !== 'success')) continue;
    const tested = earliest([...jobs, ...earlier]);
    if (!(tested > now - maxAgeMs)) continue;
    released ??= newestRelease(github, tag => tag === own && holdsTree(tag));
    if (!(released < tested)) continue;
    if (legFailed(artifacts, upgrade)) continue;
    return run;
  }
}

/**
 * The final status of every file in the log of a shard, from the table at its end. Undefined when the shard stopped before
 * that, or when something besides a test file failed it.
 */
export function shardResults(log) {
  const text = log.replaceAll('\r', ''), start = /^\S+Z full suite shard \d+\/\d+: (\d+) files/m.exec(text);
  if (!start || / Tests changed the repository manifest /.test(text)) return;
  const table = text.slice(text.lastIndexOf('Status      Tests'));
  const rows = [...table.matchAll(/^\S+Z (ok|skip|FLAKY|FAIL|TIMEOUT) +\d+ +\d+ +\d+ +\d+ +[\d.]+  (test\/\S+)$/gm)];
  const total = /^\S+Z Total: (\d+)\/(\d+) files, .* (\d+) failing files, /m.exec(table);
  const failed = rows.filter(row => row[1] === 'FAIL' || row[1] === 'TIMEOUT').map(row => row[2]);
  if (!total || [rows.length, Number(total[1]), Number(total[2])].some(count => count !== Number(start[1])) || failed.length !== Number(total[3])) return;
  return {files: rows.map(row => row[2]), failed};
}

/** What an earlier shard has to repeat: the changed files in it and the files that failed there. Null means the whole shard. */
function repeatedFiles(job, results, changed) {
  const passed = job.conclusion === 'success';
  const others = (job.steps ?? []).some(step => step.conclusion !== 'success' && step.conclusion !== 'skipped' && !suiteStep.test(step.name));
  if (!results || !passed && (job.conclusion !== 'failure' || others || !results.failed.length) || results.failed.includes(pythonFile)) return null;
  return results.files.filter(file => changed.includes(file) || results.failed.includes(file)).sort();
}

/**
 * What an earlier run already answers when only test files differ from it: its ID, the shards that have to run on each
 * platform with the files each of them repeats (a shard without files runs whole), and the other parts that need not. Undefined means a full run. Everything else must be identical, so the
 * shards hold the same files, and no other code may use a changed one. What failed in the earlier run runs again.
 * The one test that reads all test files, harness-guard, runs in `check`, which always runs.
 */
export function carriedRun({git, github, log, commit, now = Date.now()}) {
  const local = new Map(git(['ls-tree', '-r', '-z', commit]).split('\0').filter(Boolean).map(row => {
    const [meta, path] = row.split('\t'), [mode, , sha] = meta.split(' ');
    return [path, mode+' '+sha];
  }).filter(([path]) => path !== marker));
  const since = new Date(now - maxAgeMs).toISOString().slice(0, 19)+'Z';
  let released;
  for (const run of github('actions/workflows/ci.yml/runs?event=push&status=completed&per_page=100&created=%3E%3D'+since).workflow_runs) {
    if (run.path?.split('@')[0] !== ciWorkflow || run.event !== 'push' || !['success', 'failure'].includes(run.conclusion) || !run.head_commit?.tree_id) continue;
    const tree = github('git/trees/'+run.head_commit.tree_id+'?recursive=1');
    if (tree.truncated) continue;
    const remote = new Map(tree.tree.filter(({type, path}) => type !== 'tree' && path !== marker).map(({path, mode, sha}) => [path, mode+' '+sha]));
    if (remote.size !== local.size) continue;
    const changed = [...local].filter(([path, entry]) => remote.get(path) !== entry).map(([path]) => path);
    if (!changed.length || !changed.every(path => testFile.test(path) && remote.has(path))) continue;
    if (changed.some(path => usedElsewhere(git, commit, path))) continue;
    const artifacts = artifactsOf(github, run.id);
    // Only a run that tested everything itself is evidence, so the evidence never forms a chain.
    if (artifacts.some(artifact => artifact.name.startsWith(carriedArtifact))) continue;
    const jobs = jobsOf(github, run.id), passed = jobs.filter(job => job.conclusion === 'success');
    if (!(earliest(jobs) > now - maxAgeMs)) continue;
    // Any release since then forces a full run, as no version is released yet that holds these files.
    released ??= newestRelease(github, () => false);
    if (!(released < earliest(jobs))) continue;
    const again = {suite: new Set(), linux: new Set()};
    const shards = jobs.flatMap(job => {
      const match = shardJob.exec(job.name);
      return match ? [{job, platform: match[1], shard: Number(match[2])}] : [];
    });
    const upgrade = passed.find(job => job.name === 'upgrade');
    for (const {job, platform, shard} of shards) if (!passed.includes(job)) again[platform].add(shard);
    // The logs say which shard ran a file. A shard that stopped before it does not, and then runs again as a failed one.
    const logs = shards.map(item => ({...item, log: log(item.job.id)})).map(item => ({...item, results: shardResults(item.log)}));
    // The Lean step of the first shard also names its files, so the table of the shard itself counts where there is one.
    const ranIn = (platform, path) => logs.filter(item => item.platform === platform &&
      (item.results ? item.results.files.includes(path) : item.log.includes(' '+path+'  '))).map(item => item.shard);
    const complete = platform => {
      const own = logs.filter(item => item.platform === platform);
      return own.some(({log}) => Number(/ shard \d+\/(\d+):/.exec(log)?.[1]) === own.length);
    };
    if (!['suite', 'linux'].every(platform => complete(platform) && changed.every(path => {
      const found = ranIn(platform, path);
      for (const shard of found) again[platform].add(shard);
      return found.length === 1;
    }))) continue;
    const kept = [upgrade && !legFailed(artifacts, upgrade) && 'upgrade', passed.some(job => job.name === 'linux-install') && 'linux-install'].filter(Boolean);
    const list = platform => [...again[platform]].sort((a, b) => a - b), files = {suite: {}, linux: {}};
    for (const {job, platform, shard, results} of logs) {
      const repeated = again[platform].has(shard) ? repeatedFiles(job, results, changed) : null;
      if (repeated) files[platform][shard] = repeated;
      // The first shard that runs also proves Lean, which the earlier run did on these same files.
      if (!changed.some(path => leanFiles.includes(path)) && job.steps?.some(step => leanStep.test(step.name) && step.conclusion === 'success')) kept.push('lean-'+platform);
    }
    return {run, changed, suite: list('suite'), linux: list('linux'), files, kept};
  }
}

/** Whether code elsewhere has the path of this test file in quotes, as an import or a file it reads or starts. Comments do not count. */
function usedElsewhere(git, commit, path) {
  const name = path.split('/').at(-1).replaceAll('.', '[.]');
  try { return !!git(['grep', '-lE', `['"\`/]${name}['"\`?#]`, commit, '--', '.', ':!'+path, ...listings]).trim(); }
  catch (error) { if (error.status === 1) return false; throw error; }
}

function cli() {
  const {GITHUB_REPOSITORY: repository, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary} = process.env;
  const git = (args, {input} = {}) => execFileSync('git', args, {encoding: 'utf8', input});
  const github = path => JSON.parse(execFileSync('gh', ['api', 'repos/'+repository+'/'+path], {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024}));
  // Without the flag, the newer gh on the runners refuses a log with color codes.
  const log = id => execFileSync('gh', ['api', 'repos/'+repository+'/actions/jobs/'+id+'/logs', '--allow-escape-sequences'], {encoding: 'utf8', maxBuffer: 256 * 1024 * 1024});
  let run, carried;
  try {
    run = passedRun({git, github, commit: 'HEAD'});
    carried = run ? undefined : carriedRun({git, github, log, commit: 'HEAD'});
  }
  catch (error) {
    console.log('::warning::Could not look for an earlier passed run, so every test runs. '+String(error.message).split('\n', 1)[0]);
    return;
  }
  const note = run ? `Tests skipped: [CI run ${run.id}](${run.html_url}) passed all of them on the same files.` :
    carried ? `Only these test files differ from [CI run ${carried.run.id}](${carried.run.html_url}): ${carried.changed.join(', ')}. `+
      `These run again: ${[['Windows', 'suite'], ['Linux', 'linux']].map(([name, platform]) => carried[platform].map(shard =>
        `${name} shard ${shard} (${carried.files[platform][shard]?.join(', ') ?? 'all files'})`).join(', ')).join(', ')}. Everything else keeps that run's result.`+
      (carried.kept.length ? ` So do: ${carried.kept.join(', ')}.` : '') :
    'No usable earlier pass on the same files, so every test runs.';
  console.log(note);
  if (summary) appendFileSync(summary, note+'\n');
  if (run) appendFileSync(output, 'run='+run.id+'\n');
  if (carried) appendFileSync(output, `from=${carried.run.id}\nsuite=${JSON.stringify(carried.suite)}\nlinux=${JSON.stringify(carried.linux)}\nfiles=${JSON.stringify(carried.files)}\nkept=${JSON.stringify(carried.kept)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) cli();
