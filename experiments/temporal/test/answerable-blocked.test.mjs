import '../../../test/require-harness.ts';
import {answerableBlockedCase} from './answerable-blocked-case.mjs';

for(const mode of ['check cap', 'source cap'])answerableBlockedCase(mode);
