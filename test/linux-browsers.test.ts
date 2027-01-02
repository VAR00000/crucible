import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const script = fileURLToPath(new URL('../.github/scripts/linux-browsers.sh', import.meta.url));

for (const {name, download, mirror} of [
  {name: 'a normal download installs the packages from the first mirror', download: 'exit 0', mirror: 'azure first\nother second\n'},
  {name: 'a stalled download ends at its limit and another mirror finishes it', download: 'exec sleep 60', mirror: 'other second\n'},
]) test(`browser packages on a CI runner: ${name}`, {skip: process.platform !== 'linux' && 'The script runs on Linux runners'}, t => {
  const root = mkdtempSync(join(tmpdir(), 'linux-browsers-')), bin = join(root, 'bin'), calls = join(root, 'calls'), mirrors = join(root, 'mirrors');
  t.after(() => rmSync(root, {recursive: true, force: true}));
  mkdirSync(bin);
  writeFileSync(mirrors, 'azure first\nother second\n');
  const command = (file: string, body: string) => writeFileSync(join(bin, file), '#!/bin/sh\n'+body+'\n', {mode: 0o755});
  command('sudo', 'exec "$@"');
  // The real command exits 1 when it lists missing packages.
  command('npx', `case "$*" in *--dry-run*) if [ -f "${root}/installed" ]; then echo "All system dependencies are installed."; else
    printf 'Missing system dependencies (2):\\n  libone2t64\\n  libtwo-1.0\\n'; exit 1; fi;; *) echo "npx $*" >> "${calls}";; esac`);
  command('apt-get', `echo "apt-get $*" >> "${calls}"
    case "$*" in *--download-only*) ${download};; install*) touch "${root}/installed";; esac`);
  const began = Date.now();
  const result = spawnSync('bash', [script], {encoding: 'utf8', env: {...process.env, PATH: bin+':'+process.env.PATH,
    CRUCIBLE_PACKAGE_DOWNLOAD_LIMIT: '1', CRUCIBLE_APT_MIRRORS: mirrors}});
  assert.equal(result.status, 0, result.stdout+result.stderr);
  assert.ok(Date.now() - began < 30_000);
  const install = 'apt-get install -y --no-install-recommends ';
  assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n'), ['npx --no-install playwright-core install chromium webkit', 'apt-get update',
    install+'--download-only libone2t64 libtwo-1.0', install+'libone2t64 libtwo-1.0']);
  assert.equal(readFileSync(mirrors, 'utf8'), mirror);
});
