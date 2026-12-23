import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {join,sep} from 'node:path';
import {setTimeout} from 'node:timers/promises';
import {projectLabel} from '../state/project-identity.ts';
import type {FactoryStore,NativeFrontend} from '../store.ts';
import type {Project} from '../project/project.ts';
import type {NativeBinding} from './native-tools.ts';
import {processIdentity} from '../platform/process-identity.ts';
import {assertRunnerNativeEnvironment} from '../agents/chat.ts';
import {ensureTemporalRoute} from '../project/temporal-route.ts';
import {herdrApp} from '../agents/herdr-view.ts';
import {nativeUserEvents,nativeBootstrap,captureNativeInput} from '../agents/native-journal.ts';
import {copilotSessionArgs} from '../agents/copilot-session.ts';
import {defaultCopilot} from '../agents/copilot.ts';
import {copilotForegroundEnv,factoryPaneTitle,reportFactoryPane} from '../platform/terminal-appearance.ts';
import {captureInstructions,engineeringGuidance,nativeAgentPrompt} from '../contracts/engineering-skills.ts';
import type {BackendSelection} from '../agents/backend-config.ts';
import {restoreTemporalWorker} from '../work/temporal-delegation.ts';
import {nativeModelArgs} from '../agents/native-model.ts';
import {attachWorkerJob} from '../platform/windows-job.ts';
import {codebaseMemoryGuidance,codebaseMemoryProviderArgs,prepareCodebaseMemory} from '../memory/codebase-memory.ts';
import {launchEnvironmentMcp,planEnvironmentMcp,sweepEnvironmentMcpDirectories} from '../checks/environment-mcp.ts';
import {claudeForegroundLaunch,claudeForegroundResuming} from '../agents/claude-frontend.ts';
import {finishNativeForegroundTurn} from './native-foreground-cost.ts';

/** The stable parent of content-addressed instruction snapshots, when the snapshot lives under it. */
export function stableInstructionDirectory(state:string,snapshot:string):string{
  const parent=join(state,'instructions'),relative=snapshot.slice(parent.length+1);
  return snapshot.toLowerCase().startsWith(parent.toLowerCase()+sep)&&relative&&!/[\\/]/.test(relative)?parent:snapshot;
}

