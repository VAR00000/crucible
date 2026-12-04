import '../../../test/require-harness.ts';
import {repairCase} from './repair-case.mjs';

for(const mode of ['native-interrupt-model-review', 'native-interrupt-model-parent-pause'])repairCase(mode);
