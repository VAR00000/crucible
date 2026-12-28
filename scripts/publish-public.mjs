import '../src/platform/local-app-data.ts';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {changelogFragmentPaths, changelogFragments, isChangelogFragment, parseChangelog, pinSetupCommand, setupCommandDocs} from '../src/install/changelog.ts';
import {compareReleaseVersions,releaseVersion} from '../src/contracts/release-version.ts';
import {legacySequenceNote,releaseSequence} from '../src/install/release-sequence.ts';
import {hasSmokeDelivery,recordReleaseSmoke} from '../src/install/release-smoke.ts';
import {defaultStateDirectory} from '../src/platform/state-home.ts';
import {parseTestedWithRecord, testedWithSection, validateUpstreamPins} from '../src/platform/upstream-pins.ts';
import {createPublicScan, isPublishedPath, loadPublicDenylist, parsePublishExclusions, publishExcludeFile, reportHits} from './public-scan.mjs';
import {passedRun} from '../.github/scripts/reuse-passed-ci.mjs';
import {comparisonProblem, comparisonRecord, planningPrompt} from './compare-plans.ts';
import {tester, testedPaths, testerRecord, trialProblem} from './portal-walk/fresh-tester.ts';
import {requestFile, requestPrefix, requestWorkflow} from './canary-release.mjs';

const main = 'refs/heads/main';
const nextRef = 'refs/heads/next';
const marker = 'PUBLISHED';
const legsFailedArtifact = 'windows-legs-failed';
const sequenceCapability = 'canary-sequence';
const stableRequestCapability = 'stable-release-request';
const sequenceMarker = '<!-- crucible-capabilities: '+sequenceCapability+' -->';
const usage = 'Usage: npm run publish-public -- <commit-or-branch> --public <clone> [--channel stable|canary] [--canary-sequence <one-line reason> | --urgent-canary <one-line reason>] [--override-smoke <one-line reason>] [--override-legs <one-line reason>] [--message <one line>] [--stage | --release | --merge | --tag [--json]] [--wait] [--first-publication] [--hotfix install|data-loss|security] [--dry-run]';

function options([ref, ...args]) {
  const parsed = {ref};
  if (!ref || ref.startsWith('-')) throw Error(usage);
  while (args.length) {
    const option = args.shift();
    if (option === '--merge' && !parsed.merge) parsed.merge = true;
    else if (option === '--release' && !parsed.release) parsed.release = true;
    else if (option === '--stage' && !parsed.stage) parsed.stage = true;
    else if (option === '--wait' && !parsed.wait) parsed.wait = true;
    else if (option === '--tag' && !parsed.tag) parsed.tag = true;
    else if (option === '--json' && !parsed.json) parsed.json = true;
    else if (option === '--first-publication' && !parsed.firstPublication) parsed.firstPublication = true;
    else if (option === '--dry-run' && !parsed.dryRun) parsed.dryRun = true;
    else if (option === '--public' && !parsed.public) parsed.public = args.shift();
    else if (option === '--channel' && !parsed.channel) parsed.channel = args.shift() ?? '';
    else if (option === '--hotfix' && !parsed.hotfix) parsed.hotfix = args.shift() ?? '';
    else if (option === '--urgent-canary' && parsed.urgentCanary === undefined) parsed.urgentCanary = args.shift() ?? '';
    else if (option === '--canary-sequence' && parsed.canarySequence === undefined) parsed.canarySequence = args.shift() ?? '';
    else if (option === '--override-smoke' && parsed.overrideSmoke === undefined) parsed.overrideSmoke = args.shift() ?? '';
    else if (option === '--override-legs' && parsed.overrideLegs === undefined) parsed.overrideLegs = args.shift() ?? '';
    else if (option === '--message' && parsed.message === undefined) parsed.message = args.shift() ?? '';
    else throw Error(usage);
  }
  parsed.channel ??= parsed.stage ? 'canary' : 'stable';
  if (!parsed.public || parsed.public.startsWith('--') || (parsed.merge && parsed.tag) || (parsed.json && !parsed.tag) ||
      (parsed.stage && (parsed.channel !== 'canary' || parsed.merge || parsed.tag || parsed.wait ||
        parsed.urgentCanary !== undefined || parsed.canarySequence !== undefined)) ||
      (parsed.release && (parsed.channel !== 'stable' || parsed.stage || parsed.merge || parsed.tag ||
        parsed.firstPublication || parsed.hotfix !== undefined || parsed.overrideLegs !== undefined)) ||
      (parsed.wait && parsed.channel !== 'canary') ||
      !['stable','canary'].includes(parsed.channel) ||
      (parsed.hotfix !== undefined && (parsed.channel !== 'stable' || !['install','data-loss','security'].includes(parsed.hotfix))))
    throw Error(usage);
  if (parsed.message !== undefined && (!parsed.message.trim() || /[\r\n\x00]/.test(parsed.message))) {
    throw Error('--message must contain one nonempty line.');
  }
  if (parsed.overrideSmoke !== undefined && (parsed.stage || !parsed.overrideSmoke.trim() ||
      parsed.overrideSmoke.startsWith('--') || /[\r\n\x00]/.test(parsed.overrideSmoke)))
    throw Error('--override-smoke requires publication and one nonempty line.');
  if (parsed.overrideLegs !== undefined && (parsed.stage || !parsed.overrideLegs.trim() ||
      parsed.overrideLegs.startsWith('--') || /[\r\n\x00]/.test(parsed.overrideLegs)))
    throw Error('--override-legs requires publication and one nonempty line.');
  if (parsed.urgentCanary !== undefined && parsed.canarySequence !== undefined)
    throw Error('Choose either --urgent-canary or --canary-sequence.');
  for (const [flag,reason] of [['--urgent-canary',parsed.urgentCanary],['--canary-sequence',parsed.canarySequence]]) {
    if (reason === undefined) continue;
    if (parsed.channel !== 'canary') throw Error(flag+' requires --channel canary.');
    if (!reason.trim() || reason.startsWith('--') || /[\r\n\x00]/.test(reason))
      throw Error(flag+' must contain one nonempty line.');
  }
  return parsed;
}

function commands(dryRun, hooks, print) {
  const env = {...process.env, GIT_OPTIONAL_LOCKS:'0', GIT_TERMINAL_PROMPT:'0', GCM_INTERACTIVE:'Never', GH_PROMPT_DISABLED:'1'};
  for (const key of Object.keys(env)) {
    if (/^(?:GIT_(?:CONFIG(?:_.*)?|DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|REPLACE_REF_BASE|GRAFT_FILE|SHALLOW_FILE|PREFIX|QUARANTINE_PATH)|GH_REPO)$/i.test(key)) delete env[key];
  }
  env.GIT_NO_REPLACE_OBJECTS = '1';
  env.GIT_NO_LAZY_FETCH = '1';

  function run(program, args, cwd, {write = false, input, overrides, allowFailure = false, binary = false} = {}) {
    if (dryRun) print((write ? 'Would run ' : 'Run ') + '[' + cwd + '] ' + program + ' ' +
      args.map(arg => !arg || /\s/.test(arg) ? JSON.stringify(arg) : arg).join(' '));
    if (dryRun && write) return '';
    try {
      return execFileSync(program, args, {
        cwd, env: {...env, ...overrides}, input, encoding: binary ? null : 'utf8', windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: (binary ? 128 : 32) * 1024 * 1024,
      });
    } catch (error) {
      if (allowFailure && error.status === 1) return undefined;
      throw Error(program + ' ' + args[0] + ' failed. ' + (error.stderr?.toString().trim() || error.message));
    }
  }
  const gitAt = cwd => (args, settings) => run('git', ['-c', 'core.hooksPath=' + hooks, ...args], cwd, settings);
  return {run, gitAt};
}

// Map GitHub check runs to pass, skipping, pending, cancel or fail.
const checkBuckets = '[.check_runs[]|{name,bucket:(if .status != "completed" then "pending" '+
  'elif .conclusion == "success" then "pass" elif (.conclusion == "skipped" or .conclusion == "neutral") then "skipping" '+
  'elif .conclusion == "cancelled" then "cancel" else "fail" end)}]';
const checkPollSeconds = 15, checkWatchHours = 3, requestWatchMinutes = 30;

// GitHub can lag behind a push: poll with backoff for about two minutes.
const settleDelays = [1, 2, 4, 8, 15, 30, 30, 30];
function waitFor(check) {
  for (const delay of [0, ...settleDelays]) {
    if (delay) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay * 1000);
    const value = check();
    if (value) return value;
  }
}

function shellArgument(arg) {
  return /^[\w@%+=:,./\\-]+$/.test(arg) ? arg : '"' + arg.replaceAll('"', '\\"') + '"';
}

