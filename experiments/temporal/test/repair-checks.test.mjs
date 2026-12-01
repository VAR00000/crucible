import {repairCase} from './repair-case.mjs';

// Scenarios 21 to 30 of 30; the others run from the sibling files that import repair-case.mjs.
for(const mode of ["interrupt-large-verifier-repair","amend-large-verifier-repair","cancel","native-repair","native-check-repair","native-interrupt-review","native-interrupt-final-review","native-interrupt-model-review","native-interrupt-model-parent-pause","round-cap"])repairCase(mode);
