import './require-harness.ts';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {smokeAgents} from '../src/install/release-smoke.ts';

const profile = 'C:/smoke/profile.json';

test('release smoke records each role that uses the approved low-effort model', () => {
  assert.deepEqual(smokeAgents({
    orchestrator:{cli:'codex',model:'gpt-6.2-sol',reasoning:'low'},
    verifier:{cli:'claude',model:'claude-haiku-5-5',reasoning:'low'},
  },profile),{orchestrator:'codex/gpt-6.2-sol/low',verifier:'claude/claude-haiku-5-5/low'});
});

test('release smoke names the role, configured and expected settings, and the profile file', () => {
  assert.throws(()=>smokeAgents({orchestrator:{cli:'codex',model:'gpt-6-luna',reasoning:'low'}},profile),{message:
    'The isolated smoke profile for orchestrator uses codex model gpt-6-luna with reasoning low; '+
    'it must use gpt-6.2-sol with reasoning low. Update C:/smoke/profile.json.'});
  assert.throws(()=>smokeAgents({developer:{cli:'claude',model:'claude-haiku-5-5',reasoning:'medium'}},profile),{message:
    'The isolated smoke profile for developer uses claude model claude-haiku-5-5 with reasoning medium; '+
    'it must use claude-haiku-5-5 with reasoning low. Update C:/smoke/profile.json.'});
});

test('the release checklist names the smoke profile among the files to update when a test model changes', () => {
  const engineering = readFileSync(new URL('../docs/ENGINEERING.md',import.meta.url),'utf8');
  assert.match(engineering,/When a test model changes, update `src\/install\/test-model\.ts`[^\n]*smoke profile/);
});
