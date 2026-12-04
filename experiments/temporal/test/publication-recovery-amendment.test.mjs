import '../../../test/require-harness.ts';
import {publicationRecoveryCase} from './publication-recovery-case.mjs';

for(const mode of ['amend-publication', 'amend-ack', 'amend-retry', 'amend-second-pause'])publicationRecoveryCase(mode);
