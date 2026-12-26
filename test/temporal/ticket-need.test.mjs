import '../require-harness.ts';
import {ticketScenarios} from './ticket-need-case.mjs';

ticketScenarios([
  ['normal','tracker tickets are checked at planning and dispatch before a Developer starts'],
  ['no-criteria','a passing review without per-criterion results dispatches the ticket'],
  ['existence','a passing review citing only file existence dispatches the ticket'],
  ['stale','a target move during settlement dispatches the ticket'],
  ['disproved','a disproved satisfaction claim dispatches the ticket and its dependents'],
  ['check-failed','a failed required check dispatches the ticket'],
  ['timeout','a timed-out probe dispatches with an inconclusive observation'],
  ['uncertain','a probe with insufficient evidence records its reason and dispatches the original acceptance'],
]);
