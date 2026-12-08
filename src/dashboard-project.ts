import {readFileSync} from 'node:fs';
import {join,win32} from 'node:path';
import {describeBackendConfiguration,readTriageAutoApply,resolveNarrowingRounds} from './backend-config.ts';
import {configurationFileProblem,parseConfigurationJson} from './configuration-file-error.ts';
import {modelSelection} from './copilot-session.ts';
import {normalizedCostState,readCostLedger} from './cost-budget.ts';
import {projectFile} from './dashboard-actions.ts';
import {DEFAULT_MAX_REPAIR_ROUNDS} from './loop-controller.ts';
import {loadProject} from './project.ts';
import {projectSetupFiles,projectSetupFindings} from './project-setup-findings.ts';
import {FactoryStore} from './store.ts';
import {parseTrackerConfig,projectTracker} from './tracker.ts';

function displayTracker(tracker:ReturnType<typeof projectTracker>){
  if(tracker.type!=='azure-devops')return tracker;
  try{
    const url=new URL(tracker.organization);
    return {...tracker,organization:url.origin+url.pathname};
  }catch{return {...tracker,organization:undefined};}
}

export async function readDashboardProject(state:string,id:string,{copiedState=false,at=new Date().toISOString(),
  localAppData=process.env.LOCALAPPDATA??'.'}={}){
  const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true,copiedState});
  let registered;
  try{registered=store.project(id);}finally{store.close();}
  const file=projectFile(state,registered);
  const listing=await projectSetupFiles(registered.repo);
  const inputs:Parameters<typeof projectSetupFindings>[0]={repo:registered.repo,checks:file?[]:registered.checks,
    tracker:file?undefined:registered.tracker};
  let readiness;
  let project;
  let backend;
  let triage;
  try{
    const text=file?readFileSync(file,'utf8'):undefined;
    if(file&&text!==undefined){
      const config:{checks?:unknown;tracker?:unknown}|null=parseConfigurationJson(file,text);
      inputs.checks=Array.isArray(config?.checks)?config.checks:[];
      if(config?.tracker!==undefined)try{inputs.tracker=parseTrackerConfig(config.tracker);}
      catch{/* The project loader reports the invalid tracker. */}
    }
    readiness=projectSetupFindings(inputs,listing,{includeReady:true});
    project=file?loadProject(file,text,state):registered;
    if(project.id!==id)throw Error('The project configuration ID does not match the registered project.');
    backend=describeBackendConfiguration(localAppData,file);
    triage={autonomy:project.autonomy??'ask',autoApply:readTriageAutoApply(localAppData,project.triage),
      narrowingRounds:resolveNarrowingRounds(localAppData,project.triage)};
  }catch(error){
    return {problem:configurationFileProblem(error,file??'config.json'),
      readiness:readiness??projectSetupFindings(inputs,listing,{includeReady:true})};
  }
  const roles=(['orchestrator','developer','verifier'] as const).map(role=>{
    const binding=backend.roles[role];
    if(binding&&typeof binding!=='string')return {role,backend:binding.cli,model:binding.model,effort:binding.reasoning};
    const choice=modelSelection(role,registered.modelPreferences);
    return {role,backend:'copilot',model:choice.modelId,effort:choice.reasoningEffort};
  });
  const tracker=displayTracker(projectTracker(project));
  const checks=[
    ...project.checks.map(check=>({name:check.name,stage:check.tier??'fast',
      executable:win32.basename(check.executable)})),
    ...(project.ciChecks??[]).map(check=>({name:check.name,stage:check.export?'CI export':'Hosted CI'})),
  ];
  const {prices,...budgets}=backend.costBudgets??{};
  const setup={repo:project.repo,target:project.target,tracker,roles,checks,parallelism:project.parallelism??'auto',
    concurrency:project.concurrency,maxRepairRounds:project.maxRepairRounds??DEFAULT_MAX_REPAIR_ROUNDS,
    triage,
    budgets,caseListRequired:false};
  // Preview data can come from another installation. Its spend ledger is not part of the preview.
  let spend;
  if(!copiedState)try{
    spend=readCostLedger(state,ledger=>ledger.projectSpend(normalizedCostState(state),id,at,{prices,...budgets}));
  }catch{/* Usage is unavailable; the setup stays readable. */}
  return {setup,readiness,spend};
}
