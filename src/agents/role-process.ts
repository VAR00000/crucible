import type {Invocation} from './herdr.ts';

/** Recorded when a role's CLI was ended from outside before it gave a result; the role counts as vanished and runs again (#1115). */
export const ROLE_PROCESS_KILLED='ROLE_PROCESS_KILLED';

export interface ProcessExit {code:number|null;signal?:NodeJS.Signals|null}

/** Developers and Verifiers run again after a vanish. The other roles keep the failure and its words. */
export const roleKilled=(invocation:Pick<Invocation,'agent'|'finalReviewAttempt'>,{code,signal}:ProcessExit):boolean=>
 !!invocation.agent&&!invocation.finalReviewAttempt&&
 // Windows has no signals: the system's own codes, such as an access violation or no memory left, start at 0xC0000000.
 (!!signal||code!==null&&code>=0xC0000000);

export class RoleProcessKilled extends Error{
 readonly code=ROLE_PROCESS_KILLED;
 constructor(program:string,{code,signal}:ProcessExit){super(`${program} was ended from outside before it gave a result (${signal??`0x${code!.toString(16).toUpperCase()}`})`);}
}
