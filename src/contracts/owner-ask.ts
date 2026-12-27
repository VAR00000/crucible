export interface OwnerRuleCard {summary:[string,string,string];fullRule:string;why:string}
/** The Orchestrator's one question to the owner and its suggested answers; `amendment` is applied when the owner picks it. */
export interface OwnerAsk {question:string; why?:string;
  /** What somebody has to put right outside the ticket before any change in it can pass, such as "Repair test/cart.test.mjs on main." */
  outside?:string;
  /** What to put right is a file of this repository on the target branch. */
  inRepository?:true; review?:{verdict:string;objection?:string};
  ruleCard?:OwnerRuleCard;
  failedAnswer?:{id:string;reason:string};
  suggestions:{id:string;label:string;consequence:string;recommended?:true;why?:string;amendment:string;revoke?:string;
    decision?:{kind:'rule'|'split'|'narrow'};acceptFinalReview?:true;rerunReview?:true}[]}
/** A decision record of a ticket: what was decided, by whom, its impact, the reviewer's answer, and whether it still applies. */
export interface Decided {id:string; kind:'rule'|'split'|'narrow'; title:string; text:string; at:string; by:'orchestrator'|'owner'; status:'active'|'revoked';
  superagent?:string;
  revokedAt?:string; settles?:string; impact?:{nowRejected:string[];nowAccepted:string[];acceptanceLinesTouched:string[];invariantsTouched:string[];verifierScope:string};
  review?:{verdict:string;objection?:string;citations?:string[];overrules?:{finding:string;why:string}[];settles?:string}; remainder?:{outcome:string;url?:string;local?:true}}
