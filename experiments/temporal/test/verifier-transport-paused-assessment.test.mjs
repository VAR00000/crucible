import '../../../test/require-harness.ts';
import {verifierTransportCase} from './verifier-transport-case.mjs';

for(const mode of ['rejected', 'stop-during-pause', 'candidate-changed-during-pause', 'exhausted-with-child', 'stop-during-assessment'])verifierTransportCase(mode);
