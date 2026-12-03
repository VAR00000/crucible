import '../../../test/require-harness.ts';
import {publicationRecoveryCase} from './publication-recovery-case.mjs';

for(const mode of ['pause-moved-target', 'pause-missing-manifest', 'pause-other-owner'])publicationRecoveryCase(mode);
