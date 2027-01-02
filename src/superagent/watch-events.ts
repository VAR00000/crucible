import {createHash} from 'node:crypto';
import {signInNeedId,type DashboardView,type GoalResult,type GoalView} from '../dashboard/dashboard-model.ts';
import {cliSignIn} from '../agents/backend-config.ts';
import type {WaitCause,WaitKind} from '../contracts/owner-wait.ts';
import {calledOffBy} from '../contracts/ticket-binding.ts';
import {stallDefaults,type StallSettings} from '../project/project.ts';
import type {RemoteWriterInput} from '../agents/remote-writer.ts';
import {ownerRoundOf,type PlanningQuestion} from '../state/planning-question.ts';

export const wakeKinds=['needs-owner','stalled','banner','goal-ended','idle','escalation'] as const;
export type WakeKind=typeof wakeKinds[number];
// `start-request` carried the dashboard's Start work to a superagent until the dashboard became read-only (#976). Nothing raises it
// any more; it stays a kind so registrations saved with it still load.
export const watchKinds=[...wakeKinds,'progress','scheduled','hold-resolved','start-request'] as const;
export type WatchKind=typeof watchKinds[number];
export const remoteWriterKinds=['remote-writer-request','remote-writer-cancelled'] as const;
export const remoteWriterChatKinds="('"+remoteWriterKinds.join("','")+"')";
type EventKind=WatchKind|typeof remoteWriterKinds[number];
export type EventResolution={actor:string;at:string;decision:string};
type EventDetails={kind:EventKind;project:string|null;goal:string|null;ticket:string|null;reason:string;state?:GoalResult|'unknown';commit?:string;/** Every ticket of the delivered goal passed its checks and Verifier. */verified?:true;
  /** What the owner wrote, for what they want after the delivery: a chat did not look it up by itself (big run 154, fault 511). */asked?:string;
  schedule?:string;note?:string;detail?:string;scheduledAt?:string;relatedEvent?:string;/** When a passing warning was first seen, before it lasted long enough to be told. */since?:string;superagent?:string;grantHolder?:string;checksHash?:string;stall?:StallEvidence;warningKey?:string;resolution?:EventResolution;
  /** Good to know and nothing to answer: every connected chat that hears how goals end gets it, whatever else it listens to. */
  news?:'ticket-delivered'|'pull-request-merged'|'pull-request-closed'|'remarks'|'review-not-asked';
  /** Of `remarks`: which of them. */
  batch?:string;
  /** A planning round of a human-facing skill route: its questions are the owner's to answer, in full (public #77). */
  route?:string;audience?:'owner';
  remoteWriter?:Pick<RemoteWriterInput,'runBranch'|'repositoryUrl'|'brief'|'runner'|'model'|'codexEnvironment'>;remoteWriterSession?:string};
export type WatchEvent={id:string;time:string;collapsed?:number}&EventDetails;

/** The last commit a delivered goal's tickets recorded, when the store has one. */
const deliveredCommit=(goal:GoalView)=>goal.outcomes.flatMap(outcome=>outcome.commit?.sha?[outcome.commit.sha]:[]).at(-1);

const verifiedDelivery=(goal:GoalView)=>goal.outcomes.length>0&&goal.outcomes.every(outcome=>outcome.state==='delivered'&&!!outcome.commit?.sha&&outcome.step!=='Delivered (not verified)');
/** The owner's request on one line. Of a long one the end stays, where people say what comes after the delivery. */
function ownerRequest(goal:GoalView){
  const text=goal.conversation?.find(message=>message.role==='user')?.text.replace(/\s+/g,' ').trim();
  return text&&text.length>600?'… '+text.slice(-600):text;
}
/** An ending that asks nothing of anyone: the goal delivered, or the owner's own cancel or a replacement ended it. */
export const endingAsksNothing=(event:{kind:EventKind;state?:string})=>event.kind==='goal-ended'&&['delivered','cancelled','superseded'].includes(event.state??'');
export const ownerNotice=(kind:EventKind)=>kind==='needs-owner'||kind==='stalled';
export const ownerNoticeKinds="('needs-owner','stalled')";
export const matchesWatchKind=(kind:string,events:string)=>`(${kind} IN (${events}) OR ${kind}='stalled' AND 'needs-owner' IN (${events}))`;

