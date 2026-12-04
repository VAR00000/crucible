import '../../../test/require-harness.ts';
import {parallelSourceCase} from './parallel-source-case.mjs';

for(const kind of ['dependency', 'pause-restart', 'cancel'])parallelSourceCase(kind);
