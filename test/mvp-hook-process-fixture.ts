import type {SpawnSyncOptions} from 'node:child_process';
import {executeFixtureSync} from './fixture-process.ts';

/** Allow for shell startup on a loaded runner in addition to the guard's own deadline. */
export function runMvpHookFixture(executable:string,args:string[],
 options:Pick<SpawnSyncOptions,'env'|'input'|'windowsVerbatimArguments'>={}){
 return executeFixtureSync(executable,args,options);
}
