// Publishes a canary requested by `npm run publish-public -- <commit> --channel canary`.
// The publisher pushes `release-request/<tag>`: one commit on the staged public commit that adds only
// RELEASE-REQUEST.json. The push runs .github/workflows/canary-release.yml from that commit, which calls
// this script with the repository's GITHUB_TOKEN. It re-verifies the request, fast-forwards `canary`,
// pushes the tag, creates the prerelease and deletes the request branch. Every step can be repeated.
import {execFileSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {releaseVersion} from '../src/release-version.ts';

export const requestFile = 'RELEASE-REQUEST.json';
export const requestPrefix = 'release-request/';
export const requestWorkflow = '.github/workflows/canary-release.yml';
const ciWorkflow = '.github/workflows/ci.yml';
const botName = 'github-actions[bot]';
const botEmail = '41898282+github-actions[bot]@users.noreply.github.com';

/** Checks the request commit and returns its parsed contents. */
export function readRequest(git, request, branch) {
  const [, ...parents] = git(['rev-list', '--parents', '-n', '1', request]).trim().split(' ');
  if (parents.length !== 1) throw Error('The release request must be one commit on the staged commit.');
  const [staged] = parents;
  const changes = git(['diff-tree', '--no-commit-id', '--no-renames', '--name-status', '-r', staged, request]).trim();
  if (changes !== 'A\t'+requestFile) throw Error('The release request may only add '+requestFile+'.');
  let request_;
  try { request_ = JSON.parse(git(['show', request+':'+requestFile])); }
  catch { throw Error(requestFile+' is not valid JSON.'); }
  const {version, channel, tag, commit, title, notes} = request_ ?? {};
  if (version !== 1 || channel !== 'canary') throw Error(requestFile+' must request version 1 of a canary.');
  if (commit !== staged) throw Error(requestFile+' must name its parent commit '+staged+'.');
  const release = typeof tag === 'string' ? releaseVersion(tag) : undefined;
  if (release?.channel !== 'canary' || release.tag !== tag) throw Error('The requested tag must be v<version>-canary.<yyyymmdd>[.<n>].');
  if (branch !== requestPrefix+tag) throw Error('The request branch must be '+requestPrefix+tag+'.');
  if (title !== 'Crucible '+tag.slice(1)) throw Error('The release title must be Crucible '+tag.slice(1)+'.');
  if (typeof notes !== 'string' || !notes.trim()) throw Error('The release notes must not be empty.');
  const marker = git(['show', staged+':PUBLISHED']).trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64}) \d{4}-\d{2}-\d{2}$/.test(marker)) throw Error('The staged commit has no PUBLISHED marker.');
  const packageVersion = JSON.parse(git(['show', staged+':package.json'])).version;
  if (release.core !== packageVersion) throw Error('The tag '+tag+' does not match package.json version '+packageVersion+'.');
  return {staged, tag, title, notes};
}

/** Returns a successful CI (ci.yml) push or dispatch run for the exact commit. */
export function greenCi(github, commit) {
  const runs = github('GET', 'actions/runs?head_sha='+commit+'&per_page=100')?.workflow_runs ?? [];
  const green = runs.find(run => run.head_sha === commit && run.path?.split('@')[0] === ciWorkflow &&
    ['push', 'workflow_dispatch'].includes(run.event) && run.status === 'completed' && run.conclusion === 'success');
  if (!green) throw Error('No successful CI (ci.yml) run for the staged commit '+commit+'.');
  return green;
}

export function publishRequest({git, github, request, branch, log = console.log}) {
  const {staged, tag, title, notes} = readRequest(git, request, branch);
  const ci = greenCi(github, staged);
  log('Verified CI run '+ci.id+' ('+ci.html_url+') for staged commit '+staged+'.');
  git(['fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/next:refs/remotes/origin/next']);
  const ancestor = (older, newer) => git(['merge-base', '--is-ancestor', older, newer], {allowFailure: true}) !== undefined;
  if (!ancestor(staged, 'refs/remotes/origin/next')) throw Error('The staged commit '+staged+' is not on origin/next.');
  // A missing canary branch or tag is normal, so fetch each on its own.
  git(['fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/canary:refs/remotes/origin/canary'], {allowFailure: true});
  git(['fetch', '--quiet', '--no-tags', 'origin', '+refs/tags/'+tag+':refs/tags/'+tag], {allowFailure: true});
  const existing = git(['rev-parse', '--verify', '--quiet', 'refs/tags/'+tag+'^{commit}'], {allowFailure: true})?.trim();
  if (existing && existing !== staged) throw Error('Tag '+tag+' already exists on another commit.');
  const canary = git(['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/canary'], {allowFailure: true})?.trim() ?? '';
  if (existing && canary !== staged) {
    // A tag pushed earlier without the branch: bring canary up to it when that is a fast-forward.
    if (canary && !ancestor(canary, staged)) log('origin/canary has diverged from '+staged+'. Leaving it.');
    else {
      git(['push', '--no-follow-tags', '--force-with-lease=refs/heads/canary:'+canary, 'origin', staged+':refs/heads/canary']);
      log('Fast-forwarded canary to '+staged+'.');
    }
  }
  if (!existing) {
    if (canary && !ancestor(canary, staged))
      throw Error('origin/canary advanced past the staged commit or diverged from it.');
    git(['-c', 'user.name='+botName, '-c', 'user.email='+botEmail, '-c', 'tag.gpgSign=false',
      'tag', '--annotate', '--message', title, tag, staged]);
    git(['push', '--atomic', '--no-follow-tags', '--force-with-lease=refs/heads/canary:'+canary,
      'origin', staged+':refs/heads/canary', 'refs/tags/'+tag+':refs/tags/'+tag]);
    log('Pushed canary and tag '+tag+' at '+staged+'.');
  }
  const published = github('GET', 'releases/tags/'+tag, undefined, {allowMissing: true});
  if (published) {
    if (!published.prerelease) throw Error('Release '+tag+' exists but is not a prerelease.');
    log('Release '+tag+' already exists: '+published.html_url);
  } else {
    const created = github('POST', 'releases', {tag_name: tag, name: title, body: notes, prerelease: true, make_latest: 'false'});
    log('Created release '+created.html_url);
  }
  const tip = github('GET', 'git/ref/heads/'+branch, undefined, {allowMissing: true})?.object?.sha;
  if (tip === request) github('DELETE', 'git/refs/heads/'+branch);
  return {tag, commit: staged};
}

function cli() {
  const {GITHUB_REPOSITORY: repository, GITHUB_SHA: request, RELEASE_BRANCH: branch} = process.env;
  if (!repository || !request || !branch) throw Error('GITHUB_REPOSITORY, GITHUB_SHA and RELEASE_BRANCH are required.');
  const git = (args, {allowFailure = false} = {}) => {
    try { return execFileSync('git', args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}); }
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
