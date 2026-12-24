import {writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {GitDelivery} from '../src/project/git.ts';

/** Writes the state pointer that the terminal planner chat of 1.5.0 and older left in a repository; `repositoryState` still reads it. */
export async function rememberState(repo:string,state:string):Promise<void>{
  const common=await new GitDelivery().command(repo,'rev-parse','--path-format=absolute','--git-common-dir');
  writeFileSync(join(common,'herdr-factory-state.json'),JSON.stringify({state:resolve(state)}));
}
