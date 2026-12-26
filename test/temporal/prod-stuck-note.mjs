import '../require-harness.ts';
import {readdirSync} from 'node:fs';

/** What a stuck goal waits on: its step and outcomes, the pending activities of its workflows, the check owner records and the runs seen. */
export async function stuckNote(s,goalId,checks){
  const note=[];
  try{
    const view=await s.poll(),goal=s.goalOf(view,goalId);
    note.push('goal: '+JSON.stringify({step:goal?.step,state:goal?.state,outcomes:goal?.outcomes?.map(item=>({key:item.key,state:item.state,step:item.step,reason:item.reason,findings:item.findings,pipeline:item.pipeline?.map(step=>step.name+' '+step.state)}))}));
    const admission=s.store.intake(goalId).temporalAdmission;
    for(const {workflowId} of admission?.runId?[admission]:[]){
      for await(const execution of s.client.list({query:`WorkflowId STARTS_WITH "${workflowId}"`})){
        const description=await s.client.getHandle(execution.workflowId,execution.runId).describe();
        note.push(`workflow ${execution.workflowId} ${description.status.name}: pending `+JSON.stringify(description.raw.pendingActivities?.map(item=>[item.activityType?.name,item.state,item.attempt,item.lastFailure?.message])));
      }
    }
  }catch(error){note.push('workflow state unreadable: '+error);}
  try{
    const {checkRecordDirectory}=await import('../../src/checks/check-records.ts');
    note.push('check owner records: '+JSON.stringify(readdirSync(checkRecordDirectory()).filter(name=>name.endsWith('.owner'))));
  }catch(error){note.push('check owner records unreadable: '+error);}
  note.push('roles: '+s.roles.map(item=>(item.agent?.role??'?')+' '+item.id).join(', '));
  note.push('checks: '+checks.map(item=>item.id).join(', '));
  note.push('responders left: '+s.deliver.length);
  return '\n'+note.join('\n');
}
