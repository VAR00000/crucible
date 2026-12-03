import '../../../test/require-harness.ts';
import {reviewAndCheckCase,reviewCancelsCheckCase} from './review-checks-concurrent-case.mjs';

reviewAndCheckCase(1,1);
reviewCancelsCheckCase();
