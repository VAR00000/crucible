import type {SuperagentAction,SuperagentSnapshot} from '../../src/superagent/superagent-queue.ts';
import type {WatchEvent} from '../../src/superagent/watch-events.ts';
import type {DashboardView} from '../../src/dashboard/dashboard-model.ts';

export function dashboardWarnings<T>(
  mount:{dataset:DOMStringMap;replaceChildren(...children:T[]):void},
  h:(tag:string,attrs:Record<string,unknown>|null,...contents:(T|string|null|T[])[])=>T,
  view:DashboardView|undefined,
  options:{problem?:string;offline?:string;refreshedAt?:string;quiet?:boolean;now?:number;hidden?:(left:OpenWarnings)=>void},
):OpenWarnings;
/** A serious state is one entry by its words in the header, whatever its warning says at the moment. `serious` is about the listed warnings; `trouble` is the header's words for a serious state, hidden here or not. */
export type OpenWarnings={listed:{key:string;text:string}[];serious:boolean;trouble:string};

export const warningSettleMs:number;
export function readableWarning(message:string,view?:Partial<DashboardView>):string;

/** The superagent events the page lists as warnings: open escalations, and unhandled events without one. */
export function superagentWarningEvents(snapshot?:SuperagentSnapshot):WatchEvent[];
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
