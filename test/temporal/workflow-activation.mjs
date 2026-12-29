// Runs a workflow's own code step by step, without a server: a test hands it each result and reads its next commands and queries.
import {AsyncLocalStorage} from 'node:async_hooks';
import {defaultPayloadConverter as codec} from '@temporalio/common';
import proto from '@temporalio/proto';

// Supply the same async scope primitive the Worker injects into its isolate.
globalThis.AsyncLocalStorage??=AsyncLocalStorage;
const {Activator}=await import('@temporalio/workflow/lib/internals');
const {setActivator}=await import('@temporalio/workflow/lib/global-attributes');
const sdk=await import('@temporalio/workflow/lib/worker-interface');

export const encode=value=>codec.toPayload(value),decode=payload=>codec.fromPayload(payload);
export const completed=value=>({completed:{result:encode(value)}});
export const resolveActivity=(seq,value)=>({resolveActivity:{seq,result:completed(value)}});
export const failActivity=(seq,message)=>({resolveActivity:{seq,result:{failed:{failure:{
  message,applicationFailureInfo:{nonRetryable:true},
}}}}});
export const signal=(signalName,value)=>({signalWorkflow:{signalName,input:[encode(value)]}});
export const started=(seq,runId)=>({resolveChildWorkflowExecutionStart:{seq,succeeded:{runId}}});
export const finished=(seq,value)=>({resolveChildWorkflowExecution:{seq,result:completed(value)}});
export const initialize=(...args)=>({initializeWorkflow:{arguments:args.map(encode)}});

export async function execution(t,workflow,identity={}){
  const runId='first';
  const info={workflowType:workflow.name,workflowId:'fixture-goal',runId,firstExecutionRunId:'first',
    namespace:'default',taskQueue:'fixture',unsafe:{},...identity};
  const activator=new Activator({info,randomnessSeed:[1],now:0,showStackTraceSources:false,
    registeredActivityNames:new Set(),getTimeOfDay:()=>0});
  activator.workflow=workflow;
  t.after(()=>{setActivator(activator);sdk.dispose();});
  let timestamp=1,historyBound=1;
  const activate=async(jobs,options={})=>{
    setActivator(activator);
    const activation=proto.coresdk.workflow_activation.WorkflowActivation.fromObject({
      runId,timestamp:{seconds:timestamp++},jobs,...options,
    });
    const queryOnly=jobs.every(job=>job.queryWorkflow);
    activator.checkConditions=!queryOnly;
    if(!queryOnly){
      activator.now=Number(activation.timestamp.seconds)*1000;
      activator.mutateWorkflowInfo(previous=>({...previous,historyLength:options.historyLength??historyBound,
        unsafe:{isReplaying:options.isReplaying??false}}));
    }
    const init=activation.jobs.find(job=>job.initializeWorkflow)?.initializeWorkflow;
    if(init)sdk.initialize(init);
    for(const job of activation.jobs.filter(job=>job.notifyHasPatch))activator.notifyHasPatch(job.notifyHasPatch);
    activation.jobs=activation.jobs.filter(job=>!job.notifyHasPatch);
    sdk.activate(activation);
    await new Promise(setImmediate);
    while(sdk.tryUnblockConditions())await new Promise(setImmediate);
    const commands=sdk.concludeActivation().successful.commands;
    // Charge a workflow task and the input/output events conservatively. Queries have no history cost.
    if(!queryOnly)historyBound+=3+3*(jobs.length+commands.length);
    return commands;
  };
  return {activate,historyBound:()=>historyBound,query:async (queryType,...args)=>{
    const commands=await activate([{queryWorkflow:{queryId:queryType,queryType,arguments:args.map(encode)}}]);
    return decode(commands.find(command=>command.respondToQuery).respondToQuery.succeeded.response);
  }};
}

export const scheduled=(commands,name)=>commands.find(command=>command.scheduleActivity?.activityType===name)?.scheduleActivity;
