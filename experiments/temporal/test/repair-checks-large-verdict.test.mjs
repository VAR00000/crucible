import '../../../test/require-harness.ts';
import {repairCase} from './repair-case.mjs';

for(const mode of ['interrupt-large-verifier-repair', 'amend-large-verifier-repair'])repairCase(mode);
