import '../../../test/require-harness.ts';
import {parentPauseRecoveryCase} from './recovery-pause-case.mjs';

for(const mode of ['independent-pause', 'independent-cancel'])parentPauseRecoveryCase(mode);
