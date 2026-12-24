import {existsSync} from 'node:fs';
import {join} from 'node:path';
import type {GoalControl, NamedPause, OnceOnlyStep, PausedGoal} from '../work/factory-pause.ts';
import {FactoryStore} from '../store.ts';
import {requestTemporalControl, temporalConversationStatus} from '../work/temporal-assignment-status.ts';
import {openWorkflows, temporalReader} from './update-carry-over.ts';
import {WatchQueue} from '../superagent/watch-queue.ts';

/** The parts of installation-wide pause (#60) that read or change goal, schedule and listener state. */
const addressOf=(address?:string)=>address??process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233';

interface Control {pausedByUser:boolean;controlRevision:number}
async function readControl(store:FactoryStore,intake:string,address:string):Promise<Control|undefined> {
  const status=await temporalConversationStatus(store,intake,address);
  if(!status)return;
  if(status.status==='UNAVAILABLE')throw Error('Temporal could not be read for this goal. Start Temporal, then retry.');
  if(status.status!=='RUNNING'||!('control' in status)||!status.control)return;
  const {pausedByUser,controlRevision}=status.control as Control;
  return {pausedByUser:!!pausedByUser,controlRevision};
}

/** Every running goal workflow in the states, with whether it is paused now. A goal that cannot be read throws: nothing may be stopped blind. */
export async function runningGoalControls(states:string[]):Promise<GoalControl[]> {
  const goals:GoalControl[]=[];
  for(const state of states){
    const file=join(state,'factory.sqlite');
    if(!existsSync(file))continue;
    const store=new FactoryStore(file);
    try{
      for(const intake of store.intakes()){
        if(intake.temporalAdmission?.workflowType!=='goalWorkflow')continue;
        const control=await readControl(store,intake.id,addressOf(intake.temporalAdmission.address));
        if(control)goals.push({state,intake:intake.id,...(intake.brief?.outcome?{title:intake.brief.outcome}:{}),pausedByUser:control.pausedByUser});
      }
    }finally{store.close();}
  }
  return goals;
}

/** Pauses or resumes one goal through its control signal, with a stable request ID so a repeat is not a second request. */
export async function setGoalPaused(goal:PausedGoal,paused:boolean,updateId:string):Promise<void> {
  const store=new FactoryStore(join(goal.state,'factory.sqlite'));
  try{
    const address=addressOf(store.intake(goal.intake).temporalAdmission?.address);
    for(let attempt=0;;attempt++){
      const control=await readControl(store,goal.intake,address);
      if(!control||control.pausedByUser===paused)return;
      try{
        await requestTemporalControl(store,goal.intake,address,{kind:paused?'pause':'resume',expectedRevision:control.controlRevision,
          updateId:attempt?`${updateId}-${attempt}`:updateId});
        return;
      }catch(error){if(attempt>=2)throw error;}
    }
  }finally{store.close();}
}

/** Steps that would be lost if the worker stopped now, because they have no attempt left. Every other role and step goes on or starts again after resume. */
export async function onceOnlySteps(states:string[]):Promise<OnceOnlyStep[]> {
  const reader=await temporalReader();
  try{
    return (await openWorkflows(states,reader)).flatMap(workflow=>(workflow.onceOnly??[]).map(step=>
      ({intake:workflow.intake??workflow.workflowId,...(workflow.title?{title:workflow.title}:{}),step:step.activityType})));
  }finally{await reader.close();}
}

/** Schedules and superagent listeners of one state, and a way to change them. Absent queues have none. */
export function queueControls(state:string,by:string){
  const open=<T>(use:(queue:WatchQueue)=>T,fallback:T):T=>{
    if(!existsSync(join(state,'watcher','queue.sqlite')))return fallback;
    const queue=new WatchQueue(state,{busyMs:750,autoOwnerWake:false});
    try{return use(queue);}finally{queue.close();}
  };
  return {
    schedules:():NamedPause[]=>open(queue=>queue.superagents.schedules().map(item=>({name:item.name,paused:item.paused})),[]),
    setSchedule:(name:string,paused:boolean)=>open(queue=>queue.superagents.pauseSchedule(name,paused),undefined),
    listeners:():NamedPause[]=>open(queue=>queue.superagents.registrations().filter(item=>item.superagent)
      .map(item=>({name:item.name,paused:item.paused})),[]),
    setListener:(name:string,paused:boolean)=>open(queue=>{queue.superagents.pause(name,paused,Date.now(),by);},undefined),
  };
}
