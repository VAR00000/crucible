import '../../../test/require-harness.ts';
import {repairArtifactPathCase} from './repair-artifact-path-case.mjs';

for(const mode of ['before-retry-update', 'held-activity-update', 'after-admission-update', 'before-startup-update'])repairArtifactPathCase(mode);
