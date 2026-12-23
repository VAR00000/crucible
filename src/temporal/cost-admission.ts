import {CancellationScope,condition,defineSignal,proxyActivities,setHandler} from '@temporalio/workflow';
import type {Invocation} from '../agents/herdr.ts';
import type {CostAdmission} from '../runtime/invocation-cost.ts';
import {costBudgetHold,costRecheckSignal} from '../contracts/temporal-evidence-signatures.ts';

const cleanup=proxyActivities<{clearCostHold(invocation:Invocation):Promise<void>}>({
 startToCloseTimeout:'30 seconds',retry:{maximumAttempts:3},
});

export function costAdmission(invocation:Invocation,ticket?:string,repair?:number):CostAdmission|undefined{
 if(!(invocation.agent||invocation.nativeCopilot||invocation.backend)||!ticket&&!repair)return;
 return {...(ticket?{ticket}:{}),...(repair?{repair}:{})};
}

export async function waitForCostRecheck(invocation:Invocation){
 const signal=defineSignal(costRecheckSignal(invocation.id));
 let requested=false;
 setHandler(signal,()=>{requested=true;});
 try{
  // A slow retry also observes a re-check that was stored before an interrupted signal delivery.
  await condition(()=>requested,'15 minutes');
 }catch(error){
  await CancellationScope.nonCancellable(()=>cleanup.clearCostHold(invocation)).catch(()=>{});
  throw error;
 }finally{setHandler(signal,undefined);}
}

export async function executeWithCostRecheck<T extends {failureCode?:string}>(
 execute:(invocation:Invocation,cost?:CostAdmission)=>Promise<T>,invocation:Invocation,ticket?:string,repair?:number,
):Promise<T>{
 const cost=costAdmission(invocation,ticket,repair);
 for(;;){
  const result=cost?await execute(invocation,cost):await execute(invocation);
  if(result.failureCode!==costBudgetHold)return result;
  await waitForCostRecheck(invocation);
 }
}
