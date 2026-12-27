/** How much one ticket asks of its Developer, so versions of Crucible can be compared. */
export interface TicketDemand {
  /** Acceptance criteria. */
  criteria:number;
  /** Characters of all acceptance criteria together: a criterion can hold one fact or ten. */
  acceptance:number;
  /** Characters of the ticket's own text, without its acceptance. */
  ticketText:number;
}

/** Counts the ticket as planned, before Crucible adds its own lines. */
export function ticketDemand(acceptance:readonly string[],body=''):TicketDemand{
  return {criteria:acceptance.length,acceptance:acceptance.reduce((sum,criterion)=>sum+criterion.length,0),ticketText:body.length};
}
