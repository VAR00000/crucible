import type {RulesView} from '../../src/dashboard/dashboard-rules.ts';

export interface RulesState {tab:'rules'|'matrix'|'health'|'deliveries'|'changes';rule:string;delivery:string;checks:string}
export const RULE_TABS:[RulesState['tab'],string][];
export function rulesState(params:URLSearchParams):RulesState;
export function rulesSection(h:(tag:string,attributes:unknown,...children:unknown[])=>unknown,options:{
  rules?:RulesView|{problem:string;pending?:boolean};state:RulesState;select?:(change:Partial<Record<'rules'|'rule'|'delivery'|'checks',string>>)=>void;
}):unknown;
