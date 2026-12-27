import type {Invocation} from './herdr.ts';

/** Recorded when a role's CLI was ended from outside before it gave a result; the role counts as vanished and runs again (#1115). */
export const ROLE_PROCESS_KILLED='ROLE_PROCESS_KILLED';

export interface ProcessExit {code:number|null;signal?:NodeJS.Signals|null}

/** Developers, Verifiers and final reviewers run again after a vanish. The other roles keep the failure and its words. */
export const roleKilled=(invocation:Pick<Invocation,'agent'>,{code,signal}:ProcessExit):boolean=>
 !!invocation.agent&&
 // Windows has no signals: the system's own codes, such as an access violation or no memory left, start at 0xC0000000.
 (!!signal||code!==null&&code>=0xC0000000);

/**
 * A Verifier only reads, so one that ends without a verdict runs again whatever its exit code says: 143 from a CLI that catches SIGTERM, 1 from
 * Task Manager, or its own crash. `begun`: its session had started. An end before that, such as a refused setting, keeps its failure and its words.
 */
export const roleGone=(invocation:Pick<Invocation,'agent'|'decisionRole'>,exit:ProcessExit,begun:boolean):boolean=>
 roleKilled(invocation,exit)||
 invocation.agent?.role==='verifier'&&!invocation.decisionRole&&(begun||exit.code!==null&&exit.code>128);

export class RoleProcessKilled extends Error{
 readonly code=ROLE_PROCESS_KILLED;
 constructor(program:string,{code,signal}:ProcessExit){super(signal||code!==null&&code>=0xC0000000
  ?`${program} was ended from outside before it gave a result (${signal??`0x${code!.toString(16).toUpperCase()}`})`
  :`${program} ended before it gave a result (exit code ${code??'unknown'})`);}
}
