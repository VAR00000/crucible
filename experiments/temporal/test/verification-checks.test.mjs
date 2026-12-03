import '../../../test/require-harness.ts';
import {verificationCase} from './verification-case.mjs';

for(const outcome of ['dirty', 'check-pass', 'check-fail', 'check-mutates', 'check-missing', 'pause-review'])verificationCase(outcome);
