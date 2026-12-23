import {createInterface} from 'node:readline';
import {testModel} from '../../src/install/test-model.ts';

/*
 * The signed-in agent CLI of the linux-install job: `codex --version` and the catalog part of `codex app-server`, which is all that
 * setup and doctor ask. No model runs; the legs that run goals use ci-scripted-worker.mjs.
 */
if (process.argv.includes('--version')) console.log('codex-cli 0.140.0');
else createInterface({input: process.stdin}).on('line', line => {
  const {id, method} = JSON.parse(line);
  if (id === undefined) return;
  const results = {
    initialize: {},
    'account/read': {account: {type: 'chatgpt'}},
    'model/list': {data: [{model: testModel.modelId,
      supportedReasoningEfforts: [...new Set(['low', 'medium', testModel.reasoningEffort])].map(reasoningEffort => ({reasoningEffort}))}]},
  };
  console.log(JSON.stringify(method in results ? {id, result: results[method]} : {id, error: {code: -32601, message: 'Not in the stand-in'}}));
});
