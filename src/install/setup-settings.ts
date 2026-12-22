import {randomUUID} from 'node:crypto';
import {lstatSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {basename,dirname,join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {parseConfigurationJson} from '../platform/configuration-file-error.ts';
import {unpricedRoles} from '../checks/cost-budget.ts';
import {readProjectSetup,registeredProjects} from '../dashboard/dashboard-project.ts';
import {loadProject,parseCoverageSetting,PROJECT_FILE} from '../project/project.ts';
import {selectProject} from '../project/project-selection.ts';
import {samePath} from '../platform/path-identity.ts';
import {syncProjectRecord} from '../project/project-sync.ts';
import {projectTracker} from '../project/tracker.ts';
import {describeTrackerScope} from '../project/tracker-scope.ts';
import {inferAzureScope,trackerScopeFromSpec} from '../project/tracker-scope-inference.ts';

const declineStages=['remote','checks','architecture','decisions','tracker','models','budgets','registration','owner','chat','remoteWriters'];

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

export async function writeSetupSettings(state:string,selector:string|undefined,command:string,args:string[],
  options:ReadonlyMap<string,string>,checkCommand:string[]=[]){
  const {repo,file,registered}=selectProject(state,registeredProjects(state),selector);
  if(!file||basename(file)!==PROJECT_FILE||!samePath(dirname(file),repo)||!lstatSync(file).isFile())
    throw Error('Initialize the repository with its own crucible.json before saving setup settings.');
  const before=readFileSync(file,'utf8');
  loadProject(file,before,state,{allowEmptyChecks:command==='setup checks add'});
  const config=parseConfigurationJson(file,before);
  const decline=new Set<string>(config.setup?.declined??[]);
  let note:string|undefined;
  switch(command){
    case 'setup checks add': {
      const name=args[0]!,[executable,...checkArgs]=checkCommand;
      if(!name.trim()||!executable?.trim())throw Error('Provide a check name and executable.');
      const check={name,executable,args:checkArgs};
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
      if([goal,day].some(limit=>limit&&'usd' in budgetLimit(limit)))await assertPricedRoles(repo,file,registered);
      config.costBudgets={...config.costBudgets,...(goal?{goal:budgetLimit(goal)}:{}),...(day?{projectDay:budgetLimit(day)}:{})};
      decline.delete('budgets');
      break;
    }
    case 'setup decline': {
      const stage=args[0]!;
      if(!declineStages.includes(stage))throw Error('Choose a setup stage from '+declineStages.join(', ')+'.');
      decline.add(stage);
      break;
    }
    case 'setup intake': {
      const workflow=args[0]!;
      if(!['suggest','auto','skip'].includes(workflow))throw Error('Choose the intake workflow suggest, auto or skip.');
      config.intake={workflow};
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
  if(before!==after){
    const pending=join(dirname(file),'.'+PROJECT_FILE+'.'+randomUUID()+'.tmp');
    try{
      writeFileSync(pending,after,{flag:'wx',mode:lstatSync(file).mode});
      if(readFileSync(file,'utf8')!==before)throw Error('Project settings changed during setup. Read setup status and retry.');
      renameSync(pending,file);
    }finally{rmSync(pending,{force:true});}
  }
  // The dashboard, the tracker queue and the next goal read the stored record, so it follows the file (#78).
  // The file is saved: a record that cannot follow it is a warning with the fix, never a failed command.
  let synced:string[]|undefined,warning:string|undefined;
  if(registered&&config.id===registered.id){
    try{synced=syncProjectRecord(state,file,registered.id).fields;}
    catch(error){warning='Warning: the stored project record was not refreshed. '+(error as Error).message;}
  }
  return {file,note,synced,warning};
}

/** `crucible setup sync`: writes the project file's settings into the stored project record. */
export function syncSetupRecord(state:string,selector:string|undefined){
  const {file,registered}=selectProject(state,registeredProjects(state),selector);
  if(!file||!registered)throw Error('This project is not registered. Run crucible init to register it; the project file is already current.');
  return {file,fields:syncProjectRecord(state,file,registered.id).fields};
}
