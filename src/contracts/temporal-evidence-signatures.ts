export const costBudgetHold='COST_BUDGET_HOLD';
export const costRecheckSignal=(invocation:string)=>'costRecheck/'+invocation;
export const TEMPORAL_ISSUE_SOURCE_UNAVAILABLE = 'TEMPORAL_ISSUE_SOURCE_UNAVAILABLE';
export const CRUCIBLE_GUARD_DENIED = 'CRUCIBLE_GUARD_DENIED';
/** Non-retryable preparation refusal type: the outcome is Blocked with the refusal's message. */
export const PROTOTYPE_BOOTSTRAP_REFUSED = 'PROTOTYPE_BOOTSTRAP_REFUSED';
export const PLANNING_ARCHITECTURE_CHANGED = 'PLANNING_ARCHITECTURE_CHANGED';
/** Non-retryable: the project's folder is gone, so the ticket asks its owner instead of trying again. */
export const PROJECT_FOLDER_GONE='PROJECT_FOLDER_GONE';
export const CHECK_FIXTURE_PREREQUISITE='CHECK_FIXTURE_PREREQUISITE';
export const checkFixtureResumeCondition='Restore the named executable in the workspace or its supported tool location, or correct the reported lifecycle configuration, then recheck the candidate.';
export const VERIFIER_TRANSPORT_STOPPED = 'VERIFIER_TRANSPORT_STOPPED';
export const RECOVERED_VERIFIER_PAUSED = 'RECOVERED_VERIFIER_PAUSED';
export const PROVIDER_WAIT_PAUSED = 'PROVIDER_WAIT_PAUSED';
export const VERIFIER_TRANSPORT_STALE = 'VERIFIER_TRANSPORT_STALE';
export const VERIFIER_TRANSPORT_DEFERRED = 'VERIFIER_TRANSPORT_DEFERRED';
export const VERIFIER_TRANSPORT_CONTROLS_UNAVAILABLE = 'VERIFIER_TRANSPORT_CONTROLS_UNAVAILABLE';

interface FailureObservation {
  exitCode?:number;
  failureCode?:string;
}

interface AttemptObservation extends FailureObservation {
  checks?:FailureObservation[];
  integrationChecks?:FailureObservation[];
  verification?:{status:string;failureCode?:string};
  aggregate?:{pass?:boolean;failureCode?:string};
}

export function temporalErrorSignatures(observation:AttemptObservation):string[]{
  const signatures=new Set<string>();
  if(observation.verification?.status==='rejected'||observation.verification?.status==='unavailable')
    signatures.add('verification:'+observation.verification.status);
  if(observation.aggregate?.pass===false)signatures.add('aggregate:rejected');
  const failureCode=(code?:string)=>{
    if(code&&/^[\w.-]{1,64}$/.test(code))signatures.add('failure:'+code);
  };
  failureCode(observation.failureCode);
  if(observation.verification?.failureCode===TEMPORAL_ISSUE_SOURCE_UNAVAILABLE)failureCode(observation.verification.failureCode);
  if(observation.aggregate?.failureCode===TEMPORAL_ISSUE_SOURCE_UNAVAILABLE)failureCode(observation.aggregate.failureCode);
  if(Number.isInteger(observation.exitCode)&&observation.exitCode!==0)signatures.add('author-exit:'+observation.exitCode);
  for(const check of [...observation.checks??[],...observation.integrationChecks??[]]){
    failureCode(check.failureCode);
    if(Number.isInteger(check.exitCode)&&check.exitCode!==0)signatures.add('check-exit:'+check.exitCode);
  }
  return [...signatures].slice(0,12);
}
