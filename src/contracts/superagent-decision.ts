/** `ownerDecisions` carries the owner's own decision for each question of an owner round (public #77). */
export type Decision={action:'answer'|'recheck';decision:string;reason:string;answer?:string;ownerDecisions?:{question:number;decision:string}[]};

/** The refusal of a superagent's decision. */
export class SuperagentDecisionRefused extends Error {}
