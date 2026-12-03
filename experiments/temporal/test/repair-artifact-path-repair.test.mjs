import '../../../test/require-harness.ts';
import {repairedPathRecoveryCase} from './repair-artifact-path-case.mjs';

for(const longPrefix of [false,true])repairedPathRecoveryCase(longPrefix);
