import '../../../test/require-harness.ts';
import {parallelSourceCase} from './parallel-source-case.mjs';

for(const kind of ['post-admission-failure', 'amend-refreshed', 'running-check'])parallelSourceCase(kind);
