import {parallelSourceCase} from './parallel-source-case.mjs';

// Scenarios 1 to 8 of 16; the others run from the sibling files that import parallel-source-case.mjs.
for(const kind of ["independent-repair","overlap","single-slot","dependency","pause-restart","cancel","failed-final","competing-goal"])parallelSourceCase(kind);
