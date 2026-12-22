import type {SuperagentAction,SuperagentSnapshot} from '../../src/superagent/superagent-queue.ts';
import type {DashboardView} from '../../src/dashboard/dashboard-model.ts';

export function dashboardWarnings<T>(
  mount:{dataset:DOMStringMap;querySelector(selector:'details'):{open:boolean}|null;replaceChildren(...children:T[]):void},
  h:(tag:string,attrs:Record<string,unknown>|null,...contents:(T|string|null|T[])[])=>T,
  view:DashboardView|undefined,
  options:{problem?:string;offline?:string;refreshedAt?:string;now?:number},
):void;

export const warningSettleMs:number;

export function superagentWarnings<T>(
  h:(tag:string,attrs:Record<string,string>,...contents:(T|string)[])=>T,
  snapshot?:SuperagentSnapshot,
):T[];

export const reachStaleMs:number;
export function reachFreshness(checkedAt:string|undefined,options?:{lastUpdate?:number;serverAt?:string|number;offline?:boolean;now?:number}):{stale:boolean;age:number|undefined;reason:string;text:string};

export const superagentSeenMs:number;
export type SuperagentPanelAgent={name:string;connected:boolean;unreachable:boolean;failure:string|null;state:string;chat:string|null;backend:string;lastSeen:string|null;recent:boolean;
  permissions:string[];ownerProjects:string[];actions:SuperagentAction[]};
export function superagentPanel(snapshot?:SuperagentSnapshot):{agents:SuperagentPanelAgent[];down:string}|undefined;
