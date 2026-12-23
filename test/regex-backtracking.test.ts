import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {isCodebaseMemoryCommitTool} from '../src/memory/codebase-memory-hooks.ts';
import {namedExportExcerpt} from '../src/temporal/ticket-need-evidence.ts';

// CodeQL js/redos findings: each input took exponential time before its pattern was made unambiguous.
const fast = (run: () => unknown) => {
  const started = performance.now();
  const result = run();
  assert.ok(performance.now() - started < 1000, 'took ' + Math.round(performance.now() - started) + ' ms');
  return result;
};

test('commit detection stays linear on repeated quoted git -c options', () => {
  const hook = (command: string) => ({toolName: 'powershell', toolArgs: {command}});
  assert.equal(fast(() => isCodebaseMemoryCommitTool(hook('git\t-c\t' + '"!"\t-c\t'.repeat(40)))), false);
  assert.equal(isCodebaseMemoryCommitTool(hook('git -c user.name=Fixture -c "core.editor=a b" -c \'x=y\' commit -m x')), true);
  assert.equal(isCodebaseMemoryCommitTool(hook('"C:\\Program Files\\Git\\cmd\\git.exe" -C "C:\\work tree" commit')), true);
  assert.equal(isCodebaseMemoryCommitTool(hook('git -c "unterminated commit')), false);
});

test('export list scanning stays linear on comment-like runs without a closing brace', () => {
  assert.equal(fast(() => namedExportExcerpt('export {' + '*//*'.repeat(80), 'a.ts', ['x'])), undefined);
  assert.equal(fast(() => namedExportExcerpt('export {' + '/*/'.repeat(200), 'a.ts', ['x'])), undefined);
  const source = 'const a = 1;\nexport {\n  // the parser\n  parseThing, /* keep */ other as renderThing,\n};\n';
  assert.match(namedExportExcerpt(source, 'a.ts', ['render'])!.excerpt!, /^a\.ts:2:export \{/);
  assert.equal(namedExportExcerpt('export { /* } */ widget };', 'b.ts', ['widget'])!.score, 1);
});