export interface StallEvidence {case:'ci'|'resource'|'activity'|'stranded'|'failing';step:string;since:string;waitsFor:string}
export interface StallSample extends Omit<StallEvidence,'since'|'waitsFor'> {
  attempt:string;
  outcome?:string;
  since?:string;
  waitsFor?:string;
  provider?:'active'|'absent';
  timeoutAt?:string;
  /** The whole wait, where `since` starts later because the worker was away: a notice about it stays open. */
  waitingSince?:string;
  /** The last failure, kept beside the fixed reason. */
  detail?:string;
}
export interface StallGoal {samples:StallSample[];thresholds?:StallSettings;unavailableOutcomes?:string[];strandedUnknown?:boolean;
  /** Only failing steps could be read, so no open notice counts as over. */
  partial?:true}

export interface WatchCandidate {
  key:string;
  legacyKeys?:string[];
  event:EventDetails;
  stable?:true;
  hold?:string;
  outcome?:string;
  holdType?:'planning'|'final-review'|'ticket'|'worker';
  recipient?:string;
  history?:true;
  occurredAt?:string;
  /** A start or a restart raises and clears this warning within a minute, so it is told only once it lasted `passingWarningMs`. */
  passing?:true;
}
/** As long as the page's bell waits (`warningSettleMs` in tools/dashboard/superagent-view.js). */
export const passingWarningMs=60_000;
export interface WatchObservation {
  time:string;
  complete:boolean;
  active:string[];
  /** Something in Needs you waits for the owner, so Crucible is not idle although nothing runs. */
  waiting?:boolean;
  uncertain:string[];
  uncertainOutcomes?:Record<string,string[]>;
  candidates:WatchCandidate[];
  goals?:Record<string,{project:string;ticket:string|null}>;
  missing?:string[];
  /** Requests whose work another request does. That one reports how it went. */
  replaced?:string[];
  reconcile?:boolean;
  stallGoals?:Record<string,Pick<StallGoal,'unavailableOutcomes'|'strandedUnknown'|'partial'>>;
  uncertainStalls?:string[];
}

const outside='Work is waiting for your attention.';
const waitReasons={budget:'A cost budget is used up. Raise it and Re-check, or cancel the goal.','dependants-ready':'Dependent tickets are ready to start.',
  'worker-approval':'A worker needs approval.','worker-prompt':'A worker needs a reply at its terminal.','ticket-stopped':'A ticket is blocked.','crucible-fault':'A ticket is blocked.',
  'prerequisite-cancelled':'A cancelled prerequisite prevented this ticket from starting.','final-review-stopped':'Goal blocked.',
  'build-ended':outside,'worker-missing':outside,paused:outside,stalled:outside,outside} satisfies Record<Exclude<WaitKind,'signed-out'>,string>;
/** What the event of a wait records. Kinds that need the same from the reader share a sentence, so the kind itself is read from the card.
 *  Events of earlier releases hold the same sentences; only `waitsOn` reads them back. */
export const waitReason=(wait:WaitCause):string=>wait.kind==='signed-out'
  ?`${cliSignIn[wait.cli].name} is signed out on the computer that runs Crucible. The owner signs in there with ${cliSignIn[wait.cli].command}. All work that waits for it then goes on by itself.`:waitReasons[wait.kind];
/** Whether this event was raised for this wait. What holds it now is read from the page. */
export const waitsOn=(event:{reason:string},wait:WaitCause)=>event.reason===waitReason(wait);
const identity=(...values:unknown[])=>createHash('sha256').update(JSON.stringify(values)).digest('hex');
const bannerReasons={generic:'The dashboard raised a warning.',temporal:'Temporal is unreachable.',
  'worker-recovery':'The Crucible worker cannot restart.','worker-down':'The Crucible worker is down.',
  'chat-unreachable':'A superagent chat is unreachable.','chat-missed':'Events never reached a superagent chat.'};
/** A chat send that failed because its session no longer answers, even after resolving the recorded session ID. Only Crucible's own sentence says
 *  so: another thing that a CLI did not find, such as an attachment, leaves the chat as it is (#1359). */
