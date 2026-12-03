import '../../../test/require-harness.ts';
import {repairCase} from './repair-case.mjs';

for(const mode of ['source-rereview', 'still-broken-rereview', 'unrelated-rereview'])repairCase(mode);
