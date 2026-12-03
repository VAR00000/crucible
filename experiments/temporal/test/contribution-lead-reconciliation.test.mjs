import '../../../test/require-harness.ts';
import {contributionLeadCase} from './contribution-lead-case.mjs';

for(const mode of ['noop', 'conflict', 'outside', 'hold'])contributionLeadCase(mode);
