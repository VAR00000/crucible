import type {SuperagentAction,SuperagentSnapshot} from '../../src/superagent/superagent-queue.ts';
import type {WatchEvent} from '../../src/superagent/watch-events.ts';
import type {DashboardView} from '../../src/dashboard/dashboard-model.ts';

export function dashboardWarnings<T>(
  mount:{dataset:DOMStringMap;replaceChildren(...children:T[]):void},
  h:(tag:string,attrs:Record<string,unknown>|null,...contents:(T|string|null|T[])[])=>T,
  view:DashboardView|undefined,
  options:{problem?:string;offline?:string;refreshedAt?:string;chat?:{key:string;text:string};quiet?:boolean;now?:number;hidden?:(left:OpenWarnings)=>void},
):OpenWarnings;
/** A serious state is one entry by its name, whatever its warning says at the moment. `serious` is about the listed warnings; `trouble` names a serious state that lasts `since` then, hidden here or not; `checking` says that one began less than a minute ago. */
export type OpenWarnings={listed:{key:string;text:string}[];serious:boolean;trouble:string;since?:string;checking:boolean};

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
export type SuperagentPanelAgent={name:string;connected:boolean;unreachable:boolean;failure:string|null;paused:boolean;state:string;chat:string|null;backend:string;lastSeen:string|null;recent:boolean;
  permissions:string[];ownerProjects:string[];actions:SuperagentAction[]};
export function superagentPanel(snapshot?:SuperagentSnapshot,factoryPause?:DashboardView['factoryPause']):{agents:SuperagentPanelAgent[];down:string;what:string;fix:string;calm:boolean;word:string;signedOut?:string[]}|undefined;
export function chatWarning(view?:Partial<DashboardView>):{key:string;text:string}|undefined;
/** The first card under Needs you. `word` stands in the header, `short` on a phone; a hint for a new owner has none. `chat`: it says that no chat takes an answer. `covers`: the needs it stands for. */
export interface Standstill {chat?:boolean;covers?:string[];since?:string;calm:boolean;idle:boolean;word?:string;short?:string;tag?:string;title:string;text:string;todo:string}
export function standstill(view?:Partial<DashboardView>,now?:{trouble?:string;since?:string;offline?:boolean;lastUpdate?:number;now?:number}):Standstill|undefined;

/** An event as the owner reads it: its request with a link, and what is asked or which warning it is. */
export function eventStory(row:Pick<SuperagentSnapshot['events'][number],'event'|'status'>,view?:Partial<DashboardView>):{name?:string;project?:string|null;href?:string;asked:string;text:string};
/** Pairs of a label and a sentence for the owner. */
type Story=[label:string,text:string][];
export function listenerStory(entry:SuperagentSnapshot['registrations'][number]):Story;
export function decisionStory(row:SuperagentAction,from?:{events?:SuperagentSnapshot['events'];view?:Partial<DashboardView>}):{title:string;about:string;href?:string;lines:Story};
