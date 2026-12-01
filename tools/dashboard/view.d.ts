import type {DashboardView,GoalView,OutcomeView,StepView} from '../../src/dashboard-model.ts';

export function duration(ms:number):string;
export function since(value:string|undefined,now?:number,compact?:boolean):string;
export function ago(value:string|undefined,now?:number):string;
export function stepDuration(step:StepView,now?:number):string;
export function clock(value:string|undefined,now?:number):string;
export function status(item:Partial<GoalView>|OutcomeView):{label:string;icon:string;tone:string};
export function stepIcon(state:string):string;
export function richText(text:string|undefined):{text:string;bold?:boolean}[];
export function isLong(text:string|undefined):boolean;
type Shown = Pick<DashboardView,'running'|'needsYou'|'history'>&{drafts?:GoalView[];recent?:GoalView[]};
export function filtered(view:Shown,project:string):{
  running:GoalView[];needsYou:GoalView[];drafts:GoalView[];history:{project:string;name:string;goals:(GoalView&{earlier:GoalView[]})[]}[]};
export function summary(view:Shown,project:string,now?:number):{running:number;needsYou:number;delivered:number;drafts:number};
export function staleness(snapshotAt:string|undefined,now?:number):string;
export function graphLayers(outcomes:OutcomeView[]):{layers:string[][];edges:{from:string;to:string;back:boolean}[]};
export function wrapLayers(layers:string[][],max:number,edges?:{from:string;to:string}[]):{layer:number;keys:string[]}[];
export function repairLabel(outcome:Pick<OutcomeView,'rounds'|'repairKinds'>):string;
export const PHASES:Record<string,{icon:string;word:string}>;
export function graphNode(outcome:OutcomeView,goal:{outcomes:OutcomeView[]},runs?:Map<string,number>):{key:string;label:string;title:string;phase:string;
  icon:string;word:string;now:boolean;round:string;detail:string;runs:number};
export function ticketRuns(view:Shown,goal:GoalView):Map<string,number>;
export function phaseOf(outcome:Pick<OutcomeView,'phase'|'state'>):string;
export function working(outcome:OutcomeView):boolean;
export interface LiveRow {goal:GoalView;outcome?:OutcomeView;ticket:string;title:string;phase:string;role:string;doing:string;since?:string;tail?:GoalView['tail'];
  /** A contributor of a team ticket, shown under its lead. */ sub?:true;decided?:OutcomeView['decided']}
export function liveRows(goal:GoalView):LiveRow[];
export function figure(goal:GoalView,now?:number):string;
export interface ProjectTicket {key:string;outcome:OutcomeView;goal:GoalView;runs:number;deps:string[];request:string;
  /** The prerequisites it still waits for, by their latest state. */
  waitsFor?:string[]}
export function projectTickets(view:Shown,project:string):{tickets:ProjectTicket[];requests:{goal:GoalView;tag:string;tickets:ProjectTicket[]}[]};
export interface ProjectBlock {id:string;name:string;mark:string;line:string;canStart:boolean;orchestrator?:DashboardView['projects'][number]['orchestrator'];
  running:GoalView[];needs:GoalView[];drafts:GoalView[];history:(GoalView&{earlier:GoalView[]})[];idle:boolean;archived:boolean;needsCount:number;nowCount:number}
export function projectBlocks(view:Shown&Pick<DashboardView,'projects'>,now?:number,showArchived?:boolean):ProjectBlock[];
export function archivedCount(view:Pick<DashboardView,'projects'>):number;
export const GRAPH:{width:number;height:number;layerGap:number;gap:number;dummy:number;componentGap:number};
export interface GraphItem {key:string;deps?:string[];order?:number;busy?:boolean}
export function graphLayout<T extends GraphItem>(items:T[],size?:typeof GRAPH,direction?:'across'|'down'):{nodes:{key:string;x:number;y:number;w:number;h:number;item:T}[];
  edges:{from:string;to:string;points:[number,number][];d:string;head:string}[];width:number;height:number};
