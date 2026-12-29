import {deliveryAdmissionStalled} from '../state/delivery-state.ts';
export {deliveryAdmissionStalled,deliveryCancelledBeforeStart,deliveryStartProblem,deliveryState} from '../state/delivery-state.ts';

export const deliveryNeverStarted = 'No delivery workflow was recorded on the selected Temporal route.';
/** The end of a start that could not be re-issued: it names the command that starts the same settled plan again. */
export const deliveryStartAgain=(intake:string,error:string)=>
  `${deliveryAdmissionStalled} Starting it again failed: ${error} `+
  `Run crucible run --intake ${intake} to start it again from the same settled plan, or discard it and send the request again.`;
export const deliveryNotStartedYet = 'Delivery not started yet';
