import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {repositoryGit} from './affected-checks.ts';
import {fileURLToPath} from 'node:url';
import {ConfigurationRuleError} from '../platform/configuration-file-error.ts';
import type {CheckCommand} from '../contracts/project-types.ts';

export const leanCli=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'../lean-check-cli.ts':'../lean-check-cli.js',import.meta.url));
export const leanFields=['proof','theorems','conformance','sha256'];
export interface LeanSpec {
  kind:'lean';
  name:string;
  proof:string;
  theorems:string[];
  conformance:string;
  sha256:string;
}

function source(value:unknown,suffix:string){
  return typeof value==='string'&&value.endsWith(suffix)&&value.split('/').every(part=>/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(part)&&!part.endsWith('.'));
}

export function leanCommand(spec:LeanSpec):CheckCommand{
  if(Object.keys(spec).some(key=>!['name','kind',...leanFields].includes(key))||
    typeof spec.name!=='string'||!spec.name.trim()||!source(spec.proof,'.lean')||!source(spec.conformance,'.mjs')||
    typeof spec.sha256!=='string'||!/^[a-f0-9]{64}$/.test(spec.sha256)||
    !Array.isArray(spec.theorems)||!spec.theorems.length||new Set(spec.theorems).size!==spec.theorems.length||
    spec.theorems.some(name=>typeof name!=='string'||!/^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(name)))
    throw new ConfigurationRuleError('Lean checks require only name, kind, a relative .lean proof, unique theorems, a relative .mjs conformance script and a lowercase sha256 digest');
  return {name:spec.name,kind:'test',tier:'full',runOnIntegration:true,executable:process.execPath,args:[leanCli,JSON.stringify(spec)]};
}

const roleTexts={
  planner:'Lean 4 applies only where the project or owner requests it. For selective coverage, put each affected mission-critical invariant, assumptions, required theorem and production conformance test in acceptance. Across later changes preserve existing proofs. If the protected inputs or claim must change, have the owner review and commit the new baseline outside the ticket first. Start a fresh goal to capture it. Follow changesDecision for recorded decisions.',
  developer:'For a Lean 4 obligation, implement the agreed theorem for a new model. Preserve captured inputs. A revision needs an owner-approved baseline outside this ticket. Exercise production code against the model with conformance tests including rejected inputs. A new comparison with many possible inputs also takes random ones; leave a protected one as it is. Report the configured proof check and any coverage gap separately.',
  verifier:'For Lean 4 obligations compare theorem statements and assumptions with acceptance and the prior contract. Check for missing or weakened claims, vacuous premises, `sorry` and axioms beyond `propext`, `Classical.choice` and `Quot.sound` in dependencies. Assess production conformance separately from model proofs. A new or revised comparison with many possible inputs also needs random ones; for a protected one that lacks them, that is only a note.',
};

/** Lean instructions for a role, only when the project has a protected proof or the work asks for one: every other project's prompts stay as they are. */
export function leanRoleGuidance(role:keyof typeof roleTexts,checks:CheckCommand[],work:readonly string[],skills:string){
  if(!checks.some(check=>check.args[0]===leanCli)&&!work.some(text=>/\blean\b/i.test(text)))return '';
  const skill=join(skills,'lean-proof','SKILL.md');
  // An assignment captured before this skill keeps its original input.
  return existsSync(skill)?roleTexts[role]+' Read the lean-proof skill first: '+skill.replaceAll('\\','/')+'.':'';
}

export function leanGuidance({repo,target,checks}:{repo:string;target:string;checks:CheckCommand[]}){
  const proofs=checks.filter(check=>check.args[0]===leanCli).map(check=>{
    const spec:LeanSpec=JSON.parse(check.args[1]!);
    return {proof:spec.proof,theorems:spec.theorems,conformance:spec.conformance};
  });
  const guidance=proofs.length?'Protected Lean obligations: '+JSON.stringify(proofs):'';
  if(!proofs.length&&!existsSync(join(repo,'lean-toolchain')))return '';
  // Only committed paths on the planning target are hints. A hint never adds or removes a check.
  try{
    const tree=repositoryGit(repo)(['ls-tree','-rz','--name-only','--end-of-options',target]);
    const paths=tree.split('\0').filter(path=>path.endsWith('.lean')&&path.length<=180).slice(0,12);
    if(paths.length)return [guidance,'Tracked Lean sources (sample only, no additional requirements): '+JSON.stringify(paths)].filter(Boolean).join(' ');
  }catch{ /* The configured obligations still apply when the target is unavailable. */ }
  return guidance;
}
