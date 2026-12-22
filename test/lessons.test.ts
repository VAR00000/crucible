import './require-harness.ts';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { LESSONS_FILE, lessonsOverCap, promoteLesson, readLessons } from '../src/checks/lessons.ts';
import { lessonInstruction } from '../src/checks/findings-ledger.ts';
import type { Project } from '../src/project/project.ts';
import { preparePolicy } from '../src/temporal/policy.mjs';

const lessons = (count: number) => '# Lessons\n' + Array.from({ length: count - 1 }, (_, index) => `- Lesson ${index + 1} (#${index + 1})`).join('\n') + '\n';

test('project lessons are read in full, capped and promoted only on request', () => {
  const repo = mkdtempSync(join(tmpdir(), 'hf-lessons-'));
  assert.equal(readLessons(repo), undefined);
  mkdirSync(join(repo, '.factory'));
  writeFileSync(join(repo, LESSONS_FILE), '# Lessons\n- Validate every imported amount before computing totals (sample A)\n- Use the source record to route each rejected row (sample A)\n');
  assert.match(readLessons(repo)!.text, /Validate every imported amount/);
  assert.equal(lessonsOverCap(lessons(40)), undefined);
  assert.match(lessonsOverCap(lessons(41))!, /41 lines; the cap is 40/);
  assert.match(lessonInstruction, /at most two one-line lessons to \.factory\/lessons\.md[\s\S]*within 40 lines/);
  const rules = join(repo, 'house', 'architecture.md');
  assert.equal(promoteLesson(repo, 'amount', rules, 'ledger-lab'), 'Validate every imported amount before computing totals (sample A)');
  assert.equal(promoteLesson(repo, '3', rules, 'ledger-lab'), 'Use the source record to route each rejected row (sample A)');
  promoteLesson(repo, 'amount', rules, 'ledger-lab');
  assert.equal(readFileSync(rules, 'utf8'), '## Promoted lessons\n\n- Validate every imported amount before computing totals (sample A) (promoted from ledger-lab)\n'
    + '- Use the source record to route each rejected row (sample A) (promoted from ledger-lab)\n', 'a lesson is promoted once');
  assert.throws(() => promoteLesson(repo, '(sample A)', rules, 'ledger-lab'), /matches 2 lessons/);
});

test('a candidate whose lessons file exceeds the cap goes back to its Developer', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'hf-lessons-policy-'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-b', 'main'); git('config', 'user.name', 'Proof'); git('config', 'user.email', 'proof@example.invalid');
  writeFileSync(join(repo, 'a.txt'), 'a'); git('add', '.'); git('commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  mkdirSync(join(repo, '.factory'));
  writeFileSync(join(repo, LESSONS_FILE), lessons(41)); git('add', '.'); git('commit', '-m', 'too many lessons');
  const project: Project = { id: 'p', repo, target: 'main', checks: [{ name: 'unit', kind: 'test', executable: process.execPath, args: ['-e', ''] }] };
  const author = { id: 'author', cwd: repo, directory: join(repo, '..', 'author-' + Date.now()), executable: 'x', args: [] };
  const over = await preparePolicy(author, git('rev-parse', 'HEAD'), base, project, undefined, undefined, undefined);
  assert.equal(over.repairRequired, true);
  assert.match(over.finding ?? '', /lessons\.md has 41 lines; the cap is 40/);
  writeFileSync(join(repo, LESSONS_FILE), lessons(40)); git('commit', '-am', 'merged lessons');
  const within = await preparePolicy(author, git('rev-parse', 'HEAD'), base, project, undefined, undefined, undefined);
  assert.equal(within.finding, undefined);
});
