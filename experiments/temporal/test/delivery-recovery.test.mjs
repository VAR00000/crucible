import {deliveryCase} from './delivery-case.mjs';

// Delivery that must not publish, or must reconcile an uncertain or interrupted publication.
for(const kind of ['lost-ack','dirty-target','empty-checks','integration-failure','uncertain-effect','cancel-before-publish',
  'failed-child','failed-grandchild'])deliveryCase(kind);
