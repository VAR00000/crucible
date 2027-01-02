import {resolveCodebaseMemoryLimits,smallRepositoryReason} from '../memory/codebase-memory-limits.ts';
import {isDeepStrictEqual} from 'node:util';
import {remoteWriterRepositoryUrl,remoteWriterRunnerLabel} from '../agents/remote-writer-runner.ts';
import {join} from 'node:path';
import {DEFAULT_CHECK_BUDGET,parseCheckBudget} from '../checks/check-budget.ts';
import {parseConfigurationJson} from '../platform/configuration-file-error.ts';
import {projectContractStatus} from '../checks/contract-cli.ts';
import {priceSources,recommendCostBudgets,unpricedRoles} from '../checks/cost-budget.ts';
import {factoryRoot} from '../dashboard-launch.ts';
import {readProjectSetup,registeredProjects} from '../dashboard/dashboard-project.ts';
import {personalDeclines} from '../project/personal-choices.ts';
import {selectProject} from '../project/project-selection.ts';
import {readProjectDrift} from '../project/project-sync.ts';
import {parseProjectChecks} from '../project/project.ts';
import {localProjectGit,uncommittedProjectFile} from '../project/project-setup-findings.ts';
import {setupCheckResults} from '../checks/setup-checks.ts';
import {missingProjectFolder,ProjectFolderMismatch,ticketWorktree} from '../state/project-identity.ts';
import {sameRepository} from '../state/repository-ownership.ts';
import {FactoryStore} from '../store.ts';
import {invocationTimeouts} from '../platform/timeouts.ts';
import {assertPrivateRemoteWriterRepository,openTracker,parseTrackerConfig,projectTracker,trackerLinkHint} from '../project/tracker.ts';
import {describeTrackerScope,trackerScopeCommand} from '../project/tracker-scope.ts';
import {staleChangeText,startGrantFreshness} from '../superagent/superagent-start.ts';
import {chatIdentities,chatIdentityLine,chatMatch,readSuperagentSetup} from '../superagent/watch-queue.ts';
import {chatInboundWarning} from '../agents/claude-inbound.ts';
import {chatToolName} from '../contracts/chat-cli.ts';
import type {SuperagentTool} from '../superagent/superagent-queue.ts';

/** `unverified`: the stage is set but a network check of it could not finish (a timeout or a passing error); it is not missing. */
type SetupState='done'|'missing'|'declined'|'failing'|'unverified';
/** Setup status checks the tracker binding over the network; each az call gets this long, not the goal's 60 s. */
export const SETUP_TRACKER_TIMEOUT_MS=15_000;
/** #79: an Azure DevOps queue lists its scope; the owner confirms an inferred one or sets one. */
function trackerScopeLine(tracker:{type:string;scope?:Parameters<typeof describeTrackerScope>[0];areaPath?:string}){
  if(tracker.type!=='azure-devops')return '';
  if(tracker.scope)return ' The tracker queue lists '+describeTrackerScope(tracker.scope)+', plus the work items Crucible files or binds.'+
    (tracker.scope.inferred?' Confirm it, or change it with '+trackerScopeCommand+'.':'');
  if(tracker.areaPath)return ' The tracker queue lists the work items in area path '+tracker.areaPath+', plus the work items Crucible files or binds.';
  return ' The tracker has no scope, so the queue lists only the work items Crucible files or binds, never the whole project. Set one with '+
    trackerScopeCommand+'.';
}
const item=(status:SetupState,reason:string)=>({status,reason});
type SetupConfiguration=NonNullable<Awaited<ReturnType<typeof readProjectSetup>>['config']>;

function effectiveChecks(config:SetupConfiguration|undefined){
  if(!config)return;
  try{
    return {...parseProjectChecks(config,{allowEmptyChecks:true}),timeout:invocationTimeouts(config).check,
      cleanChecks:config.cleanChecks!==false,codebaseMemory:config.codebaseMemory,
      checkBudget:config.checkBudget===undefined?DEFAULT_CHECK_BUDGET:parseCheckBudget(config.checkBudget)};
  }catch{/* An invalid configuration supplies no effective check policy. */}
}

/**
 * Reads the project's setup. `sessionIds` name the asking chat (Claude Code, Codex or Copilot CLI, chat-cli.ts); a chat stage
 * connected to another session is not done for it, because holds and events would never reach the chat the owner is using.
 */
