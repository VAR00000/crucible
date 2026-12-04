import '../../../test/require-harness.ts';
import {repairCase} from './repair-case.mjs';

for(const mode of ['restored-check-launcher', 'restored-explicit-check-launcher', 'restored-quoted-check-launcher'])repairCase(mode);
