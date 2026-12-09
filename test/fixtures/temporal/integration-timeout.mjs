import {defineSignal,setHandler} from '@temporalio/workflow';
import {integrationRunMs} from '../../../src/temporal/ticket-integration.ts';

const expireOfferWait=defineSignal('fixtureExpireOfferWait');

export const interceptors=()=>{
  const offerDeadline=Promise.withResolvers();
  let alpha=false,dropped=false,firstSettlement=true;
  return {outbound:[{
    startTimer(input,next){
      if(alpha&&input.durationMs>integrationRunMs)return Promise.race([next(input),offerDeadline.promise]);
      return next(input);
    },
    scheduleActivity(input,next){
      if(firstSettlement&&input.activityType==='settleIntegrationPublication'){
        firstSettlement=false;
        return next({...input,options:{...input.options,scheduleToCloseTimeout:2000}});
      }
      return next(input);
    },
    signalWorkflow(input,next){
      if(input.signalName==='offerTicketIntegration'&&input.args[0].key==='alpha'&&!alpha){
        alpha=true;
        setHandler(expireOfferWait,offerDeadline.resolve);
      }
      if(input.signalName==='ticketIntegrationUpdate'&&input.args[0].finished&&input.target.childWorkflowId?.endsWith('/alpha')&&!dropped){
        dropped=true;
        // Expire the offer only when the goal would send the final reply.
        return next({...input,signalName:expireOfferWait.name,args:[]});
      }
      return next(input);
    },
  }]};
};
