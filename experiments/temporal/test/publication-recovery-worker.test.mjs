import '../../../test/require-harness.ts';
import {publicationRecoveryCase} from './publication-recovery-case.mjs';

for(const mode of ['cancellation', 'graceful', 'crash-cancel'])publicationRecoveryCase(mode);
