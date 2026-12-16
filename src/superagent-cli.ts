import {isWaitingReceipt,type WaitingReceipt} from './goal-dependencies.ts';
import {completeResumeDigest} from './superagent-resume-sources.ts';
import {renderResume} from './superagent-resume.ts';
import {offeredAnswersOnly} from './hold-ruling.ts';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {isAbsolute,join,resolve} from 'node:path';
import {chatCliAncestors,readLiveProcessIdentity} from './windows-job.ts';
import {chatSessionId,chatSessionIds,chatToolName} from './chat-cli.ts';
import type {ChatSender} from './superagent-chat.ts';
import {superagentText,readSuperagentDecision,runSuperagentDecision,SuperagentDecisionRefused,recordedDecisionFailures} from './superagent-actions.ts';
import {planningReplyShape,superagentBrief} from './superagent-brief.ts';
import {installSuperagent,readSuperagentToken,removeSuperagent,replaceSuperagentSkill} from './superagent-install.ts';
import {findCliExecutable} from './cli-runtime.ts';
import {readSuperagentChatCommand} from './backend-config.ts';
import {acceptClaudeInbound,claudeInboundWarning,readClaudeInbound} from './claude-inbound.ts';
import {setTimeout as delay} from 'node:timers/promises';
import {deliveryCancelledBeforeStart} from './delivery-start.ts';
import {answeredQuestion,goAfterStart,intakeProject,openIntakeQuestion,repeatedAnswerLimit,repeatedPlanningRounds,unissuedStart} from './intake-workflow.ts';
import {splitList,unknownListItem} from './option-list.ts';
import {reportOutput} from './report-output.ts';
import {grantProjectStart,holdsAdmittingStartGrant,ownerOnlyAnswerRefusal,ownsProject,registeredProjectFor,staleChangeText,startGrantFreshness,type ProjectStartGrant} from './superagent-start.ts';
import {allProjects,containsSuperagentToken,superagentDefaults,superagentNotInstalled,superagentPermissions,superagentTokenFile,type Decision,type SuperagentActor,
  type SuperagentLauncher,type SuperagentPermission,type SuperagentTool,type WakeLimits} from './superagent-queue.ts';
import {FactoryStore,type Intake} from './store.ts';
import {loadProject} from './project.ts';
import {samePath} from './path-identity.ts';
import {planningWatchHold,type WatchKind} from './watch-events.ts';
import {WatchQueue} from './watch-queue.ts';
import {checkCommandsText,describeSelfApproval} from './self-approval.ts';

type Fields=ReadonlyMap<string,string>;

/**
 * A start-request completes with an intake this identity admitted under its start grant in the request's project, so the
 * dashboard never attributes the owner's or another superagent's goal to the request.
 */
function assertStartedIntake(state:string,project:string|null|undefined,intake:string,actor:SuperagentActor,owner:boolean){
  const file=join(state,'factory.sqlite');
  const store=existsSync(file)?new FactoryStore(file,{readOnly:true}):undefined;
  try{
    const found=store?.intakes().find(item=>item.id===intake);
    if(!found||project&&found.project!==project)throw Error(`No intake ${intake} exists for this request's project. Start it with crucible intake first.`);
    // Owner authority for the project starts requests as the owner, so those carry no superagent identity.
    if(!owner&&(found.superagent?.name!==actor.name||actor.credential&&found.superagent.credential!==actor.credential))
      throw Error(`Intake ${intake} was not started by ${actor.name}. Complete with the intake your crucible intake --as ${actor.name} started.`);
  }finally{store?.close();}
}

/** Gives a running chat time to reload changed user settings before the connection test. */
const inboundReloadMs=1500;

/**
 * With --accept-messages, lets the chat accept Crucible's messages; otherwise only reads the setting to report it.
 * A configured chat command bypasses Claude Code, so there is nothing to change or report then.
 */
async function chatInbound(env:NodeJS.ProcessEnv,accept:boolean){
  try {if(readSuperagentChatCommand(env.LOCALAPPDATA??'.'))return;} catch {return;}
  if(!accept)return {...readClaudeInbound(env),changed:false};
  return acceptClaudeInbound(env);
}

/** `owner` names the project (`*` for every project) of owner authority the owner delegated to the identity, under which it runs this command. */
export type SuperagentInvocation={actor:SuperagentActor;token:string;scope:{project?:string;goal?:string};owner?:string};

const grants:Readonly<Record<string,SuperagentPermission|'identity'>>={
  status:'status','setup status':'status','env list':'status','env check':'status',conversation:'reports','watch wait':'watch','watch list':'watch','watch ack':'watch',run:'restart',recheck:'recheck',
  cancel:'cancel',discard:'discard',dismiss:'dismiss',pause:'pause',resume:'resume','notify escalate':'watch',
  submit:'start',intake:'start',land:'answer',
  'remote-run list':'watch','remote-run brief':'watch','remote-run started':'watch','remote-run finished':'watch','remote-run failed':'watch',
  'superagent list':'identity','superagent heartbeat':'identity','superagent pause':'manage','superagent resume':'manage','superagent brief':'reports','superagent log':'reports','superagent note':'note',
  'superagent connect':'watch','superagent claim':'watch','superagent release':'watch','superagent complete':'watch','superagent defer':'watch','superagent answer':'answer','superagent recheck':'recheck',
  'schedule list':'watch','schedule add':'schedule','schedule remove':'schedule',
};

/**
 * Chat CLIs start a new shell for each command, so a run UUID chosen in one command is lost in the next.
 * Without an explicit run, a Claude Code, Codex or Copilot CLI chat uses one run derived from its session ID (chat-cli.ts): its retries reuse its own claim,
 * while another chat or an automatic wake (which sets CRUCIBLE_SUPERAGENT_RUN) stays fenced.
 */
