/**
 * How a registered superagent is reached, decided once for the Superagent page and `crucible doctor` alike (#72): paused, a connected chat
 * (a chat that has not reported a failed delivery; it sends no heartbeat), an unreachable chat, a listening session, automatic waking, or
 * nothing that can pick up an event. `reachable` is true for a connected chat, a listening session and automatic waking. The queue adds
 * this to each registration of its snapshot, and the page only shows it.
 */
export type SuperagentReach={
  state:'paused'|'chat'|'chat-unreachable'|'registered'|'listening'|'awake'|'wakes'|'stuck'|'none';
  reachable:boolean;chatConnected:boolean;chatUnreachable:boolean;wakes:boolean;stuck:boolean;resume:boolean;
};
export type ReachInput={paused?:boolean;chat?:{failure:string|null};
  superagent?:{listening:boolean;waking?:{pausedReason:string|null;run?:unknown}}};

export function superagentReach(entry:ReachInput):SuperagentReach{
  const {superagent,chat}=entry,waking=superagent?.waking,paused=!!entry.paused;
  const chatConnected=!!chat&&!chat.failure&&!paused,chatUnreachable=!!chat?.failure&&!paused;
  // Automatic waking covers holds without a listening session; only a superagent that cannot be woken is a warning (#677).
  const wakes=!!waking&&!paused&&!waking.pausedReason,stuck=!!waking&&!wakes;
  const state=paused?'paused':chatConnected?'chat':chatUnreachable?'chat-unreachable':!superagent?'registered':superagent.listening?'listening':
    waking?.run&&wakes?'awake':wakes?'wakes':stuck?'stuck':'none';
  return {state,reachable:chatConnected||!!superagent?.listening||wakes,chatConnected,chatUnreachable,wakes,stuck,
    resume:paused||!!waking?.pausedReason};
}
