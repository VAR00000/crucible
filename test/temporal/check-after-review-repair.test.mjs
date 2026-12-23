import '../require-harness.ts';
import {checkAfterReviewCase} from './check-after-review-case.mjs';

for(const mode of ['environmental fast check in the Developer checkout', 'source repair after a check failure', 'escaped defect after an environment check failure'])checkAfterReviewCase(mode);
