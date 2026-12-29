import {createHash} from 'node:crypto';
import {dashboardView,goalView} from '../src/dashboard/dashboard-model.ts';
import {deliveryCancelledBeforeStart} from '../src/state/delivery-state.ts';
import {planningQuestion,type PlanningKind,type PlanningQuestion} from '../src/state/planning-question.ts';
import type {Intake} from '../src/store.ts';
import {NOW,context,at,goal} from './dashboard-facts.ts';

export {plannerAsks} from './planner-asks.ts';

/** What a goal that already runs still asks after these messages. */
export const askedWhileRunning=(messages:Intake['messages'],state:Partial<Intake>={})=>
  planningQuestion({id:'g',project:'p',revision:1,notes:'',pending:false,ready:false,messages,temporalAdmission:{runId:'r'} as Intake['temporalAdmission'],...state});

/** The hold of a planning question as releases up to 1.5.8 wrote it into their events. An answer to such an event has to find its question. */
export const recordedHold=(goal:string,index:number,question:string)=>
  createHash('sha256').update(JSON.stringify([goal,'planning',index,question.trim().slice(0,6000)])).digest('hex');

const settledBrief={outcome:'Use JSON.',acceptance:['The response is JSON.'],dependencies:[]};
export const user=(content:string)=>({role:'user' as const,content});
export const planner=(content:string)=>({role:'assistant' as const,content,ownerPending:true});
/** A stored request for each kind, and for each owner round. `says` is what somebody wrote for the owner; no way to answer may depend on it. */
export const planningSamples:[string,PlanningKind,(says:string)=>Partial<Intake>][]=[
  ['a question','planner-question',says=>({messages:[user('Do it.'),planner(says)]})],
  ['an owner round','planner-question',says=>({messages:[user('Do it.'),planner('Route: grilling.\n\n❓ **Q1** '+says+'\n\n❓ **Q2** '+says)]})],
  ['acceptance','acceptance',says=>({messages:[user('Do it.'),planner(says)],caseHold:{key:'k',question:says}})],
  ['acceptance of a ticket','acceptance',says=>({messages:[user('Do it.'),planner(says)],caseHold:{key:'k',question:says,ticket:true,exhausted:true}})],
  ['acceptance after a failed turn','acceptance',says=>({messages:[user('Do it.'),planner(says),user('JSON.')],caseHold:{key:'k',question:says},lastError:says,planningReadbackFailureRevision:7,revision:7})],
  ['a failed turn','planning-failed',says=>({messages:[user('Do it.')],lastError:says,planningReadbackFailureRevision:7,revision:7})],
  ['a failed turn of an owner round','planning-failed',says=>({messages:[user('Do it.'),planner('Route: grilling.\n\n❓ **Q1** '+says),user('Yes.')],lastError:says,planningReadbackFailureRevision:7,revision:7})],
  ['a settled plan','plan-settled',says=>({messages:[user('Do it.'),planner(says)],ready:true,start:false,brief:settledBrief})],
  ['a retained plan','continuation-ready',()=>({messages:[],ready:true,start:false,brief:settledBrief,continuedDependantsOf:{} as never})],
  ['a start that failed','start-failed',says=>({messages:[user('Do it.'),planner(says)],ready:true,start:false,brief:settledBrief,deliveryStartFailure:says})],
  ['a start that the owner called off','start-cancelled',says=>({messages:[user('Do it.'),planner(says)],ready:true,start:false,brief:settledBrief,deliveryStartFailure:deliveryCancelledBeforeStart})],
];
export const storedRequest=(patch:Partial<Intake>):Intake=>({id:'g1',project:'p',revision:7,notes:'',pending:false,ready:false,messages:[],temporalTurn:{runId:'turn'} as Intake['temporalTurn'],...patch});

/** The page that shows this question of this request. */
export const shown=(asks:PlanningQuestion,intake:Intake)=>dashboardView([goalView(goal({id:intake.id,project:'p',admitted:false,status:undefined,tickets:[],outcomes:[],turns:[{at:at(6),end:at(5)}],
  caseOverrideAllowed:true,planningQuestion:asks,revision:intake.revision,ready:intake.ready}),NOW)],context);
