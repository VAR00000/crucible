import '../../../test/require-harness.ts';
import {publicationRecoveryCase} from './publication-recovery-case.mjs';

// The real Git cleanup must outlive the production Activity heartbeat timeout.
publicationRecoveryCase('slow-cleanup');
