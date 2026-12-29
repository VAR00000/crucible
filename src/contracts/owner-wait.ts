// What waits for the owner without being a question of a ticket, a goal (owner-question.ts) or a plan (planning-question.ts): a budget, an agent's
// request, stopped work, a pause and something outside Crucible (#1357). The page's card carries the record; the events, the brief, the commands
// and the page's words read it. The sentences beside it are for people.
import type {CliBackend} from './record-types.ts';

/** Why it waits. `ended`: the goal is over, so the owner may stop showing it. `again`: the same ticket can run once more. `goOn`: what depended on it can go on. */
export type WaitCause =
  /** A cost limit stopped a turn before it started. `room`: the limit was raised since, or a new day began. */
  |{kind:'budget';room?:true}
  /** An agent asks for permission. `declineOnly`: the request cannot be shown whole, so it cannot be approved. */
  |{kind:'worker-approval';declineOnly?:true}
  /** An agent asks something at its terminal, and only there. */
  |{kind:'worker-prompt'}
  |{kind:'signed-out';cli:CliBackend}
  /** A hosted build ended without a result, was refused, or has no machine. */
  |{kind:'build-ended'}
  /** No Crucible worker runs the goal. */
  |{kind:'worker-missing'}
  |{kind:'paused'}
  /** Crucible saw nothing change for a long time. */
  |{kind:'stalled'}
  /** Something else outside Crucible. */
  |{kind:'outside'}
  /** `repeated`: the same rule was broken again and again, so another run would likely end the same way. */
  |{kind:'ticket-stopped';ended?:true;again?:true;goOn?:true;repeated?:true}
  /** Crucible itself refused an operation that the work needed. */
  |{kind:'crucible-fault';ended?:true;again?:true}
  |{kind:'final-review-stopped';ended?:true}
  |{kind:'prerequisite-cancelled';ended?:true;goOn?:true}
  /** A delivered ticket's dependants can go on. */
  |{kind:'dependants-ready'};

export type WaitKind=WaitCause['kind'];

/** All kinds. The compiler refuses a kind that is missing here or that does not exist. */
export const waitKinds=Object.keys({budget:0,'worker-approval':0,'worker-prompt':0,'signed-out':0,'build-ended':0,'worker-missing':0,paused:0,stalled:0,outside:0,
  'ticket-stopped':0,'crucible-fault':0,'final-review-stopped':0,'prerequisite-cancelled':0,'dependants-ready':0} satisfies Record<WaitKind,0>) as WaitKind[];

/** A way to answer and who may give it: `recheck` and `dismiss` are the superagent permissions of those names, `owner` needs owner authority. */
export interface WaitAnswer {way:'recheck'|'approve'|'decline'|'retry'|'continue-dependants'|'dismiss';by:'recheck'|'dismiss'|'owner'}

/** Every way to answer. A wait without one ends elsewhere: at the agent's terminal, with a sign-in, with `crucible resume`, or by itself. */
export function waitAnswers(cause:WaitCause):WaitAnswer[]{
  const ways=(...list:(WaitAnswer['way']|false|undefined)[])=>list.flatMap(way=>way?[{way,by:way==='recheck'||way==='dismiss'?way:'owner' as const}]:[]);
  switch(cause.kind){
    case 'budget':return ways('recheck');
    case 'worker-approval':return ways(!cause.declineOnly&&'approve','decline');
    case 'worker-prompt':case 'signed-out':case 'build-ended':case 'worker-missing':case 'paused':case 'stalled':case 'outside':return [];
    case 'ticket-stopped':return ways(cause.again&&'retry',cause.goOn&&'continue-dependants',cause.ended&&'dismiss');
    case 'crucible-fault':return ways(cause.again&&'retry',cause.ended&&'dismiss');
    case 'final-review-stopped':return ways(cause.ended&&'dismiss');
    case 'prerequisite-cancelled':return ways(cause.goOn&&'continue-dependants',cause.ended&&'dismiss');
    case 'dependants-ready':return ways('continue-dependants');
  }
}
