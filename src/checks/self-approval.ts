import type {CheckCommand} from '../project/project.ts';
import {describeCheckChanges,type ProjectStartGrant,type StartCheckPolicy} from './start-check-policy.ts';

/**
 * Self-approval (public #67): an identity with owner authority for a project re-approves its own stale start grant. The owner decided it
 * needs no further check, so nothing here refuses; this file only DESCRIBES what changed, for the action log and the owner's notice:
 * the checks removed or weakened (a removed check, a changed command, a lowered coverage or mutation limit, run conditions changed,
 * clean checks off, a bootstrap project) and the repository, target or worker permission changes.
 */
export function selfApprovalWeakening(approved:StartCheckPolicy,current:StartCheckPolicy):string[]{
  const lines:string[]=[];
  const after=new Map(current.checks.map(check=>[check.name,check]));
  for(const old of approved.checks){
    const check=after.get(old.name);
    if(!check){lines.push(`${old.name} removed`);continue;}
    if(JSON.stringify([old.executable,old.args??[]])!==JSON.stringify([check.executable,check.args??[]]))lines.push(`${old.name} command changed`);
    lines.push(...weakenedLimits(old,check));
    for(const key of ['kind','tier','verificationClass','environment','crossBaseInputs'] as const)
      if(JSON.stringify(old[key]??null)!==JSON.stringify(check[key]??null))lines.push(`${old.name} ${key} changed`);
    for(const key of ['runOnIntegration','runOnContribution'] as const)
      if(old[key]!==false&&check[key]===false)lines.push(`${old.name} ${key} turned off`);
  }
  if(approved.cleanChecks&&!current.cleanChecks)lines.push('clean checks turned off');
  if(!approved.bootstrap&&current.bootstrap)lines.push('project declared as bootstrap (no checks)');
  return lines;
}

function weakenedLimits(old:CheckCommand,check:CheckCommand):string[]{
  const lines:string[]=[];
  if(old.coverage){
    if(!check.coverage)lines.push(`${old.name} coverage removed`);
    else{
      for(const key of ['minLines','minBranches'] as const){
        const was=old.coverage[key],now=check.coverage[key];
        if(was!==undefined&&(now===undefined||now<was))lines.push(`${old.name} coverage ${key} ${was} -> ${now??'none'}`);
      }
      if(old.coverage.baseline!==undefined&&check.coverage.baseline===undefined)lines.push(`${old.name} coverage baseline removed`);
    }
  }
  if(old.property&&!check.property)lines.push(`${old.name} no longer a property test`);
  if(old.appEvidence){
    const was=old.appEvidence,now=check.appEvidence;
    if(!now)lines.push(`${old.name} capture removed`);
    else if(now.when==='matching'&&(was.when==='all'||was.paths?.some(path=>!now.paths?.includes(path))))
      lines.push(`${old.name} captures fewer tickets`);
  }
  if(old.mutation){
    if(!check.mutation)lines.push(`${old.name} mutation testing removed`);
    else if(check.mutation.maxSurvivors>old.mutation.maxSurvivors)
      lines.push(`${old.name} mutation maxSurvivors ${old.mutation.maxSurvivors} -> ${check.mutation.maxSurvivors}`);
  }
  return lines;
}

const commandText=(check:CheckCommand)=>[check.executable,...check.args??[]].join(' ');
export const checkCommandsText=(policy:StartCheckPolicy|undefined)=>
  policy?(policy.checks.length?policy.checks.map(check=>`${check.name}: ${commandText(check)}`).join('; '):'none'):'not recorded';

/** What the re-approval changes against the grant being replaced, for the log: weakened checks, other check changes and pins that moved. */
export function describeSelfApproval(grant:ProjectStartGrant,captured:ProjectStartGrant,approved:StartCheckPolicy|undefined):{weakened:string[];changes:string[]}{
  const pins=[grant.repo!==captured.repo?'repository':'',grant.target!==captured.target?'target':'',grant.permissionsHash!==captured.permissionsHash?'worker permissions':'']
    .filter(Boolean).map(item=>`${item} changed`);
  if(!approved||!captured.checkPolicy)return {weakened:[],changes:[...pins,...approved?[]:['the approved check commands were not recorded']]};
  return {weakened:selfApprovalWeakening(approved,captured.checkPolicy),changes:[...describeCheckChanges(approved,captured.checkPolicy),...pins]};
}
