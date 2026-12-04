import '../../../test/require-harness.ts';
import {answerableBlockedCase} from './answerable-blocked-case.mjs';

for(const mode of ['dead end', 'requirements conflict'])answerableBlockedCase(mode);