function within(parent, child) {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

function ancestor(git, older, newer) {
  return git(['merge-base', '--is-ancestor', older, newer], {allowFailure: true}) !== undefined;
}

function treeEntries(git, ref) {
  return git(['ls-tree', '-r', '-z', ref]).split('\0').filter(Boolean).map(entry => {
    const tab = entry.indexOf('\t');
    const [mode, type, id] = entry.slice(0, tab).split(' ');
    const path = entry.slice(tab + 1);
    if (type !== 'blob' || !['100644', '100755', '120000'].includes(mode)) throw Error('Unsupported tree entry: ' + path);
    if (/[\r\n\\]/.test(path) || path.split('/').some(part => !part || /^\.\.?$|^\.git$/i.test(part))) {
      throw Error('Unsupported release path: ' + path);
    }
    return {path, mode, id};
  });
}

function verifiedArchive(entries, exportDir, algorithm, scratch) {
  return entries.map((entry, index) => {
    const file = join(exportDir, entry.path);
    const stat = lstatSync(file, {throwIfNoEntry: false});
    const isLink = entry.mode === '120000';
    if (!(isLink ? stat?.isSymbolicLink() : stat?.isFile())) throw Error('Archive is missing ' + entry.path);
    const bytes = isLink ? readlinkSync(file, {encoding: 'buffer'}) : readFileSync(file);
    const hash = createHash(algorithm).update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    if (hash !== entry.id) throw Error('Archive changed ' + entry.path);
    if (!isLink) return file;
    const linkBytes = join(scratch, 'link-' + index);
    writeFileSync(linkBytes, bytes, {flag: 'wx'});
    return linkBytes;
  });
}

/** Preview scans the committed blobs directly. It needs no archive, scratch repository or index. */
function committedBlobs(git, entries, algorithm) {
  const files = new Map();
  for (let offset=0; offset<entries.length; offset+=64) {
    const group = entries.slice(offset,offset+64);
    const reply = git(['cat-file','--batch'],{binary:true,input:group.map(entry=>entry.id).join('\n')+'\n'});
    let start = 0;
    for (const {path,mode,id} of group) {
      const newline = reply.indexOf(10,start);
      const [object,type,size] = reply.toString('ascii',start,newline).split(' ');
      const end = newline+1+Number(size);
      if (newline<0 || object!==id || type!=='blob' || !/^\d+$/.test(size) || reply[end]!==10)
        throw Error('Could not read committed blob '+path);
      const bytes = reply.subarray(newline+1,end);
      if (createHash(algorithm).update('blob '+bytes.length+'\0').update(bytes).digest('hex')!==id)
        throw Error('Committed blob changed '+path);
      files.set(path,{link:mode==='120000',bytes});
      start = end+1;
    }
  }
  return path=>files.get(path);
}

function assertClean(git, head, branch) {
  if (git(['symbolic-ref', '-q', 'HEAD'], {allowFailure: true})?.trim() !== branch) {
    const name = branch.slice('refs/heads/'.length);
    throw Error('The public clone must be on '+name+'. Run git switch '+name+' in the public clone.');
  }
  if (git(['rev-parse', 'HEAD']).trim() !== head) throw Error('The public clone moved from its checked revision.');
  if (git(['status', '--porcelain=v1', '--untracked-files=all'])) throw Error('The public clone must have a clean working tree.');
}

function githubRepo(origin) {
  if (typeof origin !== 'string') return;
  const match = /^(?:(?:git\+)?(https?|ssh):\/\/(?:[^@/\s]+@)?([\w.-]+)(?::(\d+))?\/|[^@/:\s]+@([\w.-]+):)([\w.-]+)\/([\w.-]+)\/?$/i.exec(origin);
  if (!match) return;
  const [, scheme, urlHost, port, sshHost, owner, name] = match;
  const repository = name.replace(/\.git$/i, '');
  if (!repository || [owner, repository].some(part => part === '.' || part === '..')) return;
  const defaultPort = {https: '443', http: '80', ssh: '22'}[scheme?.toLowerCase()];
  const host = (urlHost ?? sshHost).toLowerCase() + (port && port !== defaultPort ? ':' + port : '');
  return host + '/' + owner + '/' + repository;
}

function sameRepository(left, right) {
  if (left === right) return true;
  const repo = githubRepo(left);
  return !!repo && repo === githubRepo(right);
}

function publishedMarker(git, ref) {
  const entry = git(['ls-tree', ref, '--', marker]).trim();
  if (!entry) return undefined;
  if (!entry.startsWith('100644 blob ')) throw Error('PUBLISHED must be a regular file.');
  const contents = git(['show', ref + ':' + marker]).trim();
  const match = /^([a-f0-9]{40}|[a-f0-9]{64}) (\d{4}-\d{2}-\d{2})$/.exec(contents);
  if (!match) throw Error('PUBLISHED must contain a private commit ID and UTC date.');
  return {revision:match[1],date:match[2]};
}

function verifyMarkerChain(source, target, head, firstPublication) {
  const latest = publishedMarker(target, head);
  if (!latest) {
    if (target(['log', '--full-history', '-1', '--format=%H', head, '--', marker]).trim())
      throw Error('The public clone has a missing PUBLISHED marker in its existing PUBLISHED marker chain.');
    if (!firstPublication) throw Error('The public branch has no PUBLISHED history. Use --first-publication to start it.');
    return;
  }
  const commits = target(['log', '--first-parent', '--format=%H', head, '--', marker]).trim().split(/\r?\n/).filter(Boolean);
  let newer = main;
  for (const commit of commits) {
    const revision = publishedMarker(target, commit)?.revision;
    if (!revision || !ancestor(source, revision, newer)) throw Error('The public clone has an invalid PUBLISHED marker chain.');
    newer = revision;
  }
  return latest.revision;
}

function releaseNotes(source, previous, commit, scan) {
  return source(['log', '--encoding=UTF-8', '--format=%B', '-z', previous + '..' + commit]).split('\0')
    .map(message => message.split(/\r?\n/, 1)[0].trim())
    .filter(subject => subject && !scan.scanText('release-notes', subject).length)
    .slice(0, 10).map(subject => '- ' + subject);
}

// Fragments in docs/changes/ are entries for the current version that are not folded into CHANGELOG.md yet.
function changelogSection(markdown, version, fragments = '') {
  for (const section of markdown.split(/^## /m).slice(1)) {
    const [heading, ...lines] = section.trimEnd().split(/\r?\n/);
    if (releaseVersion(heading.trim())?.version !== version) continue;
    const body = lines.join('\n').replace(/^\s*\n/, '');
    if (body || fragments) return [fragments, body].filter(Boolean).join('\n');
  }
  if (fragments) return fragments;
  throw Error('CHANGELOG.md needs a section for '+version+' before creating a release.');
}

// Changelog items: a '- ' line and the indented lines that continue it. A blank line or heading ends an item.
function changelogItems(text) {
  const items = [];
  let open = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('- ')) { items.push(line.trimEnd()); open = true; }
    else if (open && /^\s+\S/.test(line)) items[items.length-1] += '\n'+line.trimEnd();
    else open = false;
  }
  return items;
}

// A canary lists the entries added since the previous canary first; the version's full list follows, folded.
function canaryChangelog(full, previous, version) {
  if (previous === undefined) return '## Changelog\n\n'+full;
  const known = new Set(changelogItems(previous));
  const added = changelogItems(full).filter(item => !known.has(item));
  return '## Changes since the previous canary\n\n'+(added.join('\n') || 'No changelog entries since the previous canary.')+
    '\n\n<details>\n<summary>All changes in '+version+' so far</summary>\n\n'+full+'\n\n</details>';
}

function holdsReleaseTree(git, merged, entries) {
  const published = treeEntries(git, merged);
  return published.find(entry => entry.path === marker)?.mode === '100644' &&
    JSON.stringify(published.filter(entry => entry.path !== marker)) === JSON.stringify(entries);
}

function releaseCommit(git, ref, revision) {
  const candidates = git(['log', '--first-parent', '--format=%H', ref, '--', marker]).trim().split(/\r?\n/).filter(Boolean);
  return candidates.find(candidate => publishedMarker(git, candidate)?.revision === revision);
}

function mergedRelease(git, ref, revision, entries, branch) {
  const merged = releaseCommit(git, ref, revision);
  if (!merged) throw Error('The selected release has not been merged into origin/'+branch+'.');
  if (!holdsReleaseTree(git, merged, entries)) throw Error('The merged commit does not contain the verified release tree.');
  return merged;
}