export const chatSessionMissing=(failure?:string|null)=>!!failure&&/^(?:(?:Claude Code|Codex|Copilot CLI) session|Session)\b.{0,300}? not found\./.test(failure);
/** The recorded failure as the owner reads it: there is no superagent to ask while its chat is gone. */
export const chatFailureText=(failure:string)=>failure.replace(' Ask the superagent to reconnect its chat.','');
/** Of those, a session that is gone, so nobody reads what waits for it. One that only shares its name with others gets it all after a rename (#1043). */
export const chatSessionLost=(failure?:string|null)=>chatSessionMissing(failure)&&!/ open sessions have that name/.test(failure!);
/**
 * The short-lived sender made a mistake with one message, such as changing a word of it. That says nothing about the chat, which is only
 * called unreachable when it keeps happening. The texts come from claudeReceipt in superagent-chat.ts.
 */
export const chatSenderSlip=(failure?:string|null)=>!!failure&&/^Claude Code (?:SendMessage (?:text did not match|addressed a different session|lacked a tool call ID)|must make exactly one SendMessage call)/.test(failure);
export const senderSlipAttempts=3;
/** The sender ended without a receipt, or sent other words: the message can be in the chat all the same. */
export const chatMayHaveArrived=(failure?:string|null)=>!!failure&&/did not confirm delivery|text did not match|timed out or stopped/.test(failure);
/** One warning for the whole chat instead of one pick-up escalation per undelivered event. */
export const chatUnreachableLine=(name:string,failure:string)=>
  `Superagent ${name} chat is unreachable. ${chatFailureText(failure)} `+(chatSessionLost(failure)?
    `Open that chat again, or a new one, and let it run: crucible superagent connect --as ${name}. Until then work goes on, and only questions wait for you.`:
    `Reconnect it from the chat with: crucible superagent connect --as ${name}`);
/** Subscribed events older than the pick-up time that a connected chat was never sent (public #83), for doctor and the Superagent page. */
export function chatMissedLine(name:string,events:string[]){
  const shown=events.slice(0,5).join(', ')+(events.length>5?`, and ${events.length-5} more`:'');
  return `Superagent ${name}: ${events.length} event${events.length===1?'':'s'} never reached its chat (${shown}). `+
    `Read each with crucible superagent brief <event> --as ${name}, or all at once with crucible superagent resume --as ${name}; both only show them, and reading them clears this warning.`;
}
export const isDashboardBannerSummary=(reason:string)=>Object.values(bannerReasons).includes(reason);
export const workerApprovalWatchKey=(run:string,invocation:string,thread:string,requestId:string|number)=>
  identity(run,'approval',invocation,thread,requestId);
/** The event for a question that a request asks before or beside its work. Its hold takes the answer. */
export function planningQuestionNotice(goal:{id:string;project:string},ticket:string|null,question:PlanningQuestion,since?:string):WatchCandidate {
  const round=ownerRoundOf(question),failed=question.cause.kind==='planning-failed';
  return {key:question.notice??identity(goal.id,'question',since,question.text),stable:true,holdType:'planning',hold:question.hold,event:{kind:'needs-owner',goal:goal.id,project:goal.project,ticket,
      reason:failed?'Planning failed. Answer to plan it again, or discard the draft.':'An Orchestrator planning reply is needed.',...round?{route:round.route,audience:round.audience}:{}}};
}
const ticketLabel=(label?:string)=>label&&/^(?:AB)?#\d+$/.test(label)?label:null;
const goalTicket=(goal:GoalView)=>goal.tickets.length===1&&!goal.outcomes.some(outcome=>outcome.cancelled)?goal.tickets[0]?.label:undefined;

/** How long nothing may run for a goal with open tickets before it counts as stalled: between two steps nothing runs for some seconds. */
const strandedMinutes=2;

