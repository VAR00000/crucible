import type {NarrowedTicket} from './review.ts';
import type {CRUCIBLE_GUARD_DENIED,TEMPORAL_ISSUE_SOURCE_UNAVAILABLE} from './temporal-evidence-signatures.ts';
import type {Choice} from './choices.ts';
import type {TicketNeedCheck,TicketSatisfaction} from './ticket-need.ts';
export interface TicketRef {tracker:'github'|'azure-devops'; id:string; url:string}
/** An existing item a request names (`--issue`): bound to the tracker's own item, or kept as a plain link when the project has no tracker. */
export interface RequestedIssue {url:string; id?:string; tracker?:TicketRef['tracker']; /** The item's own title when the request came in, as far as it could be read. */ title?:string}
export const itemId=(id:string)=>id.replace(/^0+(?=\d)/,'');
export const githubIssueUrl=/^https:\/\/(?:github\.com\/|api\.github\.com\/repos\/)([\w.-]+\/[\w.-]+)\/issues\/(\d+)\/?(?:[?#].*)?$/i;
export function azureAddress(text:string):{scope:string;path:string}|undefined{
  try{
    const url=new URL(text);
    if(url.protocol!=='https:'||url.port||url.username||url.password)return;
    const path=decodeURIComponent(url.pathname).replace(/\/+$/,'').toLowerCase();
    const legacy=/^([^.]+)\.visualstudio\.com$/.exec(url.hostname);
    return legacy?{scope:'dev.azure.com',path:'/'+legacy[1]+path.replace(/^\/defaultcollection(?=\/|$)/,'')}
      :{scope:url.hostname,path};
  }catch{return;}
}
export function azureWorkItem(text:string){
  const address=azureAddress(text);
  if(!address)return;
  const item=/^(.*?)\/(?:_workitems\/edit|_apis\/wit\/workitems)\/(\d+)$/.exec(address.path);
  if(item)return {scope:address.scope,path:item[1]!,id:itemId(item[2]!)};
}
export function githubTicketIdentity(ref:TicketRef):string|undefined{
  const issue=githubIssueUrl.exec(ref.url);
  if(issue&&itemId(issue[2]!)===itemId(ref.id))return JSON.stringify(['github','github.com',issue[1]!.toLowerCase(),itemId(ref.id)]);
}
/** A retained binding uses the provider's canonical web destination independently of the current tracker configuration. */
export function boundTicketIdentity(ref:TicketRef):string|undefined{
  if(ref.tracker==='github')return githubTicketIdentity(ref);
  const item=azureWorkItem(ref.url);
  if(item?.id!==itemId(ref.id))return;
  const organization=item.scope==='dev.azure.com'?item.path.split('/').slice(0,2).join('/')
    :item.path.slice(0,item.path.lastIndexOf('/'));
  return JSON.stringify([ref.tracker,item.scope,organization,item.id]);
}
/** Who called work off, in words for the owner. Work is only called off on the owner's word, so an identity passed it on (portal fault 305). */
export const calledOffBy=(by?:string)=>!by?'':by==='owner'?' by you':` by you, passed on by ${by}`;
export interface TicketOwner {pid:number;identity:string}
/** What a mark changed on the ticket: the label, tag or state it has now and, for a state, the one before. `unsure` until the tracker confirmed it. */
export interface TicketMark {to:string;from?:string;unsure?:true}
/** That work on a ticket has started, that it waits for somebody, and that it is delivered and waits for its pull request or for a push. */
export type TicketMarkKind='started'|'blocked'|'review'|'unpushed';
/** What the ticket shows its team about the work. Null when it showed that already, so it is not Crucible's to take away. */
export interface TicketBoard {started?:TicketMark|null;blocked?:TicketMark|null;review?:TicketMark|null;unpushed?:TicketMark|null;/** Why the last mark could not be set or taken away. */error?:string}
/** How the team got a ticket's work: by a push to the shared branch of `origin`, by a merged pull request, or not at all because the owner said that it need not wait. */
export type ShareEnd={at:string;by:'push'|'owner'}|{at:string;by:'pull-request';url:string};
/** That a delivered ticket's work has to reach the team. Without it nobody waits: there is no `origin`, or it had the work at the delivery. Only `src/work/shared-work.ts` writes it. */
export interface TicketShare {
  /** When it was delivered, also where a later try to tell the tracker moved the settlement's `at` on. */
  from:string;
  /** It waits for the work of these goals, not for a commit of its own. */
  goals?:string[];
  ended?:ShareEnd}
/** The team does not have its work yet. */
export const waitsToBeShared=({settlement}:{settlement?:TicketSettlement}):boolean=>!!settlement?.share&&!settlement.share.ended;
/** The ticket stays open until the team has its work, and that is no failure. */
export const openUntilShared=({settlement}:{settlement?:TicketSettlement}):boolean=>!!settlement?.share&&!settlement.closed;
/** Every ticket of a goal that brought something reached the team, and by a push. */
export function sharedByPush(tickets:TicketBinding[]):boolean{
  const shares=tickets.flatMap(({settlement})=>settlement?.share&&!settlement.share.goals?[settlement.share]:[]);
  return shares.every(({ended})=>!!ended)&&shares.some(({ended})=>ended!.by==='push')&&!shares.some(({ended})=>ended!.by==='pull-request');
}
export interface TicketSettlement {
  outcome:'Delivered'|'Blocked'|'Cancelled'|'Superseded'|'CloseFailed';commit?:string;verifiedCandidate?:string;evidenceDirectory?:string;closed:boolean;at:string;reason?:string;
  /** Who cancelled it: `owner`, or the name of the superagent that did it. */
  by?:string;
  /** The reason they gave with `crucible cancel --reason`. */
  why?:string;
  deliveredCommits?:string[];
  /** What the Developer chose without asking. */
  choices?:Choice[];
  /** The target already had everything the ticket asks for: nothing was merged. */
  unchanged?:true;
  /** The ticket's text was changed after the work started; the delivery follows the earlier text. */
  descriptionChanged?:true;
  /** Why a delivered ticket's acceptance boxes stayed open, in the words its comment uses. */
  openBoxes?:string;
  /** When the worker tries again to tell the tracker, after a failure. */
  nextTry?:string;
  /** Whether the team has the work. The worker closes the ticket once it does. */
  share?:TicketShare;
  /** When it was closed, where that came after the delivery. */
  closedAt?:string;
  /** How often closing it failed once the team had the work. */
  tries?:number;
  error?:string;pending?:true;alreadySatisfied?:true;checks?:string[];replacement?:string;closeRetry?:{comment?:string};
  owner?:TicketOwner;commentMarker?:string;
  /** On the item a request named (#1238): the outcomes its goal left undelivered. Without it no later goal can complete the item, because the review of the whole did not pass. */
  missing?:string[];
}
/** The key that keeps the item a request named (`--issue`) when no outcome of the goal is bound to it (#1238). It is not one of the goal's tickets. */
export const requestedOutcome='@requested';
/** One goal outcome's tracker ticket. Without `ticket` the brief stayed local for `reason`. */
export interface TicketBinding {
  intake:string; outcome:string; title:string;
  ticket?:TicketRef; created?:boolean; acceptanceHash?:string; acceptanceOffset?:number; reason?:string; pending?:true;
  /** Why the latest try to assign the ticket to the owner's account did not (#1367). */
  unassigned?:string;
  /** The ticket's text at planning, so a delivery can say that it changed since (#1247). */
  descriptionHash?:string;
  claimedAt?:string;owner?:TicketOwner;
  answerableNotice?:string;
  ciEvidence?:Record<string,{candidate:string;name:string;conclusion:string;directory:string;url?:string;commented?:true}>;
  needChecks?:TicketNeedCheck[];
  checkSuggestions?:string[];
  settlement?:TicketSettlement;
  board?:TicketBoard;
  /** A later goal works for the item that this goal was asked for (#1238). Its own binding has no ticket and only records how it ended. */
  requestedBy?:string;
}
export interface GoalOutcomeReceipt {
  key: string;
  status: 'Delivered'|'Completed'|'Blocked'|'Superseded'|'Cancelled';
  cancelled?:true;
  narrowed?:NarrowedTicket;
  workflowId?: string;
  evidenceDirectory?: string;
  secondOpinion?:string;
  followUps?:string[];
  satisfaction?:TicketSatisfaction;
  replacement?:string;
  needChecks?:TicketNeedCheck[];
  /** Joint delivery retains the ticket’s original verdict alongside the commit that landed. */
  deliveredCommit?:string;
  /** The commits in the published range, retained independently of its base. */
  deliveredCommits?:string[];
  verifiedCandidate?:string;
  /** The target already had everything the ticket asks for: nothing was merged. */
  unchanged?:true;
  blockedBy?: string[];
  unconfirmedVerifierStop?: true;
  failureCode?: typeof TEMPORAL_ISSUE_SOURCE_UNAVAILABLE|typeof CRUCIBLE_GUARD_DENIED;
  waiting?:{reason:string;resumeCondition:string};
  /** Why the outcome stopped, with the first finding or failure for a blocked outcome. */
  reason?:string;
}
