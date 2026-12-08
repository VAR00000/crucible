import {dirname,join,resolve} from 'node:path';
import {repositoryProjectFile} from './backend-config.ts';
import {projectFile} from './dashboard-actions.ts';
import {readDashboardRecord} from './dashboard-launch.ts';
import {readProjectSetup,registeredProjects} from './dashboard-project.ts';
import {localProjectGit} from './project-setup-findings.ts';
import {readSuperagentSetup} from './watch-queue.ts';

type SetupState='done'|'missing'|'declined';
const item=(status:SetupState,reason:string)=>({status,reason});

export async function readSetupStatus(state:string,selector?:string,{localAppData,identity,registeredOnly=false}:{
  localAppData?:string;identity?:string;registeredOnly?:boolean;
}={}){
  let projects;
  try{projects=registeredProjects(state);}catch{/* Repository inspection is available without the project registry. */}
  const selected=selector&&projects?.find(project=>project.id===selector);
  if(registeredOnly&&!selected)throw Error('Select a registered project by ID.');
  const directory=resolve(selector??'.');
  const explicitFile=!selected&&selector&&/\.json$/i.test(selector)?directory:undefined;
  const start=selected?selected.repo:explicitFile?dirname(explicitFile):directory;
  const repo=selected?selected.repo:localProjectGit(start,'rev-parse','--show-toplevel')??start;
  const registered=selected||projects?.find(project=>resolve(project.repo)===resolve(repo));
  const file=explicitFile??(registered?projectFile(state,registered):repositoryProjectFile(repo));
  const details=await readProjectSetup(repo,file,registered,{localAppData});
  const {config,tracker,trackerDeclined,checks,roles,roleProblems,budgets,permissions,candidates,readiness,configurationProblems,
    checksProblem,trackerProblem,modelsProblem,budgetsProblem,permissionsProblem,budgetsAvailable,configurationUnavailable}=details;
  const [problem]=configurationProblems;
  const {containsCode,path,git,remotes}=details.repository;
  const declined=Array.isArray(config?.setup?.declined)?config.setup.declined:[];
  const pending=(key:string,reason:string)=>declined.includes(key)?item('declined','The owner declined this setup step.'):item('missing',reason);
  const id=details.identity?.id??registered?.id??(typeof config?.id==='string'?config.id:undefined);
  const unreadable=(section:string,reason:string)=>item('missing',section+' could not be read. '+reason);
  const trackerStatus=configurationUnavailable?item('missing','Tracker settings are unavailable.'):
    trackerProblem?unreadable('Tracker settings',trackerProblem):
    trackerDeclined?item('declined','The owner chose to keep tickets local.'):
    tracker.type!=='none'?item('done','A tracker binding is available.'):
      pending('tracker','No tracker binding was found.');
  let superagentSetup;
  try{superagentSetup=readSuperagentSetup(state);}catch{/* Project settings stay available if the watcher database cannot be opened. */}
  const {registrations,chats}=superagentSetup??{};
  const agents=registrations?.filter(({name,project,goal})=>!(identity&&name!==identity||project&&project!==id||goal))
    .map(({name,tool,paused})=>({name,tool,paused,chat:chats?chats.get(name)??'missing':'unknown'}));
  const connected=agents?.some(agent=>agent.chat==='connected');
  const dashboardPath=id?'/project?'+new URLSearchParams({project:id}):undefined;
  const dashboard=readDashboardRecord(join(state,'dashboard'));
  const repositoryStatus=!projects?item('missing','The project registry could not be read.'):
    !git?item('missing','Git repository information is unavailable.'):
    details.identity&&registered?item('done','The Git project is registered.'):
    item('missing',details.identity?'Project configuration is present. Register the project to open its dashboard page.':
      file?'The project identity could not be read.':'Git is present. Project configuration is missing.');
  return {
    project:id??null,
    repository:{...repositoryStatus,
      state:containsCode===undefined?'unknown':containsCode?'existing code':git&&!file&&!registered?'plain git':'empty',
      path,configFile:file??null,git,registered:!!registered,containsCode:containsCode??null,target:details.identity?.target??(git?localProjectGit(path,'symbolic-ref','--quiet','--short','HEAD'):undefined)??null,
      remote:{...(remotes===undefined?item('missing','Git remote information is unavailable.'):
        remotes.length?item('done','Git has a configured remote.'):pending('remote','Git has no configured remote.')),
        origin:remotes?.includes('origin')??false},
      tracker:{...trackerStatus,type:configurationUnavailable||trackerProblem?null:tracker.type}},
    checks:{...(configurationUnavailable?item('missing','Configured check commands are unavailable.'):
      checksProblem?unreadable('Checks',checksProblem):checks.length?item('done','Required check commands are configured.'):
      pending('checks',candidates.length?'Check candidates were inferred from repository files.':'No check commands are configured.')),
      configured:checks,candidates},
    readiness:[...readiness.filter(({kind})=>!(kind==='tracker'&&(trackerProblem||configurationUnavailable)||
      kind==='checks'&&(checksProblem||configurationUnavailable))).map(({kind,line,ready})=>{
      const reason=kind==='files'?'Repository files could not be listed.':line;
      const status=kind==='tracker'?trackerStatus.status:
        (ready?'done':declined.includes(kind)?'declined':'missing');
      return {kind,status,reason};
    }),...configurationProblems.map(reason=>({kind:'configuration' as const,...item('missing',reason)}))],
    models:{...(modelsProblem?unreadable('Backend and model selections',modelsProblem):
      roleProblems.length?item('missing','Some backend and model selections are unavailable.'):
      roles.length&&!declined.includes('models')?item('done','Effective backend and model selections are available.'):
      pending('models','Backend and model selections could not be read.')),roles,findings:roleProblems},
    permissions:{...(permissionsProblem?unreadable('Permissions',permissionsProblem):
      permissions?item('done','Effective worker permissions are available.'):item('missing','Worker permissions are unavailable.')),
      effective:permissions??null},
    budgets:{...(budgetsProblem?unreadable('Budgets',budgetsProblem):
      Object.keys(budgets).length?item('done','Spending limits are configured.'):
      pending('budgets',budgetsAvailable?'No spending limits are configured.':'Spending limits are unavailable.')),limits:budgets},
    superagent:{registration:agents?.length?item('done','A superagent is registered for this project.'):
      pending('registration',registrations?'No superagent is registered for this project.':'The superagent registry could not be read.'),
      chat:connected?item('done','A registered superagent has a chat connection.'):
        registrations&&!chats?item('missing','Superagent chat connections could not be read.'):
        pending('chat',agents?.some(agent=>agent.chat==='unreachable')?'The registered chat is unreachable.':
          registrations?'No registered superagent has a chat connection.':'Chat connection status is unavailable.'),
      agents:agents??[]},
    remoteWriters:{available:false,...pending('remoteWriters','This installation has no remote writer support.')},
    intakeWorkflow:details.intakeWorkflow,
    dashboard:{projectPath:dashboardPath??null,url:dashboardPath&&dashboard?new URL(dashboardPath,'http://127.0.0.1:'+dashboard.port).href:null},
    ...(problem?{problem}:{}),
  };
}

