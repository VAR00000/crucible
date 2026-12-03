import '../../../test/require-harness.ts';
import {deliveryCase} from './delivery-case.mjs';

for(const kind of ['project-checks', 'project-checks-contribution', 'project-checks-race', 'project-checks-policy-change', 'project-checks-git-failure'])deliveryCase(kind);