export async function readSetupStatus(state:string,selector?:string,{localAppData,identity,registeredOnly=false,verifyChecks=false,sessionIds=[],marked=sessionIds.length>0,ancestors=[]}:{
  localAppData?:string;identity?:string;registeredOnly?:boolean;verifyChecks?:boolean;sessionIds?:string[];
  /** Whether a chat CLI marked the command's shell, and the live chat CLI processes above it: the owner-only guard's inputs (#42). */
  marked?:boolean;ancestors?:{pid:number;identity:string}[];
}={}){
  // A marked shell without a session ID is asking too: the owner-only guard counts it as a connected chat (`unidentified`).
  const asking=sessionIds.length>0||marked||ancestors.length>0;
  let projects;
  try{projects=registeredProjects(state);}catch{/* Repository inspection is available without the project registry. */}
  const selection=selectProject(state,projects??[],selector,registeredOnly);
  const {repo,file,registered,taken}=selection;
  const details=await readProjectSetup(repo,file,registered,{localAppData,state});
  const {config,tracker,trackerDeclined,checks,roles,roleProblems,budgets,permissions,candidates,suggestions,readiness,configurationProblems,
    checksProblem,trackerProblem,modelsProblem,budgetsProblem,permissionsProblem,budgetsAvailable,configurationUnavailable}=details;
  const [problem]=configurationProblems;
  const {containsCode,path,git,remotes}=details.repository;
  const target=details.identity?.target??(git?localProjectGit(path,'symbolic-ref','--quiet','--short','HEAD'):undefined);
  const uncommitted=file&&target?uncommittedProjectFile(path,file,target):undefined;
  let committed:typeof config;
  if(file&&uncommitted?.committed)try{committed=parseConfigurationJson(file,uncommitted.committed);}
  catch{/* An unreadable version supplies no committed setup settings. */}
  const fileDeclined:unknown[]=Array.isArray(config?.setup?.declined)?config.setup.declined:[];
  const committedDeclines=Array.isArray(committed?.setup?.declined)?committed.setup.declined:[];
  const pendingCommit=(status:ReturnType<typeof item>,key:string,changed:boolean)=>
    status.status!=='missing'&&uncommitted&&config&&(fileDeclined.includes(key)!==committedDeclines.includes(key)||changed)
      ?item('missing',`Commit ${JSON.stringify(uncommitted.path)} on ${target} to finish this stage.`):status;
  const stage=(status:ReturnType<typeof item>,key:string,...fields:(keyof SetupConfiguration)[])=>
    pendingCommit(status,key,fields.some(field=>!isDeepStrictEqual(config?.[field],committed?.[field])));
  const pending=(key:string,reason:string)=>declined.includes(key)?item('declined','The owner declined this setup step.'):item('missing',reason);
  const id=details.identity?.id??registered?.id??(typeof config?.id==='string'?config.id:undefined);
  // What the person at this computer declined for themselves is theirs, so it is not in the shared file.
  const declined=[...fileDeclined,...(id===undefined?[]:personalDeclines(state,id))];
  const unreadable=(section:string,reason:string)=>item('missing',section+' could not be read. '+reason);
  // Whether the binding can create tickets (CLI, sign-in, Azure DevOps work item type and permission) is checked here, not on the first goal (#80).
  const bindingCheck=!configurationUnavailable&&!trackerProblem&&!trackerDeclined&&tracker.type==='azure-devops'?
    await openTracker(projectTracker({repo:path,tracker:(()=>{try{return config?.tracker===undefined?registered?.tracker:parseTrackerConfig(config.tracker);}catch{return undefined;}})()}),path,
      process.env,{timeoutMs:SETUP_TRACKER_TIMEOUT_MS})
      ?.checkBinding?.():undefined;
  const bindingRefused=bindingCheck&&!bindingCheck.ok&&bindingCheck.binding;
  const trackerStatus=stage(configurationUnavailable?item('missing','Tracker settings are unavailable.'):
    trackerProblem?unreadable('Tracker settings',trackerProblem):
    trackerDeclined?item('declined','The owner chose to keep tickets local.'+(()=>{const hint=trackerLinkHint({repo:path,tracker:{type:'none'}});return hint?' '+hint:'';})()):
    bindingCheck&&!bindingCheck.ok?(bindingRefused?item('missing','The tracker binding cannot create tickets. '+bindingCheck.reason):
      item('unverified','A tracker binding is configured, but whether it can create tickets could not be checked: '+bindingCheck.reason+
        ' Run crucible setup status again; a goal reports the cause if it persists.'+trackerScopeLine(tracker))):
    bindingCheck?.ok?item('done',`A tracker binding is available; it creates ${bindingCheck.value.type} work items and closes them as ${bindingCheck.value.closedState}.`+trackerScopeLine(tracker)):
    tracker.type!=='none'?item('done','A tracker binding is available.'+trackerScopeLine(tracker)):
      pending('tracker','No tracker binding was found.'),'tracker','tracker');
  let goals:string[]=[];
  if(registered)try{
    const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
    try{goals=store.intakes(registered.id).map(intake=>intake.id);}finally{store.close();}
  }catch{/* Project-wide registrations are still readable if goals are unavailable. */}
  let superagentSetup;
  try{superagentSetup=readSuperagentSetup(state,id,goals,identity);}catch{/* Project settings stay available if the watcher database cannot be opened. */}
  const {registrations,chats,chatFailures,chatDeliveries,chatSessions,reopens}=superagentSetup??{},ownerHolders=superagentSetup?.ownerHolders;
  const agents=registrations&&await Promise.all(registrations.map(async({name,tool,paused,grants,startGrants,owner})=>{
    const chatSession=chatSessions?.get(name);
    // The same rule as the owner-only guard (chatMatch), so the two cannot disagree: a connection whose recorded CLI process is above
    // this command is this chat even after /clear changed the session ID, and one stored without a session ID cannot be ruled out.
    const matched=asking&&chatSession?chatMatch({session_id:chatSession.sessionId,process:chatSession.process},sessionIds,marked,ancestors):undefined;
    const elsewhere=!!(asking&&chatSession&&!matched);
    // A grant whose pinned target, checks or worker permissions moved refuses the next intake, so it is reported as stale.
    const checked=await Promise.all(grants.map(async(grant,index)=>{
      const freshness=await startGrantFreshness(state,name,startGrants[index]!);
      return !freshness?grant:'changes' in freshness?{...grant,changes:freshness.changes,...(freshness.checkChanges?{checkChanges:freshness.checkChanges}:{}),...(freshness.permissionChanges?{permissionChanges:freshness.permissionChanges}:{}),fix:freshness.fix}
        :{...grant,unverified:freshness.unverified,...(freshness.deferred?{deferred:true}:{})};
    }));
    // The session name addresses chat delivery, so setup status reports only whether it is the asking chat.
    return {name,tool,paused,grants:checked,...(owner?{owner}:{}),chat:chats?chats.get(name)??'unused':'unknown',
      ...(asking&&chatSession?{chatHere:!elsewhere,...(matched?{chatMatch:matched}:{})}:{}),chatFailure:chatFailures?.get(name)};
  }));
  // Which identity the asking chat is, whatever its scope or the `--as` it used, so its agent never takes the chat's own name for it (#1043).
  let here:string[]=[];
  if(sessionIds.length)try{here=chatIdentities(state,sessionIds,ancestors);}catch{/* The chat stage below still reports what it can read. */}
  const identified=<T extends {reason:string}>(value:T):T=>here.length?{...value,reason:chatIdentityLine(here)+' '+value.reason}:value;
  const connected=agents?.some(agent=>agent.chat==='connected');
  const connectedHere=agents?.filter(agent=>agent.chat==='connected'&&agent.chatHere!==false)??[];
  // An identity this chat connected but has not verified yet is reported as unverified, not as connected elsewhere.
  const connectedElsewhere=connectedHere.length||agents?.some(agent=>agent.chatHere)?undefined:agents?.find(agent=>agent.chat==='connected');
  // Setup is complete only when the chat's identity can start requests without another approval.
  // A grant counts when it still holds, or when only its Codex check waits for the start of work.
  const usable=(grant:NonNullable<typeof agents>[number]['grants'][number])=>
    !('changes' in grant)&&(!('unverified' in grant)||'deferred' in grant);
  const current=(agent:NonNullable<typeof agents>[number])=>agent.grants.some(usable);
  const granted=agents?.some(current);
  const connectedGranted=connectedHere.some(current);
  // The asking chat's own identity comes first, so its stage names the grant it would use.
  const stale=[...connectedHere,...(agents??[]).filter(agent=>!connectedHere.includes(agent))]
    .flatMap(agent=>agent.grants.flatMap(grant=>usable(grant)?[]:[{name:agent.name,...grant}]))[0];
  const staleGrant=!stale?undefined:'changes' in stale
    ?`The start grant for ${stale.name} is stale: ${staleChangeText(stale.changes,'checkChanges' in stale?stale.checkChanges:undefined,'permissionChanges' in stale?stale.permissionChanges:undefined)}. The next intake will be refused. ${stale.fix}`
    :`The start grant for ${stale.name} cannot be checked, so the next intake will be refused: ${'unverified' in stale?stale.unverified:''}`;
  const noStartGrant=staleGrant??`Grant start with crucible superagent permissions <identity> --grant start --project ${id??'<project>'}.`;
  // Owner authority is its own interview question, asked before the chat connects: a connected chat cannot grant it (#867).
  // The asking chat's own identity decides, once there is one: another identity's authority does not reach this chat.
  const own=connectedHere.length?connectedHere:agents?.filter(agent=>agent.chatHere)??[];
  const ownerIdentity=(own[0]??agents?.[0])?.name??'<identity>';
  // An identity listening elsewhere may hold owner authority for this project too (public #84); it counts when the chat has no identity here.
  const holder=(own.length?own:agents??[]).find(agent=>agent.owner)??(own.length?undefined:ownerHolders?.[0]);
  const ownerScope=` --grant owner --project ${id??'<project>'}`;
  const ownerStatus=holder?item('done',`${holder.name} may act as owner for ${holder.owner==='all'?'every project':'this project'}.`):
    declined.includes('owner')?item('declined','The owner chose not to let a superagent act as owner. '+
      'Goal and hold control stay with the owner in their own terminal.'):
    !agents?.length?item('missing','Register a superagent first, then ask whether it should act as owner.'):
    connectedHere.length?item('missing',`${ownerIdentity} is connected but cannot act as owner, and a connected chat cannot grant that to `+
      'itself. Ask the owner whether it should act as them (cancel, pause, resume and re-plan goals, answer holds). On yes, the owner runs '+
      `crucible superagent permissions ${ownerIdentity}${ownerScope} in their own terminal (omit --project for every project). `+
      'On no, run crucible setup decline owner.'):
    item('missing',`Before connecting the chat, ask the owner whether ${ownerIdentity} should act as them (cancel, pause, resume and `+
      're-plan goals, answer holds) for this project or every project; a connected chat cannot grant this later. On yes, run '+
      `crucible superagent permissions ${ownerIdentity}${ownerScope} (omit --project for every project). On no, run crucible setup decline owner.`);
  const deliveries=agents?.flatMap(({name})=>{
    const time=chatDeliveries?.get(name);
    return time===undefined?[]:[time];
  })??[];
  const lastDelivery=deliveries.length?new Date(Math.max(...deliveries)).toISOString():null;
  const chatFailure=agents?.find(agent=>agent.chatFailure)?.chatFailure;
  // Only the asking chat's own Claude Code user settings decide whether it holds Crucible's messages.
  const inboundWarning=asking&&connectedHere.some(agent=>agent.chatHere&&agent.tool==='claude')?chatInboundWarning(process.env):undefined;
  // Copilot CLI chats receive messages through the crucible-chat extension, which loads only in experimental mode (#779).
  const copilotChat=agents?.some(agent=>agent.tool==='copilot')?' A Copilot CLI chat receives them through the crucible-chat '+
    'extension that superagent connect installs; it needs experimental mode (copilot --experimental). Without it, use automatic '+
    'waking (crucible superagent install <name> --tool copilot --launcher auto).':'';
  let remoteWriterStatus:ReturnType<typeof item>;
  if(!details.remoteWriters?.enabled)remoteWriterStatus=pending('remoteWriters','Hosted Developers are disabled for this project.');
  else if(!connected)remoteWriterStatus=item('missing','Hosted Developers need a connected superagent chat.'+
    (chatFailure?' '+chatFailure:''));
  else {
    const {runner,repository}=details.remoteWriters;
    const urls=repository?[remoteWriterRepositoryUrl(repository)]:localProjectGit(path,'remote','get-url','--push','--all','origin')?.split(/\r?\n/);
    if(urls?.length!==1||!urls[0])remoteWriterStatus=item('missing','Hosted Developers need exactly one origin push URL.');
    else if(trackerProblem)remoteWriterStatus=unreadable('Tracker settings',trackerProblem);
    else try{
      await assertPrivateRemoteWriterRepository(tracker.type==='github'?tracker:{type:'none'},path,urls[0]);
      remoteWriterStatus=item('done','Hosted Developers are enabled, a chat is connected, and '+(repository?`the work goes through the private repository ${repository}`:'the origin is private')+'. Runner: '+
        remoteWriterRunnerLabel[runner??'claude']+'.');
    }catch(error){
      remoteWriterStatus=item('missing',error instanceof Error?error.message:'The origin repository visibility could not be verified.');
    }
  }
  // The dashboard and the next goal read the stored record, so a file that moved on without it is named with the command that resyncs (#78).
  const drift=registered&&file?readProjectDrift(registered,file,state):undefined;
  const recordDrift=drift?.fields.length?drift:null;
  const dashboardPath=id?'/project?'+new URLSearchParams({project:id}):undefined;
  const missingFolder=registered&&missingProjectFolder(registered);
  const repositoryStatus=!projects?item('missing','The project registry could not be read.'):
    missingFolder?item('missing',missingFolder):
    taken&&!ticketWorktree(state,repo)?item('missing',sameRepository(taken.repo,repo)?`Project ${taken.id} is registered for ${taken.repo}, another worktree of this repository. To register this folder instead, run crucible setup sync in it.`:
      new ProjectFolderMismatch(taken,{id:taken.id,repo}).message):
    !git?item('missing','Git repository information is unavailable.'):
    details.identity&&registered?item('done','The Git project is registered.'):
    item('missing',details.identity?'Project configuration is present. Register the project to open its dashboard page.':
      file?'The project identity could not be read.':'Git is present. Project configuration is missing.');
  const checkPolicy=checksProblem?undefined:effectiveChecks(config);
  const verification=file&&checkPolicy?setupCheckResults(state,path,file,checkPolicy.checks,checkPolicy.timeout,verifyChecks):undefined;
  const results=verification?.results.length?verification.results:undefined;
  const unverified=verification?.unverified??[];
  const failing=results?.filter(result=>result.exitCode!==0||result.failure);
  // A mutation or affected check is verified with no changed files (#74): say so, so a pass is not read as a full mutation run.
  const verifiedNotes=(results??[]).filter(result=>result.note&&!failing?.includes(result)).map(result=>`${result.name}: ${result.note}`).join(' ');
  const checksBase=failing?.length?item('failing',failing.map(({name,exitCode,error,failure})=>
    `${name} ${exitCode===null?'could not complete ('+(error??'unknown reason')+')':exitCode===0?'failed: '+failure:'exited with code '+exitCode}.`).join(' ')):
    pendingCommit(configurationUnavailable?item('missing','Configured check commands are unavailable.'):
    checksProblem?unreadable('Checks',checksProblem):
    checks.length?item('done','Required check commands are configured and have passed once.'+(verifiedNotes?' '+verifiedNotes:'')):
    containsCode===false&&config?.bootstrap===true?item('done','Bootstrap is configured. The first ticket declares the checks.'):
    pending('checks',candidates.length?'Check candidates were inferred from repository files.':'No check commands are configured.'),
    'checks',!!uncommitted&&!isDeepStrictEqual(checkPolicy,effectiveChecks(committed)));
  // A saved check is not done before it has run once.
  const checksStatus=checksBase.status==='done'&&checks.length&&unverified.length?
    item('missing',`${unverified.join(', ')} ${unverified.length===1?'has':'have'} no passing run with ${unverified.length===1?'its':'their'} current command. `+
      'Delivered goals count once the Runner passes the same command; until then run crucible setup status --verify-checks in the owner '+
      `context to run ${unverified.length===1?'it':'them'} once.`):checksBase;
  const budgetRecommendation=budgetsProblem?undefined:recommendCostBudgets(roles,details.prices);
  // Every dollar amount is an estimate from reported token usage at list or configured prices, never a provider bill.
  const unpriced=[...new Set(unpricedRoles(roles,details.prices).map(role=>role.backend+' '+role.model))];
  const dollarLimits=Object.values(budgets).some(limit=>limit&&typeof limit==='object'&&'usd' in limit);
  const basis=priceSources(roles,details.prices);
  const pricing={estimated:true as const,unpriced,basis};
  remoteWriterStatus=stage(remoteWriterStatus,'remoteWriters','remoteWriters');
  let contractCoverage;
  try{contractCoverage=projectContractStatus(state,selection);}
  catch{contractCoverage={summary:'Contract coverage is unavailable.',detail:'Run crucible contract check for details.'};}
  const readyWithDefaults=!!(git&&target&&!uncommitted&&!problem&&!checksProblem&&!trackerProblem&&!modelsProblem&&
    !roleProblems.length&&!permissionsProblem&&!budgetsProblem&&(!details.remoteWriters?.enabled||remoteWriterStatus.status==='done')&&
    (checks.length||candidates.length)&&readiness.some(finding=>finding.kind==='architecture'&&finding.ready));
  // A bare name that is neither a registered ID, the current repository's ID nor a directory (#864).
  const notice=selection.unresolved&&!registered&&!details.identity?`No registered project has the ID ${selection.unresolved}, `+
    'and no directory has that name. crucible init registers a project; until then, pass its repository directory.':undefined;
  return {
    ...(notice?{notice}:{}),
    project:id??null,state,readyWithDefaults,
    /** The Codebase Memory call limits in force; change them under codebaseMemoryLimits in the global config.json. */
    codebaseMemoryLimits:resolveCodebaseMemoryLimits(localAppData),
    /** `skipped: small repo` when the repository has too few tracked files for a graph (codebaseMemoryLimits.minTrackedFiles); workers then read source with shell tools. */
    codebaseMemoryIndex:config?.codebaseMemory===false?'disabled by project':
      await smallRepositoryReason(path,resolveCodebaseMemoryLimits(localAppData).minTrackedFiles).then(reason=>reason?'skipped: '+reason:'enabled',()=>'enabled'),
    repository:{...stage(repositoryStatus,'repository','id','repo','target'),
      state:containsCode===undefined?'unknown':containsCode?'existing code':git&&!file&&!registered?'plain git':'empty',
      path,configFile:file??null,git,registered:!!registered,containsCode:containsCode??null,target:target??null,
      uncommitted:uncommitted?[uncommitted.path]:[],recordDrift,
      remote:{...stage(remotes===undefined?item('missing','Git remote information is unavailable.'):
        remotes.length?item('done','Git has a configured remote.'):pending('remote','Git has no configured remote.'),'remote'),
        origin:remotes?.includes('origin')??false},
      tracker:{...trackerStatus,type:configurationUnavailable||trackerProblem?null:tracker.type,
        ...(!configurationUnavailable&&!trackerProblem&&tracker.type==='azure-devops'?{scope:tracker.scope??null}:{})}},
    checks:{...checksStatus,configured:checks,candidates,suggestions,recommendation:containsCode===false?'bootstrap' as const:undefined,results,unverified},
    contractCoverage,
    readiness:[...readiness.filter(({kind})=>!(kind==='tracker'&&(trackerProblem||configurationUnavailable)||
      kind==='checks'&&(checksProblem||configurationUnavailable))).map(({kind,line,ready})=>{
      // A ready finding reads from the same check status, so a check that has not run is never reported as configured and missing.
      const reason=kind==='files'?'Repository files could not be listed.':kind==='checks'&&ready&&checksStatus.status!=='done'?checksStatus.reason:line;
      const current=item(ready?'done':declined.includes(kind)?'declined':'missing',reason);
      const status=kind==='tracker'?{...current,status:trackerStatus.status}:kind==='checks'
        ?{...current,status:checksStatus.status}
        :stage(current,kind,...(kind==='architecture'?['architecture' as const]:[]));
      return {kind,...status};
    }),...configurationProblems.map(reason=>({kind:'configuration' as const,...item('missing',reason)}))],
    models:{...stage(modelsProblem?unreadable('Backend and model selections',modelsProblem):
      roleProblems.length?item('missing','Some backend and model selections are unavailable.'):
      roles.length&&!declined.includes('models')?item('done','Effective backend and model selections are available.'):
      pending('models','Backend and model selections could not be read.'),'models','backend'),roles,findings:roleProblems},
    permissions:{...stage(permissionsProblem?unreadable('Permissions',permissionsProblem):
      permissions?item('done','Effective worker permissions are available.'):item('missing','Worker permissions are unavailable.'),'permissions','permissions'),
      effective:permissions??null},
    budgets:{...stage(budgetsProblem?unreadable('Budgets',budgetsProblem):
      dollarLimits&&unpriced.length?item('missing','A dollar limit is set, but Crucible has no price for '+unpriced.join(', ')+
        ', so it cannot count that spend. Use a token limit, or add the model to costBudgets.prices.'):
      Object.keys(budgets).length?item('done','Spending limits are configured.'+
        (dollarLimits?' Dollar spend is estimated from token usage at '+(basis.join(', ')||'model prices')+
          ', never a provider bill.':'')):
      pending('budgets',budgetsAvailable?'No spending limits are configured.':'Spending limits are unavailable.'),'budgets','costBudgets'),
      limits:budgets,recommendation:budgetRecommendation,pricing},
    superagent:{registration:stage(granted?item('done','A superagent is registered and may start work for this project.'):
      agents?.length?item('missing',noStartGrant):
      pending('registration',registrations?'No superagent is registered for this project.':'The superagent registry could not be read.'),'registration'),
      owner:stage(ownerStatus,'owner'),
      chat:{...identified(stage(connectedElsewhere?item('missing',`Holds and events for ${connectedElsewhere.name} go to another ${chatToolName[connectedElsewhere.tool as SuperagentTool]??connectedElsewhere.tool} chat, `+
          'not this one.'+(here.length?'':` To receive them here, run crucible superagent connect --as ${connectedElsewhere.name} --state ${JSON.stringify(state)}.`)):
        connectedHere.length&&!connectedGranted?item('missing','The connected superagent chat cannot start work yet. '+noStartGrant):
        connectedHere.length?item('done','A registered superagent has a verified chat connection'+
          (connectedHere.some(agent=>agent.chatHere)?' to this chat.':'.')):
        registrations&&!chats?item('missing','Superagent chat connections could not be read.'):
        chatFailure?item('missing','Chat delivery failed. '+chatFailure+copilotChat):
        pending('chat',
          registrations?'No registered superagent has a verified chat connection.'+
            (ownerStatus.status==='missing'?' Settle owner authority first: a connected chat cannot grant it.':'')+copilotChat
            :'Chat connection status is unavailable.'),'chat')),lastDelivery,
        ...(inboundWarning?{inboundWarning}:{})},
      // Whether Crucible opens lost chats again when the owner opens Herdr (#1063). Absent while the owner was not asked.
      ...(reopens?{reopen:reopens}:{}),
      agents:agents??[]},
    remoteWriters:{available:remoteWriterStatus.status==='done',...remoteWriterStatus},
    /** What the project does not use, by feature ID: the Recommendations page says what each one gives and how to ask for it. Null when the settings could not be read. */
    recommendations:details.recommendations?{worth:details.recommendations.worth.map(({id,why})=>({id,why})),possible:details.recommendations.possible.map(({id})=>id),
      declined:details.recommendations.declined.map(({id})=>id),...(details.recommendations.incomplete?{incomplete:true}:{})}:null,
    intakeWorkflow:details.intakeWorkflow,
    // Installed superagent skills read route methods from here instead of searching for the installation.
    skills:join(factoryRoot,'skills'),
    dashboard:{projectPath:dashboardPath??null,url:null as string|null,superagentPath:'/superagent',superagentUrl:null as string|null,reason:(registered&&dashboardPath
      ?'The dashboard address could not be verified.':'Register the project to open its dashboard page.') as string|null},
    ...(problem?{problem}:{}),
  };
}

