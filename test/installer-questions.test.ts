import './require-harness.ts';
import {setupTracker,setupTrackerAnswer} from '../src/project/tracker.ts';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {bundledPrice} from '../src/checks/cost-budget.ts';
import {collectAnswers, decisionSummary, preferred, productModels, readQuestions} from '../src/install/installer-questions.ts';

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
  const roles = ['orchestrator', 'developer', 'verifier', 'triage'] as const;
  for (const cli of ['codex', 'copilot', 'claude'] as const) {
    for (const id of [...productModels[cli].general, ...productModels[cli].review])
      assert.ok(bundledPrice(cli, id), `${cli} ${id} has no bundled price`);
    for (const role of roles) {
      const binding = preferred(cli, undefined, role);
      assert.ok(binding && bundledPrice(cli, binding.model), `${cli} ${role}`);
      const review = role === 'verifier';
      assert.equal(binding.model, (review ? productModels[cli].review : productModels[cli].general)[0]);
      assert.equal(binding.reasoning, review && cli !== 'claude' ? 'high' : 'medium', `${cli} ${role}`);
    }
  }
  // Copilot's reviewers match Codex's: its strongest review model at high, never the general model.
  const efforts = ['low', 'medium', 'high'];
  const catalog = (ids: string[]) => ({present: true, signedIn: true, models: ids.map(id => ({id, reasoning: efforts}))});
  const off = {present: false, signedIn: false, models: []};
  const copilot = (ids: string[]) => ({copilot: catalog(ids), codex: off, claude: off});
  assert.deepEqual(preferred('copilot', copilot(['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-6.2-astra', 'claude-opus-5.5']), 'verifier'),
    {cli: 'copilot', model: 'gpt-6.2-astra', reasoning: 'high'});
  // The same model gets the same effort on every CLI: Claude Opus reviews at medium, also through Copilot.
  assert.deepEqual(preferred('copilot', copilot(['gpt-6.1-sol', 'claude-opus-5.5']), 'verifier'),
    {cli: 'copilot', model: 'claude-opus-5.5', reasoning: 'medium'});
  assert.equal(preferred('copilot', copilot(['claude-opus-5.5', 'claude-opus-5.6']), 'verifier')?.model, 'claude-opus-5.6');
  // Claude setup takes the 5.6 models first and keeps 5.5 where 5.6 is not offered.
  const claude = (ids: string[]) => ({claude: catalog(ids), codex: off, copilot: off});
  const older = ['claude-opus-5-5', 'claude-sonnet-5-5'], both = [...older, 'claude-opus-5-6', 'claude-sonnet-5-6'];
  for (const [ids, version] of [[both, '5-6'], [older, '5-5']] as const) {
    assert.deepEqual(preferred('claude', claude([...ids]), 'developer'), {cli: 'claude', model: `claude-sonnet-${version}`, reasoning: 'medium'});
    assert.deepEqual(preferred('claude', claude([...ids]), 'verifier'), {cli: 'claude', model: `claude-opus-${version}`, reasoning: 'medium'});
  }
  assert.deepEqual(preferred('copilot', copilot(['gpt-6.1-sol', 'claude-haiku-5.5']), 'developer'),
    {cli: 'copilot', model: 'gpt-6.1-sol', reasoning: 'medium'});
});

test('the interview records where each answer came from and resumes a stopped setup\'s unapplied answers (#867)', async () => {
  const questions = readQuestions();
  const sources = {};
  const prompts: string[] = [];
  const project = join(tmpdir(), 'first-project');
  const answers = await collectAnswers(questions, {Q4: {cli: 'claude', model: 'haiku', reasoning: 'low'}, Q8: 2}, {
    roots: [join(tmpdir(), 'checkout'), join(tmpdir(), 'state')], separate: false, sources,
    current: {Q10: true}, resume: {Q13: project, Q14: true, Q16: 'all'},
    ask: async prompt => { prompts.push(prompt); return prompt.startsWith('Q7') ? '{maxParallelTickets: 2}' : ''; }, print: () => {},
  });
  assert.equal(answers.Q13, project);
  assert.equal(answers.Q16, 'all');
  assert.match(prompts.find(prompt => prompt.startsWith('Q16'))!, /Default: all/);
  assert.deepEqual(sources, {Q1: 'asked', Q2: 'asked', Q3: 'asked', Q4: 'answers file', Q5: 'asked', Q6: 'asked', Q7: 'asked',
    Q8: 'answers file', Q9: 'asked', Q10: 'asked', Q11: 'asked', Q13: 'asked', Q14: 'asked', Q15: 'asked', Q16: 'asked'});

  // Without a terminal, nothing is asked: the summary names every default so none is applied silently.
  const unattended = {};
  const collected = await collectAnswers(questions, {Q4: {cli: 'claude', model: 'haiku', reasoning: 'low'}, Q16: 'all'}, {
    roots: [join(tmpdir(), 'checkout'), join(tmpdir(), 'state')], separate: false, sources: unattended,
    current: {Q10: true}, resume: {Q13: project}, print: () => {},
  });
  assert.equal(collected.Q16, 'all');
  const summary = decisionSummary(questions, collected, unattended);
  assert.match(summary.join('\n'), /^Q10 .* true · kept$/m);
  assert.match(summary.join('\n'), /^Q13 .* · stopped setup$/m);
  assert.match(summary.join('\n'), /^Q16 .* all · answers file$/m);
  assert.match(summary.at(-1)!, /^Defaults applied without an answer: Q1, Q2, Q3, Q5, Q6, Q7, Q8, Q9, Q11, Q14, Q15\./);

  // Question 11 takes a GitHub repository or an Azure DevOps project, in the form the saved tracker returns.
  const tracker = async (Q11: unknown) => (await collectAnswers(questions, {Q4: {cli: 'claude', model: 'haiku', reasoning: 'low'}, Q11}, {
    roots: [join(tmpdir(), 'checkout'), join(tmpdir(), 'state')], separate: false, print: () => {},
  })).Q11;
  assert.equal(await tracker('local'), null);
  assert.equal(await tracker('acme/widgets'), 'acme/widgets');
  for (const address of ['https://dev.azure.com/acme/My%20shop', 'https://acme.visualstudio.com/DefaultCollection/My shop/', 'https://dev.azure.com/acme/My%20shop/_git/web'])
    assert.equal(await tracker(address), 'https://dev.azure.com/acme/My%20shop');
  // A saved address of the old form is offered as the one setup keeps, so accepting it changes nothing else.
  assert.equal(setupTrackerAnswer({type: 'azure-devops', organization: 'https://acme.visualstudio.com', project: 'Shop'}), 'https://dev.azure.com/acme/Shop');
  assert.equal(setupTrackerAnswer({type: 'azure-devops', organization: 'https://tfs.example.test/main', project: 'Shop'}), null);
  assert.deepEqual(setupTracker('https://dev.azure.com/acme/My%20shop'), {type: 'azure-devops', organization: 'https://dev.azure.com/acme', project: 'My shop'});
  for (const wrong of ['https://dev.azure.com/acme', 'https://example.test/acme/shop', 'acme'])
    await assert.rejects(tracker(wrong));

  // Owner authority is only asked with a superagent.
  const none = await collectAnswers(questions, {Q4: {cli: 'claude', model: 'haiku', reasoning: 'low'}, Q14: false, Q16: 'all'}, {
    roots: [join(tmpdir(), 'checkout'), join(tmpdir(), 'state')], separate: false, print: () => {},
  });
  assert.equal(none.Q16, 'ask');
});
