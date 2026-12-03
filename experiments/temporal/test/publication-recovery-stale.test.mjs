import '../../../test/require-harness.ts';
import {publicationRecoveryCase} from './publication-recovery-case.mjs';

for(const mode of ['amend-moved-target', 'amend-missing-manifest', 'amend-other-owner'])publicationRecoveryCase(mode);
