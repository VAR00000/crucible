import './require-harness.ts';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {collectAnswers, readQuestions} from '../src/installer-questions.ts';

test('setup asks one superagent question for the selected tool and defaults to yes', async () => {
  const prompts: string[] = [];
  const answers = await collectAnswers(readQuestions(), {Q4: {cli: 'claude', model: 'haiku', reasoning: 'low'}}, {
    roots: [join(tmpdir(), 'checkout'), join(tmpdir(), 'state')], separate: false, machineLimits:{localHeavy:2,agentTurns:4},
    ask: async prompt => { prompts.push(prompt); return ''; }, print: () => {},
  });
  assert.deepEqual(prompts.filter(prompt => prompt.startsWith('Q14')).map(prompt => prompt.split('\n')[0]), [
    'Q14  Set up a superagent for claude: copy its skill and register its identity?',
  ]);
  assert.equal(answers.Q14, true);
  assert.match(prompts.find(prompt=>prompt.startsWith('Q16'))!,/Default: {"localHeavy":2,"agentTurns":4}/);
  assert.equal(answers.Q16,undefined);
});