function observeStalls(goal:GoalView,confirmed:StallGoal,time:string,observation:WatchObservation) {
  observation.stallGoals![goal.id]={unavailableOutcomes:confirmed.unavailableOutcomes,strandedUnknown:confirmed.strandedUnknown,partial:confirmed.partial};
  const {ciMinutes,resourceMinutes,activityMinutes}={...stallDefaults,...confirmed.thresholds};
  const now=Date.parse(time);
  for(const sample of confirmed.samples){
    const {attempt,outcome,step,since,case:kind}=sample;
    const key=identity(goal.id,'stalled',outcome,kind,attempt);
    const age=(now-Date.parse(since??''))/60_000;
    const timedOut=kind==='ci'&&now>Date.parse(sample.timeoutAt??'');
    const waitsFor=timedOut?`The CI check exceeded its timeout. ${sample.waitsFor??''}`.trim():sample.waitsFor;
    if(!since||!Number.isFinite(age)||!waitsFor||kind==='ci'&&age>ciMinutes&&!timedOut&&!sample.provider){
      observation.uncertainStalls!.push(key);
      continue;
    }
    const stalled=kind==='ci'?timedOut||sample.provider==='absent'&&age>ciMinutes:
      kind==='resource'?age>resourceMinutes:kind==='activity'?age>activityMinutes:
        // A failure can come after the moment this look at the goal began.
        kind==='failing'||age>strandedMinutes;
    if(!stalled){
      // One that is already open stays: a restarted dashboard starts to count again.
      if(kind==='stranded')observation.uncertainStalls!.push(key);
      if(sample.waitingSince&&now-Date.parse(sample.waitingSince)>resourceMinutes*60_000)observation.uncertainStalls!.push(key);
      continue;
    }
    const ticket=ticketLabel(outcome===undefined?goalTicket(goal):goal.outcomes.find(item=>item.key===outcome)?.ticket?.label);
    const stall={case:kind,step,since,waitsFor};
    const reason=`Stalled ${goal.project}${ticket?' '+ticket:''} · ${step} since ${since}. ${waitsFor}`;
    observation.candidates.push({key,outcome,event:{kind:'stalled',project:goal.project,goal:goal.id,ticket,reason,stall,
      ...(sample.detail?{detail:bannerDetail(sample.detail)}:{})}});
  }
}

// The reason keeps fixed wording. A Factory warning without its own reason carries the dashboard's text as one line,
// so a listener can tell what it is. Worker and Temporal warnings keep only their reason: their text can quote worker output.
const maxBannerDetail=1000;
function bannerDetail(line:string){
  const characters=Array.from(line.replace(/\s+/g,' ').trim());
  return characters.length>maxBannerDetail?characters.slice(0,maxBannerDetail-1).join('')+'…':characters.join('');
}

export function dashboardBanner(line:string):WatchCandidate {
  // A missing price is a budget warning too: it waits for no answer, so it never escalates.
  const budget=/^Cost budget \[([\w/-]+)\] (.*? (?:reached 80% of its limit\.|has no price for .*?, so its dollar limit counts only priced usage\.))/.exec(line);
  if(budget){
    const warningKey='cost-budget:'+budget[1];
    return {key:warningKey,stable:true,event:{kind:'banner',project:null,goal:null,ticket:null,reason:budget[2]!,warningKey,detail:bannerDetail(line)}};
  }
  let condition:keyof typeof bannerReasons='generic';
  const chat=/^Superagent (\S+) chat is unreachable\. /.exec(line);
  if(chat){
    const warningKey='chat-unreachable:'+chat[1];
    return {key:warningKey,event:{kind:'banner',project:null,goal:null,ticket:null,reason:bannerReasons['chat-unreachable'],
      warningKey,detail:bannerDetail(line)}};
  }
  // One warning per identity, whatever events it lists, so a changed list updates it instead of raising another (public #83).
  const missed=/^Superagent (\S+): \d+ events? never reached its chat /.exec(line);
  if(missed){
    const warningKey='chat-missed:'+missed[1];
    return {key:warningKey,event:{kind:'banner',project:null,goal:null,ticket:null,reason:bannerReasons['chat-missed'],
      warningKey,detail:bannerDetail(line)}};
  }
  if(line.startsWith('Temporal is not reachable')) condition='temporal';
  else if(line.startsWith('No Crucible worker is running for this state. ')) {
    const advice=line.slice('No Crucible worker is running for this state. '.length);
    condition=advice.startsWith('Crucible worker restarts are failing.')||advice.startsWith('Crucible worker restart is waiting because worker.log could not record the attempt.')
      ?'worker-recovery':'worker-down';
  }
  const warningKey='banner:'+(condition==='generic'?'':condition+':')+identity(line);
  return {key:warningKey,...(condition==='temporal'||condition==='worker-down'?{passing:true as const}:{}),
    event:{kind:'banner',project:null,goal:null,ticket:null,reason:bannerReasons[condition],warningKey,...(condition==='generic'?{detail:bannerDetail(line)}:{})}};
}

