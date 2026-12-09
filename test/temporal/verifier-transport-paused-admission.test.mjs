import '../require-harness.ts';
import {verifierTransportCase} from './verifier-transport-case.mjs';

for(const mode of ['pause-during-launch', 'pause-during-final-git-read', 'pause-after-dispatch-without-startup'])verifierTransportCase(mode);
