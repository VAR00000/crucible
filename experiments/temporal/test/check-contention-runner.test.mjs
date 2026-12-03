import '../../../test/require-harness.ts';
import {checkContentionCase} from './check-contention-case.mjs';

for(const mode of ['runner peer'])checkContentionCase(mode);
