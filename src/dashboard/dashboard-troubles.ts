import {readFileSync} from 'node:fs';
import {writeInvocationRecord} from '../memory/codebase-memory-refresh.ts';
import {join} from 'node:path';
import {readFactoryPause} from '../work/factory-pause.ts';
import {signInNeedId,type DashboardView,type GoalView} from './dashboard-model.ts';
import {cliSignIn,type CliBackend} from '../agents/backend-config.ts';
import {plainReason} from './dashboard-stall-view.ts';
import {chatWarningLines} from './dashboard-superagent.ts';
import type {SuperagentRegistration} from '../superagent/superagent-queue.ts';
import type {WatchEvent} from '../superagent/watch-events.ts';
import {FactoryStore} from '../store.ts';

/** Something that is wrong now and concerns more than one answer of the owner. `project` limits who is told. */
export interface Trouble {text:string;since?:string;project?:string}
/** One line of the Now page about a request: its step, who works on it, since when, and what it waits for or asks. */
export interface PageLine {ticket?:string;step?:string;who?:string;since?:string;waitsFor?:string}
interface Snapshot {at:string;troubles:Trouble[];goals?:Record<string,PageLine[]>}

/** The dashboard writes at least this often, so an older file means that nothing looks at Crucible's state any more. */
const writeEveryMs=30_000,staleAfterMs=2*60_000;
const recordName='dashboard-troubles',file=(state:string)=>join(state,recordName+'.json');

/**
 * What the page shows besides the view's own banners: open stall notices, chats that cannot be reached or missed events, notices of
 * owner authority, and the dashboard process's own lines.
 */
export interface PageExtras {
  stalls?:readonly {event:WatchEvent}[];
  registrations?:SuperagentRegistration[];
  notices?:readonly {text:string;project:string}[];
  lines?:readonly string[];
}

/**
 * The troubles that the page shows now, in the page's own words. Budget warnings name requests, so only the holds are taken. A line
 * about one project or request carries that project, `''` when it cannot be told, so a scoped identity sees only its own.
 */
export function troublesOf(view:DashboardView,extras:PageExtras={}):Trouble[] {
  const found=new Map<string,Trouble>();
  const add=(trouble:Trouble,key=trouble.text)=>{
    const known=found.get(key);
    if(!known||trouble.since&&(!known.since||trouble.since<known.since))found.set(key,trouble);
  };
  // The advice how to start the worker names one request, of whichever project.
  for(const banner of view.banners)if(!banner.startsWith('Cost budget '))add({text:banner.replace(/(run crucible run --intake )\S+/,'$1<intake-id>')});
  for(const line of extras.lines??[])add({text:line});
  const away=(service:string,since:string|undefined)=>add({text:`${service} can't be reached. Crucible keeps trying.`,...since?{since}:{}},'away:'+service);
  const goals=new Map<string,GoalView>([...view.drafts,...view.needsYou,...view.running,...view.history].map(goal=>[goal.id,goal]));
  for(const {event} of extras.stalls??[])add({text:plainReason(event.reason),project:event.project??''});
  for(const {line,registration:{project,goal}} of chatWarningLines(extras.registrations??[])){
    const about=project??(goal?goals.get(goal)?.project??'':undefined);
    add({text:line,...about===undefined?{}:{project:about}});
  }
  for(const notice of extras.notices??[])add(notice);
  for(const goal of goals.values()){
    for(const item of [goal,...goal.outcomes]){
      if(item.wait?.on==='connection'&&goal.active){
        const {cli,service,since}=item.wait;
        if(service)away(service,since);
        else if(cli)add({text:`${cliSignIn[cli].name} can't be reached. Work that needs it waits and goes on by itself.`,...since?{since}:{}},'provider:'+cli);
      }
      for(const step of item.pipeline){
        const closing=step.name==='Closing the ticket'?/because (Azure DevOps|GitHub) can't be reached/.exec(step.note??'')?.[1]:undefined;
        if(closing)away(closing,step.at);
      }
    }
    for(const need of goal.needs??[]){
      if(need.answered||!need.attention)continue;
      const cli=(Object.keys(cliSignIn) as CliBackend[]).find(item=>need.id===signInNeedId(item));
      if(cli)add({text:`${cliSignIn[cli].name} is signed out on the computer that runs Crucible. Sign in there with ${cliSignIn[cli].command}.`},`sign-in:${cli}`);
      if(need.kind==='cost-budget')add({text:`A cost budget holds work: ${need.summary}`,project:goal.project},goal.project+need.summary);
    }
  }
  return [...found.values()];
}

