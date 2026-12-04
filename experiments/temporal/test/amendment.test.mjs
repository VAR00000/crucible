import '../../../test/require-harness.ts';
import {contributorAmendmentCase,reviewAmendmentCase} from './amendment-case.mjs';

for(const mode of ['running', 'ancestor', 'completed'])contributorAmendmentCase(mode);
reviewAmendmentCase();
