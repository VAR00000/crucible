import type {readDashboardProject} from '../../src/dashboard-project.ts';
import type {DashboardView,GoalView,OutcomeView} from '../../src/dashboard-model.ts';
import type {InvariantCoverage} from '../../src/contract-coverage.ts';

export function contractCheckRecord(h:(tag:string,attributes:unknown,...children:unknown[])=>unknown,
  proof:Extract<InvariantCoverage['proof'],{kind:'check'}>):unknown;

export function projectStats(snapshot:DashboardView,project:string,days:7|30,now?:number):{
  id:string;label:string;value:string;tickets:{goal:GoalView;outcome:OutcomeView;status:string}[];
}[];

export function projectPage(h:(tag:string,attributes:unknown,...children:unknown[])=>unknown,options:{
  details?:Awaited<ReturnType<typeof readDashboardProject>>;
  snapshot:DashboardView;id:string;days:7|30;now:number;windowControl?:unknown;selection?:string;
  selectMetric?:(id:string)=>void;openTicket?:(target:{detail:string;ticket?:string;check?:string})=>void;
}):unknown[];
