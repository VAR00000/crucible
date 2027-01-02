import type {Approval,CheckRunView,DashboardView,GoalView,Need,OutcomeView,StepView,Suggestion,TicketLink,Wait} from '../../src/dashboard/dashboard-model.ts';
import type {ProjectTrackerQueue} from '../../src/dashboard/dashboard-tracker.ts';

export function duration(ms:number):string;
export function checkSeconds(value?:number):string;
export function checkRunName(run:Pick<CheckRunView,'name'|'property'|'repeat'>):string;
export function checkRunResult(run:Pick<CheckRunView,'name'|'property'|'repeat'|'result'>,step:Pick<StepView,'checkRuns'>):string;
export function checkResults(item:Pick<OutcomeView,'pipeline'|'mutation'|'property'>):{lines:string[];total?:string};
export function workerOutput(item:Pick<OutcomeView,'state'|'workerOutput'>):{role?:string;text:string}[];
export function ticketFindings(item:Pick<OutcomeView,'pipeline'|'findings'|'reason'|'followUps'>):{lines:string[];empty?:string};
export function since(value:string|undefined,now?:number,compact?:boolean):string;
export function ago(value:string|undefined,now?:number):string;
export function stepDuration(step:StepView,now?:number):string;
export function clock(value:string|undefined,now?:number):string;
export function releaseFooter(release:DashboardView['release'],versionLabel?:DashboardView['versionLabel'],
  updateAvailable?:DashboardView['updateAvailable'],channel?:DashboardView['releaseChannel']):string;
export interface DisplayStatus {
  label:string;icon:string;tone:string;
  rowStatus:string;stepStatus:string;stepBadge:string;ownerStep:boolean;ruling:boolean;currentText:string;headlineText?:string;
  graphWord:string;liveRowStatus:string;
}
export function goalStatus(goal:Partial<GoalView>,card?:Pick<OwnerCase,'attention'|'answered'>&Partial<Pick<OwnerCase,'content'|'ticketKey'>>):
  DisplayStatus&{wholeGoalHold:boolean};
export function outcomeStatus(outcome:Partial<OutcomeView>,card?:Pick<OwnerCase,'attention'|'answered'>):DisplayStatus;
export function ticketLabel(outcome?:Partial<OutcomeView>):string;
export function trackerLabelOf(outcome?:Partial<OutcomeView>):string|undefined;
export function requestLabel(goal?:Partial<GoalView>):string|undefined;
export function trackerLinks(goal:GoalView,outcome?:OutcomeView):(TicketLink&{text:string})[];
export const STATUS_HINTS:Readonly<Record<string,string>>;
export function statusHint(label:string):string|undefined;
export const goalWideActions:ReadonlySet<string>;
export interface OwnerCase {
  key:string; goal:GoalView; outcome?:OutcomeView; ticketKey?:string; title:string; trackerLabel?:string; label:string; notice?:string;
  content:Need|{kind:'unavailable';summary:string}; approval?:Approval; approvalControls:Suggestion[];
  controls:Suggestion[]; question?:string; showQuestion:boolean; reply:boolean; answered:boolean; attention:boolean;
  rowStatus:string; stepStatus:string;
}
export function ownerCases(goal:GoalView):OwnerCase[];
export function needLine(card:OwnerCase):string;
export function plainText(text?:string):string;
export function waitsSince(card:{goal:GoalView;outcome?:OutcomeView}):string|undefined;
export function longestWaitFirst(a:{goal:GoalView;outcome?:OutcomeView},b:{goal:GoalView;outcome?:OutcomeView}):number;
export function primaryOwnerCase(cases:OwnerCase[]):OwnerCase|undefined;
export function outcomeCase(goal:GoalView,outcome?:OutcomeView,cases?:OwnerCase[]):OwnerCase|undefined;
export function ticketStatusItem(goal:GoalView,outcome?:OutcomeView):GoalView|OutcomeView;
export function approvalRequester(goal:GoalView):OutcomeView|undefined;
export function dashboardGoals(view:Shown):GoalView[];
export function dashboardSnapshot(snapshot:DashboardView):DashboardView;
export function withEarlier(goal:GoalView,history:GoalView[]):GoalView&{earlier:GoalView[]};
export function splitProgress(goal:GoalView):string;
export type LaneMarker = 'passed'|'failed'|'running'|'owner'|'stopped'|'unreached'|'neutral';
export function stepsWithRulings(item:Pick<OutcomeView,'pipeline'|'rulingSteps'>):StepView[];
export function pipelineLanes(item:Pick<OutcomeView,'step'|'pipeline'|'since'|'reason'|'asks'|'approval'|'rulingSteps'|'decisions'>&{state:OutcomeView['state']|GoalView['state'];needsYou?:boolean},card?:OwnerCase):
  {label:string;steps:(StepView&{marker:LaneMarker;current:boolean;connected:boolean;currentStatus?:string;reason?:string;decisions?:OutcomeView['decisions']})[]}[];
