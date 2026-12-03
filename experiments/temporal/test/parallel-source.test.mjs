import '../../../test/require-harness.ts';
import {parallelSourceCase} from './parallel-source-case.mjs';

for(const kind of ['independent-repair', 'overlap', 'single-slot'])parallelSourceCase(kind);
