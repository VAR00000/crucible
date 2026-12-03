import '../../../test/require-harness.ts';
import {reviewAndCheckCase} from './review-checks-concurrent-case.mjs';

for(const firstPassVerifiers of [1,2])reviewAndCheckCase(800,firstPassVerifiers);