export interface QueueRow {id:string;project:string;projectName?:string;ticket:string;title:string;status:string;role:string;activity:string;currentStep?:string;/** What the row's pill says, when that is not its status, and the full stages when the pill has no room for them. */pill?:string;stages?:string[];updated?:string;running?:boolean;startedAt?:string;ticketIdentity?:string;/** Delivered work: how the pull request of its goal stands. */pullRequest?:GoalView['pullRequest']}
export function queueRow(goal:GoalView,outcome?:OutcomeView,live?:LiveRow):QueueRow&{goal:GoalView};
export interface NowRow extends QueueRow {goal?:GoalView;outcome?:OutcomeView;summary?:string;bucket:ReturnType<typeof dashboardTickets>[number]['bucket'];chip:Pick<DisplayStatus,'label'|'tone'>;
  /** Work in progress (#979): who works on the goal's live step, its time in that step and the goal's spend so far. */
  who?:string;since?:string;spend?:string;spendTitle?:string;
  /** Needs you: what the owner is asked. */
  wants?:string}
export function spendShort(total:GoalView['spend']):string;
type Stoppable = {standstill?:boolean;stop?:{calm:boolean}};
export function serviceWaits(goal:GoalView):Wait[];
export function goesOn(goal:GoalView):boolean;
export function withoutNeeds<T extends Partial<DashboardView>>(view:T,ids?:string[]):T;
export function ownerWaits(view:Partial<DashboardView>):boolean;
export function needsTotal(snapshot:Stoppable,blocks:Pick<ProjectBlock,'needsCount'>[]):number;
export function nowBoard(snapshot:DashboardView&Stoppable,blocks:ProjectBlock[],trackers?:Map<string,ProjectTrackerQueue|undefined>,now?:number):
  {id:string;label:string;tone:string;rows:NowRow[];count:number}[];
export function pageLines(snapshot:DashboardView&Stoppable,now?:number):Record<string,{ticket?:string;step?:string;who?:string;since?:string;waitsFor?:string}[]>;
export function arrangement(saved:unknown,usual:string[]):string[];
export interface SinceItem {kind:'delivered'|/** Nothing had to change. */'unchanged'|'cancelled'|/** Any other end, such as a report. */'ended'|'failed'|/** The owner decided and a superagent passed it on. */'said'|/** A superagent decided with the owner's authority. */'decided';at:string;title:string;text:string;ticket:string;goal?:string;outcome?:string;
  project?:string;projectName?:string;superagent?:string;/** For a row of the log: the owner decided, and the superagent passed it on. */said?:boolean;row?:NonNullable<DashboardView['superagent']>['log'][number]}
export function ownerSaid(row:{action?:string;decision?:string|null;reason?:string|null;result?:string}):boolean;
export function sinceLastLooked(snapshot:DashboardView,since:string|undefined,blocks:Pick<ProjectBlock,'id'>[],limit?:number,
  matches?:(item:SinceItem)=>boolean):{first:boolean;since:string;counts:Record<SinceItem['kind'],number>;total:number;items:SinceItem[];more:number};
