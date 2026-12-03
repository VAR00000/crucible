import '../../../test/require-harness.ts';
import {verifierTransportCase} from './verifier-transport-case.mjs';

for(const mode of ['lookup-unavailable-after-dispatch', 'lookup-unavailable-during-observation', 'pause-with-unconfirmed-replacement-stop', 'inherited-pause-with-unconfirmed-replacement-stop', 'cancel-with-unconfirmed-replacement-stop'])verifierTransportCase(mode);