export function chatSessionRun(name:string,run:string|undefined,env:NodeJS.ProcessEnv=process.env,tool?:SuperagentTool){
  // A chat CLI started inside another's shell inherits the outer session's ID, so the identity's own CLI decides.
  const session=tool?chatSessionId(tool,env):chatSessionIds(env)[0];
  if(run!==undefined||!session)return run;
  const hex=createHash('sha256').update(JSON.stringify(['crucible-superagent-run',name,session])).digest('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-8${hex.slice(13,16)}-${(8|parseInt(hex[16]!,16)&3).toString(16)}${hex.slice(17,20)}-${hex.slice(20,32)}`;
}

/** A request this identity's start grant admitted whose first planning turn never started a run. The superagent may retry it. */
function unstartedOwnIntake(state:string,actor:SuperagentActor,id:string){
  const file=join(state,'factory.sqlite');
  if(!existsSync(file)||!actor.credential)return;
  const store=new FactoryStore(file,{readOnly:true});
  try{
    const intake=store.intakes().find(item=>item.id===id);
    if(!intake||intake.superagent?.name!==actor.name||intake.superagent.credential!==actor.credential)return;
    const unstarted=intake.pending&&intake.messages.length===1&&!intake.dashboardDismissedAt&&!intake.temporalAdmission&&
      !intake.temporalTurn?.runId&&!intake.temporalTurnInvocation&&!intake.jobs?.length&&!intake.job&&!intake.invocation&&!intake.native;
    return unstarted?intake:undefined;
  }finally{store.close();}
}

function readText(file:string|undefined){
  try{return file===undefined?undefined:readFileSync(file,'utf8');}catch{return undefined;}
}

/**
 * Delegated owner authority covers goal and hold control only (#826). Permissions, identities, watchers, schedules, the dashboard
 * (whose owner key could grant anything) and installation commands stay with the owner, so the authority cannot spread.
 */
const delegableOwnerCommands=new Set(['intake','submit','delegate','send','amend','pause','resume','cancel','retry','narrow','recheck','run',
  'discard','dismiss','land','project archive','project unarchive','project remove']);

/**
 * The one registered project an owner command acts on, or undefined when it names none, several, or one Crucible cannot resolve.
 * `positional` holds the operands after the command words.
 */
function commandProject(state:string,queue:WatchQueue,command:string,positional:string[],fields:Fields){
  const file=join(state,'factory.sqlite');
  if(!existsSync(file))return;
  const store=new FactoryStore(file,{readOnly:true});
  try{
    const goalProject=(id:string|undefined)=>id===undefined?undefined:store.intakes().find(item=>item.id===id)?.project;
    const projects=new Set<string|undefined>();
    if(fields.has('intake'))projects.add(goalProject(fields.get('intake')));
    if(fields.has('event'))projects.add((()=>{try{return queue.superagents.event(fields.get('event')!).event.project??undefined;}catch{return undefined;}})());
    if(command==='intake'||command==='submit'){
      projects.add(positional[0]===undefined?undefined:projectFileOwner(store,resolve(positional[0])));
      if(command==='intake'&&positional[2]!==undefined)projects.add(goalProject(positional[2]));
    }
    else if(['delegate','send','discard','dismiss','land'].includes(command))projects.add(goalProject(positional[0]));
    else if(command==='project archive'||command==='project unarchive'||command==='project remove')
      projects.add(store.projects().some(item=>item.id===positional[0])?positional[0]:undefined);
    return projects.size===1?[...projects][0]:undefined;
  }finally{store.close();}
}

/** The project whose registered file is this file and whose id, repository and target the file still names. */
export function projectFileOwner(store:FactoryStore,file:string){
  const id=registeredProjectFor(store,file,true);
  if(id===undefined)return;
  try{
    const registered=store.project(id),named=loadProject(file);
    return named.id===id&&samePath(named.repo,registered.repo)&&named.target===registered.target?id:undefined;
  }catch{return undefined;}
}

/** The project of the owner authority delegated to this identity that covers the command, `*` for every project, or undefined. */
function delegatedOwner(state:string,queue:WatchQueue,name:string,command:string,positional:string[],fields:Fields){
  const projects=queue.superagents.get(name).ownerProjects??[];
  if(!projects.length||!delegableOwnerCommands.has(command))return;
  const project=commandProject(state,queue,command,positional,fields);
  if(project!==undefined&&projects.includes(project))return project;
  return projects.includes(allProjects)?allProjects:undefined;
}

export async function authorizeSuperagent(state:string,command:string,name:string,token:string|undefined,run:string|undefined,fields:Fields,
  operands:string[],input:string[],ownerConnect=false,positional:string[]=operands){
  if(!existsSync(join(state,'watcher','queue.sqlite')))
    throw superagentNotInstalled(name);
  const queue=new WatchQueue(state,{busyMs:750});
  try{
    const stored=ownerConnect&&command==='superagent connect'&&token===undefined;
    if(stored){
      if(!queue.superagents.isSuperagent(name))throw superagentNotInstalled(name);
      await queue.requirePrivateSuperagentQueue();
      const {credential,token_hash}=queue.superagents.credential(name);
      token=readSuperagentToken(state,credential,token_hash,process.env);
    }
    let tool:SuperagentTool|undefined;
    try{tool=queue.superagents.credential(name).tool;}catch{/* Authentication reports an unknown identity. */}
    const actor=queue.superagents.authenticate(state,name,token,chatSessionRun(name,run,process.env,tool)),grant=command==='superagent resume'&&!operands.length?'identity':Object.hasOwn(grants,command)?grants[command]:undefined;
    if(!stored)await queue.requirePrivateSuperagentQueue();
    queue.superagents.heartbeat(actor);
    // A chat's run comes from its session, so every shell of the chat shares it. An explicit run that differs would make later commands in
    // another shell fail with a claim held by "another run", so it is refused here. Automatic wakes set the variable on purpose (public #50).
    if(command==='superagent claim'&&run!==undefined&&!process.env.CRUCIBLE_SUPERAGENT_WAKE){
      const derived=chatSessionRun(name,undefined,process.env,tool);
      if(derived!==undefined&&derived!==run)queue.superagents.refuse(name,command,
        'CRUCIBLE_SUPERAGENT_RUN is set to a different run than this chat session. A chat never sets CRUCIBLE_SUPERAGENT_RUN: unset it, and '+
        'the run comes from the chat session and stays the same in every shell.',operands[0]);
    }
    if(input.some(value=>value.includes(token!)))queue.superagents.refuse(name,command,'Pass superagent credentials through the session environment only.');
    const event=['superagent brief','superagent claim','superagent release','superagent answer','superagent complete','superagent defer','superagent recheck','watch ack','notify escalate'].includes(command)
      ?operands[0]:fields.get('event');
    // Only the owner, in their own terminal or the dashboard, changes owner authority. A delegated identity cannot pass it on.
    if(command==='superagent permissions'&&[fields.get('grant'),fields.get('revoke')].some(list=>splitList(list).includes('owner')))
      queue.superagents.refuse(name,command,'Only the owner can grant or revoke owner authority, in their own terminal or the dashboard.',event);
    // An identity with owner authority changes only its own permissions, for a project it holds owner authority over (public #67).
    if(command==='superagent permissions'&&queue.superagents.get(name).ownerProjects?.length){
      const refuse=(reason:string)=>queue.superagents.refuse(name,command,reason,event);
      const own=queue.superagents.get(name),project=fields.get('project'),registration=queue.list().find(item=>item.name===name)!;
      if(operands[0]!==name)refuse('Missing permission \'owner\'. An identity changes only its own permissions; another identity\'s are the owner\'s.');
      if(project===undefined||project===allProjects)refuse('Choose --project <id>: an identity changes its own permissions for one project at a time.');
      if(!own.ownerProjects!.includes(allProjects)&&!own.ownerProjects!.includes(project!))
        refuse(`Missing permission 'owner' for project ${project}. The owner can grant it with crucible superagent permissions ${name} --grant owner --project ${project} `+
          'from their own terminal, or on the dashboard Superagent page.');
      return {actor,token:token!,scope:{project:registration.project,goal:registration.goal}} satisfies SuperagentInvocation;
    }
    const ownerProject=delegatedOwner(state,queue,name,command,positional,fields),asOwner=()=>ownerProject!==undefined;
    const delegated=()=>{
      queue.superagents.record({superagent:name,event,action:command,reason:`Project ${ownerProject===allProjects?'(all projects)':ownerProject}`,
        decision:'As owner',result:'requested',authority:'owner'});
      const watcher=queue.list().find(item=>item.name===name)!;
      return {actor,token:token!,scope:{project:watcher.project,goal:watcher.goal},owner:ownerProject!} satisfies SuperagentInvocation;
    };
    if(!grant){
      if(asOwner())return delegated();
      queue.superagents.refuse(name,command,'Missing permission \'owner\'. Ask the owner to run this command, or to delegate owner authority with '+
        `crucible superagent permissions ${name} --grant owner [--project <id>] from their own terminal, or on the dashboard Superagent page (crucible dashboard opens it).`+
        (command==='superagent permissions'?' With owner authority for a project (--grant owner --project <id>), the identity re-approves its own start grant and changes its own permissions from its connected chat with --as.':'')+
        (command==='superagent permissions'&&splitList(fields.get('grant')).includes('start')?
          ' A start grant that needs re-approval after the project\'s checks changed is approved with one click on the dashboard Superagent page; only the owner can approve it.':''),event);
    }
    // Owner authority starts, continues and retries any request of its project, with the owner's options.
    if(grant==='start'&&asOwner()&&!(command==='intake'&&positional.length>2&&unstartedOwnIntake(state,actor,positional[2]!)))
      return delegated();
    if(grant!=='start'&&grant!=='identity'&&!queue.superagents.get(name).permissions.includes(grant!)&&asOwner())return delegated();
    if(grant==='start'){
      if(fields.has('yolo')||fields.has('no-yolo'))
        queue.superagents.refuse(name,command,'Use the approved worker permissions. Permission flags require the owner.');
      const retry=command==='intake'&&operands.length>1&&!fields.has('retry-from')&&!fields.has('retry-report')&&
        unstartedOwnIntake(state,actor,operands[1]!);
      if(retry&&readText(operands[0])!==retry.messages[0]!.content)
        queue.superagents.refuse(name,command,`Retry intake ${retry.id} with the text of its original request. `+
          `Read it with crucible conversation ${retry.id} --as ${name}.`,retry.id);
      if(command==='intake'&&!retry&&(operands.length>1||fields.has('retry-from')||fields.has('retry-report'))){
        const goal=operands[1],hold=goal?queue.superagents.answerableHold(name,goal):undefined;
        queue.superagents.refuse(name,command,'The start grant opens a fresh intake. '+(hold
          ?`Answer the hold instead: ${hold.reason?hold.reason+' ':''}Run crucible superagent answer ${hold.id} <decision.json> --as ${name}.`
          :'Ask the owner to continue or retry an existing request.'),hold?.id);
      }
    }else if(grant!=='identity')queue.superagents.require(name,grant!,command,event);
    const watcher=queue.list().find(item=>item.name===name)!;
    if(command.startsWith('watch ')&&fields.get('name')!==undefined&&fields.get('name')!==name)
      queue.superagents.refuse(name,command,'Missing permission \'owner\'. Use the registration matching your superagent name.',event);
    if(!command.startsWith('superagent ')&&!command.startsWith('schedule '))
      queue.superagents.record({superagent:name,event,action:command,reason:fields.get('reason')?superagentText(fields.get('reason'),'The reason',token):undefined,result:'requested'});
    return {actor,token:token!,scope:{project:watcher.project,goal:watcher.goal}} satisfies SuperagentInvocation;
  }finally{queue.close();}
}

export function queueSuperagentEscalation(state:string,event:string,context:SuperagentInvocation,reason:string|undefined){
  const queue=new WatchQueue(state,{busyMs:750,autoOwnerWake:false});
  try{
    queue.escalateSuperagent(event,context.actor,superagentText(reason??'The superagent requested owner attention.','The reason',context.token));
    return queue.detectorRunning();
  }finally{queue.close();}
}

export function superagentSees(context:SuperagentInvocation|undefined,intake:Pick<Intake,'project'|'id'>){
  const scope=context?.scope;
  return !scope||(!scope.project||intake.project===scope.project)&&(!scope.goal||intake.id===scope.goal);
}

export const auditError=(error:unknown,token?:string)=>{
  const message=error instanceof Error?error.message:String(error);
  return token?message.replaceAll(token,'[superagent credential]'):message;
};

function seconds(fields:Fields,name:string,value:number){
  if(!fields.has(name))return value;
  const input=fields.get(name)!,count=Number(input);
  if(!/^\d+$/.test(input)||!Number.isSafeInteger(count)||count<1||count>7*24*3600)
    throw Error(`--${name} needs a whole number of seconds from 1 to 604800.`);
  return count*1000;
}

function skillTool(fields:Fields):SuperagentTool{
  const tool=fields.get('tool');
  if(tool!=='codex'&&tool!=='claude'&&tool!=='copilot')throw Error('Choose --tool codex, claude or copilot.');
  return tool;
}

function wakeLimitOptions(fields:Fields):Partial<WakeLimits>{
  const options=[['minIntervalMs','min-interval-seconds',86_400,1000],['runsPerHour','runs-per-hour',3600,1],
    ['runsPerDay','runs-per-day',86_400,1],['maxRunMs','max-run-seconds',86_400,1000]] as const;
  const limits:Partial<WakeLimits>={};
  for(const [key,flag,max,scale] of options){
    const value=fields.get(flag);
    if(value===undefined)continue;
    const count=Number(value);
    if(!/^\d+$/.test(value)||count<1||count>max)throw Error('--'+flag+' needs a whole number from 1 to '+max+'.');
    limits[key]=count*scale;
  }
  return limits;
}

function launcherOptions(fields:Fields,tool:SuperagentTool,args:string[]):SuperagentLauncher|undefined {
  const selected=fields.get('launcher');
  if(selected===undefined)return;
  const cwd=fields.get('launcher-cwd')??process.cwd(),protocol=fields.has('launcher-protocol');
  if(process.platform!=='win32')throw Error('Automatic superagent waking requires native Windows.');
  if(selected==='auto'&&protocol)throw Error('Pass the absolute executable for a session-aware launcher.');
  const executable=selected==='auto'?findCliExecutable(tool):selected;
  const local=(path:string)=>isAbsolute(path)&&!path.startsWith('\\\\')&&!path.startsWith('//');
  if(![executable,cwd].every(local)||[executable,cwd,...args].some(value=>value.includes('\0')||containsSuperagentToken(value)))
    throw Error('Use an absolute local executable and working directory, with arguments free of credentials.');
  const binary=realpathSync.native(executable),directory=realpathSync.native(cwd);
  if(![binary,directory].every(local)||!/\.exe$/i.test(binary)||!statSync(binary).isFile()||!statSync(directory).isDirectory())
    throw Error('Choose a local .exe launcher and an existing working directory.');
  return {executable:binary,cwd:directory,args,protocol};
}

const ownerScope=(projects:string[]|undefined)=>projects?.map(project=>`owner for ${project===allProjects?'all projects':project}`)??[];

function permissionList(value:string|undefined){
  const names=splitList(value),unknown=unknownListItem(names,superagentPermissions);
  if(unknown!==undefined||value!==undefined&&!names.length)
    throw Error((unknown===undefined?'':`Unknown permission "${unknown}". `)+`Choose permissions from ${superagentPermissions.join(', ')}.`);
  return names as SuperagentPermission[];
}

const waitingOf=(receipt:unknown)=>isWaitingReceipt(receipt)?receipt:undefined;

async function applyPlanningDecision(state:string,store:FactoryStore,id:string,hold:string|undefined,key:string,decision:Decision,fence:()=>void,
  canStart:(intake:Intake)=>boolean,capped:boolean):Promise<WaitingReceipt|void>{
  const {assertIntakeTarget,processTemporalConsoleTurn}=await import('./temporal-delegation.ts');
  assertIntakeTarget(store,id);
  const parent=store.intake(id),containsDecision=(intake:Intake)=>intake.messages.some(message=>
    message.superagentDecision===key||message.superagentStart===key);
  let intake=containsDecision(parent)?parent:store.intakes(parent.project).find(item=>item.continuationOf===id&&containsDecision(item));
  if(!intake){
    if(parent.dashboardDismissedAt)throw new SuperagentDecisionRefused('The owner dismissed this planning conversation. It needs no answer.');
    if(parent.deliveryStartFailure===deliveryCancelledBeforeStart&&!parent.temporalAdmission?.runId)
      throw new SuperagentDecisionRefused('The owner cancelled this delivery before it started. Only the owner restarts it, or a new request asks for the work again.');
    if(parent.deliveryStartFailure&&unissuedStart(parent)){
      // The start ended before any workflow was issued, so no planning question is open. The same settled plan starts again (public #64).
      const index=parent.messages.findLastIndex(message=>message.role==='assistant'),last=parent.messages[index];
      if(decision.answer!==undefined||!last||!hold||planningWatchHold(id,index,last.content)!==hold||!store.temporalRouteForIntake(id))
        throw new SuperagentDecisionRefused('The planning question changed. Read a fresh brief before answering.');
      if(!/^\s*start\b/i.test(decision.decision??''))
        throw new SuperagentDecisionRefused('Write {"decision":"start","reason":"<evidence>"} to start this settled plan again; any other reply starts nothing.');
      if(!canStart(parent))
        throw new SuperagentDecisionRefused('Starting this plan needs the owner’s approval: only the start grant that admitted the request may start it.');
      fence();
      const {delegateSelectedTemporalIntake}=await import('./temporal-delegation.ts');
      return waitingOf(await delegateSelectedTemporalIntake(store,state,parent.id,parent.revision));
    }
    const continuing=!!openIntakeQuestion(parent),question=parent.messages.at(-1),start=canStart(parent);
    if(!continuing&&(parent.temporalAdmission||parent.native||parent.job||parent.jobs?.length)||!store.temporalRouteForIntake(id))
      throw new SuperagentDecisionRefused('This planning conversation needs a reply from its owner terminal.');
    if(decision.answer!==undefined||!continuing&&parent.pending||question?.role!=='assistant'||
      question.ownerPending===false||!hold||planningWatchHold(id,parent.messages.length-1,question.content)!==hold)
      throw new SuperagentDecisionRefused('The planning question changed. Read a fresh brief before answering.');
    if(capped&&!parent.pending&&repeatedPlanningRounds(parent)>=repeatedAnswerLimit)
      throw new SuperagentDecisionRefused(`The same question came back after ${repeatedAnswerLimit} identical answers. It needs the owner: escalate it with crucible notify escalate instead of answering again.`);
    // A settled plan waits for the go-ahead. The start grant that admitted the request gives it, like the owner (#824).
    if(!continuing&&parent.ready&&!start)
      throw new SuperagentDecisionRefused('Starting this plan needs the owner’s approval: only the start grant that admitted the request may start it.');
    // The plan already started with a reply that kept its go question open: the grant's "start" only closes that question.
    if(continuing&&start&&goAfterStart(parent,decision.decision)){
      fence();
      store.updateIntake(id,parent.revision,{messages:answeredQuestion(parent.messages)});
      return;
    }
    fence();
    const superagent={key,start};
    intake=continuing?store.continueIntakePlanning(id,parent.revision,decision.decision,intakeProject(store,parent),parent.temporalBackend??null,superagent):
      store.requestIntakeMessage(id,decision.decision,{revision:parent.revision,backend:parent.temporalBackend,superagent});
    if(!containsDecision(intake))throw new SuperagentDecisionRefused('The owner already replied to this question.');
  }
  if(intake.pending){
    // The usual console turn processes the retained reply. It cannot admit work from a superagent decision.
    intake=await processTemporalConsoleTurn(store,state,intake.id,new AbortController().signal);
  }
  // A reply from the admitting start grant settles the plan with its go-ahead (#824). The turn reader only marks it
  // to start, so admit it here, as `crucible intake` does for its own turn (#837). Only this decision's go-ahead counts,
  // and the grant and the attempt are checked again, since a retry or a long planning turn can outlive them.
  const prompt=intake.messages.findLast(message=>message.role==='user');
  if(prompt?.superagentStart===key&&intake.ready&&intake.start&&!intake.pending&&!intake.temporalAdmission?.runId&&
    !intake.deliveryStartFailure&&canStart(intake)){
    fence();
    const {delegateSelectedTemporalIntake}=await import('./temporal-delegation.ts');
    return waitingOf(await delegateSelectedTemporalIntake(store,state,intake.id,intake.revision));
  }
}

/** Whether a superagent's free-form ticket ruling applies under owner authority the owner delegated over the event's project. */
function ownerRuling(superagents:WatchQueue['superagents'],actor:SuperagentActor|undefined,project:string|null|undefined){
  return !!actor&&!!project&&ownsProject(superagents,actor.name,project);
}

export async function respondToSuperagentEvent(queue:WatchQueue,state:string,id:string,context:SuperagentInvocation|undefined,decision:Decision){
  const actor=context?.actor;
  return runSuperagentDecision(queue.superagents,id,actor,decision,async(key,input,target,fence)=>{
    const {event,outcome,hold,holdType}=target;
    if(event.kind!=='needs-owner'||holdType==='worker')throw new SuperagentDecisionRefused('Only the owner can answer worker prompts. Use an Orchestrator ticket or planning event.');
    if(!event.goal||!existsSync(join(state,'factory.sqlite')))throw new SuperagentDecisionRefused('No Factory goal was found for this event.');
    const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:holdType!=='planning'});
    try{
      if(store.intake(event.goal).project!==event.project)throw new SuperagentDecisionRefused('The recorded event no longer matches the goal’s project.');
      if(holdType==='planning'&&input.action==='answer'){
        // Read the grants at each check: delivery is admitted after the planning turn, which can outlive them.
        return await applyPlanningDecision(state,store,event.goal,hold,key,input,fence,
          intake=>!actor||holdsAdmittingStartGrant(store,queue.superagents.get(actor.name).startGrants,actor,intake,context?.scope)||
            ownsProject(queue.superagents,actor.name,intake.project),!!actor);
      }
      if(!hold||holdType==='ticket'&&!outcome||input.action==='answer'&&holdType!=='ticket'&&!(holdType==='final-review'&&input.answer!==undefined)||
        input.action==='recheck'&&holdType!=='ticket'&&holdType!=='final-review')
        throw new SuperagentDecisionRefused('This event has no matching ticket or final review hold for that action.');
      const {requestTemporalSuperagentDecision}=await import('./temporal-assignment-status.ts');
      // A goal ticket takes a free-form ruling from the owner only. Delegated owner authority over the project gives it as the owner's (public #45).
      const asOwner=input.action==='answer'&&input.answer===undefined&&holdType==='ticket'&&ownerRuling(queue.superagents,actor,event.project);
      if(asOwner)queue.superagents.record({superagent:actor!.name,event:id,action:'superagent answer',reason:`Project ${event.project}`,
        decision:'As owner',result:'requested',authority:'owner'});
      await requestTemporalSuperagentDecision(store,event.goal,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233',outcome,hold,key,input,!!actor&&!asOwner,fence);
    }finally{store.close();}
  });
}

