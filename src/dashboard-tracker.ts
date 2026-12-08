import {join} from 'node:path';
import {FactoryStore} from './store.ts';
import {openTracker,projectTracker,ticketIdentity} from './tracker.ts';
import type {TicketLink} from './dashboard-model.ts';

export interface ProjectTrackerQueue {
  issues: (TicketLink & {identity:string;dependencies:string[];updatedAt?:string;priority?:[group:number,rank:string,number:string]})[];
  note?:string;
}

const unavailable:ProjectTrackerQueue={issues:[],note:'Could not read the tracker queue. Showing retained work.'};
const namedPriority:Record<string,number>={urgent:0,critical:0,high:1,medium:2,normal:2,low:3};

function priority(label:string):bigint|undefined {
  const value=label.trim().toLowerCase();
  const ranked=/^(?:p\s*|priority[\s:/_-]+p?\s*)(\d+)$/.exec(value);
  if(ranked)return BigInt(ranked[1]!);
  const named=/^priority[\s:/_-]+([a-z]+)$/.exec(value);
  const rank=named&&Object.hasOwn(namedPriority,named[1]!)?namedPriority[named[1]!]:undefined;
  return rank===undefined?undefined:BigInt(rank);
}

function compare(a:bigint,b:bigint){return a<b?-1:Number(a>b);}

export async function readProjectTrackerQueue(state:string,id:string,env:NodeJS.ProcessEnv=process.env,copiedState=false):Promise<ProjectTrackerQueue>{
  try{
    const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true,copiedState});
    let project;
    try{project=store.project(id);}finally{store.close();}
    const tracker=openTracker(projectTracker(project),project.repo,env);
    if(!tracker)return {issues:[]};
    const result=await tracker.listOpen();
    if(!result.ok)return unavailable;
    const seen=new Set<string>();
    const ranked=result.value.flatMap(({ref,title,body='',labels=[],updatedAt})=>{
      const identity=ticketIdentity(tracker,ref);
      if(!identity||seen.has(identity))return [];
      seen.add(identity);
      const number=BigInt(ref.id);
      const explicit=labels.map(priority).filter(rank=>rank!==undefined).sort(compare)[0];
      const position=/\bQueue position\s+(0*[1-9]\d*)(?![\w-]|\.\d)/i.exec(body)?.[1];
      const group=explicit!==undefined?0:position?1:2;
      const rank=explicit??(position?BigInt(position):number);
      const dependencies=[...body.matchAll(/\bDepends on\s+#(0*[1-9]\d*)(?![\w-]|\.\d)/gi)].flatMap(([,dependency])=>{
        const target=tracker.parseRef('#'+dependency);
        const key=target&&ticketIdentity(tracker,target);
        return key&&key!==identity?[key]:[];
      });
      const issue={identity,title,url:ref.url,label:(ref.tracker==='github'?'#':'AB#')+ref.id,dependencies:[...new Set(dependencies)],
        ...(updatedAt&&Number.isFinite(Date.parse(updatedAt))?{updatedAt}:{})};
      return [{group,rank,number,issue:{...issue,priority:[group,String(rank),String(number)] as [number,string,string]}}];
    });
    ranked.sort((a,b)=>a.group-b.group||compare(a.rank,b.rank)||compare(a.number,b.number));
    return {issues:ranked.map(entry=>entry.issue)};
  }catch{return unavailable;}
}
