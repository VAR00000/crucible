import {execFileSync} from 'node:child_process';
import {lstatSync, readFileSync, readlinkSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, posix, resolve} from 'node:path';
import {gunzipSync} from 'node:zlib';

const exampleDomains = new Set(['example.com', 'example.org', 'localhost',
  'users.noreply.github.com', 'noreply.github.com', 'users.noreply.gitlab.com', 'noreply.gitlab.com']);
const isExample = domain => exampleDomains.has(domain) || /(?:^|\.)(?:invalid|test)$/.test(domain);
const rules = [
  {id: 'user-path', pattern: /(?<![a-zA-Z0-9])(?:(?i:[A-Z]:([\\/])Users\1)|(?<![/\\])\/(?:home|Users)\/)[^\\/"'\r\n\u2028\u2029]+/g},
  {id: 'tailnet-host', pattern: /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net\b/gi},
  {id: 'email', pattern: /(?<![\w.%+-])[\w.%+-]{1,64}@((?:[a-z0-9-]{1,63}\.)+[a-z]{2,63}|localhost)\b/gi,
    applies: match => !isExample(match[1].toLowerCase())},
  {id: 'github-token', secret: true, pattern: /\b(?:gh[pousr]_[a-z0-9]{36,}|github_pat_[a-z0-9_]{40,})\b/gi},
  {id: 'azure-token', secret: true, pattern: /\b(?:[A-Za-z0-9]{76}AZDO[A-Za-z0-9]{4}|(?=[a-z]*[2-7])[a-z2-7]{52})\b/g},
  {id: 'sk-key', secret: true, pattern: /(?<![\w-])sk-[a-z0-9_-]{20,}/gi},
  {id: 'private-key', secret: true, pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/g},
  {id: 'assigned-secret', secret: true,
    pattern: /(?<![\w.-])[\w.-]*(?:token|secret|password|api[_-]?key)["']?[ \t]*[:=][ \t]*["']?[a-z0-9+/_-]{24,}={0,2}(?![\w+/-])/gi},
];
const escapeRegex = value => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');

export const publishExcludeFile = '.publish-exclude';
export const publicScanAllowlistFile = 'public-scan-allowlist.json';

// Every repository may have these files, so a text that only names one says nothing about an excluded one. A link or a path to it does.
const sharedName = /^(?:AGENTS|CLAUDE|REVIEW)\.md$/i;
const linked = '(?<=(?:\\]\\(\\s*<?|\\]:[ \\t]*|\\b(?:href|src)=["\']|(?<!\\w)@)(?:\\./)?)';

export function parsePublishExclusions(content = '') {
  const paths = new Set();
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const path = line.replace(/\/$/, '');
    if (/[\\:\0\r]/.test(path) || path.split('/').some(part => !part || /^\.{1,2}$|^\.git$/i.test(part))) {
      throw Error('Invalid path in ' + publishExcludeFile + ': ' + line);
    }
    paths.add(path);
  }
  return [...paths];
}

export function isPublishedPath(path, exclusions) {
  return ![publishExcludeFile, ...exclusions].some(excluded => path === excluded || path.startsWith(excluded + '/'));
}

function referencePattern(path) {
  return path.split('/').map(part => {
    const encoded = encodeURIComponent(part);
    return encoded === part ? escapeRegex(part) : '(?:' + escapeRegex(part) + '|' + escapeRegex(encoded) + ')';
  }).join('[/\\\\]+');
}

function readOptional(path) {
  try { return readFileSync(path, 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export function publicDenylistPath() {
  return resolve(process.env.CRUCIBLE_PUBLIC_DENYLIST ?? join(homedir(), '.crucible', 'public-denylist.txt'));
}

export function loadPublicDenylist({required = false, path = publicDenylistPath()} = {}) {
  const content = readOptional(path);
  const entries = (content ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!entries.length) {
    const problem = content === undefined ? 'was not found' : 'is empty';
    if (required) throw Error('Private deny-list '+problem+' at '+path+'.');
    console.log('Private deny-list '+problem+'. Running generic rules only.');
  }
  return entries;
}

export function createPublicScan(root, exclusions = [], readEntry = path => {
  const file = join(root,path), stat = lstatSync(file,{throwIfNoEntry:false});
  if (!stat) return;
  if (stat.isSymbolicLink()) return {link:true,bytes:readlinkSync(file,{encoding:'buffer'})};
  if (!stat.isFile()) throw Error(path+':1: unsupported file type');
  return {bytes:readFileSync(file)};
}, denylist = loadPublicDenylist(), {strictPrivate = false, allowlist = readEntry(publicScanAllowlistFile), secretsOnly = false} = {}) {
  const selected = secretsOnly ? rules.filter(rule => rule.secret) : rules;
  const active = denylist.length ? [...selected, {
    id: 'private-denylist', pattern: new RegExp(denylist.map(escapeRegex).join('|'), 'gi'),
  }] : selected;
  const exceptions = new Map();
  if (allowlist?.link) throw Error('The public scan allow-list must be a regular file.');
  for (const {path, pattern, reason} of JSON.parse(allowlist?.bytes.toString('utf8') ?? '[]')) {
    if (typeof path !== 'string' || !path || typeof pattern !== 'string' || !pattern
        || typeof reason !== 'string' || !reason.trim()) throw Error('Invalid public scan exception');
    const patterns = exceptions.get(path) ?? [];
    patterns.push(new RegExp(pattern));
    exceptions.set(path, patterns);
  }

  const excludedRules = new Map();
  function rulesFor(directory, isLink) {
    const key = (isLink ? 'link ' : 'text ') + directory;
    if (!excludedRules.has(key)) {
      excludedRules.set(key, exclusions.map(path => {
        const relative = posix.relative(directory, path);
        const forms = [...new Set([path, relative].filter(Boolean))]
          .map(form => (sharedName.test(form) && !isLink ? linked : '') + referencePattern(form));
        const pattern = new RegExp('(?<![\\w.-])(?:' + forms.join('|') + ')(?![\\w-]|\\.[\\w-])', 'gi');
        return {id: 'excluded path ' + path, pattern, reference: true};
      }));
    }
    return excludedRules.get(key);
  }

  function scanText(path, content, source = '', firstLine = 1) {
    const hits = [];
    const allowed = exceptions.get(path) ?? [];
    const references = source === 'filename' && !strictPrivate ? [] : rulesFor(posix.dirname(path), source === 'link target');
    for (const {id, secret, pattern, applies, reference} of [...active, ...references]) {
      const mandatory = strictPrivate && id === 'private-denylist';
      if (!strictPrivate && (path.startsWith('skills/third-party/') || path.startsWith('vendor/')) && !secret && !reference) continue;
      let line = firstLine;
      let newline = content.indexOf('\n');
      for (const match of content.matchAll(pattern)) {
        if ((applies && !applies(match)) || (!reference && !mandatory && allowed.some(exception => exception.test(match[0])))) continue;
        if (!source.startsWith('base64 ')) {
          while (newline !== -1 && newline < match.index) {
            line++;
            newline = content.indexOf('\n', newline + 1);
          }
        }
        hits.push({path, line, rule: id, source});
      }
    }
    return hits;
  }

  function scanBytes(path, bytes, source, firstLine = 1) {
    const hits = scanText(path, bytes.toString('utf8'), source, firstLine);
    if (!bytes.includes(0)) return hits;
    for (const offset of [0, 1]) {
      const end = bytes.length - (bytes.length - offset) % 2;
      const words = bytes.subarray(offset, end);
      hits.push(...scanText(path, words.toString('utf16le'), source, firstLine));
      hits.push(...scanText(path, Buffer.from(words).swap16().toString('utf16le'), source, firstLine));
    }
    return hits;
  }

  function scanFile(path) {
    const hits = scanText(path, path, 'filename');
    const entry = readEntry(path);
    if (!entry) return hits;
    const {link,bytes} = entry;
    if (link) return [...hits, ...scanText(path, bytes.toString('utf8'), 'link target')];
    hits.push(...scanBytes(path, bytes, ''));
    const compressed = /\.gz$/i.test(path) || (bytes[0] === 0x1f && bytes[1] === 0x8b);
    let content = bytes;
    if (compressed) {
      try { content = gunzipSync(bytes); }
      catch (error) { throw Error(path + ':1: gzip decode failed: ' + error.message); }
    }
    if (compressed) hits.push(...scanBytes(path, content, 'gzip'));
    for (const {encoded, line} of historyPayloads(content.toString('utf8'))) {
      hits.push(...scanBytes(path, Buffer.from(encoded, 'base64'), 'base64 payload', line));
    }
    return hits;
  }

  return {scanText, scanFiles: paths => paths.flatMap(scanFile)};
}

function* historyPayloads(text) {
  if (!text.trimStart().startsWith('{')) return;
  let document;
  try { document = JSON.parse(text); }
  catch { return; }
  if (!(Array.isArray(document.events) || document.history || document.histories)) return;
  const encoded = new Set();
  function collect(payload) {
    for (const field of [payload?.data, ...Object.values(payload?.metadata ?? {})]) {
      if (typeof field === 'string' && /^[a-z0-9+/_-]{4,}={0,2}$/i.test(field)) encoded.add(field);
    }
  }
  const pending = [document];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object') continue;
    if (Array.isArray(value.payloads)) {
      for (const payload of value.payloads) collect(payload);
    }
    if (typeof value.data === 'string' && value.metadata) collect(value);
    for (const child of Object.values(value)) pending.push(child);
  }
  if (!encoded.size) return;
  let line = 1;
  let newline = text.indexOf('\n');
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"/g)) {
    const value = match[0].includes('\\') ? JSON.parse(match[0]) : match[0].slice(1, -1);
    if (!encoded.has(value)) continue;
    while (newline !== -1 && newline < match.index) {
      line++;
      newline = text.indexOf('\n', newline + 1);
    }
    yield {encoded: value, line};
  }
}

export function reportHits(hits) {
  for (const {path, line, rule, source} of hits) {
    console.error(path.replace(/[\r\n]/g, ' ') + ':' + line + ': ' + rule + (source ? ' (' + source + ')' : ''));
  }
}

function main() {
  const git = (...args) => execFileSync('git', args, {encoding: 'utf8', windowsHide: true,
    env: {...process.env, GIT_OPTIONAL_LOCKS: '0'}});
  const root = git('rev-parse', '--show-toplevel').trim();
  const manifest = join(root, publishExcludeFile);
  const stat = lstatSync(manifest, {throwIfNoEntry: false});
  if (stat && !stat.isFile()) throw Error(publishExcludeFile + ' must be a regular file.');
  const exclusions = parsePublishExclusions(readOptional(manifest));
  const paths = [...new Set(git('-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard')
    .split('\0').filter(Boolean))].filter(path => isPublishedPath(path, exclusions));
  const hits = createPublicScan(root, exclusions).scanFiles(paths);
  reportHits(hits);
  if (hits.length) process.exitCode = 1;
  else console.log('Public scan passed (' + paths.length + ' paths).');
}

if (import.meta.main) {
  try { main(); }
  catch (error) {
    console.error('Public scan failed. ' + error.message);
    process.exitCode = 1;
  }
}
