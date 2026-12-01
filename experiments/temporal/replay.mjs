import {Worker} from '@temporalio/worker';

// Audit the recorded execution tree without polling its task queue or launching agents.
export async function replayInvocationTree(client,workflowId,workflowsPath){
  const pending=[{workflowId}],seen=new Set(),replayed=[];
  while(pending.length){
    const execution=pending.pop();
    const handle=client.workflow.getHandle(execution.workflowId,execution.runId);
    const description=await handle.describe();
    if(description.status.name==='RUNNING')throw Error(`Cannot qualify unfinished workflow history: ${execution.workflowId}`);
    const runId=execution.runId??description.runId,key=`${execution.workflowId}/${runId}`;
    if(seen.has(key))continue;
    seen.add(key);
    const history=await client.workflow.getHandle(execution.workflowId,runId).fetchHistory();
    await Worker.runReplayHistory({workflowsPath},history,execution.workflowId);
    replayed.push({workflowId:execution.workflowId,runId,status:description.status.name,events:history.events?.length??0});
    for(const event of history.events??[]){
      const child=event.childWorkflowExecutionStartedEventAttributes?.workflowExecution;
      if(child?.workflowId&&child.runId)pending.push({workflowId:child.workflowId,runId:child.runId});
    }
  }
  return replayed;
}
