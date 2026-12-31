import type {readDashboardProject} from '../../src/dashboard/dashboard-project.ts';
import type {DashboardView,GoalView,OutcomeView} from '../../src/dashboard/dashboard-model.ts';
import type {InvariantCoverage} from '../../src/checks/contract-coverage.ts';

export function contractCheckRecord(h:(tag:string,attributes:unknown,...children:unknown[])=>unknown,
  proof:Extract<InvariantCoverage['proof'],{kind:'check'}>):unknown;

export function projectStats(snapshot:DashboardView,project:string,days:7|30,now?:number):{
  id:string;label:string;value:string;tickets:{goal:GoalView;outcome:OutcomeView;status:string}[];
}[];

export function projectPage(h:(tag:string,attributes:unknown,...children:unknown[])=>unknown,options:{
  details?:Awaited<ReturnType<typeof readDashboardProject>>;
  snapshot:DashboardView;id:string;days:7|30;now:number;windowControl?:unknown;selection?:string;
  selectMetric?:(id:string)=>void;openTicket?:(target:{detail:string;ticket?:string;check?:string})=>void;
  /** The Rules section's tab and selection; without it the section is left out. */
  rulesState?:import('./rules-view.js').RulesState;selectRules?:(change:Partial<Record<'rules'|'rule'|'delivery'|'checks',string>>)=>void;openRecommendations?:()=>void;
}):unknown[];

export function recommendationsPage(h:(tag:string,attributes:unknown,...children:unknown[])=>unknown,options:{
  details?:Awaited<ReturnType<typeof readDashboardProject>>;name:string;
}):unknown[];
