import type {DashboardView,GoalView,Need} from './dashboard-model.ts';
import type {WatchEvent} from '../superagent/watch-events.ts';

export function withStallNotices(view:DashboardView,open:readonly {event:WatchEvent;outcome?:string}[]):DashboardView {
  if(!open.length)return view;
  const needs=new Map<string,Need[]>();
  for(const {event,outcome} of open){
    if(!event.goal)continue;
    const cards=needs.get(event.goal)??[];
    cards.push({kind:'external-wait',id:event.id,ticket:event.ticket??undefined,outcome,
      summary:event.reason+(event.detail?` The last failure: ${event.detail}`:''),attention:true,suggestions:[]});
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
  return {...view,banners:[...view.banners,...open.map(({event})=>event.reason)],needsYou,
    stalls:open.flatMap(({event,outcome})=>event.goal?[{goal:event.goal,outcome,id:event.id}]:[])};
}
