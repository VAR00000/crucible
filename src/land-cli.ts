import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {GitDelivery} from './git.ts';
import {retainedGoalCapture,retainedPlan} from './dependent-tickets.ts';
import {FactoryStore,localLandingKey,type TicketLanding} from './store.ts';
import {superagentSees,type SuperagentInvocation} from './superagent-cli.ts';

export async function landTicket(state:string,id:string,range:string|undefined,outcome:string|undefined,actor?:SuperagentInvocation){
  const file=join(state,'factory.sqlite');
  if(!existsSync(file))throw Error('No Factory state exists here.');
  const store=new FactoryStore(file);
  try{
    const goal=store.intake(id);
    if(!superagentSees(actor,goal))throw Error('The goal is outside this superagent’s scope.');
    const claimed=store.tickets(id),tracked=claimed.filter(ticket=>ticket.ticket);
    const bindings=tracked.filter(ticket=>!outcome||ticket.outcome===outcome);
    // A local outcome has no tracker ticket: its brief stayed local. Its landing is keyed by goal and outcome.
    // An outcome with a claimed binding may still get its ticket, so only unclaimed outcomes count as local.
    const plan=goal.plan??retainedPlan(state,goal)?.plan;
    const local=[...new Set(plan?.map(item=>item.key)??(goal.brief?['outcome']:[]))]
      .filter(key=>(!outcome||key===outcome)&&!claimed.some(ticket=>ticket.outcome===key));
    const count=bindings.length+local.length;
    if(count!==1)throw Error(count?'Use --outcome to choose one ticket.':'No ticket matches this goal and outcome.');
    const binding=bindings[0];
    const key=binding?binding.ticket!.url:localLandingKey(id,local[0]!);
    const title=binding?.title??plan?.find(item=>item.key===local[0])?.outcome??goal.brief?.outcome??local[0]!;
    const record={goal:id,outcome:binding?.outcome??local[0]!,by:actor?.actor.name??'owner'};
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
    const [base,commit]=await Promise.all([resolveCommit(match[1]!),resolveCommit(match[2]!)]).catch(()=>{
      throw Error('Both ends of the landing range must name commits in the project repository.');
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
