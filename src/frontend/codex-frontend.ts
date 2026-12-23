import {codexForegroundSessionCost} from '../agents/codex-foreground-cost.ts';
import {foregroundCodexUsage,foregroundCostRechecked,foregroundHasCostLimits} from '../runtime/invocation-cost.ts';
import {restoreTemporalWorker} from '../work/temporal-delegation.ts';
import {projectLabel} from '../state/project-identity.ts';
import type {FactoryStore,NativeFrontend} from '../store.ts';
import type {Project} from '../project/project.ts';
import type {CliCommand} from '../platform/cli-runtime.ts';
import type {BackendConfiguration,BackendBinding,BackendSelection} from '../agents/backend-config.ts';
import {randomUUID} from 'node:crypto';
import {appendFileSync,existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {processIdentity} from '../platform/process-identity.ts';
import {attachWorkerJob} from '../platform/windows-job.ts';
import {captureInstructions,nativeAgentPrompt} from '../contracts/engineering-skills.ts';
import {openNativeFactory,type NativeBinding} from './native-tools.ts';
import {planEnvironmentMcp,sweepEnvironmentMcpDirectories} from '../checks/environment-mcp.ts';
import {nativeBootstrap} from '../agents/native-journal.ts';
import {openCodexSession} from '../agents/codex-session.ts';
import {codexInputObserver} from './codex-input.ts';
import {codexDelegationObserver} from './codex-delegation.ts';
import {codexInstructionObserver} from '../agents/codex-instructions.ts';
import {codexInstructionRefresh} from './codex-instruction-refresh.ts';
import {observeCodexFactory} from './codex-reports.ts';
import {codexReportContext} from '../agents/codex-report-context.ts';
import type {CodexConnection,CodexNotification} from '../agents/codex-connection.ts';
import {herdrApp} from '../agents/herdr-view.ts';
import {factoryPaneTitle,reportFactoryPane} from '../platform/terminal-appearance.ts';
import {nativeLaunchEnvironment,temporalNativeEnvironment} from '../platform/native-launch-environment.ts';
import {codebaseMemoryGuidance,codebaseMemoryProviderArgs,codebaseMemoryRuntimeStatus,prepareCodebaseMemory,type CodebaseMemoryStatus} from '../memory/codebase-memory.ts';

export function codexFrontendCommand(command:CliCommand,bindingFile:string,environment:NodeJS.ProcessEnv=process.env,memory?:CodebaseMemoryStatus,environmentMcpArgs:string[]=[]):CliCommand{
 const extension=import.meta.url.endsWith('.ts')?'ts':'js',bridge=fileURLToPath(new URL('../codex-mcp.'+extension,import.meta.url));
 const selected=nativeLaunchEnvironment(environment);
 // Codex filters inherited MCP environment variables. Bind only Factory's explicit executable paths.
 const paths=['HERDR_CORE_PATH','HERDR_APP_PATH'].flatMap(name=>selected[name]===null?[]:
  ['-c','mcp_servers.herdr_factory.env.'+name+'='+JSON.stringify(selected[name])]);
 return {...command,args:[...command.args,
  ...(memory?.status==='ready'?codebaseMemoryProviderArgs('codex',memory.workspace!,memory.executable!,true):[]),
  ...environmentMcpArgs,
  '-c','mcp_servers.herdr_factory.command='+JSON.stringify(process.execPath),
  '-c','mcp_servers.herdr_factory.args='+JSON.stringify([bridge,bindingFile]),...paths]};
}

export function codexResumeSession(previous:NativeFrontend|undefined,backend:BackendBinding):string|undefined{
 return backend.cli==='codex'&&previous?.backend?.cli==='codex'
  &&previous.codexSession?.id===previous.session&&existsSync(previous.codexSession.path)?previous.session:undefined;
}

export function publishCodexThread(store:FactoryStore,id:string,owner:NonNullable<NativeFrontend['owner']>,thread:string):void{
 const current=store.intake(id);
 const actual=current.native?.owner;
 if(!actual||actual.token!==owner.token||actual.pid!==owner.pid||actual.identity!==owner.identity)throw Error('Native startup ownership changed');
 if(actual.retiring)throw Error('Native startup ownership is retiring');
 store.updateIntake(current.id,current.revision,{native:{...current.native!,session:thread,owner:{...actual,waiting:false,origin:id,inputReady:true},
  codexJournal:{intake:id,session:thread,owner:owner.token,baseCursor:current.native!.journalCursor}}});
}

export function observeCodexForegroundInput(factory:ReturnType<typeof openNativeFactory>,thread:string,ownedInputs:Set<string>,
 getSession:()=>{thread:string;connection:CodexConnection}|undefined,inputProvenance:string,error:(error:unknown)=>void){
 return codexInputObserver(factory,thread,ownedInputs,{ready:false,
  submit:async(text,_expectedTurnId,reportId)=>{
   const session=getSession();
   if(!session)throw Error('Native Codex foreground is not ready to continue the retained request');
   const current=factory.context('model');
   if(session.thread!==thread||current.binding.session!==thread)throw Error('Native Codex continuation session changed');
   const clientId=reportId??randomUUID();ownedInputs.add(clientId);
   appendFileSync(inputProvenance,JSON.stringify({session:thread,clientId})+'\n');
   // Preserve the settings already applied by openCodexSession.
   await session.connection.request('turn/start',{threadId:thread,clientUserMessageId:clientId,
    ...(reportId?{input:[],additionalContext:codexReportContext(text)}:{input:[{type:'text',text}]})});
  },error
 });
}

/** Dedicated frontend process: startup owns preflight/cutover and the runner;
 * its entrypoint exits after return so kill-on-close fences every descendant. */
export async function nativeCodexChat(store:FactoryStore,project:Project,state:string,command:CliCommand,configuration:BackendConfiguration,id?:string,startup?:BackendSelection,startupRevision?:number):Promise<void>{
 const expected={backend:startup??{configuration,commands:{codex:command}},revision:startupRevision??store.selection().revision};
 if(!process.stdin.isTTY||!process.stdout.isTTY||!process.env.HC_TERMINAL_ID)throw Error('Codex foreground requires a native Herdr PTY');
 const backend=configuration.roles.orchestrator;
 if(backend.cli!=='codex')throw Error('Codex foreground requires the configured Codex backend');
 if(store.nativeFrontends(project.id).length)throw Error('Existing native factory ownership must be reconciled before opening Codex');
 let intake=id?store.intake(id):undefined;
 if(intake&&intake.project!==project.id)throw Error('Conversation belongs to another project');
 if(intake&&store.temporalRouteForIntake(intake.id)){
  await restoreTemporalWorker(store,state,intake.id);
  intake=store.intake(intake.id);
 }
 const suppliedInstructions=captureInstructions(state),prompt=nativeAgentPrompt(suppliedInstructions);
 const identity=processIdentity(process.pid);if(!identity)throw Error('Cannot establish Codex frontend ownership');
 let space:string|undefined;try{space=(await herdrApp('status')).space;}catch{ /* Core PTY remains usable without desktop presentation. */ }
 const job=randomUUID(),owner={pid:process.pid,identity,token:randomUUID(),job,space,terminal:process.env.HC_TERMINAL_ID,waiting:true,inputReady:false};
 const previous=intake?.native,resumedSession=codexResumeSession(previous,backend),resuming=!!resumedSession;
 const native:NativeFrontend={...previous,backend,backendCommand:command,session:resumedSession??randomUUID(),owner,suppliedInstructions,loadedInstructions:undefined,
  codexSession:resuming?previous?.codexSession:undefined,codexGoalJournal:resuming?previous?.codexGoalJournal:undefined,
  codexJournal:undefined,journalCursor:resuming?previous?.journalCursor:undefined};
 intake=store.reserveNativeIntake(project.id,native,intake,expected);
 let session:Awaited<ReturnType<typeof openCodexSession>>|undefined,factory:ReturnType<typeof openNativeFactory>|undefined,observer:ReturnType<typeof codexInputObserver>|undefined;
 let delegation:ReturnType<typeof codexDelegationObserver>|undefined;const pendingDelegation:CodexNotification[]=[];
 let instructions:ReturnType<typeof codexInstructionObserver>|undefined,instructionError:string|undefined;
 let cost:ReturnType<typeof codexForegroundSessionCost>|undefined;
 const ignoreInterrupt=()=>{};
 const reporting=new AbortController();
 const title=factoryPaneTitle('Orchestrator',projectLabel(project));
 try{
 reportFactoryPane('Orchestrator','working',title);
 const directory=join(state,'native',intake.id),bindingFile=join(directory,'binding.json');mkdirSync(directory,{recursive:true});
 const record=(name:string,value:unknown)=>{
  const path=join(directory,name+'.json'),temporary=path+'.tmp';writeFileSync(temporary,JSON.stringify(value));renameSync(temporary,path);
 };
 const observeInstructions=(event?:CodexNotification)=>{
  try{
   if(event){if(!instructions?.accept(event))return;}else instructions?.refresh();
   if(instructionError)record('instruction-observation-recovered',{session:binding.session,status:'observing'});
   instructionError=undefined;
  }
  catch(error){
   if(instructionError!==String(error)){
    instructionError=String(error);record('instruction-observation-error',{session:binding.session,error:instructionError});
    process.stderr.write('Orchestrator: native instruction evidence is unavailable. '+instructionError+'\n');
   }
  }
 };
 let binding:NativeBinding={state,project:project.id,intake:intake.id,session:native.session,...owner,backend,backendConfiguration:configuration,
  bootstrap:nativeBootstrap,nodeExecutable:process.execPath,initializing:true,
  ...(store.temporalRouteForRepository(project.repo)?{temporalEnvironment:temporalNativeEnvironment()}: {})};
 const publish=()=>{writeFileSync(bindingFile+'.tmp',JSON.stringify(binding));renameSync(bindingFile+'.tmp',bindingFile);};
 attachWorkerJob(job,process.pid,identity);record('frontend-owner',{job,pid:process.pid,identity});
 const inputProvenance=join(directory,'factory-inputs.jsonl');
 if(!existsSync(inputProvenance))writeFileSync(inputProvenance,'',{flag:'wx'});
 const ownedInputs=new Set<string>();
 process.on('SIGINT',ignoreInterrupt);
   const memory=await prepareCodebaseMemory(project.repo,project.codebaseMemory!==false);record('codebase-memory',memory);
  // Codex loads every server the owner configured; the plan disables each profile server this session must not have.
  const environmentPlan=planEnvironmentMcp(project.environments,'codex',project.repo);
  sweepEnvironmentMcpDirectories(); // A directory a crashed Claude session left, whichever CLI this launch uses.
  for(const warning of environmentPlan.warnings)process.stderr.write('Orchestrator: '+warning+'\n');
  if(project.environments?.length)binding={...binding,environmentMcp:{attached:environmentPlan.attached,unavailable:environmentPlan.unavailable}};
  let selectedModel=backend.model,selectedEffort=backend.reasoning;
  const enforce=foregroundHasCostLimits(project,intake);
  cost=codexForegroundSessionCost(enforce,(params,busy)=>{
   if(!factory)throw Error('Native Codex foreground is not ready to admit a turn');
   const {intake}=enforce?factory.context('model'):factory.boundContext();
   return foregroundCodexUsage(store,intake,typeof params.model==='string'?params.model:selectedModel,
    typeof params.effort==='string'?params.effort:selectedEffort,busy,!enforce);
  },()=>binding.initializing?undefined:binding.session);
  session=await openCodexSession({id:job,command:codexFrontendCommand(command,bindingFile,process.env,memory,environmentPlan.args),cwd:project.repo,directory,factoryPane:{role:'Orchestrator',title},
   continueAfterNotificationError:true,foregroundCost:cost.foregroundCost,
   binding:backend,prompt:prompt+'\n\n'+codebaseMemoryGuidance(memory),instructions:suppliedInstructions,record:(name,value)=>{
    record(name,value);
    if(name==='native-session'){
     const selected=value as {model?:string;reasoning?:string};
     selectedModel=selected.model??selectedModel;selectedEffort=selected.reasoning??selectedEffort;
    }
   },session:resuming?native.session:undefined,resumePath:resuming?previous!.codexSession!.path:undefined,
   diagnostics:data=>appendFileSync(join(directory,'stderr.log'),data),
   serverReady:server=>{binding={...binding,codexServer:server};publish();},
   threadReady:thread=>{
    publishCodexThread(store,intake!.id,owner,thread);
    binding={...binding,session:thread,initializing:false};publish();
    const retained=join(directory,'factory-inputs.jsonl');
    if(existsSync(retained))for(const line of readFileSync(retained,'utf8').split(/\r?\n/).filter(Boolean)){
     const input=JSON.parse(line);if(typeof input.session!=='string'||typeof input.clientId!=='string')throw Error('Invalid retained Codex factory input provenance');
     if(input.session===thread)ownedInputs.add(input.clientId);
    }
    factory=openNativeFactory(bindingFile);
    observer=observeCodexForegroundInput(factory,thread,ownedInputs,()=>session,inputProvenance,error=>{
      record('continuation-error',{session:thread,error:String(error)});
      process.stderr.write('Orchestrator: continuation could not be confirmed; the human request remains retained. '+String(error)+'\n');
    });
   },sessionReady:persisted=>{
    const current=store.intake(intake!.id);
    if(current.native?.owner?.token!==owner.token||current.native.owner.pid!==owner.pid||current.native.owner.identity!==owner.identity
     ||current.native.owner.retiring||current.native.session!==persisted.id)throw Error('Native startup ownership changed or is retiring');
    store.updateIntake(current.id,current.revision,{native:{...current.native,codexSession:persisted}});
   },contextReady:source=>{
    instructions=codexInstructionObserver(factory!,source);observeInstructions();
   },notification:event=>{
    cost?.notification?.(event);
    const memoryStatus=codebaseMemoryRuntimeStatus(event);if(memoryStatus)record('codebase-memory-runtime',{provider:'codex',workspace:project.repo,...memoryStatus});
    observer?.accept(event);
    observeInstructions(event);
    if(delegation)delegation.accept(event);
    else if(['turn/started','turn/completed','item/started','item/completed'].includes(event.method))pendingDelegation.push(event);
   }});
  delegation=codexDelegationObserver(factory!,session.thread,session.connection);
  for(const event of pendingDelegation.splice(0))delegation.accept(event);
  await Promise.race([delegation.ready,session.closed.then(end=>{throw end.error??Error(`Native Codex ${end.component} exited during delegation observation (${end.code})`);})]);
  record('foreground-ready',{session:session.thread,intake:intake.id,terminal:owner.terminal});
  observer!.resumePending();
  const reportingFailed=(error:unknown)=>{
   if(reporting.signal.aborted)return;
   record('reporting-error',{session:session!.thread,error:String(error)});
   process.stderr.write('Orchestrator: workflow reporting could not be confirmed; execution evidence remains retained. '+String(error)+'\n');
  };
  const refresh=codexInstructionRefresh(factory!,session.connection,checkpoint=>instructions!.expectInjection(checkpoint),id=>instructions!.acknowledgeInjection(id),evidence=>record('native-skills',evidence));let refreshError:string|undefined;
  let nextGuidanceCheck=0;
  const refreshGuidance=()=>observer!.atIdle(async eligible=>{
   // Reuse the existing poll, but do not scan the full instruction bundle on
   // every one-second status observation. No timer or inference is added.
   if(performance.now()<nextGuidanceCheck)return;
   nextGuidanceCheck=performance.now()+10_000;
   try{
    const status=await refresh.refresh(eligible);
    if(status)record('guidance-refresh',{session:session!.thread,status,revision:factory!.context().intake.native?.suppliedInstructions?.revision});
    refreshError=undefined;
   }catch(error){
    if(refreshError!==String(error)){
     refreshError=String(error);record('guidance-refresh-error',{session:session!.thread,error:refreshError});
     process.stderr.write('Orchestrator: guidance refresh remains unverified. '+refreshError+'\n');
    }
   }
  },true);
  void observeCodexFactory(factory!,{signal:reporting.signal,refreshInstructions:()=>{
   observeInstructions();
   if(enforce)observer!.recheckPending(()=>foregroundCostRechecked(store,factory!.context().intake.id));
   },refreshGuidance,
   reportReady:()=>observer!.canReport(),
   report:(...args)=>observer!.report(...args),
   logTemporal:message=>new Promise<void>((resolve,reject)=>{
    process.stderr.write(message+'\n',error=>error?reject(error):resolve());
   }),reportingFailed}).catch(reportingFailed);
  const ended=await Promise.race([session.closed,session.connection.ended.then(end=>{throw end.reason;})]);
  if(ended.component!=='native-ui'||ended.error||ended.code!==0)throw ended.error??Error(`Native Codex foreground ${ended.component} exited (${ended.code})`);
 }finally{
  reporting.abort();
  instructions?.close();delegation?.close();observer?.close();session?.close();factory?.close();process.removeListener('SIGINT',ignoreInterrupt);
  cost?.close();
  for(const current of store.intakes().filter(item=>item.native?.owner?.token===owner.token))
   // The entrypoint exits immediately after return. Keep this PID fenced until
   // its kill-on-close job has stopped every descendant; never release early.
   store.updateIntake(current.id,current.revision,{native:{...current.native!,active:false}});
 }
}