/** Who cancelled the goal, in the words of its page. */
const calledOff=(goal:GoalView)=>{const by=goal.cancelledBy??goal.outcomes[0]?.cancelledBy;return by&&`Cancelled${calledOffBy(by)}.`;};
const goalReasons:Readonly<Record<GoalResult,string>>={
  delivered:'Goal delivered.',completed:'Goal run completed.',superseded:'Goal superseded.',blocked:'Goal blocked.',cancelled:'Goal cancelled.',terminated:'Goal terminated.',failed:'Goal failed.','timed-out':'Goal timed out.'
};

// A retained goal can appear on thousands of detector ticks. Its result can change,
// but its current and pre-migration event identities depend only on the run.
const endingKeys=new WeakMap<GoalView,{run:string;key:string;legacyKeys:string[]}>();
function endingIdentity(goal:GoalView,run:string){
  const cached=endingKeys.get(goal);
  if(cached?.run===run)return cached;
  const entry={run,key:identity(run,'end'),legacyKeys:Object.keys(goalReasons).map(result=>identity(run,'end',result))};
  endingKeys.set(goal,entry);
  return entry;
}

const newsAgeMs=7*24*60*60_000;

/** Use the dashboard's state and identifiers. Questions, command lines, titles, and diagnostics never become wake text. */
export function watchObservation(view?:DashboardView,problem?:string,stalls?:ReadonlyMap<string,StallGoal>):WatchObservation {
  const observation:WatchObservation={time:view?.at??new Date().toISOString(),complete:!!view,active:[],uncertain:[],candidates:[]};
  const {candidates,active,uncertain}=observation;
  if(problem) candidates.push({key:'poll-error',event:{kind:'banner',project:null,goal:null,ticket:null,reason:'The dashboard could not refresh Crucible state.'}});
  if(!view)return observation;
  observation.reconcile=!view.temporalDown;
  observation.missing=[];
  observation.replaced=view.gone?.filter(goal=>goal.replacedBy).map(goal=>goal.id)??[];
  observation.waiting=view.needsYou.length>0;
  if(stalls){
    observation.stallGoals=Object.create(null);
    observation.uncertainStalls=[];
    for(const [id,sample] of stalls)if(!sample.samples.length)
      observation.stallGoals![id]={unavailableOutcomes:sample.unavailableOutcomes,strandedUnknown:sample.strandedUnknown};
  }
  observation.goals=Object.create(null) as NonNullable<WatchObservation['goals']>;
  candidates.push(...view.banners.map(dashboardBanner));
  const goals=new Map([...view.history,...view.drafts,...view.needsYou,...view.running].map(goal=>[goal.id,goal]));
  const needs=new Set(view.needsYou.map(goal=>goal.id));
  /** What happened on the host while Crucible was away is still news some days later, and no longer after that. */
  const recent=(at?:string)=>Date.parse(observation.time)-Date.parse(at??'')<newsAgeMs;
  // Follow-ups work on the pull request of an earlier goal: its end is one event, and comes with the newest of them.
  const pulls=new Map<string,string>(),pullOf=(goal:{project:string;pullRequest?:{url?:string}})=>identity(goal.project,'pull-request',goal.pullRequest?.url);
  for(const goal of [...goals.values()].sort((a,b)=>(Date.parse(a.startedAt??'')||0)-(Date.parse(b.startedAt??'')||0)))if(goal.pullRequest?.url)pulls.set(pullOf(goal),goal.id);
  for(const goal of goals.values()) {
    const goalEvent=(kind:WatchKind,reason:string,ticket=goalTicket(goal)):EventDetails=>({kind,project:goal.project,goal:goal.id,ticket:ticketLabel(ticket),reason});
    const notice=(key:string,reason:string,ticket:string|undefined,stable:boolean,holdType:WatchCandidate['holdType'],hold?:string,outcome?:string,legacyKeys?:string[])=>candidates.push({key,
      event:goalEvent('needs-owner',reason,ticket),...(stable?{stable:true}:{}),...(hold?{hold}:{}),holdType,outcome,...(legacyKeys?{legacyKeys}:{})});
    const run=goal.temporal??goal.id;
    observation.goals[goal.id]={project:goal.project,ticket:ticketLabel(goalTicket(goal))};
    if(goal.historyMissing&&!goal.result)observation.missing.push(goal.id);
    else if(goal.active)active.push(goal.id);
    if(goal.state==='unknown'||goal.stale&&!goal.result)uncertain.push(goal.id);
    const staleOutcomes=goal.outcomes.filter(outcome=>outcome.stale).map(outcome=>outcome.key);
    if(goal.active&&staleOutcomes.length)
      (observation.uncertainOutcomes??=Object.create(null))[goal.id]=staleOutcomes;
    const stallGoal=stalls?.get(goal.id);
    if(stallGoal&&goal.active&&!goal.historyMissing&&goal.state!=='unknown'&&!goal.result)
      observeStalls(goal,stallGoal,observation.time,observation);
    // The continuation of a delivered rerun is offered with that delivery.
    if(goal.planningQuestion&&goal.planningQuestion.cause.kind!=='continuation-ready'&&(needs.has(goal.id)||goal.draft))
      candidates.push(planningQuestionNotice(goal,ticketLabel(goalTicket(goal)),goal.planningQuestion,goal.since));
    if(!goal.stale&&needs.has(goal.id)&&goal.active&&goal.aggregateHold)
      notice(identity(run,'final-review',goal.aggregateHold.id),goal.aggregateHold.cause.kind==='joint-publication'
        ?'Joint publication needs a re-check decision.':'The final review needs a re-check decision.',undefined,true,'final-review',goal.aggregateHold.id);
    if(!goal.stale)for(const outcome of goal.outcomes) {
      if(outcome.stale||!outcome.cancelledPrerequisites?.length)continue;
      candidates.push({key:identity(run,outcome.key,'cancelled-prerequisite'),outcome:outcome.key,stable:true,
        ...(!goal.active?{history:true,occurredAt:goal.endedAt}:{}),event:goalEvent('needs-owner',
          waitReasons['prerequisite-cancelled'],outcome.ticket?.label)});
    }
    if(goal.active)for(const outcome of goal.outcomes) {
      const ticket=outcome.ticket?.label;
      const attention=needs.has(goal.id);
      if(attention&&outcome.state==='blocked'&&!outcome.asks){
        // A parent receipt can establish a block even when the child report is unavailable.
        candidates.push({key:identity(run,outcome.key,'blocked'),
          legacyKeys:outcome.temporal?[identity(outcome.temporal,outcome.key,'blocked')]:undefined,
          event:goalEvent('needs-owner',waitReasons['ticket-stopped'],ticket),stable:true,outcome:outcome.key});
      }
      const freshProgress=attention&&!goal.stale&&!outcome.stale;
      const approval=outcome.approval;
      if(freshProgress&&approval&&!approval.answered)notice(workerApprovalWatchKey(run,approval.invocation,approval.thread,approval.requestId),
        waitReasons['worker-approval'],ticket,true,'worker',undefined,outcome.key);
      if(freshProgress&&outcome.terminalPrompt)
        notice(identity(run,outcome.key,'prompt',outcome.since),waitReasons['worker-prompt'],ticket,!!outcome.since,'worker',undefined,outcome.key);
      const kind=outcome.parentHold?.kind??(freshProgress?outcome.asks?.kind:undefined);
      if(kind) {
        const reason=kind==='recheck'?(outcome.asks?.recheckWithheld?'A ticket needs an owner decision: Re-check would fail the same way.':outcome.asks?.goOn?'A ticket waits for something outside the code. It can go on once that is there.':'A ticket needs a re-check decision.'):
          kind==='replan'?'A ticket needs a re-planning decision.':'A ticket needs an owner decision.';
        const hold=outcome.parentHold?.id??outcome.asks?.id;
        const previousKey=identity(outcome.temporal??run,outcome.key,'hold',hold??outcome.since);
        // A ticket's hold keeps its identity across parent and child reads, including a child retry.
        const key=hold?identity(run,outcome.key,'hold',hold):previousKey;
        notice(key,reason,ticket,!!(hold??outcome.since),'ticket',hold,outcome.key,key===previousKey?undefined:[previousKey]);
      }
    }
    if(!goal.stale&&needs.has(goal.id))for(const card of goal.needs??[]){
      if(!card.attention||card.answered||card.outcome&&staleOutcomes.includes(card.outcome))continue;
      const {wait}=card;
      // One event per CLI, whichever request carries it: it ends with the sign-in, and a sign-in that runs out later is a new one.
      if(wait?.kind==='signed-out')candidates.push({key:signInNeedId(wait.cli),outcome:card.outcome,event:goalEvent('needs-owner',waitReason(wait),card.ticket)});
      // The other kinds have an event of their own above, or end the goal.
      else if(wait&&['budget','dependants-ready','build-ended','worker-missing','paused','outside'].includes(wait.kind))
        notice(identity(run,card.kind,card.outcome,card.id),waitReason(wait),card.ticket,true,undefined,undefined,card.outcome);
    }
    for(const outcome of goal.outcomes)if(!outcome.stale&&outcome.state==='delivered'&&!outcome.superseded&&outcome.ticket) {
      // The only ticket of a goal, and the last one, come with the goal's own ending.
      candidates.push({key:identity(run,'progress',outcome.key),event:{...goalEvent('progress','Ticket delivered.',outcome.ticket.label),
        ...(goal.outcomes.length>1&&!goal.result?{news:'ticket-delivered' as const}:{})},
        stable:true,history:true,occurredAt:outcome.since??goal.endedAt});
    }
    for(const outcome of goal.outcomes)if(!outcome.stale&&!goal.active&&goal.result!=='blocked'&&outcome.state==='blocked'&&outcome.ciFailed){
      candidates.push({key:identity(run,'ci-failed',outcome.key),event:goalEvent('progress','Ticket stopped after a hosted CI failure.',outcome.ticket?.label),
        stable:true,history:true,occurredAt:outcome.since??goal.endedAt});
    }
    const pull=goal.pullRequest,ended=pull?.state==='merged'||pull?.state==='closed'?pull.state:undefined,name=pull?.number?`Pull request #${pull.number}`:'The pull request';
    if(ended&&pull!.noticed&&pulls.get(pullOf(goal))===goal.id&&recent(pull!.since))candidates.push({key:identity(goal.project,'pull-request',pull!.url,ended,ended==='closed'&&pull!.since),stable:true,history:true,occurredAt:pull!.since,
      event:{...goalEvent('progress',ended==='merged'?`${name} is merged.`:`${name} was closed without a merge.`),news:`pull-request-${ended}`}});
    if(pull?.state==='open'&&pull.notAsked)candidates.push({key:identity(goal.id,'review-not-asked',pull.url,pull.notAsked.at),stable:true,
      event:{...goalEvent('progress',`${pull.notAsked.names.length===1?'One reviewer':pull.notAsked.names.length+' reviewers'} of ${name===`The pull request`?'the pull request':name.replace('Pull','pull')} could not be asked.`),news:'review-not-asked'}});
    for(const {batch,at,said} of goal.remarks??[])if(recent(at))candidates.push({key:identity(goal.id,'remarks',batch),stable:true,
      event:{...goalEvent('progress',said),news:'remarks',batch}});
    if(goal.result){
      const {key,legacyKeys}=endingIdentity(goal,run);
      candidates.push({key,legacyKeys,event:{...goalEvent('goal-ended',goal.result==='cancelled'&&calledOff(goal)||goalReasons[goal.result],goal.tickets.length===1&&goal.outcomes.length<2?goal.tickets[0]!.label:undefined),state:goal.result,
        ...(goal.result==='delivered'&&deliveredCommit(goal)?{commit:deliveredCommit(goal)}:{}),...(goal.result==='delivered'&&verifiedDelivery(goal)?{verified:true as const}:{}),...(goal.result==='delivered'&&ownerRequest(goal)?{asked:ownerRequest(goal)}:{})},
        stable:true,history:true,occurredAt:goal.endedAt});
    }
  }
  return observation;
}
