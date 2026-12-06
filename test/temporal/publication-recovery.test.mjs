import '../require-harness.ts';
import {publicationHeartbeatCase,publicationRecoveryCase} from './publication-recovery-case.mjs';

publicationHeartbeatCase();
for(const mode of ['replacement', 'service-replacement', 'postgres-replacement'])publicationRecoveryCase(mode);
