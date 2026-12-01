import {parallelSourceCase} from './parallel-source-case.mjs';

// Scenarios 9 to 16 of 16; the others run from the sibling files that import parallel-source-case.mjs.
for(const kind of ["competing-slot","competing-dependencies","dependency-admission-failure","post-admission-failure","amend-refreshed","running-check","lost-ack","moved-target"])parallelSourceCase(kind);
