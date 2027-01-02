/** What the host says about a pull request. Azure DevOps calls an open one active, a merged one completed and a closed one abandoned. */
export type PullRequestState='draft'|'open'|'merged'|'closed';

/** The pull request a goal's owner asked for, and the one that exists. Crucible records it; the owner's agent opens it (#1270). */
export interface RequestedPullRequest {
  /** When the owner's wish for one was recorded, and by whom (`owner` or a superagent's name). */
  wanted?:{at:string;by:string};
  /** The branch in `origin` that held the delivery when it was last seen there: a merge can remove it. */
  branch?:string;
  /** The main branch in `origin` has the work, and no pull request was found for it. */
  landed?:true;
  url?:string;
  state?:PullRequestState;
  /** When Crucible first saw this state. */
  since?:string;
  /** Why the host could not be read the last time. The state is then the last known one. */
  problem?:string;
}

/** What a page or a command shows of it. `wanted`: asked for and not open. `landed`: asked for, and the work is on the main branch without one that was found. */
export interface PullRequestView {state:'wanted'|'landed'|'linked'|PullRequestState;url?:string;number?:string;since?:string;problem?:string}

const number=(url:string)=>/\/(?:pull|pullrequest)\/(\d+)$/.exec(url)?.[1];
/** `linked`: its address is known and its state was never read. */
export function pullRequestView(record:RequestedPullRequest|undefined):PullRequestView|undefined{
  if(!record)return;
  const {wanted,landed,url,state,since,problem}=record,id=url&&number(url),unread=problem?{problem}:{};
  if(url)return {state:state??'linked',url,...(id?{number:id}:{}),...(since?{since}:{}),...unread};
  return wanted?{state:landed?'landed':'wanted',since:wanted.at,...unread}:undefined;
}

const stateWords:Record<Exclude<PullRequestView['state'],'wanted'|'landed'>,string>={draft:'is open as a draft',open:'is open',merged:'is merged',closed:'was closed without a merge',
  linked:'exists, its state is not known yet'};
/** `name` stands before `text` and is what a page links; a wish has none. */
export interface PullRequestWords {name?:string;text:string}
/** One sentence about it, once the work is delivered (`delivered`) or before. */
export function pullRequestWords(view:PullRequestView,delivered:boolean):PullRequestWords{
  const unread=view.problem?` Its current state could not be read: ${view.problem.replace(/[.\s]*$/,'.')}`:'';
  if(view.state==='wanted'||!delivered&&view.state==='landed')return {text:delivered?'The pull request you asked for is not open yet.'+unread:'You asked for a pull request. It comes after the delivery.'};
  if(view.state==='landed')return {text:'The main branch in origin has this work already. Crucible found no pull request for it.'+unread};
  return {name:`Pull request${view.number?' #'+view.number:''}`,text:`${stateWords[view.state]}.${unread}`};
}
export const pullRequestSentence=({name,text}:PullRequestWords):string=>name?name+' '+text:text;