export function queueGroups<T extends QueueRow>(rows:T[],options?:{search?:string;project?:string;status?:string;sort?:'ticket'|'project'|'title'|'status'|'role'|'activity'|'updated';descending?:boolean},groupOf?:(row:T)=>string):{label:string;rows:T[]}[];
export function dayName(value:string|undefined,now?:number):string;
export function richText(text:string|undefined):{text:string;bold?:boolean}[];
export function isLong(text:string|undefined):boolean;
type Shown = Pick<DashboardView,'running'|'needsYou'|'history'>&{drafts?:GoalView[];recent?:GoalView[]};
export function filtered(view:Shown,project:string):{
  running:GoalView[];needsYou:GoalView[];drafts:GoalView[];history:{project:string;name:string;goals:(GoalView&{earlier:GoalView[]})[]}[]};
export function summary(view:Shown,project:string,now?:number):{running:number;needsYou:number;delivered:number;drafts:number};
export function staleness(snapshotAt:string|undefined,now?:number):string;
export function repairLabel(outcome:Pick<OutcomeView,'rounds'|'repairKinds'>):string;
export const PHASES:Record<string,{icon:string;word:string}>;
/** How an earlier attempt of a ticket ended: its end state, one line why, and the request that ran it. */
export interface AttemptEnd {word:string;reason:string;at?:string;request?:string}
export function workedOn(outcome:Pick<ProjectGraphOutcome,'phase'|'state'|'pipeline'|'rounds'>|undefined):boolean;
export function attemptEnd(outcome:ProjectGraphOutcome,goal?:GoalView):AttemptEnd;
export function attemptLabel(count:number):string;
export function ticketAttempts(view:Shown,goal:GoalView):Map<string,AttemptEnd[]>;
export function phaseOf(outcome:Pick<ProjectGraphOutcome,'phase'|'state'>):string;
export function working(outcome:OutcomeView):boolean;
export function goalTitles(view:Partial<DashboardView>|undefined):Map<string,string>;
export function deliveredOutcome(outcome:OutcomeView):boolean;
export function ticketHistories(view:Shown):{goal:GoalView;outcome:OutcomeView}[][];
export function dashboardTickets(view:Shown):{goal:GoalView;outcome:OutcomeView;bucket:'running'|'needs'|'queued'|'delivered'}[];
export interface LiveRow {goal:GoalView;outcome?:OutcomeView;ownerCase?:OwnerCase;value:DisplayStatus;ticket:string;title:string;phase:string;role:string;since?:string;tail?:GoalView['tail'];
  /** A contributor of a team ticket, shown under its lead. */ sub?:true;decided?:OutcomeView['decided']}
export function liveRows(goal:GoalView):LiveRow[];
export function activitySummary(activity:NonNullable<GoalView['tail']>,currentRole?:string):string;
export function figure(goal:GoalView,now?:number,ticketsShown?:boolean):string;
type ProjectGraphOutcome = Omit<OutcomeView,'phase'>&{phase?:OutcomeView['phase']|'open'|'tracker-queued'};
export interface ProjectTicket {key:string;outcome:ProjectGraphOutcome;goal?:GoalView;runs:number;deps:string[];request?:string;
  /** How each earlier run that worked on the ticket ended, oldest first. */
  earlier?:AttemptEnd[];
  /** The prerequisites it still waits for, by their latest state. */
  waitsFor?:string[]}
export function projectTickets(view:Shown,project:string,trackerQueue?:ProjectTrackerQueue):{tickets:ProjectTicket[];requests:{goal:GoalView;tag:string;tickets:ProjectTicket[]}[]};
export interface ProjectBlock {id:string;name:string;mark:string;tickets:number;line:string;details:string;warnings:string[];missing?:boolean;
  running:GoalView[];attention:OwnerCase[];drafts:GoalView[];history:(GoalView&{earlier:GoalView[]})[];idle:boolean;archived:boolean;needsCount:number}
