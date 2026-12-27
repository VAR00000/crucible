// The Versions table of the Usage report: how long tickets took on each Crucible version. No I/O, so that scripts/compare-versions.ts shows
// the same table for saved analyses.
import {compareReleaseVersions,releaseVersion} from '../contracts/release-version.ts';

/** What the comparison needs of a delivered ticket. Times are minutes. */
export interface VersionedDelivery {
  project:string; size:string; developer:string; verifier:string; /** Reasoning effort by role. */ effort:string;
  /** The version all its runs had, "Mixed" when an update came in between, or "Unknown". */ version:string;
  at:string; tokens:number|null; repairs:number; first:boolean|null;
  elapsed:number|null; owner:number; agent:number|null; /** The part of the agent time in which commands ran. */ commands:number|null; tests:number; waiting:number|null;
  /** Characters of its acceptance criteria. */ demand:number|null;
}
/** The effort of the roles whose work is compared, as in "developer high + verifier high". */
export const effortOf=(runs:{role:string;effort?:string|null}[])=>
  [...new Set(runs.filter(({role})=>role==='developer'||role==='verifier').map(({role,effort})=>role+' '+effort))].sort().join(' + ');
type Value=(ticket:VersionedDelivery)=>number|null;
export interface VersionChange {
  /** The earlier version it is compared with, and how many comparable tickets each side has. */
  version:string; count:number; earlier:number; enough:boolean;
  /** How many times as long, or as many tokens, as on the earlier version. Null with too few tickets. */
  time:number|null; tokens:number|null; demand:number|null;
  /** Set only when chance hardly explains the change of time. */
  clear?:'slower'|'faster';
  /** The part of the time that grew most, in minutes for a typical ticket. */
  grew?:{part:'commands'|'thinking'|'tests'|'waiting';minutes:number};
}

export const MIXED_VERSION='Mixed';
/** The change of time that is worth a word, and how sure it must be: about 1 in 100 comparisons of equal versions gets there by chance. */
const WORTH=1.25,SURE=2.6;
/** So many tickets of one kind settle a comparison. The newest count, because the work grows with the square of the number. */
const PLENTY=100;

const known=(value:number|null|undefined):value is number=>Number.isFinite(value);
function median(values:number[]):number|null {
  const sorted=[...values].sort((a,b)=>a-b),half=sorted.length/2;
  return !sorted.length?null:Number.isInteger(half)?(sorted[half-1]!+sorted[half]!)/2:sorted[Math.floor(half)]!;
}
const typical=(tickets:VersionedDelivery[],value:Value)=>median(tickets.map(value).filter(known));
/** What a ticket took without the time it waited for the owner. */
const working:Value=ticket=>ticket.elapsed==null?null:Math.max(0,ticket.elapsed-ticket.owner);
const thinking:Value=ticket=>ticket.agent==null||ticket.commands==null?null:Math.max(0,ticket.agent-ticket.commands);
const parts={commands:ticket=>ticket.commands,thinking,tests:ticket=>ticket.tests,waiting:ticket=>ticket.waiting} satisfies Record<string,Value>;
/** Only tickets of one project, size, models and effort are compared, or a week of harder work would look like a slower Crucible. */
const cohort=({project,size,developer,verifier,effort}:VersionedDelivery)=>
  [size,developer,verifier].includes('Unknown')?undefined:JSON.stringify([project,size,developer,verifier,effort]);

/** Every ticket against every comparable one of the earlier version. With too few of them it only counts. */
function compare(newer:VersionedDelivery[],older:VersionedDelivery[],value:Value,few:number) {
  const group=(list:VersionedDelivery[])=>Map.groupBy(list.filter(ticket=>known(value(ticket))),cohort),before=group(older),pairs:[number,number][]=[];
  const both=[...group(newer)].flatMap(([key,own])=>{const others=key===undefined?undefined:before.get(key);return others?[[own.slice(0,PLENTY),others.slice(0,PLENTY)] as const]:[];});
  const count=both.reduce((total,[own])=>total+own.length,0),earlier=both.reduce((total,[,others])=>total+others.length,0),enough=count>=few&&earlier>=few;
  if(!enough)return {count,earlier,enough,times:null,more:null,score:0};
  let above=0,variance=0;
  for(const [own,others] of both){
    const a=own.length,b=others.length;
    above-=a*b/2;variance+=a*b*(a+b+1)/12;
    for(const x of own)for(const y of others){
      const pair:[number,number]=[value(x)!,value(y)!];
      pairs.push(pair);
      above+=pair[0]>pair[1]?1:pair[0]===pair[1]?.5:0;
    }
  }
  return {count,earlier,enough,times:median(pairs.filter(([,y])=>y>0).map(([x,y])=>x/y)),more:median(pairs.map(([x,y])=>x-y)),
    /** The rank test of Mann and Whitney, over all groups of comparable tickets. */
    score:variance?above/Math.sqrt(variance):0};
}

