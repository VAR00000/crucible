import '../../../test/require-harness.ts';
import {deliveryCase} from './delivery-case.mjs';

for(const mode of ['lost-ack', 'dirty-target', 'empty-checks', 'integration-failure'])deliveryCase(mode);
