import '../require-harness.ts';
import {ticketScenarios} from './ticket-need-case.mjs';

ticketScenarios([
  ['empty-discovery','empty discovery records both observations and delivers without a probe turn or owner hold'],
  ['verification-timeout','a timed-out verifier dispatches with an inconclusive observation'],
  ['child-cancelled','cancelling only the verification child dispatches with an inconclusive observation'],
  ['child-failed','losing the verification child dispatches with an inconclusive observation'],
  ['goal-cancelled','cancelling the goal during verification keeps the ticket from dispatching'],
  ['observation','failure to save a planning or dispatch observation does not stop dispatch'],
  ['superseded','a linked supersession waits for the owner before closing their ticket'],
  ['owner-runs','an externally created satisfied ticket runs when the owner selects Run anyway'],
  ['satisfied-close-failed','a rejected satisfied close permits dispatch and retries the close without another evidence comment'],
  ['superseded-close-failed','a rejected superseded close permits dispatch and retries the close'],
]);
