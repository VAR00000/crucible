import {join} from 'node:path';
import {FactoryStore,isKeptRequest,type Intake} from '../store.ts';

const checkEvery=60_000;
export const unissuedAfter=5*60_000;
export const unissuedTurnFailure='The planning turn for the last message never started: the command that sent it was refused or stopped. Reply again to go on, or discard the request.';

/**
 * A stored message waits for a planning turn that nothing issued: only the command that stored it would have. The worker settles an
 * issued turn without a receipt, and starts a turn that a pause kept.
 */
export const unissued=(intake:Intake)=>intake.pending&&!intake.temporalTurn?.startIssued&&!intake.temporalTurn?.runId&&!intake.temporalAdmission&&!intake.native&&!intake.invocation&&
  !intake.job&&!intake.jobs?.length&&!intake.dashboardDismissedAt&&!isKeptRequest(intake);

/** `cause`: why the worker could not start a turn that was kept during a pause. */
export function failUnissuedTurn(store:FactoryStore,intake:Intake,cause?:string):void{
  store.updateIntake(intake.id,intake.revision,{pending:false,ready:false,start:false,temporalTurn:undefined,temporalTurnInvocation:undefined,
    temporalTurnIssue:undefined,
    lastError:cause?`The planning turn could not start after crucible resume: ${cause} Reply again to go on, or discard the request.`:unissuedTurnFailure,
    planningReadbackFailureRevision:intake.revision+1});
}

/**
 * Ends planning turns that never started (#1014). A command that stops between storing a message and issuing its turn leaves the goal
 * "planning" with nothing running. After 5 minutes the dashboard records the turn as failed, so the goal returns to Needs you with the
 * ways out of every failed turn. The revision check keeps a command that is still at work, or a newer message, untouched.
 */
export function unissuedPlanningTurns(state:string){
  const seen=new Map<string,{revision:number;since:number}>();
  let checked=-Infinity;
  return (goals:{id:string;state:string}[],now=Date.now()):string[]=>{
    const planning=goals.filter(goal=>goal.state==='planning').map(goal=>goal.id);
    for(const id of seen.keys())if(!planning.includes(id))seen.delete(id);
    if(!planning.length||now-checked<checkEvery)return [];
    checked=now;
    const failed:string[]=[],store=new FactoryStore(join(state,'factory.sqlite'));
    try{
      for(const id of planning){
        const intake=store.intake(id),entry=seen.get(id);
        if(!unissued(intake))seen.delete(id);
        else if(entry?.revision!==intake.revision)seen.set(id,{revision:intake.revision,since:now});
        else if(now-entry.since>=unissuedAfter){
          failUnissuedTurn(store,intake);
          seen.delete(id);failed.push(id);
        }
      }
    }finally{store.close();}
    return failed;
  };
}