export function formatSetupStatus(status:Awaited<ReturnType<typeof readSetupStatus>>):string{
  const {repository,checks,readiness,models,permissions,budgets,superagent,remoteWriters,dashboard}=status;
  const line=(label:string,value:{status:SetupState;reason:string})=>label+' ['+value.status+'] '+value.reason;
  return [
    line('Repository ('+repository.state+')',repository),
    '  '+repository.path+(repository.target?' · '+repository.target:''),line('Remote',repository.remote),
    line('Tracker'+(repository.tracker.type?' ('+repository.tracker.type+')':''),repository.tracker),
    line('Checks',checks),
    ...checks.configured.map(check=>'  '+check.stage+' · '+check.name+('executable' in check?' · '+check.executable:'')),
    ...checks.candidates.map(check=>'  Candidate · '+check.stage+' · '+[check.executable,...check.args].join(' ')),
    ...readiness.map(finding=>line('Readiness · '+finding.kind,finding)),
    line('Models',models),...models.roles.map(role=>'  '+role.role+' · '+role.backend+' · '+role.model+(role.effort?' · '+role.effort:'')),
    ...models.findings.map(({role,reason})=>line('  '+role,item('missing','Settings could not be read. '+reason))),
    line('Permissions',permissions),...(permissions.effective?['  '+JSON.stringify(permissions.effective)]:[]),
    line('Budgets',budgets),...(Object.keys(budgets.limits).length?['  '+JSON.stringify(budgets.limits)]:[]),
    line('Superagent registration',superagent.registration),line('Superagent chat',superagent.chat),
    ...superagent.agents.map(agent=>'  '+agent.name+' · '+agent.tool+' · chat '+agent.chat+(agent.paused?' · paused':'')),
    line('Remote writers',remoteWriters),'Intake workflow '+status.intakeWorkflow,
    ...(dashboard.url||dashboard.projectPath?['Project page '+(dashboard.url??dashboard.projectPath)]:[]),
  ].join('\n');
}
