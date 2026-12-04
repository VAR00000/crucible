import '../../../test/require-harness.ts';
import {parallelSourceCase} from './parallel-source-case.mjs';

for(const kind of ['competing-slot', 'dependency-admission-failure'])parallelSourceCase(kind);
