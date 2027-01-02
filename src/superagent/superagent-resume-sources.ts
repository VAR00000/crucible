import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {dashboardCredentials,expiredDashboardSessions} from '../platform/dashboard-auth.ts';
import {appliedSince} from '../platform/update-applied.ts';
import {shownPullRequest} from '../work/delivered-subjects.ts';
import {planningQuestion} from '../state/planning-question.ts';
import {FactoryStore} from '../store.ts';
import {DashboardData} from '../dashboard/dashboard-data.ts';
import type {GoalView,Need} from '../dashboard/dashboard-model.ts';
import {holdMatches} from '../dashboard/dashboard-superagent.ts';
import {costHoldNow,suggestedAnswer} from '../dashboard/cost-hold-view.ts';
import {waitsOn} from './watch-events.ts';
import {completeResume,type AskedOfOwner,type ResumeDigest} from './superagent-resume.ts';
import {requestTitle,staleChangeText,startGrantFreshness} from './superagent-start.ts';
import type {ProjectStartGrant} from './superagent-start.ts';
import {allProjects} from './superagent-queue.ts';

/**
 * Completes a digest with what the queue cannot know: the verified commit of each delivered ending, from the Factory store, and the
 * start grants whose checks, target or worker permissions moved while the Factory was away (public #55, #52).
 */
export async function completeResumeDigest(state:string,digest:ResumeDigest,grants:ProjectStartGrant[]=[],ownerProjects:string[]=[]):Promise<ResumeDigest> {
  const file=join(state,'factory.sqlite');
  // Owner authority starts work without the grant, so a stale one there is nothing the owner has to know or do.
  const needed=grants.filter(grant=>!ownerProjects.includes(allProjects)&&!ownerProjects.includes(grant.project));
  let store:FactoryStore|undefined;
  try{store=existsSync(file)?new FactoryStore(file,{readOnly:true}):undefined;}catch{store=undefined;}
  try{
    return await completeResume(digest,{
      commit:goal=>{
        try{
          return store?.tickets(goal).flatMap(binding=>binding.settlement?.outcome==='Delivered'&&!binding.settlement.pending
            ?[binding.settlement.commit??binding.settlement.deliveredCommits?.at(-1)]:[]).findLast(Boolean)??undefined;
        }catch{return undefined;}
      },
      branch:goal=>{try{return store?.intake(goal).temporalProject?.delivery?.branch;}catch{return undefined;}},
      pullRequest:goal=>{try{return store&&shownPullRequest(store,store.intake(goal),true);}catch{return undefined;}},
      // One recorded while this message is on its way gets its own (see noteUpdates).
      updates:()=>appliedSince(state,Date.parse(digest.since)).filter(item=>item.at<=digest.at),
      dashboardNote:()=>{
        try{
          const expired=expiredDashboardSessions(dashboardCredentials(state),Date.parse(digest.since),Date.parse(digest.at));
          return expired?'Dashboard sign-in expired while you were away; the owner opens a fresh link with: crucible dashboard, or clicks Sign in on this machine in a browser on the machine that runs Crucible':undefined;
        }catch{return undefined;}
      },
      staleGrants:async()=>(await Promise.all(needed.map(async grant=>{
        const freshness=await startGrantFreshness(state,digest.name,grant);
        return freshness&&'changes' in freshness?[{kind:'start-grant' as const,project:grant.project,
          detail:`start grant for ${grant.project} is stale (${staleChangeText(freshness.changes,freshness.checkChanges,freshness.permissionChanges)}). The owner re-approves it with the permissions command its fix names`,
          fix:freshness.fix}]:[];
      }))).flat(),
    });
  }finally{store?.close();}
}

/** What an event was raised for, as the queue recorded it. */
export type EventHold=Parameters<typeof holdMatches>[0];
interface Waits {goals:Map<string,GoalView>;asking:GoalView[];recorded:Map<string,{title:string;question?:string}>}
type NamedDigest=Pick<ResumeDigest,'decisions'|'waiting'>&{soon?:ResumeDigest['soon']};

