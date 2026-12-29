// Apart from planning-asks.ts because the public demo is built with it, outside the test harness.
import type {GoalFacts} from '../src/dashboard/dashboard-model.ts';
import {planningQuestion} from '../src/state/planning-question.ts';
import type {Intake} from '../src/store.ts';

/** The page facts of a request whose planner said `reply` last: Crucible's own reading of such a stored request. */
export function plannerAsks(reply:string,{id='goal-fixture',running,...state}:Partial<Intake>&{running?:true}={}):Pick<GoalFacts,'planningQuestion'|'lastReply'|'ready'>{
  const question=planningQuestion({id,project:'sample',revision:1,notes:'',pending:false,ready:false,temporalTurn:{runId:'turn'} as Intake['temporalTurn'],
    messages:[{role:'user',content:'Do it.'},{role:'assistant',content:reply,ownerPending:true},...state.lastError?[{role:'user' as const,content:'An answer.'}]:[]],
    ...running?{temporalAdmission:{runId:'run'} as Intake['temporalAdmission']}:{},...state});
  return {lastReply:reply,...(question?{planningQuestion:question}:{}),...(state.ready?{ready:true}:{})};
}
