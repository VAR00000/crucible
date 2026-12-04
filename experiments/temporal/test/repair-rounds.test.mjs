import '../../../test/require-harness.ts';
import {repairCase} from './repair-case.mjs';

for(const mode of ['missing-check-launcher', 'legacy-check-launcher'])repairCase(mode);
