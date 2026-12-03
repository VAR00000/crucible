import '../../../test/require-harness.ts';

import {repairCase} from './repair-case.mjs';

for(const mode of ['policy-repair', 'changed-check-environment'])repairCase(mode);
