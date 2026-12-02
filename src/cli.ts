#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync,writeFileSync } from 'node:fs';
import {randomUUID} from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { FactoryStore } from './store.ts';
import { GitDelivery } from './git.ts';
import { loadProject, projectFileName } from './project.ts';
import { attachOrchestrator, callerCoreTerminal, chat } from './chat.ts';
import { ensureTemporalRoute } from './temporal-route.ts';
import { prepareProject, repositoryOrchestrator, repositoryState, rememberState } from './startup.ts';
import {watchWorker} from './worker-watch.ts';
import {openWorkerView} from './herdr-view.ts';
import {failedTurn,intakeReplyText,writeIntakeReply} from './intake-output.ts';
import {openIntakeQuestion} from './intake-workflow.ts';
import {nativeChat} from './native-frontend.ts';
import {nativeChildEnvironment} from './native-launch-environment.ts';
import {describeBackendConfiguration,projectBackendLayer,readBackendConfiguration,sameBackendBinding,sameBackendSelection,startupProjectFile,type BackendConfiguration} from './backend-config.ts';
import {configureStartupBackend,prepareStartupBackend,retainedIntakeBackend} from './backend-startup.ts';
import {launchOptions} from './launch-options.ts';
import {resolvePermissions} from './permissions.ts';
import {checkAndNotifySkillFreshness,launchSkillFreshnessCheck,shouldStartSkillFreshnessCheck} from './skill-freshness.ts';
import {factoryHome,stateOverride} from './state-home.ts';
import {startupStateHome} from './state-migration.ts';
import {windowsLongPathWarning} from './windows-long-paths.ts';
import {assertRecoveredWorker,lockOrchestratorStartup,matchingOrchestrator,openOrchestrator,startupWorkerPath,validateOrchestratorLaunch,type OrchestratorLaunch} from './orchestrator-startup.ts';

const originalArgs = process.argv.slice(2);
if(originalArgs[0]==='watch'){
  try {
    const {isWatchCommand,watchCommand}=await import('./watch-cli.ts');
    if(isWatchCommand(originalArgs[1])||!originalArgs[1]||originalArgs[1]==='--help'){
      process.exit((await watchCommand(originalArgs.slice(1)))??0);
    }
  }catch(error){console.error(String(error));process.exit(1);}
}
const {args,plain,nativeRequested,yolo}=launchOptions(originalArgs);
const foregroundLaunch=args[0]==='chat'&&args[1]==='--internal-foreground'
  ? JSON.parse(args.splice(1,2)[1]!) as OrchestratorLaunch : undefined;
// --yolo/--no-yolo decide one start; otherwise the configured permissions.yolo (project, then global, built-in on) applies.
const yoloFlag=yolo?true:originalArgs.includes('--no-yolo')?false:undefined;
const assignmentLaunch:{inheritSelection:true;yolo?:boolean;permissions?:{network:string[];approvalWaitMinutes:number}}={inheritSelection:true,yolo:yoloFlag};
let effectiveYolo=yoloFlag??false;
const stateOption = args.indexOf('--state');
if(stateOption>=0 && (!args[stateOption+1] || args[stateOption+1]!.startsWith('--') || args.lastIndexOf('--state')!==stateOption)){
  console.error('--state requires a directory and may be specified once');
  process.exit(1);
}
const explicitState = stateOption >= 0 ? args[stateOption + 1]! : stateOverride();
if (stateOption >= 0) args.splice(stateOption, 2);
// A human start (the Orchestrator) after the rename moves %LOCALAPPDATA%\herdr-factory to %LOCALAPPDATA%\crucible when
// that is safe; every other command uses whichever of the two is the home.
const humanStart = (!args.length || args[0] === 'chat') && !foregroundLaunch;
let state:string;
try{
  state = resolve(explicitState ?? (humanStart
    ? await startupStateHome(process.env.LOCALAPPDATA!) : factoryHome(process.env.LOCALAPPDATA!)));
}catch(error){console.error(error instanceof Error?error.message:String(error));process.exit(1);}
const jsonOutput = args[0] === 'intake' && args.includes('--json');
if (jsonOutput) args.splice(args.indexOf('--json'), 1);
let startupConfiguration:BackendConfiguration|undefined;
const startupCommand=args[0]??'chat';
const nativeMode=!plain&&(nativeRequested||!!(process.stdin.isTTY&&process.stdout.isTTY));
const temporalIntakeCommand = args[1] === '--intake' &&
  ['run', 'status', 'pause', 'resume', 'amend', 'recheck', 'cancel'].includes(startupCommand);