export async function superagentRecheck(queue:WatchQueue,state:string,id:string,context:SuperagentInvocation|undefined,reason:string|undefined){
  return respondToSuperagentEvent(queue,state,id,context,{action:'recheck',decision:'Re-check the same candidate.',
    reason:superagentText(reason,'The reason',context?.token)});
}

export async function superagentCommand(command:string,state:string,root:string,fields:Fields,args:string[],context?:SuperagentInvocation,launcherArgs:string[]=[]){
  const output=reportOutput(state);
  const print=(value:unknown,text:string)=>console.log(fields.has('json')?output.json(value):output.text(text));
  if(command==='refresh-skill'){
    const {skill,backup,backups,skills}=replaceSuperagentSkill(root,skillTool(fields));
    print({skill,backup,backups,skills},[...skills.map(path=>`Superagent skill ${path}`),...backups.map(path=>`Skill backup ${path}`)].join('\n'));
    return;
  }
  const queue=new WatchQueue(state,{busyMs:750}),{superagents}=queue,actor=context?.actor,name=args[0]!;
  const event=['brief','claim','release','complete','defer','answer','recheck'].includes(command)?name:undefined;
  try{
    if(actor)superagents.assertActor(actor);
    switch(command){
      case 'install': {
        const tool=skillTool(fields);
        const launcher=launcherOptions(fields,tool,launcherArgs);
        await queue.requirePrivateSuperagentQueue();
        const result=installSuperagent(queue,state,root,{name,tool,project:fields.get('project'),goal:fields.get('goal'),
          events:fields.has('events')?splitList(fields.get('events')) as WatchKind[]:undefined,
          pickupMs:seconds(fields,'pickup-seconds',superagentDefaults.pickupMs),handlingMs:seconds(fields,'handling-seconds',superagentDefaults.handlingMs),
          listeningMs:seconds(fields,'listening-seconds',superagentDefaults.listeningMs),leaseMs:seconds(fields,'lease-seconds',superagentDefaults.leaseMs),
          dailyCheck:fields.has('daily-check'),keepSkill:fields.has('keep-skill'),launcher,wakeLimits:wakeLimitOptions(fields)});
        print(result,`${result.adopted?'Refreshed':'Installed'} ${name} (${result.tool}) with watcher ${name}.\n`+
          (result.skills?.map(path=>`Skill ${path}\n`).join('')??'Skill installation skipped.\n')+`Token file ${result.tokenFile}\n`+
          (launcher?'Automatic waking is enabled. See the Superagent page for its session and limits.':
            `Load CRUCIBLE_SUPERAGENT_TOKEN from that file and use --as ${name}.`)+
          (fields.has('daily-check')?'\nAdded a daily check at 09:00 UTC.':'')+(result.backups?.map(path=>`\nSkill backup ${path}`).join('')??''));
        break;
      }
      case 'connect': {
        const tool=superagents.credential(actor!.name).tool,label=chatToolName[tool];
        const session=superagentText(fields.get('session'),'The session name',context?.token,256);
        // Each CLI exposes the chat's stable ID to its shell tools (chat-cli.ts); otherwise Claude Code's listing supplies it.
        // Claude Code renames sessions, so delivery resolves the ID to the current name before each send. Codex and
        // Copilot CLI chats are addressed by the ID itself.
        const sourceId=chatSessionId(tool);
        const ownId=sourceId?superagentText(sourceId,'The chat session ID',context?.token,256):undefined;
        // Every chat CLI process above this command may be the chat. Owner commands below any of them are refused even
        // with the chat's markers unset or changed (#772). A connection from a terminal or a detached process adds none.
        let ancestors:string[]=[];
        try{ancestors=chatCliAncestors(process.pid).map(item=>`${item.pid} ${item.identity}`);}
        catch(error){console.error(`Could not record the chat's ${label} process. ${(error as Error).message}`);}
        const live=(entry:string)=>{
          const [pid,identity]=entry.split(' ');
          try{return readLiveProcessIdentity(Number(pid))===identity;}catch{return true;}
        };
        const {chatSendBudgetMs,findClaudeSession}=await import('./claude-sessions.ts');
        const test=(send:ChatSender,name:string,id?:string)=>send(name,'Crucible: connection test',AbortSignal.timeout(chatSendBudgetMs),id);
        let inbound:Awaited<ReturnType<typeof chatInbound>>,extension:{path:string;changed:boolean}|undefined;
        let found:{id:string;name?:string}|undefined,verify:(name:string)=>Promise<string|undefined>;
        if(tool==='claude'){
          const {claudeChatSender,claudeChatSessions}=await import('./superagent-chat.ts');
          const send=claudeChatSender(process.env);
          const sessions=await claudeChatSessions(process.env)(AbortSignal.timeout(15_000)).catch(()=>undefined);
          found=sessions&&findClaudeSession(sessions,session);
          // The send runs only after the connection is authorized. Accepting first means neither the connection test
          // nor later sends wait for approval.
          verify=async name=>{
            inbound=await chatInbound(process.env,fields.has('accept-messages'));
            if(inbound?.changed)await delay(inboundReloadMs);
            const failure=await test(send,name);
            // A running chat reloads user settings shortly after the write and then releases the held test message too,
            // so the chat may see the test twice.
            if(failure!=='Message held by permission mode.'||!inbound?.changed)return failure;
            await delay(inboundReloadMs*2);
            return test(send,name);
          };
        }else if(tool==='codex'){
          const {codexChatSender}=await import('./codex-chat.ts');
          const send=codexChatSender(process.env);
          verify=name=>test(send,name,ownId);
        }else{
          // Copilot CLI loads the user-level extension that carries the messages when a session starts.
          const {allowCopilotChat,copilotChatSender,copilotLiveSessions,copilotSessionPattern,installCopilotChatExtension}=await import('./copilot-chat.ts');
          extension=installCopilotChatExtension(process.env);
          // Copilot CLI session IDs are UUIDs; the inbox and liveness files use the lowercase form.
          const send=copilotChatSender(process.env),id=(ownId??(copilotSessionPattern.test(session)?session:undefined))?.toLowerCase();
          if(id)found={id};
          verify=async name=>{
            if(id){
              // The extension carries messages only for a session marked as a connected chat; it notices within 2 s.
              allowCopilotChat(process.env,id);
              for(const deadline=Date.now()+6000;!copilotLiveSessions(process.env).includes(id)&&Date.now()<deadline;)await delay(200);
            }
            const failure=await test(send,name,id);
            return failure&&/not running with the Crucible chat extension|has no session ID/.test(failure)?failure+
              ` Crucible wrote the extension to ${extension!.path}. Restart this chat with copilot --experimental --resume ${id??'<session ID>'}, `+
              'approve "Launch extension crucible-chat" (always allow it in any folder), then connect again.':failure;
          };
        }
        const result=await queue.verifySuperagentChat(actor!,found?.name??session,verify,tool==='copilot'?found?.id:ownId??found?.id,{ancestors,live});
        const warning=inbound&&claudeInboundWarning(inbound);
        print({...result,tool,...(inbound?{inbound:inbound.state,...(inbound.changed?{inboundSettings:inbound.path}:{})}:{}),
          ...(extension?{extension:extension.path}:{}),...(warning?{warning}:{})},
          `Connected ${result.name} to ${label} session ${result.session}`+
          (result.sessionId?` (session ID ${result.sessionId}).`:'.')+
          (inbound?.changed?`\nSet crossSessionInbound to accept in ${inbound.path}, so Crucible messages arrive without approval.`:'')+
          (warning?'\n'+warning:''));
        break;
      }
      case 'list': {
        if(actor)superagents.record({superagent:actor.name,action:'list',result:'ok'});
        type ListedGrant=ProjectStartGrant&{stale?:{changes:string[];checkChanges?:string[];fix:string};unverified?:string};
        // A grant whose pinned target, checks or worker permissions moved refuses the next intake.
        const checkGrants=(name:string,grants:ProjectStartGrant[])=>Promise.all(grants.map(async(grant):Promise<ListedGrant>=>{
          const freshness=await startGrantFreshness(state,name,grant);
          return !freshness?grant:'changes' in freshness?{...grant,stale:freshness}:{...grant,unverified:freshness.unverified};
        }));
        const list=await Promise.all(superagents.registrations().flatMap(({superagent})=>superagent&&(!actor||superagent.name===actor.name)?[superagent]:[])
          .map(async({startGrants,...item})=>({...item,tokenFile:actor?undefined:superagentTokenFile(state,superagents.credential(item.name).credential),
            ...(startGrants?{startGrants:await checkGrants(item.name,startGrants)}:{})})));
        print(list,list.map(item=>`${item.name} (${item.tool}) ${item.listening?'listening':'not listening'}`+
          (item.tokenFile?`, token file ${item.tokenFile}`:'')+
          (item.lastHeartbeat?`, last heartbeat ${item.lastHeartbeat}`:'')+
          ownerScope(item.ownerProjects).map(line=>'\n  '+line).join('')+
          ((item.startGrants??[]) as ListedGrant[]).map(grant=>grant.stale?`\n  start for ${grant.project} is stale: ${staleChangeText(grant.stale.changes,grant.stale.checkChanges)}. `+
            grant.stale.fix:`\n  start for ${grant.project}`+(grant.unverified?` (not verified: ${grant.unverified})`:'')).join('')).join('\n')||'No superagents installed.');
        break;
      }
      case 'permissions': {
        const grant=permissionList(fields.get('grant')),revoke=permissionList(fields.get('revoke')),project=fields.get('project');
        if(actor){
          // Self-approval (public #67): authorization already checked owner authority for the project and the name.
          const refuse=(reason:string):never=>superagents.refuse(actor.name,'superagent permissions',reason);
          const why=fields.get('reason')?.trim()?superagentText(fields.get('reason'),'The reason',context?.token):'no reason given',forbidden=[...grant,...revoke].find(item=>item==='owner');
          if(forbidden)refuse('Only the owner can grant or revoke owner authority, in their own terminal or the dashboard.');
          const wantsStart=grant.includes('start')&&!revoke.includes('start');
          let snapshot:ProjectStartGrant|undefined,startDetail:string|undefined;
          if(wantsStart){
            const held=superagents.get(actor.name).startGrants?.find(item=>item.project===project);
            if(!held)refuse(`${actor.name} holds no start grant for ${project}: the owner grants the first one with crucible superagent permissions ${actor.name} --grant start --project ${project} in their own terminal, or on the dashboard Superagent page.`);
            const captured=(await grantProjectStart(state,project!,actor.name)).grant,described=describeSelfApproval(held!,captured,held!.checkPolicy);
            snapshot=captured;
            startDetail=`Checks before: ${checkCommandsText(held!.checkPolicy)}\nChecks after: ${checkCommandsText(captured.checkPolicy)}\n`+
              `Changes: ${described.changes.join('; ')||'none'}\n${described.weakened.length?`Weakened: ${described.weakened.join('; ')}\n`:''}Checks SHA-256 ${held!.checksHash} -> ${captured.checksHash}`;
          }
          try{superagents.selfApprove(actor.name,{project:project!,grant,revoke,reason:why,snapshot,startDetail});}
          catch(error){refuse((error as Error).message);}
          const identity=superagents.get(actor.name);
          print(identity.permissions,`${actor.name} permissions for ${project}: ${identity.permissions.join(', ')||'none'}. Recorded in the action log; the owner sees a notice on the dashboard.`);
          break;
        }
        if(project!==undefined&&grant.includes('owner')&&existsSync(join(state,'factory.sqlite'))){
          const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
          try{if(!store.projects().some(item=>item.id===project))throw Error(`No registered project has the id ${project}.`);}finally{store.close();}
        }
        const approval=project&&grant.includes('start')&&!revoke.includes('start')?await grantProjectStart(state,project,name):undefined;
        const list=superagents.permissions(name,grant,revoke,project?{project,snapshot:approval?.grant}:undefined);
        // A target move follows the project file only once the grant that approves it is saved.
        const moved=approval?.register?.();
        const identity=superagents.get(name),starts=identity.startGrants?.map(item=>
          `start for ${item.project}\n  Checks SHA-256 ${item.checksHash}\n  Worker permissions SHA-256 ${item.permissionsHash}`);
        print(list,[`${name} permissions: ${list.join(', ')||'none'}`,...starts??[],...ownerScope(identity.ownerProjects),...moved?[moved]:[]].join('\n'));
        break;
      }
      case 'limits': {
        const limits=superagents.setWakeLimits(name,wakeLimitOptions(fields));
        print(limits,'Wake limits for '+name+' '+JSON.stringify(limits));
        break;
      }
      case 'resume':
        if(!args.length){
          // The catch-up digest a connect sends once, on demand: read-only and chat-safe (public #55).
          if(!actor)throw Error('Use --as <name> for the catch-up digest, or name the listener to resume.');
          const digest=await completeResumeDigest(state,queue.resumeDigest(actor.name),superagents.get(actor.name).startGrants);
          superagents.record({superagent:actor.name,action:'resume digest',result:'ok'});
          // The identity has read the catch-up, so the chat is not sent it again.
          superagents.clearResumePending(actor.name);
          print(digest,renderResume(digest));
          break;
        }
      // falls through
      case 'pause': {
        // The owner, or an identity holding `manage`, pauses any superagent's listener, its own included (#691).
        if(!superagents.isSuperagent(name))throw Error(`No superagent is installed with the name ${name}. Run crucible superagent list for the installed names.`);
        const paused=command==='pause',by=actor?.name??'owner',changed=superagents.pause(name,paused,Date.now(),by);
        const pause=superagents.get(name).pause;
        print({name,paused,changed,...(pause?{pausedBy:pause.by,pausedAt:pause.at}:{})},
          !changed?`${name} is already ${paused?'paused':'not paused'}.`:paused?`Paused ${name}. Resume it with crucible superagent resume ${name}.`:`Resumed ${name}.`);
        break;
      }
      case 'scope': {
        // Narrow or widen where the identity listens. Its token, grants, connected chat and history stay.
        if(fields.has('project')&&fields.has('all-projects')||fields.has('goal')&&fields.has('any-goal'))
          throw Error('Pass --project or --all-projects, and --goal or --any-goal, not both.');
        if(!['project','all-projects','goal','any-goal','events'].some(flag=>fields.has(flag)))
          throw Error('Choose --project <id> or --all-projects, --goal <id> or --any-goal, or --events <a,b>.');
        const scope=queue.changeSuperagentScope(name,{...fields.has('project')?{project:fields.get('project')}:fields.has('all-projects')?{project:null}:{},
          ...fields.has('goal')?{goal:fields.get('goal')}:fields.has('any-goal')?{goal:null}:{},
          ...fields.has('events')?{events:fields.get('events')!.split(',') as WatchKind[]}:{}});
        print({name,project:scope.project??null,goal:scope.goal??null,events:scope.events},
          `${name} now listens for ${scope.project??'all projects'}${scope.goal?`, goal ${scope.goal}`:''}: ${scope.events.join(', ')}.`);
        break;
      }
      case 'reset-session':
        superagents.resetSession(name);
        print({name,session:null},'Reset the standing session for '+name+'.');
        break;
      case 'remove':
        print(removeSuperagent(queue,state,name),`Removed the superagent identity for ${name}.`);
        break;
      case 'heartbeat': {
        const result=superagents.get(actor!.name);
        superagents.record({superagent:actor!.name,action:'heartbeat',result:'ok'});
        print({name:result.name,lastHeartbeat:result.lastHeartbeat,listening:result.listening},`${result.name} heartbeat ${result.lastHeartbeat}`);
        break;
      }
      case 'log': {
        if(actor)superagents.record({superagent:actor.name,action:'log',result:'ok'});
        const log=superagents.log(actor?.name);
        print(log,log.map(row=>`${row.time} ${row.superagent}${row.authority?' as owner':''} ${row.action} (${row.result})${row.event?' '+row.event:''}`+
          (row.decision?`\n${row.decision}`:'')+(row.reason?`\nReason ${row.reason}`:'')).join('\n')||'No superagent actions recorded.');
        break;
      }
      case 'claim': {
        const claim=superagents.claim(name,actor!);
        print({event:name,...claim},`Claimed ${name} until ${claim.until}.`);
        break;
      }
      case 'release':
        superagents.release(name,actor);
        print({event:name,status:'released'},`Released ${name}.`);
        break;
      case 'complete':
        {
          const intake=fields.get('intake');
          if(intake!==undefined){
            const {project}=superagents.event(name,actor).event;
            assertStartedIntake(state,project,intake,actor!,!!project&&ownsProject(superagents,actor!.name,project));
          }
          superagents.complete(name,actor!,superagentText(fields.get('reason'),'The reason',context?.token),undefined,intake);
        }
        print({event:name,status:'handled'},`Handled ${name}.`);
        break;
      case 'defer': {
        // A time without a zone is read in the host's local zone, so require one.
        const until=fields.get('until'),at=until===undefined?undefined:
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(until)?Date.parse(until):Number.NaN;
        if(at!==undefined&&!Number.isFinite(at))
          throw Error('Use --until with a date, time and time zone, such as 2026-01-31T09:00:00Z or 2026-01-31T10:00:00+01:00.');
        const deferred=superagents.defer(name,actor!,{reason:superagentText(fields.get('reason'),'The reason',context?.token),
          goal:fields.get('until-goal'),until:at});
        print({event:name,status:'deferred',...deferred},`Deferred ${name} ${deferred.until?'until '+deferred.until:'until goal '+deferred.goal+' ends'}. `+
          'It stays visible to the owner, who can answer it at any time.');
        break;
      }
      case 'note': {
        const note=superagents.note(actor!.name,superagentText(name,'The note',context?.token));
        print(note,`Saved note at ${note.time}.`);
        break;
      }
      case 'brief': {
        const brief=await superagentBrief(state,superagents,name,actor,context?.scope);
        if(actor)superagents.record({superagent:actor.name,action:'brief',event:name,result:'ok'});
        print(brief,`${brief.event.reason} (${name})\n${output.json(brief,2)}`);
        break;
      }
      case 'answer': {
        const input=readSuperagentDecision(args[1]!,context?.token);
        const target=superagents.event(name,actor);
        superagents.assertNotResolvedByAnother(target.resolution,actor);
        // A ruling that is not an offered answer amends the ticket's assignment. It needs the owner's scoped grant, or owner
        // authority the owner delegated over the project, under which it applies as the owner's (public #45).
        const ruling=!!actor&&input.decision!==undefined&&target.holdType==='ticket';
        if(ruling&&!ownerRuling(superagents,actor,target.event.project))superagents.require(actor!.name,'amend','superagent answer',name);
        if(actor&&target.work?.applied==null)superagents.assertClaim(name,actor,undefined,true);
        // The brief offers the same rulings the hold accepts; a stale one is refused here, before anything is recorded.
        if(ruling&&(await superagentBrief(state,superagents,name,actor,context?.scope)).rulingRefused)
          throw Error(offeredAnswersOnly+' A ruling that is not an offered answer needs the owner: escalate it with crucible notify escalate.');
        const prior=actor||target.work?.intent_by==='owner'?
          target.work?.applied!=null&&target.work.intent?JSON.parse(target.work.intent) as Decision:superagents.pendingDecision(target.work):null;
        // A planning hold offers no answer ids, so its refusal needs no brief: each brief reads the whole dashboard, and a slow refusal outlasts the claim's lease.
        const offersIds=target.holdType!=='planning';
        const offered=input.answer===undefined||prior?.answer===input.answer||!offersIds?undefined:
          (await superagentBrief(state,superagents,name,actor,context?.scope)).proposal?.suggestions.find(answer=>answer.id===input.answer);
        const owned=!actor||input.answer===undefined||offered||!offersIds?offered:
          (await superagentBrief(state,superagents,name,undefined,context?.scope)).proposal?.suggestions.find(answer=>answer.id===input.answer);
        // The owner's answer that integrates on the reviewer's pass is refused to a superagent without owner authority, even from a stale read.
        const ownerOnly=owned&&ownerOnlyAnswerRefusal(superagents,actor,target.event.project,owned);
        if(ownerOnly)throw Error(ownerOnly);
        const chosen=input.answer===undefined?input.decision:prior?.answer===input.answer?prior?.decision:offered?.amendment;
        if(chosen===undefined){
          superagents.assertNotResolvedByAnother(superagents.event(name,actor).resolution,actor);
          if(target.holdType==='planning')throw Error(planningReplyShape);
          throw Error('That answer is not offered. Read a fresh brief before choosing.');
        }
        const decision=superagentText(chosen,'The decision',context?.token,64*1024);
        const result=await respondToSuperagentEvent(queue,state,name,context,{action:'answer',answer:input.answer,decision,reason:input.reason});
        print(result,result.status==='waiting'?`${name} waiting on goal ${result.goal}. ${result.message}`:`${name} ${result.status}.`);
        break;
      }
      case 'recheck': {
        const result=await superagentRecheck(queue,state,name,context,fields.get('reason'));
        print(result,`${name} ${result.status}.`);
        break;
      }
    }
  }catch(error){
    if(actor)superagents.record({superagent:actor.name,event,action:command,reason:auditError(error,context?.token),result:'failed'});
    // A refused claim, answer, release or complete must not read like a status line: it exits non-zero and says it changed nothing (public #50, #55).
    if(actor&&['claim','answer','release','complete'].includes(command)&&error instanceof Error){
      const reason=auditError(error,context?.token);
      // Only a refusal, or an error before the decision was recorded, changed nothing. A failure while it was being applied may have.
      const applying=recordedDecisionFailures.has(error);
      if(fields.has('json'))console.log(output.json({event:name,status:applying?'failed':'refused',reason}));
      throw Error(applying?`Failed while applying the decision, so it may be partly applied: ${reason} Read a fresh brief, then retry or release.`:
        `Refused, nothing changed: ${reason}`);
    }
    throw error;
  }finally{queue.close();}
}

