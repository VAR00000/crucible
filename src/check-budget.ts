import {existsSync,readdirSync,readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';

/** A check's tier: `fast` (the default) is what a Developer runs while working; `full` holds slower integration tests. */
export type CheckTier='fast'|'full';
/** Per-tier time budget for one delivery's checks, in seconds. */
export interface CheckBudget {fastSeconds:number;fullSeconds:number}
export const DEFAULT_CHECK_BUDGET:CheckBudget={fastSeconds:120,fullSeconds:600};

export function parseCheckBudget(value:unknown):CheckBudget{
  const item=value as Record<string,unknown>;
  if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(key=>key!=='fastSeconds'&&key!=='fullSeconds')
    ||Object.values(item).some(seconds=>!Number.isSafeInteger(seconds)||(seconds as number)<1))
    throw Error('checkBudget must be {"fastSeconds":120,"fullSeconds":600} with positive whole seconds');
  return {...DEFAULT_CHECK_BUDGET,...item as Partial<CheckBudget>};
}

/** One retained Runner check execution of an outcome. */
export interface CheckRun {index:number;name?:string;tier?:CheckTier;integration:boolean;candidate?:string;base?:string;cwd?:string;checkWorkspace?:'clean'|'developer';exitCode?:number;runMs?:number;completedAt?:string}

const json=(path:string)=>{try{return statSync(path).size<1024*1024?JSON.parse(readFileSync(path,'utf8')):undefined;}catch{return;}};

/** Every check execution retained under an outcome directory (all repair rounds and the integration stage). */
export function checkRuns(outcome:string,depth=3):CheckRun[]{
  const runs:CheckRun[]=[];
  let entries;try{entries=readdirSync(outcome,{withFileTypes:true});}catch{return runs;}
  for(const entry of entries){
    if(!entry.isDirectory())continue;
    const path=join(outcome,entry.name),match=/^check-(\d+)(-integration)?(?:-(?:fixture|busy)-[\da-f-]+|-recheck)?$/.exec(entry.name);
    if(match){
      const spec=json(join(path,'invocation.json')),result=json(join(path,'result.json'));
      if(!result||result.failureCode||result.checkContention?.peers?.length)continue;
      const timing=result.verificationTiming,started=json(join(path,'started.json'));
      const admitted=json(join(path,'machine-admitted.json'));
      const startedAt=started?.id&&admitted?.id===started.id?admitted.startedAt:started?.startedAt;
      const runMs=Number.isFinite(timing?.runMs)?timing.runMs:Date.parse(result.completedAt)-Date.parse(startedAt);
      runs.push({index:Number(match[1]),integration:!!match[2],name:spec?.checkName,tier:spec?.checkTier,candidate:spec?.checkAdmission?.candidate,base:spec?.checkAdmission?.base,
        cwd:spec?.cwd,checkWorkspace:spec?.checkWorkspace,exitCode:result.exitCode,...(Number.isFinite(runMs)?{runMs}:{}),completedAt:result.completedAt});
    }else if(depth>0&&!existsSync(join(path,'.git')))runs.push(...checkRuns(path,depth-1));
  }
  return runs;
}

export interface CheckTiming {
  /** Seconds the passing checks of the delivered candidate took, per tier (absent when the tier has no check). */
  fast?:number; full?:number;
  over:string[];
  /** Checks that failed and then passed on the identical candidate and base, by name. */
  flaky:string[];
}

const duration=(seconds:number)=>{
  const whole=Math.round(seconds),minutes=Math.floor(whole/60),rest=whole%60;
  return minutes?`${minutes} min${rest?` ${rest} s`:''}`:`${whole} s`;
};
export {duration as formatDuration};

/** How long the delivered candidate's checks took per tier, which tier went over budget, and which checks were flaky. */
export function checkTiming(runs:CheckRun[],checks:readonly {name:string;tier?:CheckTier}[],budget:CheckBudget=DEFAULT_CHECK_BUDGET,delivered?:string):CheckTiming{
  const totals:{fast?:number;full?:number}={};
  // Bootstrap checks are first declared by the candidate and retained in the execution manifests.
  const declared=new Map(checks.entries());
  for(const run of runs)if(run.name)declared.set(run.index,{name:run.name,tier:run.tier});
  for(const [index,check] of declared){
    const passing=runs.filter(run=>run.index===index&&run.exitCode===0&&run.runMs!==undefined&&(!delivered||run.candidate===delivered));
    const chosen=passing.filter(run=>!run.integration).at(-1)??passing.at(-1);
    if(!chosen)continue;
    const tier=check.tier??'fast';
    totals[tier]=(totals[tier]??0)+chosen.runMs!/1000;
  }
  const over=(['fast','full'] as const).flatMap(tier=>{
    const seconds=totals[tier],limit=tier==='fast'?budget.fastSeconds:budget.fullSeconds;
    return seconds!==undefined&&seconds>limit?[`over budget: ${tier} checks ${duration(seconds)} (budget ${duration(limit)})`]:[];
  });
  const flaky=[...declared].flatMap(([index,check])=>{
    const same=new Map<string,Set<boolean>>();
    for(const run of runs)if(run.index===index&&run.candidate&&run.exitCode!==undefined){
      const key=run.candidate+':'+run.base,seen=same.get(key)??new Set();seen.add(run.exitCode===0);same.set(key,seen);
    }
    return [...same.values()].some(seen=>seen.size===2)?[check.name]:[];
  });
  return {...totals,over,flaky};
}

/** The warnings a delivery's ticket comment and the dashboard show; empty when the checks stayed in budget and stable. */
export function checkTimingNotes(timing:CheckTiming):string[]{
  return [...timing.over.map(item=>item[0]!.toUpperCase()+item.slice(1)+'.'),
    ...timing.flaky.map(name=>`Flaky check: \`${name}\` failed and then passed on the identical candidate.`)];
}

export function deliveryCheckNotes(outcome:string,project:{checks:readonly {name:string;tier?:CheckTier}[];checkBudget?:CheckBudget},commit:string):string[]{
  return checkTimingNotes(checkTiming(checkRuns(outcome),project.checks,project.checkBudget,commit));
}
