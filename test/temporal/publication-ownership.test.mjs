import '../require-harness.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { GitDelivery } from '../../src/project/git.ts';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { clearPublication, publicationOwnership, reservePublication } from '../../src/temporal/publication-ownership.mjs';

test('publication reconciliation preserves the selected route and fences unrelated attempts', () => {
  using database = new DatabaseSync(':memory:');
  database.exec('CREATE TABLE ownership (id INTEGER PRIMARY KEY, document TEXT NOT NULL)');
  const route = { state: 'state.sqlite', admission: 'temporal', attempt: 'cutover' };
  const read = () => JSON.parse(database.prepare('SELECT document FROM ownership WHERE id=1').get()?.document ?? 'null');
  const reservation = { state: 'owner-artifacts', effect: { invocation: 'publisher' } };
  database.prepare('INSERT INTO ownership VALUES (1, ?)').run(JSON.stringify(route));

  assert.throws(() => publicationOwnership(read()), /selected Temporal route/);
  assert.throws(() => publicationOwnership(read(), { ...route, attempt: 'stale' }), /selected Temporal route/);
  assert.deepEqual(publicationOwnership(read(), route), { route, reservation: null });
  database.exec('BEGIN IMMEDIATE');
  reservePublication(database, reservation, route);
  database.exec('COMMIT');

  assert.deepEqual(publicationOwnership(read(), route), { route, reservation: { ...reservation, route } });
  assert.throws(() => publicationOwnership(read(), { ...route, attempt: 'stale' }), /selected Temporal route/);
  database.exec('BEGIN IMMEDIATE');
  clearPublication(database, read());
  database.exec('COMMIT');
  assert.deepEqual(read(), route);

  database.exec('DELETE FROM ownership; BEGIN IMMEDIATE');
  reservePublication(database, reservation);
  assert.deepEqual(publicationOwnership(read()), { route: undefined, reservation });
  clearPublication(database, read());
  database.exec('COMMIT');
  assert.equal(read(), null);
});

test('the native Git publication command leaves a selected route available for reconciliation', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hf-publish-route-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const git = new GitDelivery();
  await git.command(repo, 'init', '-b', 'main');
  await git.command(repo, 'config', 'user.name', 'Fixture');
  await git.command(repo, 'config', 'user.email', 'fixture@example.invalid');
  await git.command(repo, 'commit', '--allow-empty', '-m', 'base');
  const project = { repo, target: 'main' };
  const base = await git.target(project);
  const worktree = join(root, 'candidate');
  await git.command(repo, 'worktree', 'add', '--detach', worktree, base);
  writeFileSync(join(worktree, 'proof.txt'), 'publication fixture\n');
  await git.command(worktree, 'add', 'proof.txt');
  await git.command(worktree, 'commit', '-m', 'candidate');
  const candidate = await git.candidate(worktree);

  const filename = join(repo, '.git', 'herdr-factory-owner.sqlite');
  using database = new DatabaseSync(filename);
  const route = { state: join(root, 'state.sqlite'), admission: 'temporal', attempt: 'fixture-cutover' };
  const read = () => JSON.parse(database.prepare('SELECT document FROM ownership WHERE id=1').get()?.document ?? 'null');
  const invocation = 'fixture-owner', publication = { id: 'fixture-publication' };
  database.exec('CREATE TABLE ownership (id INTEGER PRIMARY KEY, document TEXT NOT NULL)');
  database.prepare('INSERT INTO ownership VALUES (1, ?)').run(JSON.stringify(route));
  database.exec('BEGIN IMMEDIATE');
  reservePublication(database, { state: root, effect: { kind: 'temporal-delivery', invocation, candidate, base, publication } }, route);
  database.exec('COMMIT');

  const worker = fileURLToPath(new URL('../../src/temporal/publication-worker.mjs', import.meta.url));
  const args = [worker, JSON.stringify({ database: filename, invocation, publication: publication.id, project, candidate, base })];
  const obstruction = join(repo, 'proof.txt');
  writeFileSync(obstruction, 'retain target work\n', { flag: 'wx' });
  const retained = read();
  await assert.rejects(promisify(execFile)(process.execPath, args), /Untracked or ignored target paths would be overwritten/);
  assert.equal(await git.target(project), base);
  assert.equal(readFileSync(obstruction, 'utf8'), 'retain target work\n');
  assert.equal(await git.isPristinePublicationTarget(project, base), false);
  assert.deepEqual(read(), retained);
  rmSync(obstruction);
  assert.equal(await git.isPristinePublicationTarget(project, base), true);
  const { stdout } = await promisify(execFile)(process.execPath, args);
  assert.deepEqual(JSON.parse(stdout), { candidate, base, publication: publication.id });
  assert.equal(await git.target(project), candidate);
  const { reservation } = publicationOwnership(read(), route);
  assert.equal(reservation.effect.invocation, invocation);
  database.exec('BEGIN IMMEDIATE');
  clearPublication(database, reservation);
  database.exec('COMMIT');
  assert.deepEqual(read(), route);
});
