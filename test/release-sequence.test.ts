import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {legacySequenceNote, recordedSetupVersion, releaseSequence} from '../src/install/release-sequence.ts';

// The public tag list on 2026-12-12, when #871 reached an owner's install (#875).
const published = ['v1.0.0','v1.0.1','v1.0.2','v1.1.0','v1.1.1','v1.2.0','v1.2.1','v1.3.0','v1.3.0-canary.20261203','v1.4.0',
  'v1.4.0-canary.20261204','v1.4.0-canary.20261205','v1.4.0-canary.20261206','v1.4.0-canary.20261207','v1.4.0-canary.20261208',
  'v1.4.0-canary.20261209','v1.4.0-canary.20261210','v1.4.1-canary.20261211','v1.4.1-canary.20261211.2',
  'v1.4.1-canary.20261211.3','v1.4.1-canary.20261211.4','v1.4.1-canary.20261211.5','v1.4.1-canary.20261212',
  'v1.4.1-canary.20261212.2'];
const legacy = ['v1.4.1-canary.20261211','v1.4.1-canary.20261211.2','v1.4.1-canary.20261211.3','v1.4.1-canary.20261211.4',
  'v1.4.1-canary.20261211.5','v1.4.1-canary.20261212'];

test('setup records the core version before #871 and the published tag since', () => {
  assert.equal(recordedSetupVersion('v1.4.1-canary.20261212'),'1.4.1');
  assert.equal(recordedSetupVersion('v1.4.1-canary.20261212.2'),'1.4.1-canary.20261212.2');
  assert.equal(recordedSetupVersion('v1.4.1-canary.20261213'),'1.4.1-canary.20261213');
  assert.equal(recordedSetupVersion('v1.4.0'),'1.4.0');
});

test('the published sequence explains the #871 refusal of the next canary', () => {
  // The canary that reached the owner: installs from every earlier 1.4.1 canary had recorded 1.4.1.
  const sequence = releaseSequence(published.slice(0,-1),'v1.4.1-canary.20261212.2');
  assert.deepEqual(sequence,{blocking:[],legacy});
  const note = legacySequenceNote(sequence,'v1.4.1-canary.20261212.2');
  assert.match(note!,/v1\.4\.1-canary\.20261211 to v1\.4\.1-canary\.20261212 \(6 releases\) recorded 1\.4\.1/);
  assert.match(note!,/npx "github:VAR00000\/crucible#v1\.4\.1-canary\.20261212\.2" update --install/);
});

test('releases since #871 never need the npx route for a later canary', () => {
  const sequence = releaseSequence([...published,'v1.4.1-canary.20261213'],'v1.4.1-canary.20261214');
  assert.deepEqual(sequence.blocking,[]);
  assert.deepEqual(sequence.legacy,legacy);
  assert.equal(releaseSequence(['v1.4.1-canary.20261212.2','v1.4.1-canary.20261213'],'v1.4.1-canary.20261213.2').legacy.length,0);
});

test('a stable release follows its own canaries and a canary of the next version follows it', () => {
  assert.deepEqual(releaseSequence(published,'v1.4.1'),{blocking:[],legacy:[]});
  assert.deepEqual(releaseSequence([...published,'v1.4.1'],'v1.4.2-canary.20261220'),{blocking:[],legacy:[]});
});

test('a tag that does not sort above a release on its path blocks publication', () => {
  assert.deepEqual(releaseSequence(published,'v1.4.1-canary.20261212').blocking,
    ['v1.4.1-canary.20261212 is already published.','v1.4.1-canary.20261212 does not sort above the published v1.4.1-canary.20261212.2.']);
  assert.ok(releaseSequence(published,'v1.4.0-canary.20261213').blocking
    .includes('v1.4.0-canary.20261213 does not sort above the published v1.4.0.'));
  assert.deepEqual(releaseSequence(published,'v1.3.1').blocking,['v1.3.1 does not sort above the published v1.4.0.']);
  // A stable hotfix may follow a canary of the next version.
  assert.deepEqual(releaseSequence([...published,'v1.4.1','v1.4.2-canary.20261220'],'v1.4.1').blocking,['v1.4.1 is already published.']);
  assert.deepEqual(releaseSequence([...published,'v1.4.1','v1.4.2-canary.20261220'],'v1.4.2').blocking,[]);
});

test('the upgrade job tags the candidate as the next canary the publisher would tag', async () => {
  // @ts-expect-error The CI fixture is plain JavaScript.
  const {candidateVersion} = await import('./fixtures/ci-release-upgrade.mjs');
  assert.equal(candidateVersion('1.4.1','v1.4.0','v1.4.1-canary.20261212.2','20261212'),'1.4.1-canary.20261212.3');
  assert.equal(candidateVersion('1.4.1','v1.4.0','v1.4.1-canary.20261212','20261212'),'1.4.1-canary.20261212.2');
  assert.equal(candidateVersion('1.4.1','v1.4.0','v1.4.1-canary.20261212.2','20261213'),'1.4.1-canary.20261213');
  // A package version that already matches stable tests as the next patch's canary.
  assert.equal(candidateVersion('1.4.1','v1.4.1','v1.4.1-canary.20261212.2','20261213'),'1.4.2-canary.20261213');
  for (const [stable,canary] of [['v1.4.0','v1.4.1-canary.20261212.2'],['v1.4.1','v1.4.1-canary.20261212.2']] as const)
    assert.deepEqual(releaseSequence([...published,stable],'v'+candidateVersion('1.4.1',stable,canary,'20261212')).blocking,[]);
});
