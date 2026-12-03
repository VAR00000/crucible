import '../../../test/require-harness.ts';
import {verifierTransportCase} from './verifier-transport-case.mjs';

for(const mode of ['candidate-changed-after-assessment', 'target-changed-after-assessment', 'reconciliation-conflict', 'source-first-check-reconciliation', 'pause-during-launch'])verifierTransportCase(mode);
