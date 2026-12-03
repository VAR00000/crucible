import '../../../test/require-harness.ts';
import {repairCase} from './repair-case.mjs';

for(const mode of ['cancel', 'native-repair', 'native-check-repair'])repairCase(mode);
