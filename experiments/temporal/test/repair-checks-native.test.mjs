import '../../../test/require-harness.ts';
import {repairCase} from './repair-case.mjs';

for(const mode of ['native-interrupt-review', 'native-interrupt-final-review', 'round-cap'])repairCase(mode);
