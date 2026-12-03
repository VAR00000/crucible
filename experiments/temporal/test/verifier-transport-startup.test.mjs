import '../../../test/require-harness.ts';
import {verifierTransportCase} from './verifier-transport-case.mjs';

for(const mode of ['target-changed-after-dispatch', 'candidate-changed-during-startup-target-read', 'target-changed-during-startup-candidate-read', 'lost-dispatch-response', 'lookup-unavailable-before-dispatch'])verifierTransportCase(mode);
