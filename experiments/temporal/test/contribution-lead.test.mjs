import '../../../test/require-harness.ts';
import {contributionLeadCase} from './contribution-lead-case.mjs';

for(const mode of ['review', 'repair', 'collect', 'empty'])contributionLeadCase(mode);
