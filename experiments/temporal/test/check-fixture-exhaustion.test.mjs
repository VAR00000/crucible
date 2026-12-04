import '../../../test/require-harness.ts';
import {checkFixtureCase} from './check-fixture-case.mjs';

// The real server records and fires the first one-second backoff before the replacement is admitted.
checkFixtureCase('exhausted');
