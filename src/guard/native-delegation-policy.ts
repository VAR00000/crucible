import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {instructionRoot,type InstructionSnapshot} from '../contracts/engineering-skills.ts';

// Legacy assignments keep their original policy; installation updates cannot
// substitute new guidance for an assignment's captured instructions.
export function nativeDelegationPolicy(snapshot?:InstructionSnapshot):{exclusions:string[];content:string}|undefined{
  if(!snapshot)return;
  const root=instructionRoot(snapshot),path='roles/native-delegation-policy.json';
  const manifest=JSON.parse(readFileSync(join(root,'instructions.json'),'utf8'));
  if(!manifest.files.some((file:{path:string})=>file.path===path))return;
  const policy=JSON.parse(readFileSync(join(root,path),'utf8'));
  if(!Array.isArray(policy.exclusions)||!policy.exclusions.every((rule:unknown)=>typeof rule==='string'&&rule.trim())
    ||typeof policy.content!=='string'||!policy.content.trim())throw Error('Invalid captured native delegation policy');
  return policy;
}

export function nativeDelegationSystemMessage(snapshot?:InstructionSnapshot,current?:()=>InstructionSnapshot|undefined){
  const policy=nativeDelegationPolicy(snapshot);if(!policy&&!current)return;
  return {mode:'customize' as const,sections:{tool_instructions:{action:(content:string)=>{
    const selected=current?nativeDelegationPolicy(current()):policy;
    if(!selected)return content;
    const adapted=selected.exclusions.reduce((text,rule)=>text.split(rule).join(''),content);
    return adapted.includes(selected.content)?adapted:adapted+'\n\n'+selected.content;
  }}}};
}
