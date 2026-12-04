import '../../../test/require-harness.ts';
import {publicationRecoveryCase} from './publication-recovery-case.mjs';

for(const mode of ['pause-resume', 'pause-check-failure'])publicationRecoveryCase(mode);