function change(version:string,newer:VersionedDelivery[],older:VersionedDelivery[],few:number):VersionChange {
  const {count,earlier,enough,...time}=compare(newer,older,working,few),result:VersionChange={version,count,earlier,enough,time:time.times,tokens:null,demand:null};
  if(!enough)return result;
  result.tokens=compare(newer,older,ticket=>ticket.tokens,few).times;result.demand=compare(newer,older,ticket=>ticket.demand,few).times;
  if(time.times!=null&&Math.abs(time.score)>=SURE&&(time.times>=WORTH||time.times<=1/WORTH))result.clear=time.times>1?'slower':'faster';
  if(result.clear==='slower'){
    const grown=(Object.entries(parts) as [keyof typeof parts,Value][]).map(([part,value])=>({part,...compare(newer,older,value,few)}))
      .filter(({more})=>more!=null&&more>0).sort((a,b)=>b.more!-a.more!)[0];
    if(grown)result.grew={part:grown.part,minutes:grown.more!};
  }
  return result;
}

/** One row for each version, the newest first. Canaries count with the version they lead to. */
export function usageVersions(delivered:VersionedDelivery[],few:number) {
  const groups=Map.groupBy([...delivered].sort((a,b)=>a.at<b.at?1:a.at>b.at?-1:0),ticket=>ticket.version),names=[...groups.keys()].filter(name=>releaseVersion(name)).sort(compareReleaseVersions).reverse();
  const rows=names.map((version,index)=>{
    const list=groups.get(version)!,judged=list.filter(ticket=>ticket.first!=null),times=list.map(working).filter(known).sort((a,b)=>a-b);
    // The nearest earlier version with enough comparable tickets, else the nearest with any.
    let nearest:VersionChange|undefined;
    for(const name of names.slice(index+1)){
      const found=change(name,list,groups.get(name)!,few);
      if(found.enough){nearest=found;break;}
      if(found.count)nearest??=found;
    }
    return {version,count:list.length,few:times.length<few,time:median(times),slowest:times[Math.ceil(.9*times.length)-1]??null,
      commands:typical(list,ticket=>ticket.commands),thinking:typical(list,thinking),demand:typical(list,ticket=>ticket.demand),tokens:typical(list,ticket=>ticket.tokens),
      repairs:list.reduce((total,ticket)=>total+ticket.repairs,0)/list.length,first:judged.length?judged.filter(ticket=>ticket.first).length/judged.length:null,
      change:nearest??null};
  });
  return {rows,mixed:groups.get(MIXED_VERSION)?.length??0,unknown:groups.get('Unknown')?.length??0,few};
}
export type UsageVersions=ReturnType<typeof usageVersions>;

const names={commands:'commands that the agents ran',thinking:'the agents’ own thinking',tests:'checks',waiting:'waiting, such as for a usage limit or a free place'};
/** The newest version that can be compared, when it is clearly slower. It shows where to look and proves no cause. */
export function versionSignal({rows}:UsageVersions):{title:string;evidence:string}|undefined {
  const row=rows.find(({change:found})=>found?.enough),found=row?.change;
  if(found?.clear!=='slower')return;
  return {title:'Slower since '+row!.version,evidence:'Comparable tickets took '+found.time!.toFixed(1)+'× as long as on '+found.version+', '+found.count+' against '+found.earlier+' tickets.'+
    (found.grew?' Most of the extra time is '+names[found.grew.part]+'.':'')+
    (found.demand!=null&&found.demand>=WORTH?' The tickets also asked for more: their acceptance is '+found.demand.toFixed(1)+'× as long.':'')};
}
