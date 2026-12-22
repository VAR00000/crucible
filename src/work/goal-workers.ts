import {attachWorkerViews,finishedWorkerMessage,type WorkerAdapter} from '../agents/herdr-view.ts';
import type {FactoryStore} from '../store.ts';

/** `crucible open <intake>`: the goal's running Developer and Verifier terminals, beside the focused pane. */
export async function openGoalWorkers(store:FactoryStore,intake:string){
  const {inspectTemporalWorkerViews}=await import('./temporal-assignment-status.ts');
  const {HerdrAdapter}=await import('../agents/herdr.ts');
  const views=await inspectTemporalWorkerViews(store,intake,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233');
  const result=await attachWorkerViews(views,new HerdrAdapter() as unknown as WorkerAdapter,store.intake(intake).native?.owner?.terminal);
  return {...result,...(!result.terminals.length?{message:result.finished.length?finishedWorkerMessage(intake):'No Developer or Verifier is running for this goal now.'}:{})};
}