function publish(settings, scratch, report) {
  const denylist = loadPublicDenylist({required:true});
  const canary = settings.channel === 'canary';
  const publicBranch = canary ? 'canary' : 'main';
  const publicRef = 'refs/heads/'+publicBranch;
  const hooks = join(scratch, 'no-hooks');
  const exported = join(scratch, 'export');
  const print = settings.json ? console.error : console.log;
  const {run, gitAt} = commands(settings.dryRun, hooks, print);
  const sourceRoot = realpathSync(gitAt(process.cwd())(['rev-parse', '--show-toplevel']).trim());
  const source = gitAt(sourceRoot);
  const commonDirectory = git => realpathSync(git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim());
  const commit = source(['rev-parse', '--verify', '--end-of-options', settings.ref + '^{commit}']).trim();
  if (!ancestor(source, commit, main)) throw Error('The selected commit must be reachable from main.');
  const algorithm = source(['rev-parse', '--show-object-format']).trim();
  const tracked = treeEntries(source, commit);
  if (tracked.some(({path}) => path.split('/')[0].toUpperCase() === marker)) {
    throw Error('PUBLISHED is reserved for the public repository.');
  }
  if (tracked.some(({path}) => path.split('/')[0].toUpperCase() === requestFile.toUpperCase())) {
    throw Error(requestFile+' is reserved for canary release requests.');
  }
  const manifest = tracked.find(({path}) => path === publishExcludeFile);
  if (manifest?.mode === '120000') throw Error(publishExcludeFile + ' must be a regular file.');
  const exclusions = parsePublishExclusions(manifest && source(['show', commit + ':' + publishExcludeFile]));
  const entries = tracked.filter(({path}) => isPublishedPath(path, exclusions));
  if (!entries.some(({path,mode}) => path==='package.json' && mode!=='120000')) throw Error('The export must contain package.json.');
  const {version, repository, crucibleReleaseCapabilities} = JSON.parse(source(['show', commit + ':package.json']));
  if (typeof version !== 'string' || releaseVersion(version)?.core !== version) {
    throw Error('The exported package.json must have a major.minor.patch version.');
  }

  const comparedFile = path => tracked.some(entry => entry.path === path) ? source(['show', commit + ':' + path]) : undefined;
  const uncompared = comparisonProblem(comparedFile(planningPrompt), comparedFile(comparisonRecord));
  if (uncompared) throw Error(uncompared);
  // A revision from before the fresh tester, such as a hotfix of an older release, has nobody to try it.
  const untried = tracked.some(entry => entry.path === tester) && trialProblem(source(['ls-tree', '-r', commit, '--', ...testedPaths]), comparedFile(testerRecord));
  if (untried) throw Error(untried);

  const publicRoot = realpathSync(resolve(settings.public));
  if (within(sourceRoot, publicRoot) || within(publicRoot, sourceRoot)) throw Error('Select a separate public clone.');
  const target = gitAt(publicRoot);
  const publicGit = commonDirectory(target);
  if (relative(publicRoot, realpathSync(target(['rev-parse', '--show-toplevel']).trim()))
      || relative(join(publicRoot, '.git'), publicGit) || !relative(commonDirectory(source), publicGit)) {
    throw Error('--public must point to the root of a standalone clone.');
  }
  if (target(['rev-parse', '--show-object-format']).trim() !== algorithm) throw Error('The clones have different Git object formats.');
  const origin = target(['remote', 'get-url', '--all', 'origin']).trim();
  const pushOrigin = target(['remote', 'get-url', '--push', '--all', 'origin']).trim();
  if (origin.includes('\n') || pushOrigin.includes('\n') || !sameRepository(origin, pushOrigin)) {
    throw Error('The public clone must have one matching fetch and push URL for origin.');
  }
  const localOrigin = target(['config', '--local', '--get-all', 'remote.origin.url']).trim();
  if (!origin || !sameRepository(origin, repository?.url) || !sameRepository(origin, localOrigin)) {
    throw Error('The clone origin must match the recorded public repository.');
  }
  const publicRepository = githubRepo(origin);
  const repo = publicRepository ? ['--repo', publicRepository] : [];
  const [apiHost, apiOwner, apiName] = publicRepository?.split('/') ?? [];
  const api = path => [apiHost ? `repos/${apiOwner}/${apiName}/${path}` : `repos/{owner}/{repo}/${path}`,
    ...(apiHost ? ['--hostname', apiHost] : [])];
  const resumeCommand = 'npm run publish-public -- '+[commit,'--public',publicRoot,'--channel',settings.channel,
    ...(settings.hotfix ? ['--hotfix',settings.hotfix] : []),
    ...(settings.message !== undefined ? ['--message',settings.message] : []),
    ...(settings.urgentCanary !== undefined ? ['--urgent-canary',settings.urgentCanary] : []),
    ...(settings.canarySequence !== undefined ? ['--canary-sequence',settings.canarySequence] : []),
    ...(settings.overrideSmoke !== undefined ? ['--override-smoke',settings.overrideSmoke] : []),
    ...(settings.overrideLegs !== undefined ? ['--override-legs',settings.overrideLegs] : []),
    settings.release ? '--release' : '--tag', ...(settings.json ? ['--json'] : [])].map(shellArgument).join(' ');
  const pushed = resume => { if (!settings.dryRun) report.resume = resume; };
  if (source(['remote']).split(/\r?\n/).includes('origin')) {
    const urls = source(['remote', 'get-url', '--all', 'origin']).trim().split(/\r?\n/);
    if (urls.some(url => url === origin || (publicRepository && githubRepo(url)?.toLowerCase() === publicRepository.toLowerCase()))) {
      throw Error('The public origin is configured as a working repository remote.');
    }
  }
  report.readTags = () => {
    const releases = target(['ls-remote','--tags','--refs','origin','refs/tags/v*']).trim().split(/\r?\n/)
      .map(line=>releaseVersion(line.split('\t')[1]?.slice('refs/tags/'.length)??''))
      .filter(Boolean).sort((a,b)=>compareReleaseVersions(b.version,a.version));
    return {
      stableTag: releases.find(release=>release.channel==='stable')?.tag ?? null,
      canaryTag: releases.find(release=>release.channel==='canary')?.tag ?? null,
    };
  };
  if (canary) {
    const {stableTag} = report.readTags();
    const stable = stableTag && releaseVersion(stableTag);
    if (stable && compareReleaseVersions(version, stable.version) <= 0) {
      const [major,minor,patch] = stable.version.split('.');
      throw Error('Canary '+version+' is not newer than stable '+stable.tag+
        '. A canary after a stable release is a pre-release of the next version: run npm version patch --no-git-tag-version'+
        ' until the version is above '+stable.version+' and add a ## '+major+'.'+minor+'.'+(BigInt(patch)+1n)+
        ' section to CHANGELOG.md.');
    }
  }
  const smokeState = defaultStateDirectory();
  if (!settings.stage && !hasSmokeDelivery(commit,smokeState) && !settings.overrideSmoke)
    throw Error('No recorded smoke delivery for '+commit+'. Run the release smoke.'+
      ' For an authorized override, pass --override-smoke with a reason.');
  const head = target(['rev-parse', 'HEAD']).trim();
  const remoteTip = ref => target(['ls-remote','--heads','origin',ref]).trim().split(/\s/,1)[0];
  const remote = remoteTip(publicRef);
  const initialCanary = canary && !remote && !settings.tag;
  const baseRef = initialCanary ? main : publicRef;

  if (!settings.dryRun) {
    mkdirSync(hooks);
    mkdirSync(exported);
  }

  const archive = join(scratch, 'release.tar');
  // Use isolated archive attributes so Git exports the exact blobs and paths from the commit.
  const archiveRepository = join(scratch, 'archive.git');
  if (!settings.dryRun) mkdirSync(archiveRepository);
  const archiver = gitAt(archiveRepository);
  archiver(['init', '--bare', '--template=', '--object-format=' + algorithm],{write:true});
  if (!settings.dryRun) {
    mkdirSync(join(archiveRepository, 'info'), {recursive: true});
    writeFileSync(join(archiveRepository, 'info', 'attributes'),
      '* -text -crlf -eol -filter -ident -working-tree-encoding -export-ignore -export-subst\n');
  }
  const objects = source(['rev-parse', '--path-format=absolute', '--git-path', 'objects']).trim();
  const omitted = [publishExcludeFile, ...exclusions].map(path => ':(top,literal,exclude)' + path);
  archiver(['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'archive', '--format=tar', '--output=' + archive, commit, '--', ...omitted],
    {write:true,overrides: {GIT_OBJECT_DIRECTORY: objects}});
  run('tar', ['-xf', 'release.tar', '-C', 'export'], scratch,{write:true});
  const readBlob = settings.dryRun ? committedBlobs(source,entries,algorithm) : undefined;
  const files = settings.dryRun ? [] : verifiedArchive(entries, exported, algorithm, scratch);
  const name = target(['config', '--local', '--get', 'user.name'], {allowFailure: true})?.trim();
  const email = target(['config', '--local', '--get', 'user.email'], {allowFailure: true})?.trim();
  if (!name || !email || /[\r\n<>]/.test(name + email)) throw Error('Configure a local Git name and email in the public clone.');
  const identity = {GIT_AUTHOR_NAME:name, GIT_COMMITTER_NAME:name, GIT_AUTHOR_EMAIL:email, GIT_COMMITTER_EMAIL:email};
  const scan = createPublicScan(exported, exclusions, readBlob, denylist);
  const hits = scan.scanFiles(entries.map(entry => entry.path));
  hits.push(...scan.scanText('git-name', name), ...scan.scanText('git-email', email));
  const urgentNote = settings.urgentCanary && 'Urgent canary: '+settings.urgentCanary;
  const sequenceNote = settings.canarySequence && 'Same-day canary: '+settings.canarySequence;
  const smokeNote = settings.overrideSmoke && 'Release smoke override: '+settings.overrideSmoke;
  const legsNote = settings.overrideLegs && 'Windows leg override: '+settings.overrideLegs;
  if (settings.message) hits.push(...scan.scanText('release-message', settings.message));
  if (urgentNote) hits.push(...scan.scanText('release-notes', urgentNote));
  if (sequenceNote) hits.push(...scan.scanText('release-notes', sequenceNote));
  if (smokeNote) hits.push(...scan.scanText('release-notes', smokeNote));
  if (legsNote) hits.push(...scan.scanText('release-notes', legsNote));
  if (hits.length) {
    reportHits(hits);
    throw Error('Public scan rejected the release.');
  }
  if (smokeNote) {
    if (!settings.dryRun) recordReleaseSmoke(smokeState,{commit,at:new Date().toISOString(),
      override:settings.overrideSmoke,channel:settings.channel});
    print(smokeNote);
  }
  const publishedText = path => entries.some(entry=>entry.path===path && entry.mode!=='120000')
    ? readBlob ? readBlob(path).bytes.toString('utf8') : readFileSync(join(exported,path),'utf8') : undefined;
  const changelog = publishedText('CHANGELOG.md') ?? '';
  const fragments = changelogFragments(entries.filter(entry=>isChangelogFragment(entry.path) && entry.mode!=='120000')
    .map(({path})=>({path,text:publishedText(path)})));
  if (!canary && fragments)
    throw Error('docs/changes/ holds changelog fragments. Run npm run changelog:fold, commit, and stage that revision before publishing stable.');
  const oldSetup = canary ? undefined : setupCommandDocs.find(path => {const text = publishedText(path) ?? '';return pinSetupCommand(text, version)!==text;});
  if (oldSetup)
    throw Error(oldSetup+' names another release in its setup command. Run npm run changelog:fold, commit, and stage that revision before publishing stable.');
  if (changelog.split(/^## /m).slice(1).some(section=>/^unreleased\s*$/i.test(section.split(/\r?\n/,1)[0]) &&
      section.split(/\r?\n/).slice(1).some(line=>line.trim())))
    throw Error('CHANGELOG.md has entries under ## Unreleased, which release notes never include. Move them into the ## '+
      version+' section.');
  if (!canary && !parseChangelog(changelog).some(section=>section.version===version))
    throw Error('CHANGELOG.md must contain a complete section for '+version+' before publishing stable.');
  if (canary && (settings.merge || settings.tag)) changelogSection(changelog, version, fragments);
  if (settings.stage || (!canary && (settings.merge || settings.tag || settings.release))) verifiedReleaseNotes(changelog, fragments);
  const releaseDate = new Date().toISOString().slice(0,10);
  const daily = date => date.replaceAll('-','');
  const tagFor = date => 'v'+version+(canary ? '-canary.'+daily(date) : '');
  const tagPrefix = 'refs/tags/';

  function remoteTags(date) {
    const day = daily(date);
    const pattern = tagPrefix+(canary ? 'v*-canary.'+day+'*' : tagFor(date));
    return new Map(target(['ls-remote','--tags','origin',pattern,pattern+'^{}'])
      .trim().split(/\r?\n/).filter(Boolean).map(line=>line.split('\t').reverse())
      .filter(([ref])=>!canary || releaseVersion(ref.slice(tagPrefix.length).replace(/\^\{\}$/,''))?.day===day));
  }
  function selectTag(date, merged) {
    if (canary) {
      // A same-day sequence must not sort below a canary already tagged on a later day.
      const latest = target(['ls-remote','--tags','--refs','origin',tagPrefix+'v'+version+'-canary.*']).trim().split(/\r?\n/)
        .map(line=>releaseVersion(line.split('\t')[1]?.slice(tagPrefix.length)??''))
        .filter(tag=>tag?.channel==='canary' && tag.core===version)
        .sort((a,b)=>compareReleaseVersions(b.version,a.version))[0];
      if (latest && latest.day > daily(date)) date = latest.day.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3');
    }
    const tag = tagFor(date);
    const listed = remoteTags(date);
    const refs = [...listed.keys()].filter(ref=>!ref.endsWith('^{}'));
    const existing = merged && refs.find(ref=>(listed.get(ref+'^{}')??listed.get(ref))===merged &&
      releaseVersion(ref.slice(tagPrefix.length))?.core===version);
    if (existing) return {tag:existing.slice(tagPrefix.length),exists:true};
    if (!refs.length) return {tag,exists:false};
    if (!canary) throw Error('Public tag '+tag+' already exists on origin. Run npm version patch --no-git-tag-version, update CHANGELOG.md, and stage the new revision.');
    let highest = 1n;
    for (const ref of refs) {
      const sequence = BigInt(releaseVersion(ref.slice(tagPrefix.length)).sequence ?? '1');
      if (sequence > highest) highest = sequence;
    }
    return {tag:tag+'.'+(highest+1n),exists:false};
  }
  // Every install set up from a published tag must see the new tag as an upgrade (#875).
  function requireReleaseSequence(tag) {
    const published = target(['ls-remote','--tags','--refs','origin','refs/tags/v*']).trim().split(/\r?\n/)
      .map(line=>line.split('\t')[1]?.slice(tagPrefix.length)).filter(name=>name && releaseVersion(name));
    const sequence = releaseSequence(published, tag);
    if (sequence.blocking.length) throw Error('The release sequence refuses '+tag+'. '+sequence.blocking.join(' '));
    const note = legacySequenceNote(sequence, tag);
    if (note) print(note);
  }
  function existingCanaryTag(publicCommit) {
    const listed = target(['ls-remote','--tags','origin',tagPrefix+'v*-canary.*']);
    for (const line of listed.trim().split(/\r?\n/)) {
      const [id, ref] = line.split('\t');
      if (id !== publicCommit) continue;
      const tag = releaseVersion(ref.slice(tagPrefix.length).replace(/\^\{\}$/,''));
      if (tag?.channel === 'canary') return tag;
    }
  }
  const history = (args, opts) => target(['--git-dir=' + archiveRepository,
    '--config-env=remote.origin.url=CRUCIBLE_PUBLIC_ORIGIN', ...args], {
    ...opts, overrides: {...opts?.overrides, CRUCIBLE_PUBLIC_ORIGIN: origin},
  });
  const fetchHistory = ref => history(['fetch','--no-tags','--no-recurse-submodules','origin',ref],{write:true});
  function requirePromotion() {
    if (canary) return;
    if (settings.hotfix) {
      const previous = target(['ls-remote','--tags','--refs','origin','refs/tags/v*']).trim().split(/\r?\n/)
        .map(line=>releaseVersion(line.split('\t')[1]?.slice('refs/tags/'.length)??''))
        .filter(release=>release?.channel==='stable' && release.version!==version)
        .sort((a,b)=>compareReleaseVersions(b.version,a.version))[0];
      const [major,minor,patch] = previous?.version.split('.')??[];
      if (!patch || version!==major+'.'+minor+'.'+(BigInt(patch)+1n))
        throw Error('A hotfix must increment the current stable patch version.');
    }
    if (settings.dryRun) {
      print('Would verify the release tree and hosted CI on the exact staged or published canary commit.');
      return;
    }
    let ciError;
    function verifyCandidate(candidate, subject) {
      if (!holdsReleaseTree(history,candidate,entries)) return false;
      verifyMarkerChain(source,history,candidate,false);
      try { requireStagedCi(candidate,subject,false); }
      catch (error) { ciError ??= error; return false; }
      return true;
    }
    const next = remoteTip(nextRef);
    if (next) {
      const staged = releaseCommit(history,loadTip(nextRef,next),commit);
      if (staged && verifyCandidate(staged,'staged commit')) return;
    }
    const pattern = tagPrefix+'v'+version+'-canary.*';
    const tags = target(['ls-remote','--tags','--refs','origin',pattern]).trim().split(/\r?\n/);
    for (const line of tags.filter(Boolean).reverse()) {
      const [id,ref] = line.split('\t');
      const tag = releaseVersion(ref.slice(tagPrefix.length));
      if (tag?.channel !== 'canary' || tag.core !== version) continue;
      fetchHistory(ref);
      if (history(['rev-parse','FETCH_HEAD']).trim() !== id) throw Error('Public tag '+tag.tag+' changed on origin. Retry the release.');
      const candidate = history(['rev-parse','--verify','--quiet',id+'^{commit}'],{allowFailure:true})?.trim();
      if (!candidate || publishedMarker(history,candidate)?.revision !== commit || !holdsReleaseTree(history,candidate,entries)) continue;
      const info = run('gh',['api',...api('releases/tags/'+tag.tag),'--jq',
        '{tagName:.tag_name,isDraft:.draft,isPrerelease:.prerelease,publishedAt:.published_at}'],publicRoot,{allowFailure:true});
      if (!info) continue;
      const release = JSON.parse(info);
      if (release.tagName === tag.tag && release.isDraft === false && release.isPrerelease === true &&
          Number.isFinite(Date.parse(release.publishedAt)) && verifyCandidate(candidate,'published canary')) return;
    }
    if (ciError) throw ciError;
    throw Error('Stable promotion requires the verified release tree on origin/next or in a published canary for '+version+'.');
  }
  function requireMergedCi(merged) {
    const listed = run('gh', ['run','list',...repo,'--workflow','ci.yml','--branch',publicBranch,'--commit',merged,
      '--event','push','--limit','1','--json','attempt,databaseId,event,headBranch,headSha,status,conclusion,url'],publicRoot,{write:true});
    if (settings.dryRun) return null;
    const runInfo = JSON.parse(listed)[0];
    const targetCommit = 'origin/'+publicBranch+' at '+merged;
    const retry = settings.release ? ' Run this command again after the push run succeeds.' : ' Rerun with --tag after the push run succeeds.';
    if (runInfo?.headSha !== merged || runInfo.headBranch !== publicBranch || runInfo.event !== 'push')
      throw Error('No CI (ci.yml) push run found for '+targetCommit+'.'+retry);
    const name = 'CI run '+runInfo.databaseId+' ('+runInfo.url+')';
    if (runInfo.status !== 'completed' || runInfo.conclusion !== 'success') {
      const state = runInfo.status === 'completed' ? runInfo.conclusion || 'completed without a conclusion' : runInfo.status;
      throw Object.assign(Error(name+' for '+targetCommit+' is '+state+'.'+retry), {ciRun:runInfo});
    }
    if (!settings.json) print('Verified '+name+' for '+targetCommit+'.');
    requireLegs(runInfo);
    return runInfo;
  }
  // The upgrade job's informational legs (#909, #910) are continue-on-error, so a failed leg leaves `ci` green. The job's
  // final step then uploads `windows-legs-failed-<run_attempt>`, and promotion refuses unless the owner overrides it. The
  // artifacts API lists every attempt, so only the run's current attempt counts: a green rerun is not blocked.
  function requireLegs(info) {
    const legsRoute = settings.release ? ' to the separate steps --merge and --tag' : '';
    if (settings.dryRun || !info?.databaseId) return;
    const name = 'CI run '+info.databaseId+' ('+info.url+')';
    const unlisted = Error('Could not list artifacts of CI run '+info.databaseId+'; retry, or pass --override-legs with a reason'+legsRoute+'.');
    const listed = run('gh',['api',...api('actions/runs/'+info.databaseId+'/artifacts?per_page=100')],publicRoot,{allowFailure:true});
    let names;
    try { names = JSON.parse(listed).artifacts.map(artifact=>artifact.name); }
    catch { if (settings.overrideLegs !== undefined) return; throw unlisted; }
    if (!names.includes(legsFailedArtifact+'-'+(info.attempt ?? 1))) return;
    if (settings.overrideLegs === undefined)
      throw Error(name+' passed with a failed informational Windows leg (update with a goal in flight, or the npm shim smoke); its `windows-legs-failed` artifact names it. '+
        'Fix the leg and rerun CI, or for an authorized override pass --override-legs with a reason'+legsRoute+'.');
    if (!settings.json) print('Windows leg override on '+name+': '+settings.overrideLegs);
  }
  // The run on this exact commit decides. When its files already passed, that run skipped the tests itself (.github/scripts/reuse-passed-ci.mjs).
  function requireStagedCi(staged, subject = 'staged commit', wait = settings.wait) {
    const list = () => {
      const listed = run('gh',['run','list',...repo,'--workflow','ci.yml','--commit',staged,'--limit','100',
        '--json','attempt,databaseId,event,headBranch,headSha,status,conclusion,url'],publicRoot,{write:true});
      // Pull request runs can check out a synthetic merge instead of the reported head.
      return settings.dryRun ? [] : JSON.parse(listed).filter(info=>
        info.headSha===staged && ['push','workflow_dispatch'].includes(info.event));
    };
    const success = info => info.status === 'completed' && info.conclusion === 'success';
    const pending = info => info.status !== 'completed';
    let runs = list();
    if (settings.dryRun) return null;
    const waiting = runs.find(pending);
    if (wait && waiting && !runs.some(success)) {
      print('Waiting for CI run '+waiting.databaseId+' ('+waiting.url+') for '+subject+' '+staged+'.');
      run('gh',['run','watch',String(waiting.databaseId),...repo,'--exit-status'],publicRoot,{write:true,allowFailure:true});
      runs = list();
    }
    const green = runs.find(success);
    if (green) {
      if (!settings.json) print('Verified CI run '+green.databaseId+' ('+green.url+') for '+subject+' '+staged+'.');
      requireLegs(green);
      return green;
    }
    const info = runs.find(pending) ?? runs[0];
    if (!info) throw Error('No CI (ci.yml) run found for '+subject+' '+staged+'. Retry after GitHub starts the run.');
    const state = pending(info) ? info.status : info.conclusion || 'completed without a conclusion';
    const retry = pending(info) ? settings.release ? ' Run this command again when it has ended.' : ' Retry with --wait to watch the run.' : ' Retry after CI succeeds.';
    throw Object.assign(Error('CI run '+info.databaseId+' ('+info.url+') for '+subject+' '+staged+' is '+state+'.'+retry),
      {ciRun:info});
  }
  // "Tested with": the exact versions upstream.json pins in this release, plus what Windows CI recorded when that run
  // uploaded its tested-with artifact (a run from before the artifact existed, or an unreadable one, adds nothing).
  function testedWithNote(ciRun) {
    const text = publishedText('upstream.json');
    if (!text) return '';
    let pins, record;
    try { pins = validateUpstreamPins(JSON.parse(text)); } catch { return ''; }
    if (ciRun?.databaseId && !settings.dryRun) {
      let directory;
      try {
        directory = mkdtempSync(join(tmpdir(),'crucible-tested-with-'));
        run('gh',['run','download',String(ciRun.databaseId),...repo,'--name','tested-with','--dir',directory],publicRoot);
        record = parseTestedWithRecord(readFileSync(join(directory,'tested-with.json'),'utf8'));
      } catch {} finally { if (directory) rmSync(directory,{recursive:true,force:true}); }
    }
    const note = '\n\n'+testedWithSection(pins,record);
    const hits = scan.scanText('release-notes', note);
    if (hits.length) {
      reportHits(hits);
      throw Error('Public scan rejected the release notes.');
    }
    return note;
  }
  // The previous canary's entries for this version, read from its public commit. Without one, or when it cannot be
  // read, the notes list the full section.
  function previousCanaryEntries(git, previous) {
    if (!canary || !previous || previous.startsWith('<')) return;
    try {
      return changelogSection(git(['show', previous+':CHANGELOG.md']), version, committedFragments(git, previous)) || undefined;
    } catch { return; }
  }
  function verifiedReleaseNotes(markdown, pending, previous, git = target) {
    const summary = settings.message ?? ('Crucible '+version+(canary ? ' canary (pre-release of '+version+')' : ''));
    const capability = Array.isArray(crucibleReleaseCapabilities) && crucibleReleaseCapabilities.includes(sequenceCapability)
      ? '\n'+sequenceMarker : '';
    const notes = [summary+capability, urgentNote, sequenceNote, smokeNote, legsNote, canaryChangelog(changelogSection(markdown, version, pending), previousCanaryEntries(git, previous), version)]
      .filter(Boolean).join('\n\n');
    const noteHits = scan.scanText('release-notes', notes);
    if (noteHits.length) {
      reportHits(noteHits);
      throw Error('Public scan rejected the release notes.');
    }
    return notes;
  }
  // The newest released canary of this version that the released commit follows. A staged commit that was never
  // released does not count, and the first canary of a version has none.
  function previousCanaryOf(git, commit) {
    if (!canary || commit.startsWith('<')) return;
    try {
      const pattern = tagPrefix+'v'+version+'-canary.*';
      const released = new Map();
      for (const line of target(['ls-remote','--tags','origin',pattern,pattern+'^{}']).trim().split(/\r?\n/)) {
        const [id, ref] = line.split('\t');
        if (id && ref) released.set(ref.replace(/\^\{\}$/,''), ref.endsWith('^{}') ? id : released.get(ref) ?? id);
      }
      const commits = new Set([...released.values()].filter(id => id !== commit));
      if (!commits.size) return;
      return git(['rev-list','--max-count=1000',commit]).trim().split(/\r?\n/).find(id => commits.has(id));
    } catch { return; }
  }
  function committedFragments(read, commit) {
    return changelogFragments(read(['ls-tree', '-z', '--name-only', commit, '--', ...changelogFragmentPaths]).split('\0')
      .filter(isChangelogFragment).map(path=>({path,text:read(['show', commit+':'+path])})));
  }
  function publishTag(git, merged, date, {read = git, staged = false, advance = false, planned} = {}) {
    const markdown = merged === '<merged-commit>' ? changelog : read(['show', merged+':CHANGELOG.md']);
    const notes = verifiedReleaseNotes(markdown, merged === '<merged-commit>' ? fragments : committedFragments(read, merged),
      previousCanaryOf(read, merged), read);
    const {tag,exists} = settings.dryRun && planned ? planned : selectTag(date,settings.tag?merged:undefined);
    if (planned && planned.tag !== tag) throw Error('The canary slot changed on origin. Retry with --tag.');
    if (!exists) requireReleaseSequence(tag);
    const tagRef = tagPrefix+tag, title = 'Crucible '+tag.slice(1);
    const ciRun = staged ? requireStagedCi(merged) : requireMergedCi(merged);
    const releaseBody = notes+testedWithNote(ciRun);
    if (!exists) {
      git(['-c', 'tag.gpgSign=false', 'tag', '--annotate', '--message', title, tag, merged], {write: true, overrides: identity});
      git(['push', '--no-follow-tags', '--recurse-submodules=no',
        ...(advance ? ['--atomic','--force-with-lease='+publicRef+':'+remote] : []),
        'origin', ...(advance ? [merged+':'+publicRef] : []), tagRef + ':' + tagRef], {write: true});
      if (!settings.dryRun) report.publishedTag = tag;
      pushed('Resume with: '+resumeCommand);
    }
    if (settings.dryRun) print('Would wait until GitHub reports tag '+tag+'.');
    else if (!waitFor(()=>run('gh',['api',...api('git/ref/tags/'+tag),'--jq','.ref'],publicRoot,{allowFailure:true})
        ?.trim() === tagRef))
      throw Error('GitHub did not report tag '+tag+' within two minutes.');
    run('gh',['api',...api('releases'),'-X','POST','-f','tag_name='+tag,'-f','name='+title,'-f','body='+releaseBody,
      '-F','prerelease='+canary,'-f','make_latest='+!canary,'--jq','.html_url'],publicRoot,{write:true});
    if (!settings.dryRun) report.publishedTag = tag;
    return {status:settings.dryRun?'planned':'released',tag,commit:merged,branch:publicBranch,channel:settings.channel,ciRun};
  }
  // A commit that carries the release request workflow is tagged and released by that workflow on the public
  // repository: push a request branch, which needs no tag push or release API access from here. A canary is the
  // staged commit; a stable release is the merged commit on main and needs the stable capability in its package.json.
  const requestsRelease = (commit, git = read) => {
    if (commit.startsWith('<') || !git(['ls-tree', commit, '--', requestWorkflow]).trim()) return false;
    if (canary) return true;
    const capabilities = JSON.parse(git(['show', commit+':package.json'])).crucibleReleaseCapabilities;
    return Array.isArray(capabilities) && capabilities.includes(stableRequestCapability);
  };
  function requestTag(commit, date, {git = read, planned, passed} = {}) {
    const notes = verifiedReleaseNotes(git(['show', commit+':CHANGELOG.md']), committedFragments(git, commit), previousCanaryOf(git, commit), git);
    const {tag,exists} = settings.dryRun && planned ? planned : selectTag(date, settings.tag || settings.release ? commit : undefined);
    if (planned && planned.tag !== tag) throw Error('The release tag slot changed on origin. Retry with --tag.');
    if (!exists) requireReleaseSequence(tag);
    const title = 'Crucible '+tag.slice(1);
    const ciRun = canary ? requireStagedCi(commit) : passed ?? requireMergedCi(commit);
    const branch = requestPrefix+tag, branchRef = 'refs/heads/'+branch;
    const release = canary ? 'prerelease' : 'release';
    // requestedAt makes every request a new commit, so pushing it again always starts the workflow.
    const body = JSON.stringify({version:1, channel:settings.channel, tag, commit, title, notes:notes+testedWithNote(ciRun),
      requestedAt:new Date().toISOString()}, null, 2)+'\n';
    const pending = remoteTip(branchRef);
    if (pending && !settings.dryRun) {
      fetchHistory(branchRef);
      let named;
      try { named = JSON.parse(history(['show', 'FETCH_HEAD:'+requestFile])).commit; } catch {}
      if (named !== commit) throw Error('Branch '+branch+' already requests '+tag+' for another commit. '+
        'Wait for its Release request workflow run, or delete the branch if it is abandoned.');
    }
    if (!settings.dryRun && !history(['rev-parse', '--verify', '--quiet', commit+'^{commit}'], {allowFailure:true})?.trim())
      fetchHistory(publicRef);
    const index = {GIT_INDEX_FILE: join(scratch, 'request-index')};
    const blob = history(['hash-object', '-w', '--stdin'], {write:true, input:body}).trim();
    history(['read-tree', commit+'^{tree}'], {write:true, overrides:index});
    history(['update-index', '--add', '--cacheinfo', '100644,'+blob+','+requestFile], {write:true, overrides:index});
    const tree = history(['write-tree'], {write:true, overrides:index}).trim();
    const request = history(['commit-tree', tree || '<request-tree>', '-p', commit, '-m', 'Request '+title],
      {write:true, overrides:identity}).trim() || '<request-commit>';
    // Pushing the same request again reruns the workflow, which resumes after a failed step.
    history(['push', '--no-follow-tags', '--recurse-submodules=no', '--force-with-lease='+branchRef+':'+pending,
      'origin', request+':'+branchRef], {write:true});
    print((settings.dryRun ? 'Would request ' : 'Requested ')+tag+' on '+branch+'. The Release request workflow '+
      (canary ? 'fast-forwards canary, pushes the tag and creates the prerelease.' : 'pushes the tag and creates the release.'));
    const result = {tag, commit, branch:publicBranch, channel:settings.channel, ciRun, request:branch};
    if (settings.dryRun) return {status:'planned', ...result};
    pushed('Follow the Release request workflow run for '+branch+'. If it fails, fix the cause and '+
      (settings.release ? 'run this again: '+resumeCommand : 'rerun this command, adding --tag once tag '+tag+' is on origin.'));
    if (canary && !settings.wait) return {status:'requested', ...result};
    const deadline = Date.now() + requestWatchMinutes * 60_000;
    let announced = false;
    for (;;) {
      const runs = run('gh', ['api', ...api('actions/runs?event=push&head_sha='+request), '--jq',
        '[.workflow_runs[]|select(.path==".github/workflows/canary-release.yml")|{status,conclusion,url:.html_url}]'],
        publicRoot, {allowFailure:true});
      const workflowRun = runs ? JSON.parse(runs)[0] : undefined;
      if (workflowRun && !announced) { print('Release request workflow run: '+workflowRun.url); announced = true; }
      if (workflowRun?.status === 'completed' && workflowRun.conclusion !== 'success')
        throw Error('The Release request workflow run '+workflowRun.url+' ended with '+workflowRun.conclusion+'.');
      const info = run('gh', ['api', ...api('releases/tags/'+tag), '--jq', '{isPrerelease:.prerelease,url:.html_url}'],
        publicRoot, {allowFailure:true});
      if (info && JSON.parse(info).isPrerelease === canary) {
        const tagged = target(['ls-remote', '--tags', 'origin', tagPrefix+tag+'^{}']).trim().split(/\s/, 1)[0];
        if (tagged !== commit) throw Error('Release '+tag+' exists but its tag does not point to '+commit+'.');
        report.publishedTag = tag;
        print('Released '+tag+': '+JSON.parse(info).url);
        return {status:'released', ...result};
      }
      if (Date.now() > deadline) throw Error('The Release request workflow did not publish the '+release+' '+tag+
        ' within '+requestWatchMinutes+' minutes. Check its run for '+branch+'.');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, checkPollSeconds * 1000);
    }
  }
  function requireChecks(subject, sha, required = ['ci']) {
    // The public repository has no required checks, so watch every check run of the commit.
    const list = () => run('gh',['api',...api('commits/'+sha+'/check-runs?per_page=100'),'--jq',checkBuckets],
      publicRoot,{write:true,allowFailure:true});
    // A job that waits for another may have no check run yet, so the commit's workflow runs must have ended too.
    const running = () => JSON.parse(run('gh',['api',...api('actions/runs?per_page=100&head_sha='+sha),'--jq',
      '[.workflow_runs[]|select(.status != "completed")|{status,url:.html_url}]'],publicRoot,{allowFailure:true}) || '[]').length > 0;
    const missing = () => required.filter(name=>!checks.some(check=>check.name===name));
    const reported = () => { const checks = JSON.parse(list() || '[]'); return checks.length && checks; };
    if (settings.dryRun) { list(); return; }
    let checks = waitFor(reported);
    if (!checks)
      throw Error('GitHub reported no checks for '+subject+' within two minutes.');
    const deadline = Date.now() + checkWatchHours * 3600_000;
    // Stop watching once any check has failed, as the pull request cannot merge then.
    while (checks.every(check=>['pass','skipping','pending'].includes(check.bucket)) &&
        (checks.some(check=>check.bucket==='pending') || (missing().length && running()))) {
      if (Date.now() > deadline) throw Error(subject+' still has running checks after '+
        checkWatchHours+' hours.');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, checkPollSeconds * 1000);
      checks = reported() || checks;
    }
    const unfinished = checks.filter(check=>!['pass','skipping'].includes(check.bucket));
    if (unfinished.length) throw Error(subject+' has checks that did not succeed: '+
      unfinished.map(check=>check.name+' ('+check.bucket+')').join(', ')+'.');
    // Read the list again: the last jobs may have reported between the two questions above.
    if (missing().length) checks = reported() || checks;
    const lacking = required.find(name=>!checks.some(check=>check.name===name && check.bucket==='pass'));
    if (lacking) throw Error(subject+' needs a passing check named '+lacking+'.');
  }
  const next = canary || settings.release ? remoteTip(nextRef) : '';
  const read = settings.dryRun ? target : history;
  function loadTip(ref, expected) {
    const available = read(['rev-parse','--verify','--quiet',expected+'^{commit}'],{allowFailure:true})?.trim();
    if (available || settings.dryRun) return available;
    fetchHistory(ref);
    if (history(['rev-parse','FETCH_HEAD']).trim() !== expected) throw Error('origin/'+ref.slice('refs/heads/'.length)+' advanced. Retry the release.');
    return expected;
  }
  // One command from a private commit to the published stable release. Everything that can refuse the release runs before
  // public main changes, and running it again continues where it stopped.
  function releaseStable() {
    const gh = (path, ...args) => run('gh',['api',...api(path),...args],publicRoot,{write:true});
    const usablePass = commit => {
      const found = passedRun({git:(args, {input} = {}) => history(args,{write:true,input}), github:path=>JSON.parse(gh(path)), commit});
      return found && {databaseId:found.id,url:found.html_url,headSha:found.head_sha,attempt:found.run_attempt,status:found.status,conclusion:found.conclusion};
    };
    const mixed = 'origin/main does not contain the verified release tree, because another commit landed on it during the merge. Nothing was tagged. '+
      'Bring that change into private main, export it to CI and release the new commit.';
    const mergedOn = () => { fetchHistory(publicRef); return releaseCommit(history,'FETCH_HEAD',commit); };
    const finish = merged => {
      if (!holdsReleaseTree(history,merged,entries)) throw Error(mixed);
      verifyMarkerChain(source,history,merged,false);
      if (!requestsRelease(merged,history)) throw Error('--release needs the Release request workflow in the released commit. Use --merge and --tag.');
      // Without a usable pass the run on main itself has to succeed, as for --tag.
      return requestTag(merged,publishedMarker(history,merged).date,{git:history,passed:usablePass(merged)});
    };
    const already = !settings.dryRun && mergedOn();
    if (already) return finish(already);
    const planned = selectTag(releaseDate);
    if (planned.exists) throw Error('Public tag '+planned.tag+' already exists on origin.');
    requireReleaseSequence(planned.tag);
    if (!entries.some(({path})=>path===requestWorkflow) || !crucibleReleaseCapabilities?.includes(stableRequestCapability))
      throw Error('--release needs the Release request workflow in the released commit. Use --merge and --tag.');
    const title = 'Crucible '+planned.tag.slice(1);
    const requestBody = previous => [settings.message,releaseNotes(source,previous,commit,scan).join('\n')].filter(Boolean).join('\n\n');
    if (settings.dryRun) {
      print('Would '+(staged ? 'use staged commit '+staged : 'stage the revision on next')+', wait for its CI and code scan, merge the release pull request and request '+planned.tag+'.');
      const tip = loadTip(publicRef,remoteTip(publicRef));
      const previous = tip && publishedMarker(target,tip)?.revision;
      print(previous ? 'Pull request: '+title+'\n\n'+requestBody(previous) : 'Fetch origin/main in the public clone to preview the pull request text.');
      return {status:'planned',tag:planned.tag,branch:publicBranch,channel:settings.channel};
    }
    const candidate = staged || report.stage(commit).staged;
    if (!staged) fetchHistory(nextRef);
    if (!holdsReleaseTree(history,candidate,entries)) throw Error('The staged commit does not contain the verified release tree.');
    print('Waiting for CI and the code scan on staged commit '+candidate+'.');
    requireChecks('Staged commit '+candidate,candidate,['ci','codeql']);
    let passed = usablePass(candidate);
    if (!passed) {
      // Its pass is over 24 hours old, or a public release came out since: a rerun looks again and then tests in full.
      const {databaseId, attempt = 1} = requireStagedCi(candidate,'staged commit',false);
      // Runs on one branch cancel each other, so a rerun here would stop the CI of a newer candidate.
      const other = JSON.parse(gh('actions/runs?branch=next&per_page=100','--jq',
        '[.workflow_runs[]|select(.path==".github/workflows/ci.yml" and .status!="completed")|{sha:.head_sha,url:.html_url}]')).find(run=>run.sha!==candidate);
      if (other) throw Error('CI run '+databaseId+' no longer counts, and CI run '+other.url+' is testing another revision on next. Run this command again when it has ended.');
      print('CI run '+databaseId+' no longer counts, so it runs again.');
      gh('actions/runs/'+databaseId+'/rerun','-X','POST');
      const deadline = Date.now() + checkWatchHours * 3600_000;
      for (;;) {
        const info = JSON.parse(gh('actions/runs/'+databaseId));
        if (info.run_attempt > attempt && info.status === 'completed') break;
        if (Date.now() > deadline) throw Error('CI run '+databaseId+' did not finish within '+checkWatchHours+' hours.');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,checkPollSeconds*1000);
      }
      passed = usablePass(candidate);
      if (!passed) throw Error('No usable CI pass on staged commit '+candidate+'. Read CI run '+databaseId+', fix the cause and run this command again.');
    }
    print('Verified CI run '+passed.databaseId+' ('+passed.url+') on the files of this release.');

    // The pull request holds exactly the staged files on top of public main.
    const tip = remoteTip(publicRef);
    if (mergedOn()) throw Error('origin/main received this release meanwhile. Run this command again.');
    if (history(['rev-parse','FETCH_HEAD']).trim() !== tip) throw Error('origin/main advanced. Run this command again.');
    const previous = verifyMarkerChain(source,history,tip,false);
    if (!ancestor(source,previous,commit)) throw Error('The published commit must precede the selected release.');
    const tree = history(['rev-parse',candidate+'^{tree}']).trim();
    const body = requestBody(previous);
    const proposal = history(['commit-tree',tree,'-p',tip,'-m',title],{write:true,overrides:identity}).trim();
    const branch = 'release/'+commit.slice(0,12), branchRef = 'refs/heads/'+branch;
    history(['push','--no-follow-tags','--recurse-submodules=no','--force-with-lease='+branchRef+':'+remoteTip(branchRef),
      'origin',proposal+':'+branchRef],{write:true});
    pushed('Resume with: '+resumeCommand);
    const open = JSON.parse(gh('pulls?state=open&base='+publicBranch+'&head='+(apiOwner ? apiOwner+':' : '')+branch));
    const bodyFile = join(scratch,'pr-body.txt');
    writeFileSync(bodyFile,body+'\n');
    const url = open.find(request=>request.head?.ref===branch)?.html_url ?? gh('pulls','-X','POST','-f','base='+publicBranch,'-f','head='+branch,'-f','title='+title,
      '-F','body=@'+bodyFile,'--jq','.html_url').trim();
    const number = /\/pull\/(\d+)$/.exec(url)?.[1];
    if (!number) throw Error('gh did not return a pull request URL.');
    print(url);
    const merge = ['pulls/'+number+'/merge','-X','PUT','-f','merge_method=squash','-f','sha='+proposal];
    // GitHub needs a moment before a new pull request can merge. It would also merge over a commit that lands on main
    // meanwhile, so every try looks at main first. The last try reports GitHub's refusal.
    const unmoved = () => { if (remoteTip(publicRef) !== tip) throw Error('origin/main advanced. Run this command again.'); };
    const merged = waitFor(()=>mergedOn() || (unmoved(),
      run('gh',['api',...api(merge[0]),...merge.slice(1)],publicRoot,{write:true,allowFailure:true}) !== undefined && mergedOn()))
      || mergedOn() || (unmoved(), gh(...merge), mergedOn());
    if (!merged) throw Error('The selected release has not been merged into origin/'+publicBranch+'.');
    if (history(['rev-parse',merged+'^{tree}']).trim() !== tree) throw Error(mixed);
    return finish(merged);
  }
  const nextTip = next && loadTip(nextRef,next);
  const staged = nextTip && (publishedMarker(read,nextTip)?.revision === commit ? nextTip : releaseCommit(read,nextTip,commit));
  if (staged) {
    const {date} = publishedMarker(read,staged);
    if (!holdsReleaseTree(read,staged,entries) || read(['show',staged+':'+marker]) !== commit+' '+date+'\n')
      throw Error('The staged commit does not contain the verified release tree.');
    verifyMarkerChain(source,read,staged,false);
    if (settings.stage) {
      print('Staged public commit '+staged+'.');
      return {staged};
    }
  }
  const stagedTag = staged && existingCanaryTag(staged);
  if (canary && stagedTag && (!settings.tag || stagedTag.core !== version))
    throw Error('The staged commit already has canary tag '+stagedTag.tag+' on origin.');
  if (canary && (settings.stage || staged || (settings.dryRun && next && !nextTip))) {
    if (settings.stage) {
      requireReleaseSequence(selectTag(releaseDate).tag);
      // Without a canary branch, keep the staged history even after a stable squash merge.
      const base = remote || next || remoteTip(main);
      const tip = loadTip(remote ? publicRef : next ? nextRef : main,base);
      let parent = tip;
      if (nextTip && tip && !ancestor(read,nextTip,tip)) {
        if (!ancestor(read,tip,nextTip)) throw Error('origin/next and '+baseRef.slice('refs/heads/'.length)+' have diverged.');
        parent = nextTip;
      }
      if (parent) {
        const previous = verifyMarkerChain(source,read,parent,settings.firstPublication);
        if (previous && (previous === commit || !ancestor(source,previous,commit)))
          throw Error('The staged commit must follow the latest PUBLISHED revision.');
      }
      const tree = buildTree(history);
      const proposal = history(['commit-tree',tree,'-p',parent || base,'-m','Stage Crucible '+version],
        {write:true,overrides:identity}).trim() || '<public-commit>';
      history(['push','--no-follow-tags','--recurse-submodules=no','--force-with-lease='+nextRef+':'+next,
        'origin',proposal+':'+nextRef],{write:true});
      print((settings.dryRun ? 'Would stage ' : 'Staged ')+'public commit '+proposal+'.');
      return {staged:proposal};
    }
    if (!staged) {
      print('Would inspect origin/next for the selected revision before choosing the canary publication path.');
      return;
    }
    const tip = remote && loadTip(publicRef,remote);
    if (settings.tag) {
      if (!remote || (tip && !ancestor(read,staged,tip)))
        throw Error('The staged release has not been merged into origin/'+publicBranch+'.');
      const day = stagedTag?.day;
      const date = day ? day.replace(/^(\d{4})(\d{2})(\d{2})$/,'$1-$2-$3') : releaseDate;
      return requestsRelease(staged) ? requestTag(staged,date) : publishTag(history,staged,date,{read,staged:true});
    }
    if (tip && !ancestor(read,tip,staged)) throw Error('origin/canary advanced past the staged commit or diverged from it.');
    if (requestsRelease(staged)) return requestTag(staged,releaseDate);
    return publishTag(history,staged,releaseDate,{read,staged:true,advance:true});
  }
  if (settings.release) return releaseStable();
  if (settings.tag) {
    if (!remote) throw Error('The selected release has not been merged into origin/'+publicBranch+'.');
    let read = history, ref = 'FETCH_HEAD';
    fetchHistory(publicRef);
    if (settings.dryRun) {
      read = target;
      ref = target(['rev-parse','--verify','--quiet',remote+'^{commit}'],{allowFailure:true})?.trim();
    }
    const merged = ref ? mergedRelease(read,ref,commit,entries,publicBranch) : '<merged-commit>';
    if (ref) verifyMarkerChain(source,read,merged,false);
    const date = ref ? publishedMarker(read,merged).date : releaseDate;
    if (!canary) selectTag(date,merged);
    requirePromotion();
    if (!canary && requestsRelease(merged, read)) return requestTag(merged, date, {git:read});
    return publishTag(history, merged, date, {read});
  }
  assertClean(target, head, baseRef);
  const planned = selectTag(releaseDate);
  const previous = verifyMarkerChain(source,target,head,settings.firstPublication);
  if (previous) {
    if (previous === commit) throw Error('That commit is already published.');
    if (!ancestor(source, previous, commit)) throw Error('The published commit must precede the selected release.');
  }
  const branch = 'release/'+(canary ? 'canary/'+planned.tag.split('-canary.')[1] : commit.slice(0,12));
  const baseTip = initialCanary ? remoteTip(main) : remote;
  if (head !== baseTip) throw Error('The public clone must be up-to-date with origin/'+baseRef.slice('refs/heads/'.length)+'.');
  if (target(['branch', '--list', branch]).trim()) throw Error('The local release branch already exists: ' + branch);
  if (target(['ls-remote', '--heads', 'origin', 'refs/heads/' + branch]).trim()) {
    throw Error('The remote release branch already exists: ' + branch);
  }
  const notes = previous ? releaseNotes(source, previous, commit, scan) : [];
  const body = [settings.message, notes.join('\n')].filter(Boolean).join('\n\n');
  const title = 'Crucible '+planned.tag.slice(1);
  const messageFile = join(scratch, 'message.txt');
  const bodyFile = join(scratch, 'pr-body.txt');
  if (!settings.dryRun) {
    writeFileSync(messageFile, [title, body].filter(Boolean).join('\n\n') + '\n');
    writeFileSync(bodyFile, body + '\n');
  }

  if (settings.merge) requirePromotion();
  function buildTree(git) {
    const published = commit + ' ' + releaseDate + '\n';
    const markerId = git(['hash-object', '-w', '--stdin'], {write: true, input: published}).trim();
    const objectIds = git(['hash-object', '-w', '--no-filters', '--stdin-paths'],
      {write: true, input: files.map(file => file.replaceAll(sep, '/')).join('\n') + (files.length ? '\n' : '')}).trim().split(/\r?\n/);
    if (!settings.dryRun && entries.some(({id}, index) => id !== objectIds[index])) throw Error('Public objects differ from the export.');
    const index = {GIT_INDEX_FILE: join(scratch, 'release-index')};
    const rows = [...entries, {mode:'100644', id:markerId, path:marker}];
    git(['update-index', '-z', '--index-info'], {write: true, overrides: index,
      input: rows.map(({mode, id, path}) => mode + ' ' + id + '\t' + path + '\0').join('')});
    return git(['write-tree'], {write: true, overrides: index}).trim() || '<export-tree>';
  }
  const tree = buildTree(target);

  assertClean(target, head, baseRef);
  const replace = ['-m', '-u', '--no-sparse-checkout', head, tree];
  target(['read-tree', '--dry-run', ...replace], {write: true});
  target(['switch', '-c', branch, head], {write: true});
  target(['read-tree', ...replace], {write: true});
  target(['commit', '--no-gpg-sign', '--allow-empty', '--cleanup=verbatim', '--file', messageFile], {write: true, overrides: identity});
  const proposal = settings.dryRun ? '<release-commit>' : target(['rev-parse','HEAD']).trim();
  if (!settings.dryRun) {
    const [proposalTree,parents] = target(['show','-s','--format=%T%n%P',proposal]).trim().split(/\r?\n/);
    if (proposalTree !== tree || parents !== head) throw Error('The public commit differs from the verified release tree or base.');
  }
  const clone = shellArgument(publicRoot);
  if (initialCanary) {
    target(['push','--no-follow-tags','--recurse-submodules=no','--force-with-lease='+publicRef+':','origin',head+':'+publicRef],{write:true});
    pushed('Resume with: git -C '+clone+' switch -C '+publicBranch+' '+head+' && git -C '+clone+' branch -D '+branch+
      ', then rerun the same publish-public command.');
  }
  target(['push', '--no-follow-tags', '--recurse-submodules=no', 'origin', proposal+':refs/heads/' + branch], {write: true});
  pushed('The release branch '+branch+' is on origin. Open a pull request from it into '+publicBranch+
    ', merge it once all its checks pass, then resume with: '+resumeCommand);
  const pr = run('gh', ['api', ...api('pulls'), '-X', 'POST', '-f', 'base='+publicBranch, '-f', 'head='+branch, '-f', 'title='+title,
    '-F', 'body=@'+bodyFile, '--jq', '.html_url'], publicRoot, {write: true}).trim().split(/\r?\n/).at(-1);
  if (!settings.dryRun) {
    if (!/^https?:\/\/\S+\/pull\/\d+$/.test(pr)) throw Error('gh did not return a pull request URL.');
    print(pr);
    pushed('Merge the release pull request '+pr+' once all its checks pass, then resume with: '+resumeCommand);
  }
  if (settings.merge) {
    const url = pr || '<pull-request-url>';
    const pull = 'pulls/'+(/\/pull\/(\d+)$/.exec(url)?.[1] ?? '<number>');
    requireChecks('The release pull request '+url, proposal);
    const usePullRequest = !canary ||
      run('gh',['api',...api('branches/'+publicBranch),'--jq','.protected'],publicRoot,{write:true}).trim() !== 'false';
    if (!(settings.dryRun && initialCanary) && head !== remoteTip(publicRef))
      throw Error('origin/'+publicBranch+' advanced while the release pull request was open.');
    if (canary) {
      const info = run('gh',['api',...api(pull),'--jq','{baseRefName:.base.ref,headRefOid:.head.sha,state:(.state|ascii_upcase)}'],
        publicRoot,{write:true});
      if (!settings.dryRun) {
        const request = JSON.parse(info);
        if (request?.baseRefName !== publicBranch) throw Error('The pull request base is no longer '+publicBranch+'.');
        if (remoteTip(publicRef) !== head) throw Error('origin/'+publicBranch+' advanced while the release pull request was open.');
        if (request.state !== 'OPEN' || request.headRefOid !== proposal) throw Error('The release pull request changed after checks passed.');
      }
    }
    if (usePullRequest) {
      run('gh',['api',...api(pull+'/merge'),'-X','PUT','-f','merge_method=squash','-f','sha='+proposal],publicRoot,{write:true});
    } else {
      // The checked release commit is already a child of the pinned canary tip.
      target(['push','--no-follow-tags','--recurse-submodules=no','--force-with-lease='+publicRef+':'+head,
        'origin',proposal+':'+publicRef],{write:true});
    }
    pushed('Resume with: '+resumeCommand);
    const tracking = 'refs/remotes/origin/'+publicBranch;
    target(['fetch','--no-tags','--no-recurse-submodules','origin',publicRef+':'+tracking],{write:true});
    const merged = settings.dryRun ? '<merged-commit>' : mergedRelease(target,tracking,commit,entries,publicBranch);
    if (!settings.dryRun && target(['rev-parse', merged + '^{tree}']).trim() !== tree) {
      throw Error('origin/'+publicBranch+' does not contain the verified release tree.');
    }
    target(initialCanary ? ['switch','-c',publicBranch,head] : ['switch',publicBranch],{write:true});
    target(['merge', '--ff-only', tracking], {write: true});
    if (!canary && requestsRelease(merged, target)) return requestTag(merged, releaseDate, {git:target, planned});
    return publishTag(target, merged, releaseDate,{planned});
  }
}

