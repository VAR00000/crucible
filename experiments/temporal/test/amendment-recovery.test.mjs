import '../../../test/require-harness.ts';
import {contributorAmendmentCase} from './amendment-case.mjs';

for(const mode of ['paused', 'parent-resume', 'pause-race', 'nested'])contributorAmendmentCase(mode);
