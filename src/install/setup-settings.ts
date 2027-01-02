import {randomUUID} from 'node:crypto';
import {existsSync,lstatSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {parseConfigurationJson} from '../platform/configuration-file-error.ts';
import {CostLedger,costLedgerFile,normalizedCostState,unpricedRoles} from '../checks/cost-budget.ts';
import {readProjectSetup,registeredProjects} from '../dashboard/dashboard-project.ts';
import {loadProject,parseCoverageSetting,parseReviewers,PROJECT_FILE,unknownSettingWarnings,type Project} from '../project/project.ts';
import {GitDelivery} from '../project/git.ts';
import {declineAliases,features} from '../project/recommendations.ts';
import {selectProject} from '../project/project-selection.ts';
import {canonicalPath,samePath} from '../platform/path-identity.ts';
import {repositoryKey} from '../platform/repository-folder.ts';
import {withFileLock} from '../platform/file-lock.ts';
import {declinePersonally,personalStages} from '../project/personal-choices.ts';
import {rememberProjectFile} from '../project/project-file.ts';
import {projectFromFile,syncProjectRecord} from '../project/project-sync.ts';
import {localProjectGit} from '../project/project-setup-findings.ts';
import {missingProjectFolder,ProjectFolderMismatch,ticketWorktree} from '../state/project-identity.ts';
import {sameRepository} from '../state/repository-ownership.ts';
import {FactoryStore} from '../store.ts';
import {removalGoals} from './project-removal.ts';
import {projectTracker} from '../project/tracker.ts';
import {describeTrackerScope} from '../project/tracker-scope.ts';
import {inferAzureScope,trackerScopeFromSpec} from '../project/tracker-scope-inference.ts';

const declineStages=['remote','checks','architecture','decisions','tracker','models','budgets','registration','owner','chat','remoteWriters'];
/** Also every feature on the Recommendations page. */
const declinable=[...new Set([...declineStages,...features.map(({id})=>id)])];

function budgetLimit(value:string){
  if(/^usd:\d+(?:\.\d+)?$/.test(value))return {usd:Number(value.slice(4))};
  if(/^\d+$/.test(value))return {tokens:Number(value)};
  throw Error('Provide the limit as a token count or usd:amount.');
}

/** A dollar limit is saved only when every configured role's model has a price, so the limit can count all spend. */
async function assertPricedRoles(repo:string,file:string,registered:Parameters<typeof readProjectSetup>[2]){
  const {roles,roleProblems,modelsProblem,prices}=await readProjectSetup(repo,file,registered);
  if(modelsProblem||roleProblems.length||!roles.length)
    throw Error('A dollar limit needs readable model selections. Fix them in setup status, or use a token limit.');
  const unpriced=[...new Set(unpricedRoles(roles,prices).map(role=>role.backend+' '+role.model))];
  if(unpriced.length)throw Error('Crucible has no price for '+unpriced.join(', ')+', so a dollar limit could not count that spend. '+
    'Use a token limit, or add the model to costBudgets.prices in the global config.');
}

/** An identity without owner authority sets a limit where none applies. Changing one could let it spend more than the owner allowed. */
async function assertFirstLimit(repo:string,file:string,registered:Parameters<typeof readProjectSetup>[2],goal:boolean,day:boolean){
  const {budgets,budgetsProblem}=await readProjectSetup(repo,file,registered);
  if(budgetsProblem)throw Error('The spending limits could not be read: '+budgetsProblem);
  const current=[goal&&budgets.goal?'per goal':'',day&&budgets.projectDay?'per day':''].filter(Boolean);
  if(current.length)throw Error(`This project already has a spending limit ${current.join(' and ')}. Changing one needs owner authority for the project. `+
    'The owner runs the same command without --as in their own terminal.');
}

/** The project file changed after this command read it. */
class SettingsMoved extends Error{}

/**
 * Applies one setup command to the project file as it is now. When another command or the owner saves the file meanwhile, the command starts
 * again from that newer text, so neither change is lost.
 */
export async function writeSetupSettings(...command:Parameters<typeof applySetup>):ReturnType<typeof applySetup>{
  for(let attempt=1;;attempt++){
    try{return await applySetup(...command);}
    catch(error){
      if(!(error instanceof SettingsMoved))throw error;
      if(attempt===10)throw Error('The project settings kept changing during setup, so this command saved nothing. Wait until the other changes are done, then run it again.');
    }
  }
}

async function applySetup(state:string,selector:string|undefined,command:string,args:string[],
  options:ReadonlyMap<string,string>,checkCommand:string[]=[],firstLimit?:boolean):Promise<{file:string;note?:string;synced?:string[];warning?:string;kept?:boolean;personal?:true}>{
  const {repo,file,registered,taken}=selectProject(state,registeredProjects(state),selector);
  if(!file||basename(file)!==PROJECT_FILE||!samePath(dirname(file),repo)||!lstatSync(file).isFile())
    throw Error('Initialize the repository with its own crucible.json before saving setup settings.');
  const before=readFileSync(file,'utf8');
  if(command==='setup decline'&&personalStages.includes(declineAliases[args[0]!]??args[0]!)){
    const id=registered?.id??loadProject(file,before,state,{allowEmptyChecks:true}).id;
    await declinePersonally(state,id,declineAliases[args[0]!]??args[0]!);
    return {file,personal:true,note:`Saved your answer for project ${id} on this computer. ${PROJECT_FILE} is unchanged, because this choice is yours and not the team's.`};
  }
  loadProject(file,before,state,{allowEmptyChecks:command==='setup checks add'});
  const config=parseConfigurationJson(file,before);
  const decline=new Set<string>(config.setup?.declined??[]);
  let note:string|undefined;
  switch(command){
    case 'setup checks add': {
      const name=args[0]!,[executable,...checkArgs]=checkCommand;
      if(!name.trim()||!executable?.trim())throw Error('Provide a check name and executable.');
      const check={name,...(options.has('property')?{kind:'property'}:{}),executable,args:checkArgs};
      const existing=config.checks.find((entry:{name:string})=>entry.name===name);
      if(existing&&!isDeepStrictEqual(existing,check))throw Error('A different check already uses that name.');
      if(!existing)config.checks.push(check);
      delete config.bootstrap;
      decline.delete('checks');
      break;
    }
    case 'setup coverage': {
      const [executable,...coverageArgs]=checkCommand;
      const percent=(name:string)=>{
        const value=options.get(name);
        if(value===undefined)return undefined;
        if(!/^\d+(?:\.\d+)?$/.test(value)||Number(value)>100)throw Error(`--${name} must be a percentage from 0 to 100.`);
        return Number(value);
      };
      const minLines=percent('min-lines'),minBranches=percent('min-branches'),baseline=options.get('baseline');
      config.coverage=parseCoverageSetting({executable,args:coverageArgs,report:options.get('report'),
        ...(minLines===undefined?{}:{minLines}),...(minBranches===undefined?{}:{minBranches}),...(baseline===undefined?{}:{baseline})});
      break;
    }
    case 'setup budget': {
      const goal=options.get('goal'),day=options.get('day');
      if(firstLimit)await assertFirstLimit(repo,file,registered,goal!==undefined,day!==undefined);
      if([goal,day].some(limit=>limit&&'usd' in budgetLimit(limit)))await assertPricedRoles(repo,file,registered);
      config.costBudgets={...config.costBudgets,...(goal?{goal:budgetLimit(goal)}:{}),...(day?{projectDay:budgetLimit(day)}:{})};
      decline.delete('budgets');
      break;
    }
    case 'setup decline': {
      if(!declinable.includes(args[0]!))throw Error('Choose a setup stage or feature from '+declinable.join(', ')+'.');
      // A feature with an older setup stage is stored under that one name.
      decline.add(declineAliases[args[0]!]??args[0]!);
      break;
    }
    case 'setup intake': {
      const workflow=args[0]!;
      if(!['suggest','auto','skip'].includes(workflow))throw Error('Choose the intake workflow suggest, auto or skip.');
      config.intake={workflow};
      break;
    }
    case 'setup reviewers': {
      const names=args.flatMap(name=>name.split(',')).map(name=>name.trim().replace(/^@/,'')).filter(Boolean),none=names.length===1&&names[0]!.toLowerCase()==='none';
      if(!names.length)throw Error('Name the reviewers, or none.');
      if(none)delete config.reviewers;
      else config.reviewers=parseReviewers(names);
      note=none?'Nobody is asked for a review.':`Crucible asks ${config.reviewers.join(', ')} for a review of every pull request of a delivery, once it is open and no draft.`;
      break;
    }
    case 'setup tracker scope': {
      // #79: the part of a shared Azure DevOps project that is this repository's queue. `infer` reads the repository's linked work items.
      const tracker=projectTracker({repo,tracker:config.tracker});
      if(tracker.type!=='azure-devops')throw Error('A tracker scope applies only to an Azure DevOps tracker; this project\'s tracker is '+tracker.type+'.');
      let scope;
      if(args[0]==='infer'){
        const inferred=await inferAzureScope(tracker,repo,process.env,{progress:line=>process.stderr.write(line+'\n')});
        if(!inferred.ok)throw Error('Crucible could not infer a scope: '+inferred.reason+' Give one as parent:<id>, area:<path>, tag:<tag> or query:<id>.');
        scope=inferred.value;
      }else scope=trackerScopeFromSpec(args[0]!);
      config.tracker={...tracker,scope};
      note='The tracker queue lists '+describeTrackerScope(scope)+', plus the work items Crucible files or binds.';
      decline.delete('tracker');
      break;
    }
    case 'setup tracker none':
      config.tracker={type:'none'};
      decline.delete('tracker');
      break;
    default: throw Error('Unknown project setup command.');
  }
  if(decline.size||config.setup?.declined!==undefined)config.setup={...config.setup,declined:[...decline]};
  const after=JSON.stringify(config,null,2)+'\n';
  loadProject(file,after,state);
  // One setup command at a time writes the file, its note in the Git directory and the stored record, also across processes.
  return withFileLock(join(state,'locks','setup-settings'),async()=>{
    const unchanged=()=>{if(readFileSync(file,'utf8')!==before)throw new SettingsMoved();};
    unchanged();
    let kept=false;
    if(before!==after){
      const pending=join(dirname(file),'.'+PROJECT_FILE+'.'+randomUUID()+'.tmp');
      try{
        writeFileSync(pending,after,{flag:'wx',mode:lstatSync(file).mode});
        // Saving asks Git several things first, and the owner can save the file in that time.
        kept=await new GitDelivery().saveSettings(file,after,()=>{unchanged();renameSync(pending,file);});
      }finally{rmSync(pending,{force:true});}
    }
    // The dashboard, the tracker queue and the next goal read the stored record, so it follows the file (#78).
    // The file is saved: a record that cannot follow it is a warning with the fix, never a failed command.
    let synced:string[]|undefined,warning:string|undefined;
    if(registered&&config.id===registered.id){
      try{synced=syncProjectRecord(state,file,registered.id).fields;}
      catch(error){warning='Warning: the stored project record was not refreshed. '+(error as Error).message;}
    }else if(taken&&!sameRepository(taken.repo,repo))warning='Warning: '+new ProjectFolderMismatch(taken,{id:taken.id,repo}).message;
    return {file,note,synced,warning,kept};
  });
}

/** `crucible setup sync`: writes the project file's settings into the stored project record, and moves the record after its folder. */
export async function syncSetupRecord(state:string,selector:string|undefined):Promise<{file:string;fields:string[];moved?:{id:string;from:string;to:string};warnings?:string[]}>{
  const projects=registeredProjects(state),selected=selectProject(state,projects,selector);
  const missing=selected.registered&&missingProjectFolder(selected.registered);
  // The project's ID names the folder that is gone; run in the new folder, it means this one.
  const {file,registered,taken}=missing?selectProject(state,projects):selected;
  if(file&&taken&&(!missing||taken.id===selected.registered!.id))return {file,fields:[],moved:await moveProjectFolder(state,file,taken)};
  if(missing)throw Error(missing);
  if(!file||!registered)throw Error('This project is not registered. Run crucible init to register it; the project file is already current.');
  // Under the lock of the setup commands, or the record could end up older than the file.
  const {fields}=await withFileLock(join(state,'locks','setup-settings'),async()=>syncProjectRecord(state,file,registered.id));
  return {file,fields,warnings:unknownSettingWarnings(parseConfigurationJson(file,readFileSync(file,'utf8')))};
}

/** What was spent today on a repository counts for its daily limit under its new path too (#1447). */
function moveSpend(state:string,from:string,to:string,goals:string[]){
  const file=costLedgerFile(state);
  if(!existsSync(file))return;
  const ledger=new CostLedger(file);
  // The goals also know the folder when the project was registered under a link to it, which leads nowhere now. A folder that still exists was not moved.
  try{
    for(const old of new Set([canonicalPath(from),...ledger.repositories(normalizedCostState(state),goals)]))
      if(!existsSync(old))ledger.moveRepository(old,repositoryKey(to));
  }finally{ledger.close();}
}

/**
 * Follows a project whose folder was renamed or moved (#1045): the old folder is gone and this one holds its project file and its Git
 * directory. A goal that has not finished works in the old place, so it stops the move.
 */
async function moveProjectFolder(state:string,file:string,registered:Project){
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{
    const project=projectFromFile(state,file,registered),from=registered.repo,mismatch=new ProjectFolderMismatch(registered,project);
    if(project.target!==registered.target)throw Error(`The project file also changes the target (${registered.target} -> ${project.target}). `+
      `Restore "target": "${registered.target}", run crucible setup sync, then change the target.`);
    if(ticketWorktree(state,project.repo))throw Error(`${project.repo} is a worktree of one of Crucible's tickets. Run this in the project's own folder.`);
    if(sameRepository(from,project.repo))store.registerProject(project);
    else{
      if(!mismatch.moved)throw mismatch;
      // An earlier ID of the same folder, such as the one it had for another target, moves along.
      const intakes=store.projects().filter(item=>samePath(item.repo,from)).flatMap(item=>store.intakes(item.id));
      // The renamed folder brings its Git directory, which holds the route that every goal is accepted with, before anything runs. A second
      // clone has none or its own, and the registered folder can be gone for a while only, such as on a drive that is not connected.
      const used=intakes.flatMap(({temporalAdmission,temporalTurn})=>[temporalAdmission,temporalTurn]).filter(item=>item!==undefined);
      const routes=[...used.map(item=>item.routeAttempt),...intakes.flatMap(({repositoryRoute})=>repositoryRoute??[])];
      const route=store.temporalRouteForRepository(project.repo);
      // Requests from before that record: the route must be this state's, and no other project may have made it.
      const unrecorded=!routes.length&&!store.projects().some(item=>repositoryKey(item.repo)===repositoryKey(project.repo));
      const recorded=store.temporalRoutes(project.repo),known=routes.some(attempt=>attempt!==undefined&&recorded.has(attempt));
      if(intakes.length&&!known&&!(route&&(unrecorded||routes.includes(undefined))))
        throw Error(`Crucible cannot tell that ${project.repo} is the folder of project ${project.id} that was at ${from}: its Git directory has no record of the project's goals, as in a second copy or another repository. `+
          `If it is that folder, give it its old name back, make a request there, and rename it again. If ${from} is only out of reach, such as on a drive that is not connected, bring it back. If it is gone for good, run crucible project remove ${project.id}, then crucible init here. `+
          `If ${project.repo} is a different project, give it an "id" of its own in its project file and run crucible init there.`);
      // A goal that a linked worktree or the main folder still holds goes on there.
      const here=intakes.filter(({temporalProject})=>!temporalProject||samePath(temporalProject.repo,from));
      const open=(await removalGoals(store,here)).filter(goal=>!['finished','draft'].includes(goal.state));
      if(open.length)throw Error(`Project ${project.id} has goals that are not finished and work in ${from}. Rename the folder back, let them finish or end them, then rename it again:\n`+
        open.map(goal=>`  ${goal.id} is ${goal.state}: ${goal.end}`).join('\n'));
      store.moveProjects(project,()=>moveSpend(state,from,project.repo,here.map(intake=>intake.id)));
      // Finished tickets can still have worktrees, which know the repository by its old path.
      localProjectGit(project.repo,'worktree','repair');
    }
    rememberProjectFile(state,project.id,file);
    return {id:project.id,from,to:project.repo};
  }finally{store.close();}
}