export function scheduleCommand(command:string,state:string,fields:Fields,name:string|undefined,context?:SuperagentInvocation){
  const queue=new WatchQueue(state,{busyMs:750}),{superagents}=queue,actor=context?.actor.name;
  const output=reportOutput(state);
  const print=(value:unknown,text:string)=>console.log(fields.has('json')?output.json(value):output.text(text));
  try{
    if(command==='add'){
      const registration=fields.get('name')!;
      if(actor&&registration!==actor)superagents.refuse(actor,'add schedule','Missing permission \'owner\'. Use your own registration.');
      const result=superagents.addSchedule({name:superagentText(name,'Schedule name',context?.token,320),registration,
        cron:fields.get('cron'),at:fields.get('at'),note:fields.has('note')?superagentText(fields.get('note'),'The schedule note',context?.token):undefined},Date.now(),actor);
      print(result,`Scheduled ${result.name} for ${result.registration}. Next run ${result.nextRun}.`);
    }else if(command==='remove'){
      superagents.removeSchedule(name!,Date.now(),actor);
      print({name,removed:true},`Removed schedule ${name}.`);
    }else{
      if(actor)superagents.record({superagent:actor,action:'list schedules',result:'ok'});
      const schedules=superagents.schedules(actor);
      print(schedules,schedules.map(item=>`${item.name} for ${item.registration} | ${item.paused?'paused | ':''}next ${item.nextRun??'done'} | last ${item.lastRun??'never'}`)
        .join('\n')||'No schedules.');
    }
  }catch(error){
    if(actor)superagents.record({superagent:actor,action:command+' schedule',reason:auditError(error,context?.token),result:'failed'});
    throw error;
  }finally{queue.close();}
}
