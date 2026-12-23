import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {compareReleaseVersions,releaseVersion} from '../src/contracts/release-version.ts';

test('release versions preserve a canary sequence and its channel', () => {
  const version = '1.4.0-canary.20261204.2';
  const parsed = releaseVersion('v'+version);
  assert.ok(parsed);
  assert.equal(parsed.version,version);
  assert.equal(parsed.tag,'v'+version);
  assert.equal(parsed.channel,'canary');
  assert.equal(parsed.core,'1.4.0');
  assert.equal(parsed.day,'20261204');
  assert.deepEqual(releaseVersion(version),parsed);
});

test('release versions reject malformed canary dates and sequences', () => {
  for (const suffix of ['20260229.2','20261204.','20261204.0','20261204.02','20261204.-2','20261204.2.1']) {
    assert.equal(releaseVersion('v1.4.0-canary.'+suffix),undefined,suffix);
  }
});

test('release versions sort by core, day and numeric canary sequence before stable', () => {
  const day = '1.4.0-canary.20261204';
  const ordered = ['1.3.9', day, day+'.2', day+'.10', day+'.9007199254740992',
    day+'.9007199254740993', '1.4.0-canary.20261205', '1.4.0', '1.4.1-canary.20261204'];
  assert.deepEqual([...ordered].reverse().sort(compareReleaseVersions),ordered);
  assert.deepEqual([...ordered].sort(compareReleaseVersions),ordered,'either argument may be the stable release');
  assert.equal(compareReleaseVersions('v'+day+'.2',day+'.2'),0);
  assert.equal(compareReleaseVersions(day,day+'.1'),0);
});
