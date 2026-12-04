import '../../../test/require-harness.ts';
import {parallelSourceCase} from './parallel-source-case.mjs';

for(const kind of ['failed-final', 'competing-goal'])parallelSourceCase(kind);
