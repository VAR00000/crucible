import {auditConsistency} from '../src/consistency-audit.ts';
import type {FactoryStore} from '../src/store.ts';

/** Call before fixture teardown, while the repository and Temporal namespace remain available. */
export async function assertFixtureConsistency(store:FactoryStore,address?:string){
  const {findings,unavailable}=await auditConsistency(store,{address});
  const problems=[...findings.map(finding=>finding.line),...unavailable];
  if(problems.length)throw Object.assign(Error(problems.join('\n')),{code:'ERR_FIXTURE_CONSISTENCY'});
}
