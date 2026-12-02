import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {createPublicScan, isPublishedPath, parsePublishExclusions, publishExcludeFile, reportHits} from './public-scan.mjs';

const main = 'refs/heads/main';
const marker = 'PUBLISHED';
const usage = 'Usage: npm run publish-public -- <commit-or-branch> --public <clone> [--message <one line>] [--merge | --tag] [--dry-run]';

function options([ref, ...args]) {
  const parsed = {ref};
  if (!ref || ref.startsWith('-')) throw Error(usage);
  while (args.length) {
    const option = args.shift();
    if (option === '--merge' && !parsed.merge) parsed.merge = true;
    else if (option === '--tag' && !parsed.tag) parsed.tag = true;
    else if (option === '--dry-run' && !parsed.dryRun) parsed.dryRun = true;
    else if (option === '--public' && !parsed.public) parsed.public = args.shift();
    else if (option === '--message' && parsed.message === undefined) parsed.message = args.shift() ?? '';
    else throw Error(usage);
  }
  if (!parsed.public || parsed.public.startsWith('--') || (parsed.merge && parsed.tag)) throw Error(usage);
  if (parsed.message !== undefined && (!parsed.message.trim() || /[\r\n\x00]/.test(parsed.message))) {
    throw Error('--message must contain one nonempty line.');
  }
  return parsed;
}

