import type {DeliveryState} from '../state/delivery-state.ts';
import {deliveryAdmissionStalled,deliveryCancelledBeforeStart} from '../state/delivery-state.ts';
export {deliveryAdmissionStalled,deliveryCancelledBeforeStart,deliveryState} from '../state/delivery-state.ts';

export const deliveryNeverStarted = 'No delivery workflow was recorded on the selected Temporal route.';
/** The end of a start that could not be re-issued: it names the command that starts the same settled plan again. */
export const deliveryStartAgain=(intake:string,error:string)=>
  `${deliveryAdmissionStalled} Starting it again failed: ${error} `+
  `Run crucible run --intake ${intake} to start it again from the same settled plan, or discard it and send the request again.`;
export const deliveryNotStartedYet = 'Delivery not started yet';

export function deliveryStartProblem(state:DeliveryState) {
  if(state.kind==='ended'&&state.failure)return {
    step:state.failure===deliveryCancelledBeforeStart?'Delivery cancelled before starting':
      state.wasIssued?'Delivery never started':'Delivery admission stalled',
    reason:state.failure,
  };
  if(state.kind==='never-started')
    return {step:'Delivery start unconfirmed',reason:'The delivery start needs to be checked on its Temporal route.'};
  if(state.kind==='queued'&&state.stalled)
    return {step:'Delivery admission stalled',reason:deliveryAdmissionStalled};
}
