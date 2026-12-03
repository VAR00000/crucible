import '../../../test/require-harness.ts';
import {checkContentionCase} from './check-contention-case.mjs';

for(const mode of ['agent peer', 'hung peer', 'retry limit', 'pattern alone', 'assertion with peer'])checkContentionCase(mode);
