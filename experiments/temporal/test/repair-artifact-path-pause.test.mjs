import '../../../test/require-harness.ts';
import {repairArtifactPathCase} from './repair-artifact-path-case.mjs';

for(const mode of ['after-startup-update', 'observation-stop-update', 'status-before-stop-update', 'overlapping-pause-update', 'before-dispatch'])repairArtifactPathCase(mode);
