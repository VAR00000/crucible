import './require-harness.ts';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {bundledPrice} from '../src/cost-budget.ts';
import {collectAnswers, preferred, productModels, readQuestions} from '../src/installer-questions.ts';

test('setup asks one superagent question for the selected tool and defaults to yes', async () => {
  const prompts: string[] = [];
  const answers = await collectAnswers(readQuestions(), {Q4: {cli: 'claude', model: 'haiku', reasoning: 'low'}}, {
    roots: [join(tmpdir(), 'checkout'), join(tmpdir(), 'state')], separate: false,
    ask: async prompt => { prompts.push(prompt); return ''; }, print: () => {},
  });
  assert.deepEqual(prompts.filter(prompt => prompt.startsWith('Q14')).map(prompt => prompt.split('\n')[0]), [
    'Q14  Set up a superagent for claude: copy its skill and register its identity?',
  ]);
  assert.equal(answers.Q14, true);
});

test('setup recommends every role on every CLI by one rule, and every recommended model has a bundled price (#781, #784)', () => {
  const roles = ['orchestrator', 'developer', 'verifier', 'triage', 'rulingReview'] as const;
  for (const cli of ['codex', 'copilot', 'claude'] as const) {
    for (const id of [...productModels[cli].general, ...productModels[cli].review])
      assert.ok(bundledPrice(cli, id), `${cli} ${id} has no bundled price`);
    for (const role of roles) {
      const binding = preferred(cli, undefined, role);
      assert.ok(binding && bundledPrice(cli, binding.model), `${cli} ${role}`);
      const review = role === 'verifier' || role === 'rulingReview';
      assert.equal(binding.model, (review ? productModels[cli].review : productModels[cli].general)[0]);
      assert.equal(binding.reasoning, review && cli !== 'claude' ? 'high' : 'medium', `${cli} ${role}`);
    }
  }
  // Copilot's reviewers match Codex's: its strongest review model at high, never the general model.
  const efforts = ['low', 'medium', 'high'];
  const catalog = (ids: string[]) => ({present: true, signedIn: true, models: ids.map(id => ({id, reasoning: efforts}))});
  const off = {present: false, signedIn: false, models: []};
  const copilot = (ids: string[]) => ({copilot: catalog(ids), codex: off, claude: off});
  assert.deepEqual(preferred('copilot', copilot(['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.2-astra', 'claude-opus-5.5']), 'rulingReview'),
    {cli: 'copilot', model: 'gpt-6.2-astra', reasoning: 'high'});
  // The same model gets the same effort on every CLI: Claude Opus reviews at medium, also through Copilot.
  assert.deepEqual(preferred('copilot', copilot(['gpt-6.1-sol', 'claude-opus-5.5']), 'verifier'),
    {cli: 'copilot', model: 'claude-opus-5.5', reasoning: 'medium'});
  assert.deepEqual(preferred('copilot', copilot(['gpt-6.1-sol', 'claude-haiku-5.5']), 'developer'),
    {cli: 'copilot', model: 'gpt-6.1-sol', reasoning: 'medium'});
});
