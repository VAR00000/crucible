/**
 * Whether a ticket hold takes a free-form ruling from a superagent, shared by the workflow that refuses one and by the
 * brief that offers one (public #45). A ticket that repairs under its own narrowing decisions takes only its offered
 * answers, and its Re-check.
 */
export const offeredAnswersOnly='Choose an offered answer for this ticket.';

export function holdTakesRuling(scopedNarrowing:boolean):boolean{
  return !scopedNarrowing;
}
