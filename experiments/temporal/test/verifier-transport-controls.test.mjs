import '../../../test/require-harness.ts';
import {verifierTransportCase} from './verifier-transport-case.mjs';

for(const mode of ['candidate-changed-during-control-query', 'target-changed-during-control-query', 'control-query-unavailable', 'pause-during-final-git-read', 'pause-after-dispatch-without-startup'])verifierTransportCase(mode);
