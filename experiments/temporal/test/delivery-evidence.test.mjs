import '../../../test/require-harness.ts';
import {deliveryCase} from './delivery-case.mjs';

for(const kind of ['large-context', 'large-verdict', 'ordinary', 'bound-source-review'])deliveryCase(kind);
