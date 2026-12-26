import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {test, type TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {createPublicScan} from '../scripts/public-scan.mjs';

const script = fileURLToPath(new URL('../scripts/public-scan.mjs', import.meta.url));

function fixture(t: TestContext) {
  const scratch = mkdtempSync(join(tmpdir(), 'public-scan-'));
  t.after(() => rmSync(scratch, {recursive: true, force: true}));
  const root = join(scratch, 'repo');
  mkdirSync(root);
  const git = (...args: string[]) => execFileSync('git', args, {cwd: root, stdio: 'pipe'});
  git('init', '-q');
  const denylist = join(scratch, 'denylist.txt');
  return {
    denylist,
    write(path: string, content: string | Buffer) { writeFileSync(join(root, path), content); },
    mkdir(path: string) { mkdirSync(join(root, path), {recursive: true}); },
    scan() {
      git('add', '-A');
      return spawnSync(process.execPath, [script], {cwd: root, encoding: 'utf8',
        env: {...process.env, CRUCIBLE_PUBLIC_DENYLIST: denylist}, timeout: 8000});
    },
  };
}

test('reports generic hits in tracked text, binary and file names', t => {
  const f = fixture(t);
  f.write('rules.txt', [
    'C:'+String.raw`\Users\someone\work`,
    '/home/'+'someone/work',
    '/Users/'+'someone/work',
    'host.demo.'+'ts.net',
    'someone@'+'example.biz',
    'ghp'+'_'+ 'a'.repeat(36),
    'A1'.repeat(38)+'AZ'+'DO'+'x9Yz',
    'a2b3'.repeat(13),
    'sk'+'-'+ 'b'.repeat(32),
    '-----BEGIN '+'OPENSSH PRIVATE KEY-----',
    'token = '+ '0123456789abcdef'.repeat(2),
    '"apiKey": "'+ 'A1b2_C3d4-e5'.repeat(4)+'"',
    'password: '+ 'D3/h+I9m'.repeat(5),
  ].join('\n'));
  f.write('host.demo.'+'ts.net.bin', Buffer.concat([Buffer.of(0, 0xff), Buffer.from('someone@'+'example.biz')]));
  f.write('utf16.bin', Buffer.from('someone@'+'example.biz', 'utf16le'));
  const result = f.scan();
  assert.equal(result.status, 1, result.stderr);
  const rules = ['user-path', 'user-path', 'user-path', 'tailnet-host', 'email', 'github-token',
    'azure-token', 'azure-token', 'sk-key', 'private-key', 'assigned-secret', 'assigned-secret', 'assigned-secret'];
  for (const [index, rule] of rules.entries()) assert.ok(result.stderr.includes(`rules.txt:${index+1}: ${rule}`), result.stderr);
  assert.match(result.stderr, /\.bin:1: tailnet-host \(filename\)/);
  assert.match(result.stderr, /\.bin:1: email/);
  assert.match(result.stderr, /utf16\.bin:1: email/);
  assert.match(result.stdout, /private deny-list was not found/i);
});

test('reports home directory paths ending at the username', t => {
  const f = fixture(t);
  const paths = [
    'C:' + '/users/' + 'Dev Smith',
    'c:' + String.raw`\Users\x`,
    'Z:' + String.raw`\Users\Dev Smith`,
    '/home/' + '.alice',
    '/Users/' + 'Alice',
    '/home/' + 'Dev Smith',
    'PATH=/usr/bin:' + '/home/' + '.alice',
    ';C:' + String.raw`\Users\Dev Smith`,
  ];
  const endings = ['', '"', "'"];
  for (const [index, path] of paths.entries()) {
    f.write(`home-${index}.txt`, endings.map(ending => path + ending).reverse().join('\n'));
  }
  f.write('ordinary.txt', ['/users/' + '${id}', '/home-page', '/HOME/' + 'x',
    'Users', '/c/Users/' + 'someone', 'C://' + 'Users/someone',
    '/home/' + '"', '/Users/' + '\\someone', 'X:' + '/Users\\someone'].join('\n'));
  const result = f.scan();
  assert.equal(result.status, 1, result.stderr);
  for (const index of paths.keys()) {
    for (const line of endings.keys()) assert.ok(result.stderr.includes(`home-${index}.txt:${line+1}: user-path`), result.stderr);
  }
  assert.doesNotMatch(result.stderr, /ordinary\.txt/);
});

test('reports a blank deny-list and still runs generic rules for local scans', t => {
  const f = fixture(t);
  writeFileSync(f.denylist, ' \r\n\t\n');
  f.write('public.txt', 'Public notes\n');
  const clean = f.scan();
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /private deny-list is empty.*generic rules only/i);
  f.write('private.txt', 'someone@'+'example.biz');
  const hit = f.scan();
  assert.equal(hit.status, 1, hit.stderr);
  assert.match(hit.stderr, /private\.txt:1: email/);
});

test('applies a case-insensitive external deny-list and path-specific exceptions', t => {
  const f = fixture(t);
  const phrase = 'mock-internal-label';
  writeFileSync(f.denylist, '\ufeff'+phrase+'\r\n\r\n');
  f.write('exception.txt', phrase.toUpperCase());
  f.write('regular.txt', phrase);
  f.write(phrase+'.txt', '');
  // The actual exception file contains a regular expression, so split the synthetic
  // deny-list literal in its pattern while keeping the equivalent match.
  f.write('public-scan-allowlist.json', JSON.stringify([
    {path:'exception.txt', pattern:'^'+phrase.toUpperCase().replace('LABEL', 'LAB[E]L')+'$', reason:'Intentional fixture label'},
  ]));
  const result = f.scan();
  assert.equal(result.status, 1, result.stderr);
  assert.doesNotMatch(result.stdout, /was not found/);
  assert.doesNotMatch(result.stderr, /exception\.txt/);
  assert.match(result.stderr, /regular\.txt:1: private-denylist/);
  assert.match(result.stderr, /\.txt:1: private-denylist \(filename\)/);
});