try{
  if(startupCommand==='config'||startupCommand==='init'){
    const warning=windowsLongPathWarning();
    if(warning)console.warn(warning);
  }
  if(startupCommand==='config'){
    console.log(JSON.stringify(describeBackendConfiguration(process.env.LOCALAPPDATA!,startupProjectFile(args[1]),yoloFlag),null,2));process.exit(0);
  }
  if(startupCommand==='promote-lesson'){
    // Layer 3 of shared memory: only the owner promotes a project lesson into the house rules.
    const explicit=args.length>2,file=explicit?resolve(args[1]!):startupProjectFile(undefined),selector=explicit?args[2]:args[1];
    if(!file||!selector)throw Error('Usage: crucible promote-lesson [project.json] <line number or text of a lesson in .factory/lessons.md>');
    const {promoteLesson}=await import('./lessons.ts');
    const project=loadProject(file),rules=join(factoryHome(process.env.LOCALAPPDATA!),'architecture.md');
    console.log(`Promoted to ${rules}: ${promoteLesson(project.repo,selector,rules,project.id)}`);process.exit(0);
  }
  if(startupCommand==='init'){
    const {initCommand}=await import('./init.ts');
    await initCommand(args.slice(1),process.env.LOCALAPPDATA!,yoloFlag);process.exit(0);
  }
  // Project settings (crucible.json, herdr-factory.json or an explicit project.json) refine the global file per role and field.
  if(!temporalIntakeCommand&&['chat','intake'].includes(startupCommand)){
    const projectFile=args[1]?resolve(args[1]):startupProjectFile(undefined);
    startupConfiguration=readBackendConfiguration(process.env.LOCALAPPDATA!,projectFile?projectBackendLayer(projectFile):undefined);
    const permissions=resolvePermissions(process.env.LOCALAPPDATA!,projectFile,yoloFlag);
    effectiveYolo=permissions.yolo;
    assignmentLaunch.yolo=effectiveYolo;
    assignmentLaunch.permissions={network:permissions.network,approvalWaitMinutes:permissions.approvalWaitMinutes};
  }
}catch(error){console.error(String(error));process.exit(1);}
if(explicitState===undefined&&(!args.length||(args[0]==='chat'&&!args[1])
  ||temporalIntakeCommand||['status','conversation','history','watch','open','send','cleanup','dashboard','project'].includes(args[0]!)||(args[0]==='run'&&(!args[1]||args[1].startsWith('--'))))){
  state=await repositoryState(process.cwd(),state);
}
const stateFile = join(state, 'factory.sqlite');
if(startupCommand==='send'){
  try{
    const [,intake,session,id,messageFile]=args;
    if(args.length!==5||!intake||!session||!id||!messageFile)
      throw Error('Usage: factory send <intake-id> <session-id> <request-uuid> <message.txt> [--state <directory>]');
    const {sendCodexForeground}=await import('./codex-foreground-send.ts');
    const result=await sendCodexForeground(state,{intake,session,id,text:readFileSync(messageFile,'utf8')});
    console.log(JSON.stringify(result));
    process.exit(result.status==='accepted'?0:result.status==='pending'?2:3);
  }catch(error){console.error(String(error));process.exit(1);}
}
if(startupCommand!=='watch')mkdirSync(state, { recursive: true });
const root = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../' : '../../', import.meta.url));
if(startupCommand==='skill-freshness-check'){
  if(process.platform==='win32'){
    const {attachWorkerJob,readProcessIdentity}=await import('./windows-job.ts');
    const identity=readProcessIdentity(process.pid);
    if(!identity)throw Error('Skill freshness process identity is unavailable');
    attachWorkerJob(randomUUID(),process.pid,identity);
  }
  await checkAndNotifySkillFreshness(state,root);
  process.exit(0);
}
const store = new FactoryStore(stateFile,{readOnly:startupCommand==='watch'});
// The dashboard starts with the Factory and keeps running after this command exits.
if((['chat','intake','submit','delegate','status'].includes(startupCommand)&&!foregroundLaunch)||(temporalIntakeCommand&&startupCommand==='run')){
  const {announceDashboard}=await import('./dashboard-launch.ts');
  await announceDashboard(state);
}
let releaseForeground: (() => void) | undefined;
try {
  const command = args[0] ?? 'chat';
  if (command === 'chat') {
    if(!foregroundLaunch){
      const {missingPrerequisites}=await import('./prerequisites.ts');
      const missing=missingPrerequisites(startupConfiguration);
      if(missing.length)throw Error(missing.join(' '));
    }
    const implicitNative=process.platform==='win32'&&!args[1]&&nativeMode;
    const existing=implicitNative&&!foregroundLaunch?await repositoryOrchestrator(process.cwd(),store):undefined;
    // Configuration edits require preflight and handover. A viewer launch preserves the owner's permissions.
    const viewer=matchingOrchestrator(store,existing,startupConfiguration);
    if(viewer){
      const attached=await attachOrchestrator(store,viewer);
      if(attached!==undefined){store.close();process.exit(attached);}
    }
    const project=args[1]?loadProject(resolve(args[1])):await prepareProject(process.cwd(),store);
    if(foregroundLaunch)await validateOrchestratorLaunch(store,state,project,startupConfiguration,foregroundLaunch);
    const implicitForeground=implicitNative&&!foregroundLaunch&&(project.concurrency??Infinity)>=2;
    const callerPty=implicitForeground?await callerCoreTerminal():undefined;
    const implicitEnvironment=explicitState===undefined;
    if(implicitForeground&&!callerPty){
      const flags=originalArgs.filter(arg=>['--yolo','--no-yolo'].includes(arg));
      process.exitCode=await openOrchestrator(store,state,project,fileURLToPath(import.meta.url),flags,startupConfiguration,implicitEnvironment);
    }else{
      let liveForeground;
      if(foregroundLaunch||implicitForeground){
        releaseForeground=await lockOrchestratorStartup(state,project);
        liveForeground=await repositoryOrchestrator(process.cwd(),store);
        const winner=matchingOrchestrator(store,liveForeground,startupConfiguration);
        if(winner?.project===project.id){
          const attached=foregroundLaunch?0:await attachOrchestrator(store,winner,()=>{releaseForeground?.();releaseForeground=undefined;});
          if(attached!==undefined){releaseForeground?.();store.close();process.exit(attached);}
          liveForeground=await repositoryOrchestrator(process.cwd(),store);
        }
        if(foregroundLaunch?.worker)assertRecoveredWorker(store,project,startupConfiguration,foregroundLaunch.worker);
      }
      const selected=store.selection(),configurationMatches=isDeepStrictEqual(startupConfiguration,selected.backend?.configuration);
      const recovery=implicitForeground&&callerPty?await startupWorkerPath(store,state,project,startupConfiguration,!liveForeground&&implicitEnvironment):undefined;
      if(recovery)process.env.PATH=recovery.path;
      let intake=args[2];
      if(!args[1]){
        console.log(`Project: ${project.repo}; local delivery branch: ${project.target}.`);
        const previous=store.intakes(project.id).reverse().filter(item=>!store.matchesRetiredTemporalAssignment(item));
        const retained=(foregroundLaunch||implicitForeground)&&configurationMatches&&selected.active===project.id
          ?previous.find(item=>item.native?.owner&&sameBackendBinding(startupConfiguration?.roles.orchestrator,item.native.backend)):undefined;
        intake=(retained??previous.find(item=>!['Delivered','Completed'].includes(store.goalStatus(item.id).phase))??previous[0])?.id;
      }
      if(intake){
        const conversation=store.intake(intake);
        if(conversation.project!==project.id)throw Error('Conversation belongs to another project');
        if(store.matchesRetiredTemporalAssignment(conversation))throw Error('Use status --intake to read the retired Temporal conversation');
      }
      const retained=intake?store.intake(intake).native:undefined;
      const retainedForegroundCommand=(foregroundLaunch||implicitForeground)&&configurationMatches&&retained?.owner&&
        sameBackendBinding(startupConfiguration?.roles.orchestrator,retained.backend)?retained.backendCommand:undefined;
      const startup=await configureStartupBackend(store,project,state,fileURLToPath(import.meta.url),startupConfiguration,{
        intake,native:nativeMode,yolo:retainedForegroundCommand?.args.includes('--yolo')??effectiveYolo,retainedForegroundCommand,permissions:assignmentLaunch.permissions,
        recoveredWorker:foregroundLaunch?.worker??recovery?.worker});
      if(shouldStartSkillFreshnessCheck(command,args))launchSkillFreshnessCheck(fileURLToPath(import.meta.url),state,root);
      if(!args[1]){if(!startup)store.registerProject(project);await rememberState(project.repo,state);}
      intake=startup?.intake??intake;
      if(nativeMode){
        if(releaseForeground){
          const unlock=releaseForeground;
          const observe=setInterval(()=>{
            if(store.nativeFrontends(project.id).some(item=>item.native?.owner?.terminal===process.env.HC_TERMINAL_ID&&!item.native?.owner?.retiring))releaseForeground?.();
          },100).unref();
          releaseForeground=()=>{clearInterval(observe);releaseForeground=undefined;unlock();};
        }
        if(startup){
          const directory=join(state,'native');mkdirSync(directory,{recursive:true});
          const request=join(directory,'startup-'+randomUUID()+'.json');
          writeFileSync(request,JSON.stringify({state,project:project.id,intake,startup:startup.selection,startupRevision:startup.revision,cli:fileURLToPath(import.meta.url)}),{flag:'wx'});
          const worker=fileURLToPath(new URL(import.meta.url.endsWith('.ts')?'./native-frontend-worker.ts':'./native-frontend-worker.js',import.meta.url));
          const options={cwd:project.repo,stdio:'inherit' as const,windowsHide:true,env:nativeChildEnvironment()};
          if(releaseForeground){
            const foreground=spawn(process.execPath,[worker,request],options);
            const ignoreInterrupt=()=>{}; // The PTY foreground handles Ctrl+C.
            process.on('SIGINT',ignoreInterrupt);
            try{
              process.exitCode=await new Promise<number>((resolve,reject)=>{
                foreground.once('error',reject);
                foreground.once('close',code=>resolve(code??1));
              });
            }finally{process.off('SIGINT',ignoreInterrupt);}
          }else{
            const foreground=spawnSync(process.execPath,[worker,request],options);
            if(foreground.error)throw foreground.error;process.exitCode=foreground.status??1;
          }
        }else await nativeChat(store,project,state,fileURLToPath(import.meta.url),intake);
      }
      else await chat(store, project, state, fileURLToPath(import.meta.url), intake, yoloFlag);
    }
  } else if (command === 'watch') {
    await watchWorker(store,args[1]!,args.includes('--once'));
  } else if (command === 'project' && (args[1]==='archive'||args[1]==='unarchive')) {
    // Hides a project from the dashboard (or brings it back); its history stays. The dashboard itself refuses while work runs there.
    const id=args[2];
    if(!id||!store.projects().some(item=>item.id===id))throw Error('Usage: crucible project archive|unarchive <project-id>');
    const {setArchived}=await import('./dashboard-archive.ts');
    console.log(setArchived(state,id,args[1]==='archive')?(args[1]==='archive'?id+' is archived; its history stays.':id+' is back on the dashboard.'):id+' was already '+(args[1]==='archive'?'archived.':'shown.'));
    store.close();process.exit(0);
  } else if (command === 'dashboard') {
    const {ensureDashboard}=await import('./dashboard-launch.ts');
    const {dashboardCredentials,dashboardOrigins,ownerKey,ownerLink,ownerOrigin,revokeSessions}=await import('./dashboard-auth.ts');
    if(args.includes('--revoke')){
      // Every browser and phone signed in to this state's dashboard is signed out; the running dashboard notices at once.
      revokeSessions(dashboardCredentials(state));
      console.log('Signed out every dashboard session for '+state+'.');
      store.close();process.exit(0);
    }
    const index=args.indexOf('--origin'),requested=index<0?undefined:args[index+1]?.replace(/\/$/,'');
    if(index>=0&&(!requested||!dashboardOrigins(process.env.LOCALAPPDATA).includes(requested)))
      throw Error('Choose an origin listed under dashboard.origins in config.json.');
    const key=ownerKey(dashboardCredentials(state));
    const result=await ensureDashboard(state,{force:true});
    if(!result)throw Error('The dashboard could not start: ports 8240 to 8259 are all taken');
    const link=ownerLink(requested??ownerOrigin(state,result.port),key,result.instance);
    console.log(link);
    if(!requested&&!args.includes('--no-open'))spawn('cmd.exe',['/d','/c','start','',link],{detached:true,stdio:'ignore',windowsHide:true}).unref();
  } else if (command === 'open') {
    const intake=store.intakes().find(item=>item.id===args[1]);
    if(intake?.temporalAdmission){const {openGoalWorkers}=await import('./herdr-view.ts');console.log(JSON.stringify(await openGoalWorkers(store,intake.id),null,2));}
    else console.log(await openWorkerView(store,state,args[1]!));
  } else if (command === 'intake') {
    const project = loadProject(resolve(args[1]!));
    (await import('./dashboard-actions.ts')).rememberProjectFile(state,project.id,args[1]!);
    const message = readFileSync(args[2]!, 'utf8');
    if(!message.trim())throw Error('Intake needs a user message');
    const previous = args[3] ? store.intake(args[3]) : undefined;
    if (previous && previous.project !== project.id) throw new Error('Conversation belongs to another project');
    if (previous?.projectConfigFile && previous.projectConfigFile.toLowerCase() !== project.configFile?.toLowerCase())
      throw new Error(`Continue this conversation with its project file ${previous.projectConfigFile}`);
    ensureTemporalRoute(store, project);
    {
      const continuing=previous?.temporalAdmission?.runId&&!!openIntakeQuestion(previous);
      if (previous && (!store.temporalRouteForIntake(previous.id) || !continuing && (previous.native || previous.job ||
          previous.jobs?.length || previous.temporalAdmission || previous.invocation))) {
        throw new Error(`Start separate work with crucible intake "${args[1]}" "${args[2]}"${stateOption>=0?` --state "${state}"`:''}. To change an assigned outcome, use crucible amend --intake ${previous.id} <revision> <request-id> <message.txt> <outcome>.`);
      }
      if (!continuing && previous?.pending && (previous.messages.at(-1)?.role !== 'user' || previous.messages.at(-1)?.content !== message)) {
        throw new Error('Wait for the current intake turn before replying');
      }
      // A pending turn, or one without a qualified selection, keeps its captured permissions unless a flag explicitly asks for a change.
      const retained = previous ? retainedIntakeBackend(previous,yoloFlag ?? (previous.pending || !previous.temporalBackend ? undefined : assignmentLaunch.yolo),assignmentLaunch.permissions) : undefined;
      const backend = retained === undefined
        ? await prepareStartupBackend(store, project, state, startupConfiguration, assignmentLaunch)
        : retained;
      if (!store.temporalRouteForRepository(project.repo)) throw new Error('The Temporal repository route changed during intake');
      // A project file that now names another backend is this project's latest launch: running goals of the project follow it.
      const active = store.selection();
      if (backend && retained === undefined && !active.requested && !sameBackendSelection(active.backend, backend)) {
        const request = store.requestSelection(project, backend);
        store.completeSelection(request.revision, project.id);
      }
      if (previous && store.intake(previous.id).revision !== previous.revision) throw new Error('Stale intake revision');
      let intake = previous;
      if (!intake) {
        intake = store.createIntake(project.id, message, { backend: backend ?? null, project });
      } else if (continuing) {
        intake = store.continueIntakePlanning(intake.id,intake.revision,message,project,backend??null);
      } else if (!intake.pending) {
        intake = store.requestIntakeMessage(intake.id, message, { revision: intake.revision, backend: backend ?? null, project });
      } else if (!intake.temporalProject || (intake.temporalBackend === undefined && !intake.temporalTurnInvocation)) {
        intake = store.updateIntake(intake.id, intake.revision, {
          temporalProject: intake.temporalProject ?? project,
          projectConfigFile: intake.projectConfigFile ?? project.configFile,
          ...(!intake.temporalTurnInvocation ? { temporalBackend: backend ?? null } : {}),
        });
      }
      let result = intake;
      if(!intake.temporalAdmission){
        console.error(`Planning turn retained as intake ${intake.id}.`);
        const {processTemporalConsoleTurn}=await import('./temporal-delegation.ts');
        result=await processTemporalConsoleTurn(store,state,intake.id,new AbortController().signal);
      }
      const { temporalTurnInvocation: _invocation, ...visible } = result;
      const stateSuffix = stateOption >= 0 ? ` --state "${state}"` : '';
      // Text for the human at the terminal; --json returns the complete document on stdout instead.
      const printReply = (document: Parameters<typeof intakeReplyText>[0]) => {
        const file = writeIntakeReply(state, document), failure = failedTurn(document);
        // A failed turn is an error: stderr and a non-zero exit, with the diagnostic document kept.
        if (failure) {
          if (jsonOutput) console.log(JSON.stringify(document, null, 2));
          console.error(intakeReplyText(document, file));
          process.exitCode = 1;
          return;
        }
        console.log(jsonOutput ? JSON.stringify(document, null, 2) : intakeReplyText(document, file));
      };
      if (result.ready && result.start && !result.temporalAdmission) {
        // A settled brief the human asked to have built starts at once, as in the native Orchestrator.
        const { delegateSelectedTemporalIntake } = await import('./temporal-delegation.ts');
        const receipt = await delegateSelectedTemporalIntake(store, state, result.id, result.revision, yoloFlag);
        printReply({ ...visible, started: receipt, next: `crucible status --intake ${result.id}${stateSuffix}` });
      } else if(result.temporalAdmission){
        const {temporalConversationStatus}=await import('./temporal-assignment-status.ts');
        const status=await temporalConversationStatus(store,result.id,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233');
        printReply({...visible,started:status&&'tickets' in status?{tickets:status.tickets}:{},status,
          next:`crucible status --intake ${result.id}${stateSuffix}`});
      } else {
        const next = result.ready ? `crucible delegate ${result.id} ${result.revision}${stateSuffix}`
          : `crucible intake <project.json> <reply.txt> ${result.id}${stateSuffix}`;
        printReply({ ...visible, next });
      }
    }
  } else if (command === 'conversation') {
    const { temporalConversationStatus } = await import('./temporal-assignment-status.ts');
    const address = process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
    const conversations = await Promise.all((args[1] ? [store.intake(args[1])] : store.intakes())
      .map(async intake => {
        const status = intake.temporalAdmission || (intake.pending && intake.temporalTurn)
          ? await temporalConversationStatus(store, intake.id, address) : undefined;
        return { ...intake, status: status ?? store.goalStatus(intake.id) };
      }));
    console.log(JSON.stringify(args[1] ? conversations[0] : conversations, null, 2));
  } else if (command === 'delegate') {
    const revision = Number(args[2]);
    if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('Delegate needs the reviewed intake revision');
    const {delegateSelectedTemporalIntake}=await import('./temporal-delegation.ts');
    console.log(JSON.stringify(await delegateSelectedTemporalIntake(store,state,args[1]!,revision,yoloFlag),null,2));
  } else if (temporalIntakeCommand) {
    const intake = args[2];
    if (!intake) throw new Error('Factory needs an intake ID after --intake');
    const address = process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
    const { historyUnavailable, inspectTemporalIntake, missingHistory, requestTemporalControl, requestTemporalRecheck,
      statusReadbackUnavailable } = await import('./temporal-assignment-status.ts');
    if (command === 'run') {
      const { restoreTemporalWorker } = await import('./temporal-delegation.ts');
      if (!await restoreTemporalWorker(store, state, intake)) {
        throw new Error('Worker recovery needs a retained intake admission or issued planning turn on the selected Temporal route');
      }
      console.log(JSON.stringify({ engine: 'temporal', intake, worker: 'ready' }, null, 2));
    } else if (command === 'status') {
      const {noWorker,recoverMissingWorker,workerStartCommand}=await import('./worker-supervision.ts');
      if(!store.runnerIsAlive()) await recoverMissingWorker(store,state,undefined);
      let goalRunning: boolean | undefined;
      const status = await inspectTemporalIntake(store, intake, address, args[3], running => { goalRunning = running; }).catch(error => {
        const historyMissing = missingHistory(error);
        if (!historyMissing && (store.runnerIsAlive() || !statusReadbackUnavailable(error))) throw error;
        const retained = store.intake(intake).temporalAdmission ?? store.intake(intake).temporalTurn;
        return { engine: 'temporal', workflowId: retained?.workflowId, runId: retained?.runId,
          ...(historyMissing ? historyUnavailable(store, intake) : { status: 'UNAVAILABLE', goal: store.goalStatus(intake) }) };
      });
      if (goalRunning ?? ['RUNNING', 'UNAVAILABLE', 'HISTORY_UNAVAILABLE'].includes(status.status)) {
        if (!store.runnerIsAlive()) console.error(`${noWorker}. To start it, run ${workerStartCommand(state,intake)}.`);
        const {lastWorkerExit,workerEvents}=await import('./worker-log.ts');
        const lastExit=lastWorkerExit(workerEvents(state));
        if(lastExit) console.error(lastExit);
      }
      console.log(JSON.stringify(status, null, 2));
    } else if (command === 'cancel') {
      console.log(JSON.stringify(await requestTemporalControl(store, intake, address, { kind: 'cancel', outcome: args[3] }), null, 2));
    } else if(command==='recheck'){
      const outcome=args[3];
      if(!outcome)throw Error('Usage: crucible recheck --intake <intake-id> <outcome>');
      const result=await requestTemporalRecheck(store,intake,address,outcome);
      console.log(JSON.stringify({...result,intake,outcome},null,2));
      if(result.status==='not-applicable'){
        console.error(result.reason);
        process.exitCode=1;
      }
    } else {
      const expectedRevision = Number(args[3]);
      const updateId = args[4];
      if (!args[3]?.trim() || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !updateId?.trim()) {
        throw new Error('Temporal control needs the current control revision and a stable request ID');
      }
      const control = command === 'amend'
        ? { kind: 'amend' as const, expectedRevision, updateId, instruction: readFileSync(args[5]!, 'utf8'), outcome: args[6] }
        : { kind: command as 'pause'|'resume', expectedRevision, updateId, outcome: args[5] };
      console.log(JSON.stringify(await requestTemporalControl(store, intake, address, control), null, 2));
    }
  } else if (command === 'status') {
    const { activeWorkerIntake,temporalConversationStatus } = await import('./temporal-assignment-status.ts');
    const { noWorker,recoverMissingWorker,workerStartCommand } = await import('./worker-supervision.ts');
    if(!store.runnerIsAlive()){
      let intake:string|undefined;
      try {
        intake=await activeWorkerIntake(store);
        if(intake){
          const recovery=await recoverMissingWorker(store,state,intake);
          if(recovery) console.error(recovery);
        }
      } catch(error) {
        console.error(`Worker recovery could not confirm or restore active work. ${String(error)}`);
      }
      if(intake && !store.runnerIsAlive()){
        console.error(`${noWorker}. To start it, run ${workerStartCommand(state,intake)}.`);
        const {lastWorkerExit,workerEvents}=await import('./worker-log.ts');
        const lastExit=lastWorkerExit(workerEvents(state));
        if(lastExit) console.error(lastExit);
      }
    }
    const address = process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
    console.log(JSON.stringify(await Promise.all(store.intakes().map(async intake => ({ intake: intake.id, project: intake.project,
      status: intake.temporalAdmission || (intake.pending && intake.temporalTurn)
        ? await temporalConversationStatus(store, intake.id, address) : store.goalStatus(intake.id) }))), null, 2));
  } else if (command === 'cleanup') {
    const project = args[1] ? loadProject(resolve(args[1])) : await prepareProject(process.cwd(), store);
    const { cleanupProjectWorktrees, formatCleanupResults } = await import('./worktree-cleanup.ts');
    console.log(formatCleanupResults(await cleanupProjectWorktrees(store, state, project)));
  } else if (command === 'release') {
    // Frees the repository from this state so another state folder can use it; refuses while work is unfinished.
    const project = loadProject(resolve(args[1] ?? projectFileName(process.cwd())));
    const { releaseRepository } = await import('./repository-release.ts');
    const result = await releaseRepository(store, project);
    console.log(result.reason);
    if (!result.released) process.exitCode = 1;
  } else if (command === 'submit') {
    const project = loadProject(resolve(args[1]!));
    const brief = JSON.parse(readFileSync(args[2]!, 'utf8'));
    if (typeof brief.outcome !== 'string' || !brief.outcome.trim()
      || !Array.isArray(brief.acceptance) || !brief.acceptance.length
      || brief.acceptance.some((item: unknown) => typeof item !== 'string' || !item.trim())) {
      throw new Error('A brief needs an outcome and observable acceptance');
    }
    const dependencies = brief.dependencies ?? [];
    if (!Array.isArray(dependencies)) throw new Error('Dependencies must be job IDs');
    ensureTemporalRoute(store, project);
    {
      if (dependencies.length) throw new Error('Temporal submissions need a brief without legacy job dependencies');
      await new GitDelivery().target(project);
      if (!store.temporalRouteForRepository(project.repo)) throw new Error('The Temporal repository route changed during submission');
      const intake = store.createIntake(project.id, brief.outcome, {
        brief: { outcome: brief.outcome, acceptance: brief.acceptance, dependencies, effect: brief.effect },
        project,
      });
      const { delegateSelectedTemporalIntake } = await import('./temporal-delegation.ts');
      try {
        const receipt = await delegateSelectedTemporalIntake(store, state, intake.id, intake.revision, yoloFlag);
        console.log(JSON.stringify({ intake: intake.id, ...receipt }, null, 2));
      } catch (error) {
        const retained = store.intake(intake.id);
        console.error(`Submission retained as intake ${retained.id}, revision ${retained.revision}.`);
        throw error;
      }
    }
  } else {
    throw new Error('Usage: factory init [directory] [--id <id>] [--check "<name>=<command line>"]... [--backend-cli <cli>] [--model <model>] [--reasoning <effort>] [--github [owner/name]] [--private|--public] [--force] | chat [project.json] [intake-id] | intake <project.json> <message.txt> [intake-id] [--json] | send <intake-id> <session-id> <request-uuid> <message.txt> | conversation [intake-id] | delegate <intake-id> <revision> | submit <project.json> <brief.json> | status | dashboard [--no-open] | project archive|unarchive <project-id> | open <intake-id> | config [project.json] | cleanup [project.json] | release [project.json] | run|status|pause|resume|cancel|amend --intake <intake-id> | recheck --intake <intake-id> <outcome>; optional --state <directory>');
  }
} catch (error) {
  console.error(String(error));
  process.exitCode = 1;
} finally {
  try { releaseForeground?.(); }
  finally { store.close(); }
}
