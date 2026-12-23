import {createHash} from 'node:crypto';
import {dirname,join} from 'node:path';
import {DeliveryPolicyChanged,GitDelivery} from '../project/git.ts';
import {changeImpact} from '../checks/change-impact.ts';
import {LEGACY_PROJECT_FILE,loadProject,missingChecks,PROJECT_FILE,projectCheckInvocations,projectFileName,requiredProjectChecks} from '../project/project.ts';
import {invocationTimeouts} from '../platform/timeouts.ts';
import {affectedChecksForCandidate} from '../project/startup.ts';
import {verificationPolicyHash} from '../checks/verification-policy.ts';
import {LESSONS_FILE,lessonScopeChange,lessonsOverCap} from '../checks/lessons.ts';

// Every project uses one policy: its configured commands, a Git sanity check and independent review.
export async function preparePolicy(author,candidate,base,project,verificationSlot,admitChecks,retainedPolicyHash,bindWorkspace=true){
  try{
    if(!project.checks.length&&!project.bootstrap)throw Error(missingChecks);
    const git=new GitDelivery();
    if(await git.candidate(author.cwd)!==candidate)throw Error('Candidate changed before policy capture');
    if(project.delivery){
      // Only a changed policy file is the Developer's to repair. A redirected branch or a Git failure stops here.
      try{await git.checkDelivery(project,candidate);}
      catch(error){if(error instanceof DeliveryPolicyChanged)return {repairRequired:true,finding:error.message};throw error;}
    }
    let effective;
    if(project.bootstrap){
      const declared=await bootstrapChecks(git,author.cwd,candidate,project);
      if(typeof declared==='string')return {repairRequired:true,finding:declared};
      effective=declared;
    }else effective=retainedPolicyHash===true||retainedPolicyHash===verificationPolicyHash(project)?project:
      await affectedChecksForCandidate(project,author.cwd,base,candidate,git);
    const timeouts=invocationTimeouts(effective),policyHash=verificationPolicyHash(effective);
    const impact=await changeImpact(git,author.cwd,base,candidate);
    const scheduled=verificationSlot?{verificationSlot:true}:{};
    const required=requiredProjectChecks(effective,admitChecks==='contribution');
    const ciChecks=admitChecks==='contribution'?[]:project.ciChecks??[];
    if(ciChecks.length&&!required.length)throw Error('A CI check requires at least one local check');
    scheduled.reuseOnIntegration=required.map(check=>check.tier!=='full'&&!check.runOnIntegration);
    // Keep the CAS and receipt base at the branch tip. Affected checks and coverage compare the full feature.
    const delivery=admitChecks==='target'?project.delivery:undefined;
    const target={repo:project.repo,target:project.target,...(delivery?{delivery}:{})};
    const checkAdmission=admitChecks?{candidate,base,...(admitChecks==='target'?{target}:{})}:undefined;
    const checkImpact=delivery&&delivery.base!==base?await changeImpact(git,author.cwd,delivery.base,candidate):impact;
    const checkOwner=effective===project?author:{...author,id:author.id+'-affected',directory:join(author.directory,'affected-checks')};
    const workspace=bindWorkspace&&admitChecks?(effective.cleanChecks===false?'developer':'clean'):undefined;
    // Check receipts use this logical path. Execution gets a fresh checkout beside it.
    const cwd=workspace==='clean'?join(process.env.HERDR_TEMPORAL_FACTORY_STATE??dirname(author.directory),'c',
      createHash('sha256').update(author.cwd).digest('hex').slice(0,24)):author.cwd;
    const checks=projectCheckInvocations({...checkOwner,cwd},required,timeouts.check,verificationSlot,checkAdmission,policyHash,project.repo,
      [...new Set(checkImpact.files.flatMap(file=>file.previousPath?[file.previousPath,file.path]:[file.path]))])
      .map(spec=>workspace?{...spec,checkWorkspace:workspace}:spec);
    const conflicts=await leftoverConflictMarkers(git,author.cwd,base,candidate);
    if(conflicts)return {checks,impact,policyHash,repairRequired:true,finding:`Candidate contains leftover Git conflict markers:\n${conflicts}`};
    // The project lessons file is read in full by every role, so its cap is enforced like a check.
    const lessonChange=impact.files.find(file=>file.path===LESSONS_FILE);
    if(lessonChange){
      const lessons=await git.commandRaw(author.cwd,'show',`${candidate}:${LESSONS_FILE}`).catch(()=>undefined);
      const over=lessonsOverCap(lessons);
      if(over)return {checks,impact,policyHash,repairRequired:true,finding:over};
      if(lessons!==undefined&&/^[AM]$/.test(lessonChange.status)){
        const diff=await git.command(author.cwd,'diff','--no-ext-diff','--no-textconv','--no-color','--no-renames',
          '--diff-algorithm=myers','--output-indicator-new=+','--unified=0',base,candidate,'--',LESSONS_FILE);
        const modeChanged=/^(?:old mode |new file mode (?!100644$)|Binary files )/m.test(diff);
        if(!modeChanged&&lessonScopeChange(diff))scheduled.lessonScopeExempt=true;
      }
    }
    return {checks,impact,policyHash,...scheduled,...(ciChecks.length?{ciChecks}:{})};
  }catch(error){return {finding:`Project policy is unresolved: ${error.message}`};}
}

// Whitespace style belongs to the project's own checks; only unresolved merges block here.
async function leftoverConflictMarkers(git,workspace,base,candidate){
  try{await git.command(workspace,'diff','--check',base,candidate,'--');return '';}
  catch(error){
    if(typeof error.stdout!=='string')throw error;
    return error.stdout.split(/\r?\n/).filter(line=>/leftover conflict marker/.test(line)).join('\n');
  }
}

// A bootstrap repository has no checks yet: its first candidate declares them in its own crucible.json (herdr-factory.json
// in a repository set up before the rename), and that delivery runs exactly those. Anything else is a finding for the Developer.
export async function bootstrapChecks(git,workspace,candidate,project){
  let file,text;
  for(const name of [PROJECT_FILE,LEGACY_PROJECT_FILE]){
    try{text=await git.command(workspace,'show',`${candidate}:${name}`);file=name;break;}catch{/* Try the former name. */}
  }
  if(file===undefined){file=projectFileName(project.repo);return `Bootstrap: the candidate has no ${file}; declare the project's real check commands under \`checks\` there.`;}
  try{
    const declared=loadProject(join(project.repo,file),text);
    if(declared.bootstrap)throw Error('`checks` is still empty');
    if(declared.ciChecks?.length)throw Error('Complete bootstrap with local checks before enabling remote CI in the project configuration');
    const {bootstrap:_bootstrap,...rest}=project;
    return {...rest,checks:declared.checks};
  }catch(error){
    return `Bootstrap: ${file} in the candidate must declare the project's real check commands under \`checks\` and drop \`bootstrap\`: ${error.message}`;
  }
}