export function formatSetupStatus(status:Awaited<ReturnType<typeof readSetupStatus>>):string{
  const {repository,checks,readiness,models,permissions,budgets,superagent,remoteWriters,dashboard,contractCoverage}=status;
  const detail='detail' in contractCoverage?contractCoverage.detail:undefined;
  const line=(label:string,value:{status:SetupState;reason:string})=>label+' ['+value.status+'] '+value.reason;
  return [
    ...('notice' in status&&status.notice?[status.notice]:[]),
    'State '+status.state,
    line('Repository ('+repository.state+')',repository),
    '  '+repository.path+(repository.target?' · '+repository.target:''),
    ...(repository.recordDrift?['  Stored project record differs from the project file · '+repository.recordDrift.fields.join(', ')+
      ' · '+(repository.recordDrift.fix.startsWith('crucible ')?'run '+repository.recordDrift.fix:repository.recordDrift.fix)]:[]),
    ...(repository.uncommitted.length?['  Uncommitted project files · '+repository.uncommitted.join(', ')]:[]),line('Remote',repository.remote),
    line('Tracker'+(repository.tracker.type?' ('+repository.tracker.type+')':''),repository.tracker),
    line('Checks',checks),
    ...(checks.recommendation?['  Recommended check policy · '+checks.recommendation]:[]),
    ...checks.configured.map(check=>'  '+check.stage+' · '+check.name+('executable' in check?' · '+check.executable:'')),
    ...checks.candidates.map(check=>'  Candidate · '+check.stage+' · '+[check.executable,...check.args].join(' ')),
    ...checks.suggestions.map(suggestion=>{
      const command=suggestion.check??suggestion.coverage;
      if(!command)return '  Suggested '+suggestion.kind+' · '+suggestion.tool+' · not set up: '+suggestion.install;
      return '  Suggested '+suggestion.kind+' · '+suggestion.tool+' · '+[command.executable,...command.args].join(' ')+
        (suggestion.coverage?' · report '+suggestion.coverage.report:'')+(suggestion.installed?'':' · not installed: '+suggestion.install);
    }),
    'Contract coverage · '+contractCoverage.summary,...(detail?['  '+detail]:[]),
    ...readiness.map(finding=>line('Readiness · '+finding.kind,finding)),
    line('Models',models),...models.roles.map(role=>'  '+role.role+' · '+role.backend+' · '+role.model+(role.effort?' · '+role.effort:'')),
    ...models.findings.map(({role,reason})=>line('  '+role,item('missing','Settings could not be read. '+reason))),
    line('Permissions',permissions),...(permissions.effective?['  '+JSON.stringify(permissions.effective)]:[]),
    line('Budgets',budgets),...(Object.keys(budgets.limits).length?['  '+JSON.stringify(budgets.limits)]:[]),
    ...(budgets.recommendation?['  Recommended limits (estimated from model prices) · '+JSON.stringify(budgets.recommendation)]:[]),
    ...(budgets.pricing.unpriced.length?['  No price for '+budgets.pricing.unpriced.join(', ')+'; use token limits']:[]),
    line('Superagent registration',superagent.registration),line('Superagent owner authority',superagent.owner),line('Superagent chat',superagent.chat),
    ...(superagent.chat.lastDelivery?['  Last successful delivery '+superagent.chat.lastDelivery]:[]),
    ...(superagent.chat.inboundWarning?['  '+superagent.chat.inboundWarning]:[]),
    ...superagent.agents.map(agent=>'  '+agent.name+' · '+agent.tool+' · chat '+agent.chat+
      (agent.chatHere===false?' (another chat)':agent.chatHere?' (this chat)':'')+(agent.owner?' · owner for '+(agent.owner==='all'?'every project':'this project'):'')+(agent.paused?' · paused':'')+
      (agent.chatFailure?' · '+agent.chatFailure:'')+
      agent.grants.map(grant=>' · '+grant.permission+' for '+grant.project+('changes' in grant?' (stale: '+staleChangeText(grant.changes,'checkChanges' in grant?grant.checkChanges:undefined,'permissionChanges' in grant?grant.permissionChanges:undefined)+')':'unverified' in grant?' (not verified: '+grant.unverified+')':'')).join('')),
    ...(status.recommendations?.worth.length?['Not used yet, worth a look · '+status.recommendations.worth.map(({id})=>id).join(', ')]:[]),
    ...(status.recommendations?.possible.length?['Not used yet · '+status.recommendations.possible.join(', ')]:[]),
    line('Hosted Developers',remoteWriters),'Intake workflow '+status.intakeWorkflow,'Skills '+status.skills,
    ...(dashboard.url||dashboard.projectPath?['Project page '+(dashboard.url??dashboard.projectPath)]:[]),
  ].join('\n');
}