export function projectBlocks(view:Shown&Pick<DashboardView,'projects'>,now?:number,showArchived?:boolean):ProjectBlock[];
export function archivedCount(view:Pick<DashboardView,'projects'>):number;
export function plural(count:number,word:string):string;
export const STAGES:readonly string[];
/** STAGES in the order this ticket goes through them: its checks first where they ran before the review. */
export function stagesOf(outcome:Pick<ProjectGraphOutcome,'pipeline'>):readonly string[];
/** The step of STAGES a ticket is in, 0 before its first agent turn. */
export function ticketStage(outcome:Pick<ProjectGraphOutcome,'pipeline'>):number;
export type DotKind = 'needs'|'repairing'|'running'|'progress'|'wait'|'paused'|'next'|'stopped'|'unknown'|'over'|'queued'|'done';
export const DOTS:Readonly<Record<DotKind,{word:string;hint?:string}>>;
/** A ticket in the project graph, or (`request`) what a request says for itself. graphLayout adds its place in CSS pixels at scale 1 when it belongs to an open request. */
export interface GraphDot {key:string;request?:true;entry:ProjectTicket;kind:DotKind;word:string;label:string;name:string;active:boolean;
  /** Waits for a free place only. */ ready:boolean;stage:number;before:GraphDot[];after:GraphDot[];
  block?:GraphBlock;says?:boolean;depth:number;x:number;y:number;radius:number;beside:boolean;textWidth:number;textHeight:number}
interface GraphGroup {key:string;name:string;solo:boolean;nodes:GraphDot[];total?:number;ended?:string}
/** An open request: its delivered tickets are one start, its open ones are drawn. */
export interface GraphBlock extends GraphGroup {done:GraphDot[];open:GraphDot[];x:number;y:number;width:number;height:number;startX:number;startY:number}
/** What the graph folds into one line: the tracker's queue, the finished requests, those that ended early and those whose status could not be read. */
export interface GraphLine {key:string;name:string;kind:DotKind;groups:GraphGroup[];nodes:GraphDot[];x:number;y:number;width:number;height:number}
export interface ProjectGraph {nodes:GraphDot[];byKey:Map<string,GraphDot>;blocks:GraphBlock[];lines:GraphLine[];
  counts:{kind:DotKind;word:string;hint?:string;count:number}[]}
/** The one line a ticket's card says under its status and steps. */
export function dotReason(dot:Pick<GraphDot,'entry'|'kind'|'word'|'name'|'ready'|'active'|'before'>):string;
export function goalGraph(view:Shown,goal:GoalView):ProjectGraph;
export function projectGraph(view:Shown,project:string,trackerQueue?:ProjectTrackerQueue):ProjectGraph;
export interface GraphLink {from:GraphDot;to:GraphDot;via:[number,number][];far?:boolean}
export function linkCurves(link:GraphLink):number[][];
export function twoLines(wide:number,narrow:boolean):boolean;
export const GRAPH:Readonly<Record<'width'|'gap'|'head'|'line'|'start'|'dot'|'lane'|'text',number>>;
export function graphLayout(graph:ProjectGraph,stage:{width:number;height:number;narrow?:boolean;whole?:boolean},measure?:(text:string)=>number):
  {width:number;height:number;lead:number;margin:number;links:GraphLink[];scale:{all:number;min:number;home:number}};
export const connectCommand:string;
export function needChats(view:DashboardView|undefined):{superagent?:string;tool?:string;session:string}[];
export function answerWhere(h:(tag:string,attrs:Record<string,unknown>|null,...children:unknown[])=>unknown,chats:unknown,projects?:string[],brief?:boolean):unknown;
export function terminalWay(h:(tag:string,attrs:Record<string,unknown>|null,...children:unknown[])=>unknown,chats:unknown,goal:string,options:unknown):unknown;
export function pausedChats<T extends Shown&Pick<DashboardView,'factoryPause'>>(view:T):T;
export function lastKnown<T extends {currentText:string}>(item:{state:string},value:T):T;
export function stillLanes<T extends {steps:unknown[]}>(lanes:T[],since:string|undefined):T[];
export function stilled<T extends Shown&Pick<DashboardView,'factoryPause'>>(view:T):T;
export function resumeWay(view:{superagent?:unknown}):string;
export function answerPlaces(items:unknown[]):{shared?:{chats?:unknown[];projects:string[]};rows:{chats?:unknown[];projects:string[]}[]};
export function goalOf(view:Partial<DashboardView>|undefined,id:string):GoalView|undefined;
export function ticketName(outcome:OutcomeView):string;
export const PILL:number;
export function pillWord(label:string):string;
