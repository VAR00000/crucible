import {auditConsistency} from '../src/install/consistency-audit.ts';
import type {FactoryStore} from '../src/store.ts';

/** Call before fixture teardown, while the repository and Temporal namespace remain available. */
/** `install` is the installation whose `main` also counts as the target, as the dashboard reads it; fixtures whose project repository is that installation pass it. */
export async function assertFixtureConsistency(store:FactoryStore,address?:string,install?:string){
  const {findings,unavailable}=await auditConsistency(store,{address,...install?{install}:{}});
  const problems=[...findings.map(finding=>finding.line),...unavailable];
  if(problems.length)throw Object.assign(Error(problems.join('\n')),{code:'ERR_FIXTURE_CONSISTENCY'});
}
