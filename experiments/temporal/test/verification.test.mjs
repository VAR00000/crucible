import '../../../test/require-harness.ts';
import {verificationCase} from './verification-case.mjs';

for(const outcome of ['reject', 'pass', 'stale', 'no-evidence', 'modified', 'crashed', 'slow-read'])verificationCase(outcome);