/** The requests as the dashboard shows them, read once; `only` reads one of them. */
async function readWaits(state:string,only?:{project:string;intake:string}):Promise<Waits|undefined>{
  const file=join(state,'factory.sqlite');
  if(!existsSync(file))return;
  const waits:Waits={goals:new Map(),asking:[],recorded:new Map()};
  try{
    const data=new DashboardData(state,process.env.HERDR_TEMPORAL_UI??'http://localhost:8233','superagent',()=>undefined);
    try{
      const view=await data.refresh(undefined,undefined,{...only,readOnly:true});
      for(const goal of [...view.history,...view.drafts,...view.recent,...view.needsYou,...view.running])waits.goals.set(goal.id,goal);
      waits.asking=view.needsYou;
    }finally{data.close();}
  }catch{/* What the store recorded, below, still names each request. */}
  try{
    const store=new FactoryStore(file,{readOnly:true});
    try{for(const intake of store.intakes(only?.project))waits.recorded.set(intake.id,{title:requestTitle(intake),question:intake.temporalAdmission?undefined:planningQuestion(intake)?.text});}finally{store.close();}
  }catch{/* The ids stand alone. */}
  return waits;
}

/** Gives each event the title, question and choices of its own need, never of another one, and adds the open needs that no event covers. */
export function nameDigest<T extends NamedDigest>(digest:T,{goals,asking,recorded}:Waits,hold:(event:string)=>EventHold,sees:(goal:{project:string;id:string})=>boolean):NamedDigest&T {
  const open=(goal?:GoalView)=>(goal?.needs??(goal?.need?[goal.need]:[])).filter(card=>!card.answered);
  const asked=(id:string|null,key:string|undefined,card:Need|undefined,fallback?:string):AskedOfOwner=>{
    const goal=id===null?undefined:goals.get(id),title=goal?.title??(id===null?undefined:recorded.get(id)?.title);
    const ticket=key===undefined?undefined:goal?.outcomes.find(item=>item.key===key);
    const question=card?.question??card?.summary??fallback;
    // The page's own choices, so the chat knows each one the owner may name (portal faults 432 and 433). "Answer" only opens a field to write in.
    const choices:string[]=card?.suggestions.filter(item=>item.action!=='answer').map(item=>item.label)??[];
    // Discard alone reads as if the question could not be answered.
    if(choices.length&&!choices.some(label=>label!=='Discard')&&card?.suggestions.some(item=>item.action==='answer'))choices.unshift('An answer in the owner\'s own words');
    return {...title?{title:ticket&&ticket.title!==title&&goal!.outcomes.length>1?`${title}: ${ticket.title}`:title}:{},...question?{question:question+suggestedAnswer(card)}:{},...choices.length?{choices}:{}};
  };
  const listed=[...digest.decisions,...digest.waiting].map(item=>({goal:item.goal,hold:hold(item.event)}));
  const named=<I extends {event:string;goal:string|null;reason:string}>(item:I):I&AskedOfOwner=>{
    const goal=item.goal===null?undefined:goals.get(item.goal),its=hold(item.event);
    const cost=waitsOn(item,{kind:'budget'})?costHoldNow(goal,its.outcome):undefined;
    if(cost)return {...item,...asked(item.goal,undefined,undefined),...cost};
    return {...item,...asked(item.goal,its.outcome,goal&&open(goal).find(card=>holdMatches(its,card,goal)),
      goal||its.type!=='planning'||item.goal===null?undefined:recorded.get(item.goal)?.question)};
  };
  const soon=asking.filter(sees).flatMap(goal=>open(goal).filter(card=>card.attention!==false&&!listed.some(item=>item.goal===goal.id&&holdMatches(item.hold,card,goal)))
    .map(card=>({goal:goal.id,project:goal.project,...asked(goal.id,card.outcome,card)})));
  return {...digest,decisions:digest.decisions.map(named),waiting:digest.waiting.map(named),...soon.length?{soon}:{}};
}

/**
 * Adds to everything that waits the title, question and choices the dashboard shows for it, and what stands on Needs you while its event
 * is still on its way. Only the command prints them: a message that wakes a chat carries no text from outside.
 */
export async function nameWaiting(state:string,digest:ResumeDigest,hold:(event:string)=>EventHold,sees:(goal:{project:string;id:string})=>boolean):Promise<ResumeDigest> {
  const waits=await readWaits(state);
  return waits?nameDigest(digest,waits,hold,sees):digest;
}

/** The same for one event, so that `claim` and `answer` show at once when it is not the one that the owner's words are about. */
export async function nameEvent(state:string,event:{id:string;project:string|null;goal:string|null;ticket:string|null;reason:string;time:string},hold:EventHold):Promise<AskedOfOwner&{reason?:string}> {
  const waits=event.goal&&event.project?await readWaits(state,{project:event.project,intake:event.goal}):undefined;
  if(!waits)return {};
  const {title,question,choices,wayOut,reason}=nameDigest({decisions:[{...event,event:event.id,claim:''}],waiting:[]},waits,()=>hold,()=>false).decisions[0]!;
  return {...title?{title}:{},...question?{question}:{},...choices?{choices}:{},...wayOut?{wayOut,reason}:{}};
}
