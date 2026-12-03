import '../../../test/require-harness.ts';
import {deliveryCase} from './delivery-case.mjs';

for(const mode of ['uncertain-effect', 'cancel-before-publish', 'failed-child', 'failed-grandchild'])deliveryCase(mode);