function commands(dryRun, hooks) {
  const env = {...process.env, GIT_OPTIONAL_LOCKS: '0', GH_PROMPT_DISABLED: '1'};
  for (const key of Object.keys(env)) {
    if (/^(?:GIT_(?:CONFIG(?:_.*)?|DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|REPLACE_REF_BASE|GRAFT_FILE|SHALLOW_FILE|PREFIX|QUARANTINE_PATH)|GH_REPO)$/i.test(key)) delete env[key];
  }
  env.GIT_NO_REPLACE_OBJECTS = '1';

  function run(program, args, cwd, {write = false, input, overrides, allowFailure = false} = {}) {
    if (dryRun) console.log((write ? 'Would run ' : 'Run ') + '[' + cwd + '] ' + program + ' ' +
      args.map(arg => !arg || /\s/.test(arg) ? JSON.stringify(arg) : arg).join(' '));
    if (dryRun && write) return '';
    try {
      return execFileSync(program, args, {
        cwd, env: {...env, ...overrides}, input, encoding: 'utf8', windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024,
      });
    } catch (error) {
      if (allowFailure && error.status === 1) return undefined;
      throw Error(program + ' ' + args[0] + ' failed. ' + (error.stderr?.trim() || error.message));
    }
  }
  const gitAt = cwd => (args, settings) => run('git', ['-c', 'core.hooksPath=' + hooks, ...args], cwd, settings);
  return {run, gitAt};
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

function assertClean(git, head) {
  if (git(['symbolic-ref', '-q', 'HEAD'], {allowFailure: true})?.trim() !== main
      || git(['rev-parse', 'HEAD']).trim() !== head) throw Error('The public clone must be on main at its checked revision.');
  if (git(['status', '--porcelain=v1', '--untracked-files=all'])) throw Error('The public clone must have a clean working tree.');
}

function githubRepo(origin) {
  const match = /^(?:(?:https?|ssh):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/|[^@/]+@([^/:]+):)([^/\s]+)\/([^/\s]+?)\/?$/.exec(origin);
  if (!match) return [];
  return ['--repo', (match[1] ?? match[2]) + '/' + match[3] + '/' + match[4].replace(/\.git$/i, '')];
}

function publishedRevision(git, ref) {
  if (!git(['ls-tree', ref, '--', marker]).trim()) return undefined;
  const contents = git(['show', ref + ':' + marker]).trim();
  const revision = /^([a-f0-9]{40}|[a-f0-9]{64}) \d{4}-\d{2}-\d{2}$/.exec(contents)?.[1];
  if (!revision) throw Error('PUBLISHED must contain a private commit ID and UTC date.');
  return revision;
}

function releaseNotes(source, target, head, commit, scan) {
  const previous = publishedRevision(target, head);
  if (!previous) return [];
  if (previous === commit) throw Error('That commit is already published.');
  if (!ancestor(source, previous, commit)) throw Error('The published commit must precede the selected release.');
  return source(['log', '--encoding=UTF-8', '--format=%B', '-z', previous + '..' + commit]).split('\0')
    .map(message => message.split(/\r?\n/, 1)[0].trim())
    .filter(subject => subject && !scan.scanText('release-notes', subject).length)
    .slice(0, 10).map(subject => '- ' + subject);
}

function mergedRelease(git, mainRef, revision, entries) {
  const candidates = git(['log', '--first-parent', '--format=%H', mainRef, '--', marker]).trim().split(/\r?\n/).filter(Boolean);
  const merged = candidates.find(candidate => publishedRevision(git, candidate) === revision);
  if (!merged) throw Error('The selected release has not been merged into origin/main.');
  const published = treeEntries(git, merged);
  if (published.find(entry => entry.path === marker)?.mode !== '100644'
      || JSON.stringify(published.filter(entry => entry.path !== marker)) !== JSON.stringify(entries)) {
    throw Error('The merged commit does not contain the verified release tree.');
  }
  return merged;
}

function publish(settings, scratch) {
  const hooks = join(scratch, 'no-hooks');
  const exported = join(scratch, 'export');
  mkdirSync(hooks);
  mkdirSync(exported);
  const {run, gitAt} = commands(settings.dryRun, hooks);
  const sourceRoot = realpathSync(gitAt(process.cwd())(['rev-parse', '--show-toplevel']).trim());
  const source = gitAt(sourceRoot);
  const commonDirectory = git => realpathSync(git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim());
  const commit = source(['rev-parse', '--verify', '--end-of-options', settings.ref + '^{commit}']).trim();
  if (!ancestor(source, commit, main)) throw Error('The selected commit must be reachable from main.');
  const branch = 'release/' + commit.slice(0, 12);
  const algorithm = source(['rev-parse', '--show-object-format']).trim();
  const tracked = treeEntries(source, commit);
  if (tracked.some(({path}) => path.split('/')[0].toUpperCase() === marker)) {
    throw Error('PUBLISHED is reserved for the public repository.');
  }
  const manifest = tracked.find(({path}) => path === publishExcludeFile);
  if (manifest?.mode === '120000') throw Error(publishExcludeFile + ' must be a regular file.');
  const exclusions = parsePublishExclusions(manifest && source(['show', commit + ':' + publishExcludeFile]));
  const entries = tracked.filter(({path}) => isPublishedPath(path, exclusions));

  const archive = join(scratch, 'release.tar');
  // Use isolated archive attributes so Git exports the exact blobs and paths from the commit.
  const archiveRepository = join(scratch, 'archive.git');
  mkdirSync(archiveRepository);
  const archiver = gitAt(archiveRepository);
  archiver(['init', '--bare', '--template=', '--object-format=' + algorithm]);
  mkdirSync(join(archiveRepository, 'info'), {recursive: true});
  writeFileSync(join(archiveRepository, 'info', 'attributes'),
    '* -text -crlf -eol -filter -ident -working-tree-encoding -export-ignore -export-subst\n');
  const objects = source(['rev-parse', '--path-format=absolute', '--git-path', 'objects']).trim();
  const omitted = [publishExcludeFile, ...exclusions].map(path => ':(top,literal,exclude)' + path);
  archiver(['-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'archive', '--format=tar', '--output=' + archive, commit, '--', ...omitted],
    {overrides: {GIT_OBJECT_DIRECTORY: objects}});
  run('tar', ['-xf', 'release.tar', '-C', 'export'], scratch);
  const files = verifiedArchive(entries, exported, algorithm, scratch);
  const scan = createPublicScan(exported, console.log, exclusions);
  const hits = scan.scanFiles(entries.map(entry => entry.path));
  if (settings.message) hits.push(...scan.scanText('release-message', settings.message));
  if (hits.length) {
    reportHits(hits);
    throw Error('Public scan rejected the release.');
  }
  if (!entries.some(entry => entry.path === 'package.json' && entry.mode !== '120000')) {
    throw Error('The export must contain package.json.');
  }
  const {version} = JSON.parse(readFileSync(join(exported, 'package.json'), 'utf8'));
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(version)) {
    throw Error('The exported package.json must have a major.minor.patch version.');
  }
  const title = 'Crucible ' + version;
  const tag = 'v' + version;
  const tagRef = 'refs/tags/' + tag;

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
  if (origin.includes('\n') || target(['remote', 'get-url', '--push', '--all', 'origin']).trim() !== origin) {
    throw Error('The public clone must have one matching fetch and push URL for origin.');
  }
  const repo = githubRepo(origin);
  if (source(['remote']).split(/\r?\n/).includes('origin')) {
    const urls = source(['remote', 'get-url', '--all', 'origin']).trim().split(/\r?\n/);
    if (urls.some(url => url === origin || (repo.length && githubRepo(url)[1]?.toLowerCase() === repo[1].toLowerCase()))) {
      throw Error('The public origin is configured as a working repository remote.');
    }
  }
  function requireNewTag() {
    if (target(['ls-remote', '--tags', '--refs', 'origin', tagRef]).trim()) {
      throw Error('Public tag ' + tag + ' already exists on origin. Raise the version in package.json before publishing.');
    }
  }
  requireNewTag();
  const remoteMain = () => target(['ls-remote', '--exit-code', 'origin', main]).split(/\s/, 1)[0];
  const head = target(['rev-parse', 'HEAD']).trim();
  if (!settings.tag) {
    assertClean(target, head);
    if (head !== remoteMain()) throw Error('The public clone must be up-to-date with origin/main.');
    if (target(['branch', '--list', branch]).trim()) throw Error('The local release branch already exists: ' + branch);
    if (target(['ls-remote', '--heads', 'origin', 'refs/heads/' + branch]).trim()) {
      throw Error('The remote release branch already exists: ' + branch);
    }
  }
  const name = target(['config', '--local', '--get', 'user.name'], {allowFailure: true})?.trim();
  const email = target(['config', '--local', '--get', 'user.email'], {allowFailure: true})?.trim();
  if (!name || !email || /[\r\n<>]/.test(name + email)) throw Error('Configure a local Git name and email in the public clone.');
  const identity = {GIT_AUTHOR_NAME:name, GIT_COMMITTER_NAME:name, GIT_AUTHOR_EMAIL:email, GIT_COMMITTER_EMAIL:email};
  function publishTag(git, merged, notes) {
    requireNewTag();
    git(['-c', 'tag.gpgSign=false', 'tag', '--annotate', '--message', title, tag, merged], {write: true, overrides: identity});
    git(['push', '--no-follow-tags', '--recurse-submodules=no', 'origin', tagRef + ':' + tagRef], {write: true});
    run('gh', ['release', 'create', tag, ...repo, '--verify-tag', '--title', title, '--notes', notes], publicRoot, {write: true});
  }
  if (settings.tag) {
    // Read remote main in scratch so a manual merge can be tagged from a clone still on the release branch.
    const history = (args, opts) => target(['--git-dir=' + archiveRepository,
      '--config-env=remote.origin.url=CRUCIBLE_PUBLIC_ORIGIN', ...args], {
      ...opts, overrides: {...opts?.overrides, CRUCIBLE_PUBLIC_ORIGIN: origin},
    });
    history(['fetch', '--no-tags', '--no-recurse-submodules', 'origin', main]);
    const merged = mergedRelease(history, 'FETCH_HEAD', commit, entries);
    const notes = settings.message ?? history(['show', '-s', '--format=%b', merged]).trim();
    const noteHits = scan.scanText('release-notes', notes);
    if (noteHits.length) {
      reportHits(noteHits);
      throw Error('Public scan rejected the release notes.');
    }
    publishTag(history, merged, notes);
    return;
  }
  const notes = releaseNotes(source, target, head, commit, scan);
  const body = [settings.message, notes.join('\n')].filter(Boolean).join('\n\n');
  const messageFile = join(scratch, 'message.txt');
  const bodyFile = join(scratch, 'pr-body.txt');
  writeFileSync(messageFile, [title, body].filter(Boolean).join('\n\n') + '\n');
  writeFileSync(bodyFile, body + '\n');

  const published = commit + ' ' + new Date().toISOString().slice(0, 10) + '\n';
  const markerId = target(['hash-object', '-w', '--stdin'], {write: true, input: published}).trim();
  const objectIds = target(['hash-object', '-w', '--no-filters', '--stdin-paths'],
    {write: true, input: files.map(file => file.replaceAll(sep, '/')).join('\n') + (files.length ? '\n' : '')}).trim().split(/\r?\n/);
  if (!settings.dryRun && entries.some(({id}, index) => id !== objectIds[index])) throw Error('Public objects differ from the export.');
  // Build the release tree from exact blob IDs and modes before switching the public checkout.
  const index = {GIT_INDEX_FILE: join(scratch, 'release-index')};
  const rows = [...entries, {mode:'100644', id:markerId, path:marker}];
  target(['update-index', '-z', '--index-info'], {write: true, overrides: index,
    input: rows.map(({mode, id, path}) => mode + ' ' + id + '\t' + path + '\0').join('')});
  const tree = target(['write-tree'], {write: true, overrides: index}).trim() || '<export-tree>';

  assertClean(target, head);
  const replace = ['-m', '-u', '--no-sparse-checkout', head, tree];
  target(['read-tree', '--dry-run', ...replace], {write: true});
  target(['switch', '-c', branch, head], {write: true});
  target(['read-tree', ...replace], {write: true});
  target(['commit', '--no-gpg-sign', '--allow-empty', '--cleanup=verbatim', '--file', messageFile], {write: true, overrides: identity});
  if (!settings.dryRun && target(['rev-parse', 'HEAD^{tree}']).trim() !== tree) throw Error('The public commit differs from the verified release tree.');
  target(['push', '--no-follow-tags', '--recurse-submodules=no', 'origin', 'HEAD:refs/heads/' + branch], {write: true});
  const pr = run('gh', ['pr', 'create', ...repo, '--base', 'main', '--head', branch, '--title', title, '--body-file', bodyFile],
    publicRoot, {write: true}).trim().split(/\r?\n/).at(-1);
  if (!settings.dryRun) {
    if (!/^https?:\/\/\S+\/pull\/\d+$/.test(pr)) throw Error('gh did not return a pull request URL.');
    console.log(pr);
  }
  if (settings.merge) {
    if (head !== remoteMain()) throw Error('origin/main advanced while the release pull request was being opened.');
    run('gh', ['pr', 'merge', pr || '<pull-request-url>', ...repo, '--squash', '--admin'], publicRoot, {write: true});
    const tracking = 'refs/remotes/origin/main';
    target(['fetch', '--no-tags', '--no-recurse-submodules', 'origin', main + ':' + tracking], {write: true});
    const merged = settings.dryRun ? '<merged-commit>' : mergedRelease(target, tracking, commit, entries);
    if (!settings.dryRun && target(['rev-parse', merged + '^{tree}']).trim() !== tree) {
      throw Error('origin/main does not contain the verified release tree.');
    }
    target(['switch', 'main'], {write: true});
    target(['merge', '--ff-only', tracking], {write: true});
    publishTag(target, merged, settings.message ?? body);
  }
}

try {
  const settings = options(process.argv.slice(2));
  const scratch = mkdtempSync(join(tmpdir(), 'crucible-public-'));
  try { publish(settings, scratch); }
  finally { rmSync(scratch, {recursive: true, force: true}); }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
