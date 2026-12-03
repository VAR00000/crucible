import '../../../test/require-harness.ts';
import {verifierTransportCase} from './verifier-transport-case.mjs';

for(const mode of ['cancel-during-replacement-stop', 'pause-during-started-replacement', 'rejection-then-repair', 'source-first-hold'])verifierTransportCase(mode);
