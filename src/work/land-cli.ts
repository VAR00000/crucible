import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {GitDelivery} from '../project/git.ts';
import {retainedGoalCapture,retainedPlan} from './dependent-tickets.ts';
import {FactoryStore,localLandingKey,type TicketLanding} from '../store.ts';
import {superagentSees,type SuperagentSight} from '../contracts/superagent-scope.ts';

type LandingActor=SuperagentSight&{actor:{name:string}};

/**
 * The one ticket a landing records, or the reason Crucible refuses it. `crucible land` and the stuck-state oracle share it, so a
 * warning that names `crucible land` is only offered for an outcome this accepts.
 */
export function resolveLanding(state:string,store:FactoryStore,id:string,outcome:string|undefined,actor?:LandingActor){
  const goal=store.intake(id);
  if(!superagentSees(actor,goal))throw Error('The goal is outside this superagent’s scope.');
  const claimed=store.tickets(id),tracked=claimed.filter(ticket=>ticket.ticket);
  const bindings=tracked.filter(ticket=>!outcome||ticket.outcome===outcome);
  // A local outcome has no tracker ticket: its brief stayed local. Its landing is keyed by goal and outcome.
  // A row without a ticket that is no longer pending is settled as local (#65); a pending one may still get its ticket.
  const pending=new Set(claimed.filter(ticket=>!ticket.ticket&&ticket.pending).map(ticket=>ticket.outcome));
  const settledLocal=claimed.filter(ticket=>!ticket.ticket&&!ticket.pending);
  const plan=goal.plan??retainedPlan(state,goal)?.plan;
  const local=[...new Set([...plan?.map(item=>item.key)??(goal.brief?['outcome']:[]),...settledLocal.map(ticket=>ticket.outcome)])]
    .filter(key=>(!outcome||key===outcome)&&!pending.has(key)&&
      !tracked.some(ticket=>ticket.outcome===key));
  // A delivered conversation assignment is keyed by its job id, which the consistency audit names in its `crucible land` hint (#66).
  const assignment=outcome&&!bindings.length&&!local.length&&!pending.has(outcome)?
    store.conversationAssignments(goal).find(item=>item.id===outcome&&item.phase==='Delivered'):undefined;
  if(assignment){
    return {goal,key:localLandingKey(id,assignment.id),title:assignment.outcome||assignment.id,
      record:{goal:id,outcome:assignment.id,by:actor?.actor.name??'owner'},plan};
  }
  const count=bindings.length+local.length;
  if(!count&&[...pending].some(key=>!outcome||key===outcome))
    throw Error('The ticket binding for this outcome is still pending, so it may yet get a tracker ticket. Try again once it has settled.');
  if(count!==1)throw Error(count?'Use --outcome to choose one ticket.':'No ticket matches this goal and outcome.');
  const binding=bindings[0];
  const key=binding?binding.ticket!.url:localLandingKey(id,local[0]!);
  const title=binding?.title??plan?.find(item=>item.key===local[0])?.outcome??claimed.find(ticket=>ticket.outcome===local[0])?.title??goal.brief?.outcome??local[0]!;
  const record={goal:id,outcome:binding?.outcome??local[0]!,by:actor?.actor.name??'owner'};
  return {goal,key,title,record,plan};
}

export async function landTicket(state:string,id:string,range:string|undefined,outcome:string|undefined,actor?:LandingActor){
  const file=join(state,'factory.sqlite');
  if(!existsSync(file))throw Error('No Crucible state exists here.');
  const store=new FactoryStore(file);
  try{
    const {goal,key,title,record}=resolveLanding(state,store,id,outcome,actor);
    if(!range){
      if(!store.recordTicketLanding(goal.project,key,{...record,at:new Date().toISOString()}))
        throw Error('This ticket already has a hand landing.');
      return 'Recorded '+title+' as in progress elsewhere.';
    }

    const project=retainedGoalCapture(state,goal)?.project??goal.temporalProject??store.project(goal.project);
    const match=/^(.+?)\.\.([^.].*)$/.exec(range);
    if(!match||match[1]!.endsWith('.'))throw Error('Provide a commit range as <base>..<tip>.');
    const git=new GitDelivery(),flags=['--no-lazy-fetch','--no-replace-objects'];
    const resolveCommit=(revision:string)=>git.command(project.repo,...flags,'rev-parse','--verify','--end-of-options',revision+'^{commit}');
    const [base,commit]=await Promise.all([resolveCommit(match[1]!),resolveCommit(match[2]!)]).catch((error:unknown)=>{
      throw Error('Both ends of the landing range must name commits in the project repository. '+(error as Error).message);
    });
    if(base===commit||!await git.hasCommitAncestor(project.repo,base,commit))
      throw Error('Use a nonempty landing range whose base is an ancestor of its tip.');
    for(const branch of new Set([project.target,'main'])){
      const head=await git.target({repo:project.repo,target:branch},{refOnly:true}).catch(()=>undefined);
      if(!head||!await git.hasCommitAncestor(project.repo,commit,head))continue;
      const landing:TicketLanding={...record,at:new Date().toISOString(),base,commit,branch};
      const saved=store.recordTicketLanding(goal.project,key,landing);
      return saved?'Recorded '+title+' as delivered by hand on '+branch+'.':'This hand landing is already recorded.';
    }
    throw Error('The landing range must already be on '+[...new Set([project.target,'main'])].join(' or ')+'.');
  }finally{store.close();}
}
