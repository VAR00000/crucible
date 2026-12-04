import '../../../test/require-harness.ts';
import {checkTierCase} from './check-tiers-case.mjs';

for(const mode of ['moved at publication', 'final repair round', 'fresh fast integration', 'publication recheck failure', 'ignored generated input'])checkTierCase(mode);