/** Keeps the page's troubles, and its lines about open requests, for `crucible status`, which runs in another process. */
export function troubleRecorder(state:string){
  let written='',at=0;
  return (view:DashboardView,extras?:PageExtras,now=Date.now(),lines:()=>Snapshot['goals']=()=>({}))=>{
    let goals:Snapshot['goals']={},failed:{error:unknown}|undefined;
    // The troubles are kept also when the page's lines can't be made; the caller reports the error.
    try{goals=lines();}catch(error){failed={error};}
    const troubles=troublesOf(view,extras),content=JSON.stringify([troubles,goals]);
    if(content===written&&now-at<writeEveryMs)return;
    writeInvocationRecord(state,recordName,{at:new Date(now).toISOString(),troubles,goals} satisfies Snapshot,0o600);
    written=content;at=now;
    if(failed)throw failed.error;
  };
}

const unknownServices='Crucible learns that GitHub or Azure DevOps is away only when its work needs them.';

/** The page follows the worker, not only the pause record: one that runs can work, whatever the record says. */
function workerRuns(state:string){
  try{
    const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
    try{return store.runnerIsAlive();}finally{store.close();}
  }catch{return false;}
}

/** What the dashboard wrote last, and whether that is still the present. */
function lastSeen(state:string,now:number){
  let snapshot:Snapshot|undefined;
  try{snapshot=JSON.parse(readFileSync(file(state),'utf8')) as Snapshot;}catch{/* No dashboard has written yet. */}
  return {snapshot,fresh:!!snapshot&&now-Date.parse(snapshot.at)<staleAfterMs};
}

/** The page's own lines about each open request, by goal, so that a chat tells the owner what the page says (portal fault 425). */
export function pageWords(state:string,now=Date.now()):Record<string,PageLine[]>{
  const {snapshot,fresh}=lastSeen(state,now);
  return fresh&&snapshot!.goals||{};
}

/**
 * What `crucible status` says about troubles: what the dashboard last saw, and the pause record as it is now. It reaches for no
 * service, and it never says that all is well when nobody has looked.
 */
export function statusTroubles(state:string,sees:(project:string)=>boolean=()=>true,now=Date.now()):{troubles:Omit<Trouble,'project'>[];troublesNote:string} {
  const {snapshot,fresh}=lastSeen(state,now);
  let troubles=(fresh?snapshot!.troubles:[]).filter(item=>item.project===undefined||sees(item.project))
    .map(({project:_project,...item})=>item);
  // The pause is only ever said from the record as it is now, never from what the dashboard saw.
  const pause=readFactoryPause(state);
  if(pause){
    const working=workerRuns(state);
    // A pause stops the worker on purpose, as the page knows too.
    if(!working)troubles=troubles.filter(item=>!item.text.startsWith('No Crucible worker is running'));
    const said=working
      ?pause.phase==='pausing'?`Crucible is pausing (by ${pause.by}). Steps that run now finish first.`
        :`Crucible is paused by ${pause.by}, but a worker runs all the same, so work can go on. Run crucible pause again to stop it, or crucible resume to go on.`
      :`Crucible is paused by ${pause.by}. Nothing runs until crucible resume.`+
        (pause.phase==='pausing'?' The pause did not finish: run crucible pause again, or crucible resume.':'');
    troubles.unshift({text:said,since:pause.since});
  }
  return {troubles,troublesNote:fresh
    ?`${troubles.length?'As':'No trouble is known as'} of ${snapshot!.at}. ${unknownServices}`
    :`The dashboard ${snapshot?'last looked at '+snapshot.at:'has not looked yet'}, so whether something is wrong is not known. ${pause?'It starts again with crucible resume.':'Start it with crucible dashboard.'}`};
}
