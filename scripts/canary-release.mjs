// Publishes a release requested by `npm run publish-public`: a canary from `--channel canary`, or a stable
// release from `--channel stable --merge` or `--tag`. The publisher pushes `release-request/<tag>`: one commit
// on the released public commit (staged on `next` for a canary, merged on `main` for stable) that adds only
// RELEASE-REQUEST.json. The push runs .github/workflows/canary-release.yml from that commit, which calls this
// script with the repository's GITHUB_TOKEN. It re-verifies the request, fast-forwards `canary` for a canary,
// pushes the tag, creates the release and deletes the request branch. Every step can be repeated.
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {releaseVersion} from '../src/contracts/release-version.ts';

export const requestFile = 'RELEASE-REQUEST.json';
export const requestPrefix = 'release-request/';
export const requestWorkflow = '.github/workflows/canary-release.yml';
const ciWorkflow = '.github/workflows/ci.yml';
const botName = 'github-actions[bot]';
const botEmail = '41898282+github-actions[bot]@users.noreply.github.com';

/** Checks the request commit and returns its parsed contents. */
export function readRequest(git, request, branch) {
  const [, ...parents] = git(['rev-list', '--parents', '-n', '1', request]).trim().split(' ');
  if (parents.length !== 1) throw Error('The release request must be one commit on the released commit.');
  const [released] = parents;
  const changes = git(['diff-tree', '--no-commit-id', '--no-renames', '--name-status', '-r', released, request]).trim();
  if (changes !== 'A\t'+requestFile) throw Error('The release request may only add '+requestFile+'.');
  let parsed;
  try { parsed = JSON.parse(git(['show', request+':'+requestFile])); }
  catch { throw Error(requestFile+' is not valid JSON.'); }
  const {version, channel, tag, commit, title, notes, ciRun} = parsed ?? {};
  if (version !== 1 || !['canary', 'stable'].includes(channel))
    throw Error(requestFile+' must request version 1 of a canary or stable release.');
  if (commit !== released) throw Error(requestFile+' must name its parent commit '+released+'.');
  const release = typeof tag === 'string' ? releaseVersion(tag) : undefined;
  if (release?.channel !== channel || release.tag !== tag)
    throw Error(channel === 'canary' ? 'The requested tag must be v<version>-canary.<yyyymmdd>[.<n>].' :
      'The requested tag must be v<major>.<minor>.<patch>.');
  if (branch !== requestPrefix+tag) throw Error('The request branch must be '+requestPrefix+tag+'.');
  if (title !== 'Crucible '+tag.slice(1)) throw Error('The release title must be Crucible '+tag.slice(1)+'.');
  if (typeof notes !== 'string' || !notes.trim()) throw Error('The release notes must not be empty.');
  if (ciRun !== undefined && (channel !== 'canary' || !Number.isSafeInteger(ciRun) || ciRun <= 0))
    throw Error(requestFile+' may name a reused CI run only for a canary, as a positive run id.');
  const marker = git(['show', released+':PUBLISHED']).trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64}) \d{4}-\d{2}-\d{2}$/.test(marker)) throw Error('The released commit has no PUBLISHED marker.');
  const packageVersion = JSON.parse(git(['show', released+':package.json'])).version;
  if (release.core !== packageVersion) throw Error('The tag '+tag+' does not match package.json version '+packageVersion+'.');
  return {released, channel, tag, title, notes, ciRun};
}

/**
 * The tree of `commit` without its root PUBLISHED marker. A CI export of the same private commit holds exactly
 * this tree, so a passed run on it tested the same bytes and the same workflow files (#819).
 */
export function unmarkedTree(git, commit) {
  const rows = git(['ls-tree', '-z', commit]).split('\0')
    .filter(row => row && row.slice(row.indexOf('\t') + 1) !== 'PUBLISHED');
  return git(['mktree', '-z', '--missing'], {input: rows.map(row => row + '\0').join('')}).trim();
}

/** Whether a workflow run is a passed CI (ci.yml) push run whose commit holds `tree`. */
export function passedOnTree(run, tree) {
  return run?.path?.split('@')[0] === ciWorkflow && run.event === 'push' && run.status === 'completed' &&
    run.conclusion === 'success' && typeof tree === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree) &&
    run.head_commit?.tree_id === tree;
}

/**
 * Returns a successful CI (ci.yml) run for the exact commit: a push or dispatch run for a staged canary,
 * the push run on main for a stable release. A canary request may instead name `ciRun`, a passed push run on
 * the staged tree without its PUBLISHED marker, which the publisher reused instead of waiting for a new run.
 */
export function greenCi(github, commit, channel = 'canary', {git, ciRun} = {}) {
  // A named run is the evidence the release notes cite, so check that run rather than any other.
  if (channel === 'canary' && ciRun !== undefined) {
    const reused = git && github('GET', 'actions/runs/'+ciRun, undefined, {allowMissing: true});
    if (reused && passedOnTree(reused, unmarkedTree(git, commit))) return reused;
    throw Error('CI run '+ciRun+' is not a successful CI (ci.yml) push run on the tree of the released commit '+commit+'.');
  }
  const runs = github('GET', 'actions/runs?head_sha='+commit+'&per_page=100')?.workflow_runs ?? [];
  const green = runs.find(run => run.head_sha === commit && run.path?.split('@')[0] === ciWorkflow &&
    (channel === 'canary' ? ['push', 'workflow_dispatch'].includes(run.event) : run.event === 'push' && run.head_branch === 'main') &&
    run.status === 'completed' && run.conclusion === 'success');
  if (!green) throw Error('No successful CI (ci.yml) '+(channel === 'canary' ? 'run' : 'push run on main')+
    ' for the released commit '+commit+'.');
  return green;
}

