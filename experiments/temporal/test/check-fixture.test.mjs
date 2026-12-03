import '../../../test/require-harness.ts';
import {checkFixtureCase} from './check-fixture-case.mjs';

for(const scenario of ['missing', 'locked'])checkFixtureCase(scenario);
