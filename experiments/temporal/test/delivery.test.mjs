import {deliveryCase} from './delivery-case.mjs';

// Verified local delivery: project checks and their receipts, large inputs and bound source review.
for(const kind of ['project-checks','project-checks-contribution','project-checks-race','project-checks-policy-change','project-checks-git-failure',
  'large-context','large-verdict','ordinary','bound-source-review'])deliveryCase(kind);