export async function nativeChat(store:FactoryStore,project:Project,state:string,cli:string,id?:string,startup?:BackendSelection,startupRevision?:number):Promise<void>{
  assertRunnerNativeEnvironment(store);
  const expected=startup?{backend:startup,revision:startupRevision??store.selection().revision}:undefined;
  const backend=startup?.configuration?.roles.orchestrator,command=backend?startup?.commands[backend.cli]:startup?.commands.copilot;
  if(backend&&backend.cli!=='copilot'&&backend.cli!=='claude')throw Error('Native foreground requires the selected Copilot or Claude backend');
  const provider=backend?.cli??'copilot';
  if(backend&&!command?.executable)throw Error('A qualified Copilot executable is required');
  if(startup&&(!process.stdin.isTTY||!process.stdout.isTTY||!process.env.HC_TERMINAL_ID))throw Error('Configured foreground requires a native Herdr PTY');
  if((project.concurrency??Infinity)<2)
    throw Error('The configured single model slot cannot host a native foreground and its worker; use the controlled console or update project capacity');
  const suppliedInstructions=captureInstructions(state),workflow=engineeringGuidance('native',suppliedInstructions); // Validate before changing selection, routing or reserving a foreground owner.
  if(!startup)store.registerProject(project);
  ensureTemporalRoute(store,project);
  const temporal=store.temporalRouteForRepository(project.repo)!;
  const existing=store.nativeFrontends(project.id)[0];
  if(existing){
    if(startup)throw Error('An existing native foreground owner superseded this startup');
    if(existing.native!.owner!.terminal)try{await herdrApp('pane.focus',{terminal:existing.native!.owner!.terminal});}catch{ /* The running session remains authoritative. */ }
    console.log('This project already has a native factory session open.');return;
  }
  let space:string|undefined;try{space=(await herdrApp('status')).space;}catch{ /* Native Copilot also works without the desktop window. */ }
  const identity=processIdentity(process.pid);if(!identity)throw Error('Cannot establish native foreground ownership');
  const owner:NonNullable<NativeFrontend['owner']>={pid:process.pid,identity,token:randomUUID(),space,terminal:process.env.HC_TERMINAL_ID,waiting:true,
    ...(startup?{job:randomUUID(),inputReady:false}:{})};
  let intake=id?store.intake(id):undefined;
  if(intake&&intake.project!==project.id)throw Error('Conversation belongs to another project');
  if(temporal&&intake){
    await restoreTemporalWorker(store,state,intake.id);
    intake=store.intake(intake.id);
  }
  const sameProvider=(intake?.native?.backend?.cli??'copilot')===provider;
  const native:NativeFrontend={...intake?.native,session:sameProvider?intake?.native?.session??randomUUID():randomUUID(),owner,suppliedInstructions,loadedInstructions:undefined,
    backend,backendCommand:command,codexSession:undefined,codexJournal:undefined,journalCursor:sameProvider?intake?.native?.journalCursor:undefined};
  const existingEvents=provider==='claude'?[]:nativeUserEvents(native.session),resuming=provider==='claude'?claudeForegroundResuming(native.session,project.repo):existingEvents.length>0;
  if(!existingEvents.some(event=>event.id===native.journalCursor))native.journalCursor=existingEvents.at(-1)?.id;
  intake=store.reserveNativeIntake(project.id,native,intake,expected);
  captureNativeInput(store,intake.id,nativeBootstrap);
  const directory=join(state,'native',intake.id),plugin=join(directory,'plugin'),bindingPath=join(directory,'binding.json');
  mkdirSync(join(plugin,'agents'),{recursive:true});
  if(startup){
    attachWorkerJob(owner.job!,owner.pid,owner.identity);owner.origin=intake.id;
    writeFileSync(join(directory,'frontend-owner.json'),JSON.stringify({job:owner.job,pid:owner.pid,identity:owner.identity}));
  }
  const bootstrap=nativeBootstrap;
  // The servers this launch attaches or lacks are decided once and recorded, so the planning turn names what the session has.
  const environmentPlan=planEnvironmentMcp(project.environments,provider,project.repo);
  const binding:NativeBinding={state,project:project.id,intake:intake.id,session:native.session,...owner,bootstrap,nodeExecutable:process.execPath,backend,backendConfiguration:startup?.configuration,
    ...(project.environments?.length?{environmentMcp:{attached:environmentPlan.attached,unavailable:environmentPlan.unavailable}}:{})};
  writeFileSync(bindingPath,JSON.stringify(binding));
  rmSync(join(directory,'mcp.json'),{force:true}); // Retire the previously generated factory transport on resume.
  const extension=import.meta.url.endsWith('.ts')?'ts':'js';
  const notifications=join(directory,'notifications'),entry=join(notifications,'com.github.copilot/extensions/worker-reports');
  mkdirSync(entry,{recursive:true});
  writeFileSync(join(notifications,'plugin.json'),JSON.stringify({$schema:'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',name:'herdr-factory-reports',version:'0.1.0'}));
  const relay=new URL('./native-notifications.'+extension,import.meta.url).href;
  writeFileSync(join(entry,'extension.mjs'),`import {joinSession} from '@github/copilot-sdk/extension';\nimport {observeFactory} from ${JSON.stringify(relay)};\nawait observeFactory(joinSession,${JSON.stringify(bindingPath)});\n`);
  rmSync(join(plugin,'hooks','hooks.json'),{force:true});
  writeFileSync(join(plugin,'plugin.json'),JSON.stringify({name:'herdr-factory-ui',version:'0.1.0',agents:'agents/'}));
  writeFileSync(join(plugin,'agents/orchestrator.agent.md'),'---\nname: orchestrator\ndescription: Crucible orchestrator\n---\n\n'+nativeAgentPrompt(suppliedInstructions));
  while(true){
    const active=store.list(project.id).filter(job=>['Working','Verifying','Integrating'].includes(job.phase)).length;
    const invocations=store.intakes(project.id).filter(item=>item.invocation).length;
    if(active+invocations<(project.concurrency??Infinity))break;
    console.log('Waiting for counted model capacity; existing workers continue.');await setTimeout(1000);
  }
  const current=store.intake(intake.id);
  if(current.native?.owner?.token!==owner.token||current.native.owner.retiring)throw Error('Native startup ownership changed or is retiring');
  store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native.owner,...(startup?{origin:intake.id,inputReady:true}:{}),waiting:false}}});
  const title=factoryPaneTitle('Orchestrator',projectLabel(project));
  reportFactoryPane('Orchestrator','working',title);
  const memory=await prepareCodebaseMemory(project.repo,project.codebaseMemory!==false);
  writeFileSync(join(directory,'codebase-memory.json'),JSON.stringify(memory));
  sweepEnvironmentMcpDirectories(); // A directory a crashed session left, whichever CLI this launch uses.
  for(const warning of environmentPlan.warnings)process.stderr.write('Orchestrator: '+warning+'\n');
  let environmentMcp:ReturnType<typeof launchEnvironmentMcp>|undefined,status:ReturnType<typeof setInterval>|undefined;
  const ignoreInterrupt=()=>{};
  // One try/finally from the launch setup on, so a throw anywhere in it still releases the owner reservation and the credential file.
  try{
  environmentMcp=launchEnvironmentMcp(environmentPlan);
  const nativeArgs=['--session-id',native.session,...(memory.status==='ready'?codebaseMemoryProviderArgs('copilot',project.repo,memory.executable!,true):[]),...(provider==='copilot'?environmentMcp.args:[]),
    ...(resuming?[]:['--name','Orchestrator · '+projectLabel(project)]),
    '--plugin-dir',plugin,'--plugin-dir',notifications,'--add-dir',workflow.directory,'--experimental','--agent','herdr-factory-ui:orchestrator',...copilotSessionArgs(project.repo,'orchestrator',{resume:resuming,foreground:true,preferences:store.project(project.id).modelPreferences}),'--yolo','-i',bootstrap+'\n\n'+codebaseMemoryGuidance(memory)];
  const selectedArgs=backend?nativeModelArgs(nativeArgs,{modelId:backend.model,reasoningEffort:backend.reasoning}):nativeArgs;
  const launch=provider==='claude'?claudeForegroundLaunch({directory,bindingPath,session:native.session,resuming,name:'Orchestrator · '+projectLabel(project),
    backend:backend!,command:command!,systemPrompt:nativeAgentPrompt(suppliedInstructions),initialPrompt:bootstrap+'\n\n'+codebaseMemoryGuidance(memory),
    // Claude asks to trust each new directory; the per-revision snapshot lives under one stable parent it trusts once.
    environmentMcpArgs:environmentMcp.args,addDirectories:[stableInstructionDirectory(state,workflow.directory)],...(memory.status==='ready'?{codebaseMemory:{executable:memory.executable!}}:{})})
    :{executable:command?.executable??process.env.COPILOT_EXECUTABLE??defaultCopilot,args:[...(command?.args??[]),...selectedArgs]};
  const child=spawn(launch.executable,launch.args,
    {cwd:project.repo,env:provider==='claude'?process.env:copilotForegroundEnv(process.env,Boolean(process.stdout.isTTY)),stdio:'inherit',windowsHide:true});
  if(child.pid){const current=store.intake(intake.id);store.updateIntake(current.id,current.revision,{native:{...current.native!,owner:{...current.native!.owner!,childPid:child.pid,childIdentity:processIdentity(child.pid)}}});}
  process.on('SIGINT',ignoreInterrupt);
  let last='';
  status=setInterval(()=>{
    try{const selected=JSON.parse(readFileSync(bindingPath,'utf8')) as NativeBinding,front=store.intake(selected.intake).native;
      const needsUser=store.conversationJobs(store.intake(selected.intake)).some(job=>job.phase==='Waiting'&&job.waiting?.kind==='requirements');
      const state=front?.active?'working':needsUser?'blocked':'idle';if(state!==last){last=state;reportFactoryPane('Orchestrator',state,title);}}
    catch{ /* Metadata may be changing atomically during a new-goal switch. */ }
  },500);
  {
    const code=await new Promise<number>((resolve,reject)=>{child.once('error',reject);child.once('close',code=>resolve(code??1));});
    if(code)process.exitCode=code;
  }
  }finally{
    clearInterval(status);process.removeListener('SIGINT',ignoreInterrupt);
    try{finishNativeForegroundTurn(bindingPath,owner.token);}
    catch(error){process.stderr.write('Orchestrator: Could not record foreground usage. '+String(error)+'\n');}
    for(const item of store.intakes().filter(item=>item.native?.owner?.token===owner.token))store.updateIntake(item.id,item.revision,{native:{...item.native!,owner:startup?item.native!.owner:undefined,active:false}});
    reportFactoryPane('Orchestrator','idle',title);
    environmentMcp?.cleanup(); // The Claude credential file goes with the session, also when launch setup throws.
  }
}