test('public CI enforces private terms in vendor files and despite allow-list exceptions', () => {
  const phrase='fixture-private-label';
  const files=new Map([
    ['public-scan-allowlist.json',JSON.stringify([{path:'note.txt',pattern:phrase,reason:'Publisher exception'}])],
    ['vendor/note.txt',phrase],['note.txt',phrase],
  ]);
  const read=(path:string)=>{
    const text=files.get(path);
    return text===undefined?undefined:{bytes:Buffer.from(text)};
  };
  const paths=['vendor/note.txt','note.txt'];
  assert.deepEqual(createPublicScan('.',[],read,[phrase]).scanFiles(paths),[]);
  assert.deepEqual(createPublicScan('.',[],read,[phrase],{strictPrivate:true}).scanFiles(paths).map(hit=>hit.path),paths);
});

test('decodes gzip and Temporal payloads, including base64 metadata', t => {
  const f = fixture(t);
  const encode = (text: string) => Buffer.from(text).toString('base64');
  const history = {history:{events:[{input:{payloads:[
    {metadata:{encoding:encode('json/plain'), origin:encode('metadata@'+'example.biz')},
      data:encode(JSON.stringify({workspace:'/home/'+'someone/work'}))},
  ]}}]}};
  f.write('capture.json.gz', gzipSync(JSON.stringify(history, null, 2)));
  f.write('compressed.gz', gzipSync('line one\nlegacy@'+'example.biz'));
  f.write('history.json', JSON.stringify(history));
  const result = f.scan();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /capture\.json\.gz:\d+: user-path \(base64 /);
  assert.match(result.stderr, /capture\.json\.gz:\d+: email \(base64 /);
  assert.match(result.stderr, /compressed\.gz:2: email \(gzip\)/);
  assert.match(result.stderr, /history\.json:1: user-path \(base64 /);
});

test('accepts example emails and preserves vendor attribution while checking vendor secrets', t => {
  const f = fixture(t);
  f.mkdir('vendor');
  f.mkdir('skills');
  f.mkdir('skills/third-party');
  f.write('examples.txt', [
    ...['example.com','example.org','foo.invalid','foo.test','localhost','users.noreply.github.com']
      .map(domain => 'person@'+domain),
  ].join('\n'));
  f.write('vendor/LICENSE', 'Attribution: upstream@'+'example.biz');
  f.write('skills/third-party/LICENSE', 'Attribution: upstream@'+'example.biz');
  const started = performance.now();
  const clean = f.scan();
  assert.equal(clean.status, 0, clean.stderr);
  assert.ok(performance.now()-started < 5000);
  f.write('vendor/secret.txt', 'gh'+'o_'+ 'a'.repeat(36));
  f.write('skills/third-party/secret.txt', 'gh'+'o_'+ 'a'.repeat(36));
  const hit = f.scan();
  assert.equal(hit.status, 1);
  assert.match(hit.stderr, /vendor\/secret\.txt:1: github-token/);
  assert.match(hit.stderr, /skills\/third-party\/secret\.txt:1: github-token/);
});

test('skips private files and reports references in published files', t => {
  const f = fixture(t);
  f.mkdir('drafts');
  f.write('drafts/design.md', 'private@'+'example.biz');
  f.write('local.env', 'private@'+'example.biz');
  f.write('.publish-exclude', '# private@'+'example.biz\ndrafts/\nlocal.env\n');
  f.write('drafts-guide.md', 'Public notes\n');
  const clean = f.scan();
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /Public scan passed \(1 paths\)/);

  f.write('drafts-guide.md', 'Run the command in `drafts/`.\n');
  const result = f.scan();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /drafts-guide\.md:1: excluded path drafts/);
});

test('a published file may name agent guidance that every repository has, but not link to an excluded one', t => {
  const f = fixture(t);
  f.mkdir('docs');
  f.write('AGENTS.md', 'private@'+'example.biz');
  f.write('REVIEW.md', 'private@'+'example.biz');
  f.write('.publish-exclude', 'AGENTS.md\nREVIEW.md\n');
  f.write('README.md', 'Put an `AGENTS.md` and a `REVIEW.md` at the root of your project.\n');
  f.write('docs/guide.md', 'Your `AGENTS.md` guides the agents.\n');
  const clean = f.scan();
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stdout, /Public scan passed \(2 paths\)/);

  f.write('docs/guide.md', 'See [the rules](../'+'AGENTS.md).\n');
  const result = f.scan();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /docs\/guide\.md:1: excluded path AGENTS\.md/);

  f.write('docs/guide.md', 'Public notes\n');
  for (const link of ['[the rules](AGENTS'+'.md)', '[the rules](./AGENTS'+'.md#review)', '<a href="AGENTS'+'.md">rules</a>', '[rules]: AGENTS'+'.md', '@AGENTS'+'.md']) {
    f.write('README.md', link+'\n');
    const linked = f.scan();
    assert.equal(linked.status, 1, link);
    assert.match(linked.stderr, /README\.md:1: excluded path AGENTS\.md/);
  }
});

test('finishes a scan of the current tree within five seconds', t => {
  const f = fixture(t);
  const start = performance.now();
  const result = spawnSync(process.execPath, [script], {cwd: fileURLToPath(new URL('../', import.meta.url)),
    encoding: 'utf8', env: {...process.env, CRUCIBLE_PUBLIC_DENYLIST: f.denylist}, timeout: 5000});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(performance.now()-start < 5000);
});
