import type {DashboardView,GoalView,Need} from './dashboard-model.ts';
import type {WatchEvent} from '../superagent/watch-events.ts';

const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
/** The notice names the moment as a time stamp. The page says it in words, which stay the same while the stall lasts: they are also its key for Hide. */
export const plainReason=(reason:string)=>reason.replace(/ since \d{4}-(\d\d)-(\d\d)T(\d\d:\d\d)[\d:.]*Z\./,
  (_,month:string,day:string,time:string)=>` since ${time} UTC on ${Number(day)} ${months[Number(month)-1]}.`);

export function withStallNotices(view:DashboardView,open:readonly {event:WatchEvent;outcome?:string}[]):DashboardView {
  if(!open.length)return view;
  const needs=new Map<string,Need[]>();
  for(const {event,outcome} of open){
    if(!event.goal)continue;
    const cards=needs.get(event.goal)??[];
    cards.push({kind:'external-wait',wait:{kind:'stalled'},id:event.id,ticket:event.ticket??undefined,outcome,
      summary:plainReason(event.reason)+(event.detail?` The last failure: ${event.detail}`:''),attention:true,suggestions:[]});
    needs.set(event.goal,cards);
  }
  const goals=new Map([...view.history,...view.recent,...view.drafts,...view.running,...view.needsYou].map(goal=>[goal.id,goal]));
  const project=(goal:GoalView)=>{
    const cards=needs.get(goal.id);
    return cards?{...goal,needs:[...(goal.needs??(goal.need?[goal.need]:[])),...cards]}:goal;
  };
  const needsYou=view.needsYou.map(project);
  const listed=new Set(needsYou.map(goal=>goal.id));
  for(const id of needs.keys()){
    const goal=goals.get(id);
    if(goal&&!listed.has(id))needsYou.push(project(goal));
  }
  return {...view,banners:[...view.banners,...open.map(({event})=>plainReason(event.reason))],needsYou,
    stalls:open.flatMap(({event,outcome})=>event.goal?[{goal:event.goal,outcome,id:event.id}]:[])};
}
