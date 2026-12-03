import '../../../test/require-harness.ts';
import {repairCase} from './repair-case.mjs';

for(const mode of ['deadline-check-repair', 'deadline-environment-repair', 'deadline-delayed-recovery'])repairCase(mode);
