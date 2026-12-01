import {repairCase} from './repair-case.mjs';

// Scenarios 11 to 20 of 30; the others run from the sibling files that import repair-case.mjs.
for(const mode of ["restored-check-launcher","restored-explicit-check-launcher","restored-quoted-check-launcher","missing-check-launcher","legacy-check-launcher","restored-check-executable","restored-check-executable-with-cmd-builtin","same-candidate-rejected","frozen-candidate","large-verifier-repair"])repairCase(mode);
