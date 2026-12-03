import '../../../test/require-harness.ts';
import {checkAfterReviewCase} from './check-after-review-case.mjs';

for(const mode of ['flaky full check', 'two flaky full checks'])checkAfterReviewCase(mode);
