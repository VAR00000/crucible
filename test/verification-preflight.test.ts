import './require-harness.ts';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkLocalDependencies, checkVerificationSetup } from './verification-setup.ts';

test('verification setup reports each missing or unusable prerequisite before the suite', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hf-verification-setup-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const marker = join(cwd, 'probe-ran');
  const probes = [
    { name: '.NET SDK', executable: join(cwd, 'missing-dotnet'), args: ['--version'] },
    { name: 'quality tools', executable: process.execPath, args: ['-e', 'console.error("missing package");process.exit(2)'] },
    { name: 'healthy tool', executable: process.execPath, args: ['-e', 'require("node:fs").writeFileSync(process.argv[1], "ready")', marker] },
  ];
  await assert.rejects(checkVerificationSetup(cwd, probes), error => {
    assert.match(String(error), /\.NET SDK.*missing-dotnet/);
    assert.match(String(error), /quality tools.*missing package/);
    assert.doesNotMatch(String(error), /healthy tool/);
    return true;
  });
  await checkVerificationSetup(cwd, probes.slice(-1));
  assert.equal(readFileSync(marker, 'utf8'), 'ready');
});

test('dependencies borrowed from another checkout fail setup instead of skewing executable receipts', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-local-dependencies-')), other = mkdtempSync(join(tmpdir(), 'hf-other-checkout-'));
  t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(other, { recursive: true, force: true }); });
  await assert.rejects(checkLocalDependencies(root), /node_modules is missing.*npm ci/);
  mkdirSync(join(other, 'node_modules'));
  symlinkSync(join(other, 'node_modules'), join(root, 'node_modules'), 'junction');
  await assert.rejects(checkLocalDependencies(root), /resolves outside this checkout.*npm ci/);
  rmSync(join(root, 'node_modules'));
  mkdirSync(join(root, 'node_modules'));
  await checkLocalDependencies(root);
});
