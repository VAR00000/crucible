/**
 * Server-side paging of the superagent action log (#926): the dashboard ships only the newest rows with each poll and the Superagent
 * page asks for older ones, with the filter applied here. `rows` are newest first, as the queue reads them.
 */
import type {SuperagentAction} from './superagent-queue.ts';

/** Taking an event on and giving it back is bookkeeping, not a decision. */
const bookkeeping:ReadonlySet<string>=new Set(['claim','release claim','renew claim','override claim']);
/** Read-only actions: the default view leaves them out, except when they were refused. */
export const readOnlyActions:ReadonlySet<string>=new Set(['list','list schedules','heartbeat','status','watch','watch list','watch wait','watch ack','log','brief','show','notes']);
export const readOnlyAction=(row:Pick<SuperagentAction,'action'|'result'>)=>(readOnlyActions.has(row.action)||bookkeeping.has(row.action))&&row.result!=='refused';
/** The newest rows every poll carries, for the events' outcomes and for decision links. */
export const logWindow=50;
export const logPageSize=20,logPageMax=100;
/** A link key that outlives log trimming: the event and the action, falling back to the row id for rows without an event. */
export const decisionKey=(row:Pick<SuperagentAction,'id'|'event'|'action'>)=>row.event?row.event+':'+row.action:String(row.id);

export type LogQuery={filter?:string|null;before?:string|null;limit?:string|null};
/** Consecutive identical entries (same actor, action, result, event, decision and reason) fold into one group, newest first. */
export type LogPage={groups:SuperagentAction[][];/** Groups matching the filter. */total:number;/** Every row the log holds. */all:number;
  /** The `before` cursor (a row id) for the next older page; null at the end. */next:number|null;head:number|null};

const same=(a:SuperagentAction,b:SuperagentAction)=>a.superagent===b.superagent&&a.action===b.action&&a.result===b.result&&!a.authority===!b.authority&&
  a.event===b.event&&a.decision===b.decision&&a.reason===b.reason;
function fold(rows:SuperagentAction[]){
  const groups:SuperagentAction[][]=[];
  for(const row of rows){
    const last=groups.at(-1);
    if(last&&same(last[0]!,row))last.push(row);else groups.push([row]);
  }
  return groups;
}

/** A page of `limit` groups of the filtered log, older than the `before` row; the filter is applied here, not by the page. */
export function pageLog(rows:SuperagentAction[],query:LogQuery):LogPage{
  const matching=fold(query.filter==='all'?rows:rows.filter(row=>!readOnlyAction(row)));
  const before=Number(query.before),limit=Math.min(logPageMax,Math.max(1,Math.floor(Number(query.limit))||logPageSize));
  // Groups never straddle a page: the cursor is the id of the last row of the last group.
  const start=query.before&&Number.isFinite(before)?matching.findIndex(group=>group[0]!.id<before):0;
  const older=start<0?[]:matching.slice(start),page=older.slice(0,limit);
  return {groups:page,total:matching.length,all:rows.length,next:older.length>page.length?page.at(-1)!.at(-1)!.id:null,head:rows[0]?.id??null};
}

/** The one row a decision link names (an id or `event:action`), the newest when several match. */
export function findLogRow(rows:SuperagentAction[],key:string|null|undefined){
  if(!key)return undefined;
  return rows.filter(row=>String(row.id)===key||decisionKey(row)===key).sort((a,b)=>b.id-a.id)[0];
}

/** The snapshot's window: the newest rows, with how many the log holds and the newest id, so the page knows when to ask again. */
export type WindowedLog={logTotal:number;logHead:number|null;/** The newest result per event over the whole log, which the window cuts. */outcomes:Record<string,string>;
  /** Each actor's newest decisions and changes over the whole log, for the Superagent panel (#978). */recentActions:Record<string,SuperagentAction[]>};
/** How many of an actor's last actions the Superagent panel shows. */
export const recentActionCount=3;
export function windowLog<T extends {log:SuperagentAction[]}>(snapshot:T):T&WindowedLog;
export function windowLog<T extends {log:SuperagentAction[]}>(snapshot:T|undefined):(T&WindowedLog)|undefined;
export function windowLog<T extends {log:SuperagentAction[]}>(snapshot:T|undefined){
  if(!snapshot)return snapshot;
  // Handled events summarize their newest outcome (a claim is not one); older events keep theirs although their rows leave the window.
  const outcomes:Record<string,string>={};
  const recentActions:Record<string,SuperagentAction[]>={};
  for(const row of snapshot.log){
    if(row.event&&row.action!=='claim'&&!Object.hasOwn(outcomes,row.event))outcomes[row.event]=row.result;
    // Read-only calls (status, watch wait) are contact, not actions: the panel's last-contact time covers them.
    if(readOnlyAction(row))continue;
    const rows=recentActions[row.superagent]??=[];
    // An answer leaves one row when it is sent and one with how it ended: the newer one tells both.
    if(row.result==='submitted'&&row.event&&rows.some(newer=>newer.event===row.event&&newer.action===row.action))continue;
    if(rows.length<recentActionCount)rows.push(row);
  }
  return {...snapshot,log:snapshot.log.slice(0,logWindow),logTotal:snapshot.log.length,logHead:snapshot.log[0]?.id??null,outcomes,recentActions};
}
