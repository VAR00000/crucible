import '../../../test/require-harness.ts';
import {checkTierCase} from './check-tiers-case.mjs';

for(const mode of ['unchanged target', 'integration repair', 'moved target', 'untiered', 'two outcomes'])checkTierCase(mode);
