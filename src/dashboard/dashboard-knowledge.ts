import {Worker} from 'node:worker_threads';
import {registeredProjects} from './dashboard-project.ts';
import {readProjectRulesSettled} from './dashboard-rules-data.ts';
import type {DashboardView} from './dashboard-model.ts';
import type {Graph} from '../checks/knowledge.ts';

const pending=new Map<string,Promise<Graph>>();
/** Keep synchronous Git and Markdown processing off the dashboard's request loop. */
function scan(repo:string,target:string,revision?:string,base?:string,paths?:string[]){
  const key=JSON.stringify([repo,target,revision,base,paths]);
  const previous=pending.get(key);
  if(previous!==undefined)return previous;
  const result=new Promise<Graph>((resolve,reject)=>{
    const worker=new Worker(new URL(import.meta.url.endsWith('.ts')?'./knowledge-worker.ts':'./knowledge-worker.js',import.meta.url),
      {workerData:{repo,target,revision,base,paths}});
    const timer=setTimeout(()=>{void worker.terminate();reject(Error('Knowledge read timed out.'));},30000);
    worker.once('message',resolve);
    worker.once('error',reject);
    worker.once('exit',()=>{clearTimeout(timer);reject(Error('No graph returned.'));});
  }).finally(()=>pending.delete(key));
  pending.set(key,result);
  return result;
}
export async function dashboardKnowledge(state:string,id:string,preview:boolean,view?:DashboardView,{revision,base,goal,ticket}:{revision?:string;base?:string;goal?:string;ticket?:string}={}){
  const project=registeredProjects(state,preview).find(p=>p.id===id);
  if(!project)throw Error('Missing project.');
  let paths:string[]|undefined;
  if(goal||ticket){
    if(!view||!goal||!ticket||revision||base)throw Error('Invalid ticket comparison.');
    const record=[...view.running,...view.needsYou,...view.history,...view.recent,...view.drafts]
      .find(g=>g.id===goal&&g.project===id)?.outcomes.find(o=>o.key===ticket)?.knowledge;
    if(!record)throw Error('Ticket scope unavailable.');
    ({paths,revision,base}=record);
  }
  const graph=await scan(project.repo,project.target,revision,base,paths);
  const evidence:Record<string,{name:string;result:'passed'|'failed';on:string}[]>={};
  if(view&&!revision&&!base&&!ticket){
    const rules=await readProjectRulesSettled({project,view}).catch(()=>undefined);
    if(rules&&'areas' in rules)for(const area of rules.areas)for(const rule of area.rules){
      evidence[rule.name]=rule.bindings.flatMap(b=>b.lastRun?[{name:b.name,result:b.lastRun.result,on:b.lastRun.on}]:[]);
    }
  }
  return {...graph,target:project.target,evidence};
}
