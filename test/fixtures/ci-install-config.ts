import {testModel} from '../../src/test-model.ts';

export const config = {
  version: 1,
  default: {cli: 'codex', model: testModel.modelId, reasoning: testModel.reasoningEffort},
  permissions: {yolo: false},
};
