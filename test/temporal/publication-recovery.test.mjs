import '../require-harness.ts';
import {lostPublicationCase,publicationHeartbeatCase,publicationRecoveryCase} from './publication-recovery-case.mjs';

publicationHeartbeatCase();
lostPublicationCase();
for(const mode of ['replacement', 'service-replacement', 'postgres-replacement'])publicationRecoveryCase(mode);