export function publishRequest({git, github, request, branch, log = console.log}) {
  const {released, channel, tag, title, notes, ciRun} = readRequest(git, request, branch);
  const canaryRelease = channel === 'canary';
  const ci = greenCi(github, released, channel, {git, ciRun});
  log('Verified CI run '+ci.id+' ('+ci.html_url+') for '+released+(ci.head_sha === released ? '' : ', which passed on the same tree')+'.');
  const source = canaryRelease ? 'next' : 'main';
  git(['fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/'+source+':refs/remotes/origin/'+source]);
  const ancestor = (older, newer) => git(['merge-base', '--is-ancestor', older, newer], {allowFailure: true}) !== undefined;
  if (!ancestor(released, 'refs/remotes/origin/'+source)) throw Error('The released commit '+released+' is not on origin/'+source+'.');
  // A missing canary branch or tag is normal, so fetch each on its own.
  if (canaryRelease) git(['fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/canary:refs/remotes/origin/canary'], {allowFailure: true});
  git(['fetch', '--quiet', '--no-tags', 'origin', '+refs/tags/'+tag+':refs/tags/'+tag], {allowFailure: true});
  const existing = git(['rev-parse', '--verify', '--quiet', 'refs/tags/'+tag+'^{commit}'], {allowFailure: true})?.trim();
  if (existing && existing !== released) throw Error('Tag '+tag+' already exists on another commit.');
  const canary = canaryRelease ? git(['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/canary'], {allowFailure: true})?.trim() ?? '' : '';
  if (canaryRelease && existing && canary !== released) {
    // A tag pushed earlier without the branch: bring canary up to it when that is a fast-forward.
    if (canary && !ancestor(canary, released)) log('origin/canary has diverged from '+released+'. Leaving it.');
    else {
      git(['push', '--no-follow-tags', '--force-with-lease=refs/heads/canary:'+canary, 'origin', released+':refs/heads/canary']);
      log('Fast-forwarded canary to '+released+'.');
    }
  }
  if (!existing) {
    if (canary && !ancestor(canary, released))
      throw Error('origin/canary advanced past the staged commit or diverged from it.');
    git(['-c', 'user.name='+botName, '-c', 'user.email='+botEmail, '-c', 'tag.gpgSign=false',
      'tag', '--annotate', '--message', title, tag, released]);
    git(['push', '--atomic', '--no-follow-tags',
      ...(canaryRelease ? ['--force-with-lease=refs/heads/canary:'+canary, 'origin', released+':refs/heads/canary'] : ['origin']),
      'refs/tags/'+tag+':refs/tags/'+tag]);
    log('Pushed '+(canaryRelease ? 'canary and ' : '')+'tag '+tag+' at '+released+'.');
  }
  const published = github('GET', 'releases/tags/'+tag, undefined, {allowMissing: true});
  if (published) {
    if (published.prerelease !== canaryRelease) throw Error('Release '+tag+' exists but is '+(canaryRelease ? 'not ' : '')+'a prerelease.');
    log('Release '+tag+' already exists: '+published.html_url);
  } else {
    const created = github('POST', 'releases', {tag_name: tag, name: title, body: notes, prerelease: canaryRelease,
      make_latest: canaryRelease ? 'false' : 'true'});
    log('Created release '+created.html_url);
  }
  const tip = github('GET', 'git/ref/heads/'+branch, undefined, {allowMissing: true})?.object?.sha;
  if (tip === request) github('DELETE', 'git/refs/heads/'+branch);
  return {tag, commit: released};
}

function cli() {
  const {GITHUB_REPOSITORY: repository, GITHUB_SHA: request, RELEASE_BRANCH: branch} = process.env;
  if (!repository || !request || !branch) throw Error('GITHUB_REPOSITORY, GITHUB_SHA and RELEASE_BRANCH are required.');
  const git = (args, {allowFailure = false, input} = {}) => {
    try { return execFileSync('git', args, {encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']}); }
    catch (error) {
      if (allowFailure) return undefined;
      throw Error('git '+args[0]+' failed. '+(error.stderr?.toString().trim() || error.message));
    }
  };
  const scratch = mkdtempSync(join(tmpdir(), 'canary-release-'));
  const github = (method, path, fields, {allowMissing = false} = {}) => {
    const args = ['api', '-X', method, 'repos/'+repository+'/'+path];
    if (fields) {
      const input = join(scratch, 'input.json');
      writeFileSync(input, JSON.stringify(fields));
      args.push('--input', input);
    }
    try {
      const output = execFileSync('gh', args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
      return output ? JSON.parse(output) : undefined;
    } catch (error) {
      const message = error.stderr?.toString().trim() || error.message;
      if (allowMissing && /HTTP 404/.test(message)) return undefined;
      throw Error('gh api '+method+' '+path+' failed. '+message);
    }
  };
  try { publishRequest({git, github, request, branch}); }
  finally { rmSync(scratch, {recursive: true, force: true}); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try { cli(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
