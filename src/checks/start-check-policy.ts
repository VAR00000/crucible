import {createHash} from 'node:crypto';
import type {CheckCommand} from '../project/project.ts';

export interface ProjectStartGrant {
  project:string;
  repo:string;
  target:string;
  checksHash:string;
  permissionsHash:string;
  /** One hash for each thing the permissions hash covers, so a later difference can name what changed. Absent on older grants. */
  permissionParts?:Record<string,string>;
  /** Set when the project was a bootstrap repository (no checks yet) at approval: its own setup ticket may then declare them (#42). */
  bootstrap?:true;
  /** Hash of the check settings other than the commands (clean checks, timeout, budget), so a carry-over cannot hide a changed policy. */
  checksSettings?:string;
  /** The approved check policy the checks hash covers, so a later difference can name the changed check (#52). Absent on older grants. */
  checkPolicy?:StartCheckPolicy;
  /** Earlier checks hashes this grant replaced by carrying bootstrap checks over; goals admitted under them stay admitted. */
  carried?:string[];
}

/** Exactly what the checks hash covers. */
export interface StartCheckPolicy {checks:CheckCommand[];bootstrap?:true;cleanChecks:boolean;timeout:number;checkBudget?:unknown}

export function contentHash(content:unknown):string {
  const json=JSON.stringify(content,(_key,value:unknown)=>{
    if(!value||typeof value!=='object'||Array.isArray(value))return value;
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,(value as Record<string,unknown>)[key]]));
  });
  return createHash('sha256').update(json).digest('hex');
}

const commandText=(check:CheckCommand)=>[check.executable,...check.args??[]].join(' ');
export const listChecks=(checks:CheckCommand[])=>checks.length?checks.map(check=>`${check.name} (${commandText(check)})`).join(', '):'none';

/** Names each difference between the approved and the current check policy, e.g. `lint added (npm run lint)`. */
export function describeCheckChanges(approved:StartCheckPolicy,current:StartCheckPolicy):string[]{
  const lines:string[]=[];
  const before=new Map(approved.checks.map(check=>[check.name,check]));
  const after=new Map(current.checks.map(check=>[check.name,check]));
  for(const [name,check] of after){
    const old=before.get(name);
    if(!old){lines.push(`${name} added (${commandText(check)})`);continue;}
    if(commandText(old)!==commandText(check))lines.push(`${name} command ${commandText(old)} -> ${commandText(check)}`);
    const {executable:_a,args:_b,...oldRest}=old,{executable:_c,args:_d,...rest}=check;
    if(contentHash(oldRest)!==contentHash(rest))lines.push(`${name} settings changed`);
  }
  for(const name of before.keys())if(!after.has(name))lines.push(`${name} removed`);
  if(approved.timeout!==current.timeout)lines.push(`timeout ${approved.timeout} -> ${current.timeout}`);
  if(approved.cleanChecks!==current.cleanChecks)lines.push(`clean checks ${approved.cleanChecks} -> ${current.cleanChecks}`);
  if(contentHash(approved.checkBudget??null)!==contentHash(current.checkBudget??null))lines.push('check budget changed');
  if(!!approved.bootstrap!==!!current.bootstrap)lines.push(current.bootstrap?'bootstrap declared':'bootstrap ended');
  return lines;
}
