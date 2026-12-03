import '../../../test/require-harness.ts';
import {answerableBlockedCase} from './answerable-blocked-case.mjs';

for(const mode of ['amendment race', 'linked answer retry'])answerableBlockedCase(mode);
