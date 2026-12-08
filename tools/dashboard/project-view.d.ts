import type {DashboardView,GoalView,OutcomeView} from '../../src/dashboard-model.ts';

export function projectStats(snapshot:DashboardView,project:string,days:7|30,now?:number):{
  id:string;label:string;value:string;tickets:{goal:GoalView;outcome:OutcomeView;status:string}[];
}[];
