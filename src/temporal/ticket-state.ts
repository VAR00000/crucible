import type {LoopController} from '../work/loop-controller.ts';
import type {InvocationOutcome,OwnerHold} from './invocation-types.ts';

/** Internal workflow phase. The pause protocol and outward reports have their own contracts. */
export type TicketState=
  |{phase:'preparing';resume:boolean}
  |{phase:'developing'}
  |{phase:'checking'}
  |{phase:'reviewing'}
  |{phase:'repairing';rung?:LoopController['rung']}
  |{phase:'triage'}
  |{phase:'owner-hold';kind:OwnerHold['kind']}
  |{phase:'environmental-recheck'}
  |{phase:'integrating'}
  |{phase:'waiting-repository'}
  |{phase:'final-review'}
  |{phase:'delivered'}
  |{phase:'completed'}
  |{phase:'blocked'}
  |{phase:'cancelled'}
  |{phase:'expired'};

export function startTicketAttempt(state:TicketState):TicketState{
  if(state.phase==='repairing'||state.phase==='environmental-recheck')return state;
  return {phase:'developing'};
}

export function finishTicket(state:TicketState,outcome:Pick<InvocationOutcome,'state'|'exitCode'|'failure'|'failureCode'>&{
  delivery?:Pick<NonNullable<InvocationOutcome['delivery']>,'status'>;
  verification?:Pick<NonNullable<InvocationOutcome['verification']>,'pass'>;
}):TicketState{
  if(state.phase==='expired')return state;
  if(outcome.delivery?.status==='delivered')return {phase:'delivered'};
  if(outcome.state==='cancelled')return {phase:'cancelled'};
  if(outcome.state==='completed'&&(outcome.exitCode===undefined||outcome.exitCode===0)&&
    !outcome.failure&&!outcome.failureCode&&!outcome.delivery&&outcome.verification?.pass!==false)
    return {phase:'completed'};
  return {phase:'blocked'};
}

/** Zero returns the unchanged candidate to the normal Re-check hold. */
export function recoveryDelay(now:number,until:number,backoff:number):number{
  return Math.max(0,Math.min(backoff,until-now));
}
