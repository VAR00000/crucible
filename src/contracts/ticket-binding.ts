import type {NarrowedTicket} from './review.ts';
import type {CRUCIBLE_GUARD_DENIED,TEMPORAL_ISSUE_SOURCE_UNAVAILABLE} from './temporal-evidence-signatures.ts';
import type {TicketNeedCheck,TicketSatisfaction} from './ticket-need.ts';
export interface TicketRef {tracker:'github'|'azure-devops'; id:string; url:string}
/** An existing item a request names (`--issue`): bound to the tracker's own item, or kept as a plain link when the project has no tracker. */
export interface RequestedIssue {url:string; id?:string; tracker?:TicketRef['tracker']}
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
export interface TicketOwner {pid:number;identity:string}
export interface TicketSettlement {
  outcome:'Delivered'|'Blocked'|'Cancelled'|'Superseded'|'CloseFailed';commit?:string;verifiedCandidate?:string;evidenceDirectory?:string;closed:boolean;at:string;reason?:string;
  deliveredCommits?:string[];
  /** The ticket's text was changed after the work started; the delivery follows the earlier text. */
  descriptionChanged?:true;
  error?:string;pending?:true;alreadySatisfied?:true;checks?:string[];replacement?:string;closeRetry?:{comment?:string};
  owner?:TicketOwner;commentMarker?:string;
}
/** One goal outcome's tracker ticket. Without `ticket` the brief stayed local for `reason`. */
export interface TicketBinding {
  intake:string; outcome:string; title:string;
  ticket?:TicketRef; created?:boolean; acceptanceHash?:string; acceptanceOffset?:number; reason?:string; pending?:true;
  /** The ticket's text at planning, so a delivery can say that it changed since (#1247). */
  descriptionHash?:string;
  claimedAt?:string;owner?:TicketOwner;
  answerableNotice?:string;
  ciEvidence?:Record<string,{candidate:string;name:string;conclusion:string;directory:string;url?:string;commented?:true}>;
  needChecks?:TicketNeedCheck[];
  checkSuggestions?:string[];
  settlement?:TicketSettlement;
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
  blockedBy?: string[];
  unconfirmedVerifierStop?: true;
  failureCode?: typeof TEMPORAL_ISSUE_SOURCE_UNAVAILABLE|typeof CRUCIBLE_GUARD_DENIED;
  waiting?:{reason:string;resumeCondition:string};
  /** Why the outcome stopped, with the first finding or failure for a blocked outcome. */
  reason?:string;
}
