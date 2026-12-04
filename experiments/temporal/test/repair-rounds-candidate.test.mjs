import '../../../test/require-harness.ts';
import {repairCase} from './repair-case.mjs';

for(const mode of ['same-candidate-rejected', 'frozen-candidate', 'large-verifier-repair'])repairCase(mode);