let settings, result;
const report = {};
try {
  settings = options(process.argv.slice(2));
  if (settings.dryRun) result = publish(settings,'<scratch>',report);
  else {
    // A private directory (mkdtemp creates it with mode 0700) holds every scratch file of the publish.
    const scratch = mkdtempSync(join(tmpdir(),'crucible-public-'));
    // --release stages through the same code as --stage, in a scratch directory of its own.
    report.stage = ref => {
      const own = join(scratch,'stage');
      mkdirSync(own);
      return publish({ref,public:settings.public,channel:'canary',stage:true,json:settings.json},own,{});
    };
    try { result = publish(settings,scratch,report); }
    finally { rmSync(scratch,{recursive:true,force:true}); }
  }
} catch (error) {
  const message = error.message+(report.resume ? '\n'+report.resume : '');
  if (settings?.json) result = {status:'error',message,ciRun:error.ciRun??null,resume:report.resume??null};
  else console.error(message);
  process.exitCode = 1;
}
let currentTags;
try { currentTags = report.readTags?.(); }
catch (error) { console.error('Could not read current public tags. '+error.message); }
const summary = settings?.json ? console.error : console.log;
summary('Published tag: '+(report.publishedTag ?? 'none'));
summary('Current stable tag: '+(currentTags?.stableTag ?? (currentTags ? 'none' : 'unavailable')));
summary('Current canary tag: '+(currentTags?.canaryTag ?? (currentTags ? 'none' : 'unavailable')));
if (settings?.json) console.log(JSON.stringify({...result,...currentTags,publishedTag:report.publishedTag??null}));
