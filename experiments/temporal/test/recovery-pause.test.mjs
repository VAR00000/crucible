import '../../../test/require-harness.ts';
import {parentPauseRecoveryCase} from './recovery-pause-case.mjs';

for(const mode of ['cancel', 'resume', 'twice'])parentPauseRecoveryCase(mode);
