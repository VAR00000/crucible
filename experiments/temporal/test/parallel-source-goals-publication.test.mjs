import '../../../test/require-harness.ts';
import {parallelSourceCase} from './parallel-source-case.mjs';

for(const kind of ['lost-ack', 'moved-target'])parallelSourceCase(kind);
