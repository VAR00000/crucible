import '../../../test/require-harness.ts';
import {publicationHeartbeatCase,publicationRecoveryCase} from './publication-recovery-case.mjs';

publicationHeartbeatCase();
for(const mode of ['worker-upgrade', 'replacement', 'service-replacement', 'postgres-replacement'])publicationRecoveryCase(mode);
