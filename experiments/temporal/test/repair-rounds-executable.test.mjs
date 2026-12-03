import '../../../test/require-harness.ts';
import {repairCase} from './repair-case.mjs';

for(const mode of ['restored-check-executable', 'restored-check-executable-with-cmd-builtin'])repairCase(mode);
