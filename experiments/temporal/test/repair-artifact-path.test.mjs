import '../../../test/require-harness.ts';
import {repairArtifactPathCase} from './repair-artifact-path-case.mjs';

for(const mode of ['retry', 'after-claim', 'after-claim-pause', 'before-preparation'])repairArtifactPathCase(mode);
