import {herdrApp} from '../agents/herdr-view.ts';
import {projectLabel} from '../state/project-identity.ts';
import {FactoryStore} from '../store.ts';
import type {WatchQueue} from './watch-queue.ts';

/*
 * Names the tab of a superagent's chat in the Herdr window after what the superagent looks after (#1063), such as
 * "🔥 webshop superagent". Herdr shows that name in its Agents list too. It picks the icon by program, so one chat cannot have its own.
 */

export type HerdrTab={id:string;name:string;terminals?:{terminal:string}[]};
/** A name that Crucible gave. */
const named=/^🔥 .+ superagent(?: \(.+\))?$/u;

/** The tabs of the Herdr window. Fails while the window is closed, and never starts Herdr. */
export async function herdrTabs(app=herdrApp):Promise<HerdrTab[]> {
  const {spaces=[]}=await app('ls') as {spaces?:{tabs?:HerdrTab[]}[]};
  return spaces.flatMap(space=>space.tabs??[]);
}
export const tabOf=(tabs:HerdrTab[],terminal:string)=>tabs.find(tab=>tab.terminals?.some(pane=>pane.terminal===terminal));

/** The project a superagent is scoped to, or Global. A later superagent with the same scope also gets its own name. */
export function chatTabName(queue:WatchQueue,state:string,name:string):string {
  const scopes=queue.superagentScopes(),project=scopes.find(item=>item.name===name)?.project;
  let title=project??'Global';
  if(project)try{
    const store=new FactoryStore(`${state}/factory.sqlite`,{readOnly:true});
    try{title=projectLabel(store.project(project));}finally{store.close();}
  }catch{/* The ID names it as well. */}
  return `🔥 ${title} superagent`+(scopes.find(item=>item.project===project)?.name===name?'':` (${name})`);
}

/** A name that the owner gave the tab stays. A tab without a name has its number as the name. */
export async function markChatTab(terminal:string,label:string,app=herdrApp) {
  const tab=tabOf(await herdrTabs(app),terminal);
  if(tab&&(/^\d+$/.test(tab.name)||named.test(tab.name))&&tab.name!==label)await app('tab.rename',{id:tab.id,name:label});
}

/** For a terminal that a superagent's chat left. Another superagent whose chat is there names the tab then. */
export async function releaseChatTab(queue:WatchQueue,state:string,terminal:string,app=herdrApp) {
  const other=queue.connectedChats().find(chat=>chat.terminal===terminal);
  if(other)return markChatTab(terminal,chatTabName(queue,state,other.name),app);
  const tab=tabOf(await herdrTabs(app),terminal);
  if(tab&&named.test(tab.name))await app('tab.rename',{id:tab.id,name:''});
}
