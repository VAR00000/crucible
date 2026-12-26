import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {type TestContext} from 'node:test';
import {fixture,git} from './fixtures/publish-public.ts';

// What publish-public.test.ts and publish-public-2.test.ts share.

export function stagedCandidate(t: TestContext) {
  const f = fixture(t);
  f.setClock('2026-12-30T12:00:00Z');
  const base = git(f.bare, 'rev-parse', 'main');
  git(f.bare, 'branch', 'canary', base);
  f.put('README.md', 'staged candidate\n');
  const revision = f.commit('Prepare candidate');
  const result = f.publish(revision, '--stage');
  assert.equal(result.status, 0, result.stderr);
  f.setClock('2026-12-31T12:00:00Z');
  return {...f, base, staged: git(f.bare, 'rev-parse', 'next'), revision};
}

export function requestingCandidate(t: TestContext, prepare: (f: ReturnType<typeof fixture>) => void = () => {}) {
  const f = fixture(t);
  f.setClock('2026-12-30T12:00:00Z');
  const base = git(f.bare, 'rev-parse', 'main');
  git(f.bare, 'branch', 'canary', base);
  mkdirSync(join(f.source, '.github/workflows'), {recursive: true});
  f.put('.github/workflows/canary-release.yml', 'name: Canary release\n');
  f.put('docs/changes/1-requested.md', '- A requested fragment.\n');
  f.put('README.md', 'staged candidate\n');
  prepare(f);
  const revision = f.commit('Prepare candidate');
  const result = f.publish(revision, '--stage');
  assert.equal(result.status, 0, result.stderr);
  f.setClock('2026-12-31T12:00:00Z');
  return {...f, base, staged: git(f.bare, 'rev-parse', 'next'), revision};
}
