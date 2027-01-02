/** What the host says about a pull request. Azure DevOps calls an open one active, a merged one completed and a closed one abandoned. */
export type PullRequestState='draft'|'open'|'merged'|'closed';

/** The pull request a goal's owner asked for, and the one that exists. Crucible records it; the owner's agent opens it (#1270). Whether the team has a ticket's work is not here but on that ticket (`TicketShare`). */
export interface RequestedPullRequest {
  /** When the owner's wish for one was recorded, and by whom (`owner` or a superagent's name). */
  wanted?:{at:string;by:string};
  /** The branch in `origin` that held the delivery when it was last seen there: a merge can remove it. */
  branch?:string;
  /** The branch that the pull request goes to, as the host names it. */
  base?:string;
  /** The owner wants none, so none is looked for, and the work only waits for a push. */
  declined?:true;
  url?:string;
  /** Its last commit, as the host names it. */
  head?:string;
  /** Where its branch stood in `origin` the last time that the host said it was not merged: all of that went into the merge, also where this clone lacks `head`. Only a colleague who takes commits off that branch makes it say too much, until the next fetch. */
  seen?:string;
  state?:PullRequestState;
  /** When Crucible first saw this state. */
  since?:string;
  /** The worker saw it end, so the chats hear of it. Without it, somebody named one that had ended, or it ended before Crucible told of this. */
  noticed?:true;
  /** Who was asked for a review when it was open, and who could not be, with the reason. `next`: when that is tried again. */
  review?:{asked:string[];refused?:{name:string;reason:string}[];at?:string;tries?:number;next?:string};
  /** Why the host could not be read the last time. The state is then the last known one. */
  problem?:string;
}

/** What a page or a command shows of it. `wanted`: asked for and not open. `landed`: asked for, and the work is on the main branch without one that was found. */
export interface PullRequestView {state:'wanted'|'landed'|'linked'|PullRequestState;url?:string;number?:string;since?:string;problem?:string;
  /** The worker saw it end. */
  noticed?:true;
  /** Who was asked to review it. */
  reviewers?:string[];
  /** Who could not be asked, once Crucible tried more than once. */
  notAsked?:{at:string;names:string[]}}

/** Whether the work is meant to reach the main branch by a pull request: the owner wants one, or a known one is not closed or merged. */
export const meantForPull=(record:RequestedPullRequest|undefined):boolean=>!!record&&!record.declined&&!!(record.wanted||record.url&&record.state!=='merged'&&record.state!=='closed');
/** Whether a pull request is asked for or known that is not merged yet. */
export const expectsPull=(record:RequestedPullRequest|undefined):boolean=>!!record&&!record.declined&&!!(record.wanted||record.url)&&record.state!=='merged';

const number=(url:string)=>/\/(?:pull|pullrequest)\/(\d+)$/.exec(url)?.[1];
/** `linked`: its address is known and its state was never read. `landed`: the goal's tickets say that a push brought all of its work (`sharedByPush`). */
export function pullRequestView(record:RequestedPullRequest|undefined,landed=false):PullRequestView|undefined{
  if(!record)return;
  const {wanted,url,state,since,noticed,problem,review}=record,id=url&&number(url),unread=problem?{problem}:{};
  if(url)return {state:state??'linked',url,...(id?{number:id}:{}),...(since?{since}:{}),...(noticed?{noticed}:{}),...unread,...(review?.asked.length?{reviewers:review.asked}:{}),
    ...(review?.at&&review.refused?.length?{notAsked:{at:review.at,names:review.refused.map(({name})=>name)}}:{})};
  return wanted?{state:landed?'landed':'wanted',since:wanted.at,...unread}:undefined;
}

const stateWords:Record<Exclude<PullRequestView['state'],'wanted'|'landed'>,string>={draft:'is open as a draft',open:'is open',merged:'is merged',closed:'was closed without a merge',
  linked:'exists, its state is not known yet'};
const joined=(names:string[])=>new Intl.ListFormat('en').format(names);
/** `name` stands before `text` and is what a page links; a wish has none. */
export interface PullRequestWords {name?:string;text:string}
/** One sentence about it, once the work is delivered (`delivered`) or before. */
export function pullRequestWords(view:PullRequestView,delivered:boolean):PullRequestWords{
  const unread=view.problem?` Its current state could not be read: ${view.problem.replace(/[.\s]*$/,'.')}`:'';
  if(view.state==='wanted'||!delivered&&view.state==='landed')return {text:delivered?'The pull request you asked for is not open yet.'+unread:'You asked for a pull request. It comes after the delivery.'};
  if(view.state==='landed')return {text:'The main branch in origin has this work already. Crucible found no pull request for it.'+unread};
  return {name:`Pull request${view.number?' #'+view.number:''}`,text:`${stateWords[view.state]}.${view.state==='open'&&view.reviewers?` ${joined(view.reviewers)} ${view.reviewers.length===1?'was':'were'} asked to review it.`:''}${
    view.state==='open'&&view.notAsked?` ${joined(view.notAsked.names)} could not be asked for a review.`:''}${unread}`};
}
export const pullRequestSentence=({name,text}:PullRequestWords):string=>name?name+' '+text:text;
