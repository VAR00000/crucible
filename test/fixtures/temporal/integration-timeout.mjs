import {integrationRunMs,integrationSettlementMs} from '../../../src/temporal/ticket-integration.ts';

export const interceptors=()=>{
  let alpha=false,dropped=false;
  return {outbound:[{
    startTimer(input,next){
      if(alpha&&input.durationMs>integrationRunMs)return next({...input,durationMs:15_000});
      if(alpha&&input.durationMs<=integrationSettlementMs&&input.durationMs>20_000)return next({...input,durationMs:3000});
      return next(input);
    },
    scheduleActivity(input,next){
      if(input.activityType==='settleIntegrationPublication'&&input.options.scheduleToCloseTimeout)
        return next({...input,options:{...input.options,scheduleToCloseTimeout:2000}});
      return next(input);
    },
    signalWorkflow(input,next){
      if(input.signalName==='offerTicketIntegration')alpha=input.args[0].key==='alpha';
      if(input.signalName==='ticketIntegrationUpdate'&&input.args[0].finished&&input.target.childWorkflowId?.endsWith('/alpha')&&!dropped){
        dropped=true;
        return Promise.resolve();
      }
      return next(input);
    },
  }]};
};
