import '../../../test/require-harness.ts';
import {contributorAmendmentCase} from './amendment-case.mjs';

for(const mode of ['service-restart'])contributorAmendmentCase(mode);
