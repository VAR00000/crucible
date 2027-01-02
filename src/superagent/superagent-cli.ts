import {superagentSees} from '../contracts/superagent-scope.ts';
import {beforeStartHold,type QuestionCause} from '../contracts/owner-question.ts';
import {pausedNote,readFactoryPause} from '../work/factory-pause.ts';
import {isWaitingReceipt,type WaitingReceipt} from '../work/goal-dependencies.ts';
import {completeResumeDigest,nameEvent,nameWaiting,type EventHold} from './superagent-resume-sources.ts';
import {renderAsked,renderResume,renderWaiting,statusFirst} from './superagent-resume.ts';
import {offeredAnswersOnly} from '../work/hold-ruling.ts';
import {createHash} from 'node:crypto';
import {existsSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';
import {chatCliAncestors,inSuperagentWake,readLiveProcessIdentity} from '../platform/windows-job.ts';
import {lastingFolder} from '../platform/linux-launcher.ts';
import {chatSessionId,chatSessionIds,chatTerminal,chatToolName} from '../contracts/chat-cli.ts';
import type {ChatSender} from './superagent-chat.ts';
import {superagentText,readSuperagentDecision,runSuperagentDecision,SuperagentDecisionRefused,recordedDecisionFailures} from './superagent-actions.ts';
import {planningReplyShape,superagentBrief} from './superagent-brief.ts';
import {installSuperagent,readSuperagentToken,removeSuperagent,replaceSuperagentSkill} from './superagent-install.ts';
import {findCliExecutable} from '../platform/cli-runtime.ts';
import {readSuperagentChatCommand} from '../agents/backend-config.ts';
import {acceptClaudeInbound,claudeInboundWarning,readClaudeInbound} from '../agents/claude-inbound.ts';
import {setTimeout as delay} from 'node:timers/promises';
import {answeredQuestion,goAfterStart,intakeProject,ownerDecisionsReply,ownerRoundQuestions,ownerRoundRefusal,ownerRoundShape,
  failedPlanningAnswers,recoverIntakeDeliveryStart,repeatedAnswerLimit,repeatedPlanningRounds,unissuedStart} from '../work/intake-workflow.ts';
import {ownerRoundOf,planningAnswers,planningQuestion,takesPlanning} from '../state/planning-question.ts';
import {splitList,unknownListItem} from '../platform/option-list.ts';
import {reportOutput} from '../platform/report-output.ts';
import {grantProjectStart,holdsAdmittingStartGrant,neitherPassageChanges,ownerOnlyAnswerRefusal,ownsProject,planOnlyRefusal,registeredProjectFor,staleChangeText,startGrantFreshness,type ProjectStartGrant} from './superagent-start.ts';
import {allProjects,containsSuperagentToken,superagentDefaults,superagentNotInstalled,superagentPermissions,superagentTokenFile,type Decision,type SuperagentActor,
  type SuperagentLauncher,type SuperagentPermission,type SuperagentTool,type WakeLimits} from './superagent-queue.ts';
import {FactoryStore,type Intake} from '../store.ts';
import {LEGACY_PROJECT_FILE,loadProject,PROJECT_FILE} from '../project/project.ts';
import {insidePath,samePath} from '../platform/path-identity.ts';
import {registeredProjects} from '../dashboard/dashboard-project.ts';
import {selectProject} from '../project/project-selection.ts';
import {suggestedProjectId,unknownProject} from '../state/project-identity.ts';
import {assertRegisteredScope} from './registered-scope.ts';
import {isStartWord} from '../state/intake-question.ts';
import {waitsOn,type WatchKind} from './watch-events.ts';
import {chatIdentities,chatIdentityLine,WatchQueue} from './watch-queue.ts';
import {chatProcessRuns,openChat} from './chat-reopen.ts';
import {chatTabName,markChatTab,releaseChatTab} from './chat-tab.ts';
import {continueDependants,isOwnerWay,type OwnerWay} from './owner-ways.ts';
import {checkCommandsText,describeSelfApproval} from '../checks/self-approval.ts';
import {authorityRefusal,commandPermissions,delegableOwnerCommands,noticedOwnerCommands,selfWideningCommands,setupCommands} from './superagent-authority.ts';

export {superagentSees};

type Fields=ReadonlyMap<string,string>;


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
export type SuperagentInvocation={actor:SuperagentActor;token:string;scope:{project?:string;goal?:string};owner?:string;
  /** Owner authority the identity holds, set for `status` and `conversation` only: those goals are readable outside the listening scope (public #84). */
  ownerProjects?:string[];
  /** `setup budget` without owner authority: it may set a limit where none applies yet, never change one. */
  firstLimit?:true};

const grants=commandPermissions;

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

/** The owner round an intake's open planning question asks, if any (public #77). */
function openOwnerRound(state:string,id:string){
  const file=join(state,'factory.sqlite');
  if(!existsSync(file))return;
  const store=new FactoryStore(file,{readOnly:true});
  try{
    const intake=store.intakes().find(item=>item.id===id);
    return intake&&ownerRoundOf(planningQuestion(intake));
  }finally{store.close();}
}

function readText(file:string|undefined){
  try{return file===undefined?undefined:readFileSync(file,'utf8');}catch{return undefined;}
}

/**
 * Owner commands that act on one project (`ownerProject` in the authority model): owner authority for that project runs them as the owner (#826).
 * Every other owner command acts across projects, so it needs owner authority for all projects (#929). Commands an identity runs on itself
 * (`self`: its scope and its owner authority) run under any owner authority (#929). See src/superagent/superagent-authority.ts.
 */
export {selfWideningCommands};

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
    else if(['delegate','send','discard','dismiss','land','pull-request','continue-dependants'].includes(command))projects.add(goalProject(positional[0]));
    // A warning, notice or escalation belongs to its project; an installation-wide one (null) needs owner authority for all projects (#76).
    else if(command==='notify handled')projects.add(queue.superagents.warningProject(positional[0]!)??undefined);
    else if(command==='superagent release')projects.add((()=>{try{return queue.superagents.event(positional[0]!).event.project??undefined;}catch{return undefined;}})());
    else if(command==='project archive'||command==='project unarchive'||command==='project remove')
      projects.add(store.projects().some(item=>item.id===positional[0])?positional[0]:undefined);
    else if(command.startsWith('setup ')||command==='config'||command==='contract check')
      try{projects.add(selectProject(state,registeredProjects(state),command.startsWith('setup ')?fields.get('project'):positional[0]).registered?.id);}catch{projects.add(undefined);}
    return projects.size===1?[...projects][0]:undefined;
  }finally{store.close();}
}

/** Whether init in this folder registers, or joins, exactly this project. */
function initsProject(state:string,project:string,folder:string,id:string|undefined){
  const registered=registeredProjects(state).find(item=>item.id===project);
  // Inside its own repository, init itself says to run at the root.
  if(registered&&!samePath(registered.repo,folder))return insidePath(registered.repo,folder)&&!existsSync(join(folder,'.git'));
  const file=[PROJECT_FILE,LEGACY_PROJECT_FILE].map(name=>join(folder,name)).find(path=>existsSync(path));
  if(!file)return (id??(registered?project:suggestedProjectId(folder)))===project;
  try{return JSON.parse(readFileSync(file,'utf8')).id===project;}catch{return false;}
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
  if(!projects.length)return;
  if(delegableOwnerCommands.has(command)){
    const project=commandProject(state,queue,command,positional,fields);
    if(project!==undefined&&projects.includes(project))return project;
  }
  // Owner authority for all projects is the owner's own: every owner command, project or not (#929).
  return projects.includes(allProjects)?allProjects:undefined;
}

/** The refusal for an owner command outside an identity's owner authority, naming how the identity widens it itself (#929). */
function widenHint(name:string,projects:string[]){
  if(!projects.length)return 'Ask the owner to run this command, or to delegate owner authority with '+
    `crucible superagent permissions ${name} --grant owner [--project <id>] from their own terminal.`;
  return `${name} holds owner authority for ${projects.map(item=>item===allProjects?'all projects':item).join(', ')} only. It widens its own owner authority itself, as the owner would: `+
    `crucible superagent permissions ${name} --grant owner --as ${name} (all projects), or --project <id> for one more project. Its listening scope stays as it is. `+
    `Afterwards it narrows back with crucible superagent permissions ${name} --revoke owner --project "*" --as ${name} (or --project <id>).`;
}

/** The identities this chat is connected as. Outside a chat CLI's shell there is no chat to name. */
function thisChat(state:string):string[]{
  const ids=chatSessionIds();
  if(!ids.length)return [];
  let ancestors:ReturnType<typeof chatCliAncestors>=[];
  try{ancestors=chatCliAncestors(process.pid);}catch{/* The session ID still tells it. */}
  return chatIdentities(state,ids,ancestors);
}

/** Adds to a refused `--as` which identity this chat is, or which ones exist, so an agent that took its chat's name for it corrects itself (#1043). */
function nameIdentity<T>(queue:WatchQueue,state:string,name:string,error:T):T{
  try{
    const here=thisChat(state),installed=queue.superagents.registrations().flatMap(item=>item.superagent?[item.name]:[]);
    if(!(error instanceof Error)||here.includes(name))return error;
    if(here.length)error.message+=' '+chatIdentityLine(here);
    else if(installed.length&&!installed.includes(name))error.message+=` Installed: ${installed.join(', ')}. A chat's own name is not a superagent name.`;
  }catch{/* The refusal itself still stands. */}
  return error;
}

/** Why this command may not run here: an automatic wake runs it, or Crucible cannot tell. */
function automaticWake(command:string):string|undefined{
  const refusal=`An automatic wake cannot run ${command}: setup follows what the person says in the chat.`;
  if(process.env.CRUCIBLE_SUPERAGENT_WAKE)return refusal;
  try{return inSuperagentWake(process.pid)?refusal:undefined;}
  catch(error){return `Crucible could not check whether this is an automatic wake, so it did not run ${command}: ${(error as Error).message} Run crucible doctor with --as for the cause.`;}
}

export async function authorizeSuperagent(state:string,command:string,name:string,token:string|undefined,run:string|undefined,fields:Fields,
  operands:string[],input:string[],ownerConnect=false,positional:string[]=operands):Promise<SuperagentInvocation>{
  if(!existsSync(join(state,'watcher','queue.sqlite')))
    throw superagentNotInstalled(name);
  const queue=new WatchQueue(state,{busyMs:750});
  try{
    const stored=ownerConnect&&command==='superagent connect'&&token===undefined;
    if(stored){
      if(!queue.superagents.isSuperagent(name))throw nameIdentity(queue,state,name,superagentNotInstalled(name));
      await queue.requirePrivateSuperagentQueue();
      const {credential,token_hash}=queue.superagents.credential(name);
      token=readSuperagentToken(state,credential,token_hash,process.env);
    }
    let tool:SuperagentTool|undefined;
    try{tool=queue.superagents.credential(name).tool;}catch{/* Authentication reports an unknown identity. */}
    let actor:SuperagentActor;
    try{actor=queue.superagents.authenticate(state,name,token,chatSessionRun(name,run,process.env,tool));}
    catch(error){throw nameIdentity(queue,state,name,error);}
    // A Re-check answer keeps the recheck permission it always needed (#973); the command reads the file again and reports its errors.
    let reanswer:string|undefined;
    if(command==='superagent answer'&&operands[1])try{reanswer=readSuperagentDecision(operands[1],token).answer;}catch{/* Reported by the command. */}
    const grant=command==='superagent resume'&&!operands.length?'identity':reanswer==='recheck'?'recheck':Object.hasOwn(grants,command)?grants[command]:undefined;
    if(!stored)await queue.requirePrivateSuperagentQueue();
    queue.superagents.heartbeat(actor);
    const chatSession=tool&&chatSessionId(tool),terminal=chatTerminal();
    if(chatSession)try{
      const chat=queue.connectedChats().find(chat=>chat.name===name&&chat.session===chatSession),moved=chat&&terminal&&chat.terminal!==terminal?terminal:undefined;
      if(moved)queue.noteChatTerminal(name,chatSession,moved);
      // The owner may have resumed the chat in a new process, which Crucible opens again when Herdr loses it (#1063).
      // A chat that an earlier version connected has no process recorded yet (#1088). It is the one that connected, when that is above this
      // command: another agent's CLI may stand between.
      if(chat&&(moved||!chat.process||chat.reopen?.closed===chat.process||!chatProcessRuns(chat.process))){
        const above=chatCliAncestors(process.pid).map(item=>`${item.pid} ${item.identity}`);
        const own=(chat.process?undefined:above.find(item=>chat.connectedBy.includes(item)))??above[0];
        if(own)queue.noteChatProcess(name,chatSession,own);
      }
      if(moved){
        if(chat!.terminal)await releaseChatTab(queue,state,chat!.terminal);
        await markChatTab(moved,chatTabName(queue,state,name));
      }
    }catch{/* Where the chat and its workers are shown never blocks a command. */}
    // A chat's run comes from its session, so every shell of the chat shares it. An explicit run that differs would make later commands in
    // another shell fail with a claim held by "another run", so it is refused here. Automatic wakes set the variable on purpose (public #50).
    if(command==='superagent claim'&&run!==undefined&&!process.env.CRUCIBLE_SUPERAGENT_WAKE){
      const derived=chatSessionRun(name,undefined,process.env,tool);
      if(derived!==undefined&&derived!==run)queue.superagents.refuse(name,command,
        'CRUCIBLE_SUPERAGENT_RUN is set to a different run than this chat session. A chat never sets CRUCIBLE_SUPERAGENT_RUN: unset it, and '+
        'the run comes from the chat session and stays the same in every shell.',operands[0]);
    }
    if(input.some(value=>value.includes(token!)))queue.superagents.refuse(name,command,'Pass superagent credentials through the session environment only.');
    const event=['superagent brief','superagent claim','superagent release','superagent answer','superagent complete','superagent defer','watch ack','notify escalate','notify handled'].includes(command)
      ?operands[0]:fields.get('event');
    const projects=queue.superagents.get(name).ownerProjects??[],all=projects.includes(allProjects);
    // The log names the owner authority the identity holds, not the authorization route: a self-widening runs as the owner for one project's holder too.
    const asOwnerOf=(ownerProject:string,label=ownerProject===allProjects?'(all projects)':ownerProject)=>{
      queue.superagents.record({superagent:name,event,action:command,reason:`Project ${label}`,
        decision:'As owner',result:'requested',authority:'owner'});
      const watcher=queue.list().find(item=>item.name===name)!;
      return {actor,token:token!,scope:{project:watcher.project,goal:watcher.goal},owner:ownerProject} satisfies SuperagentInvocation;
    };
    // An identity with owner authority acts as the owner: it widens its own scope and owner authority (#929), re-approves its own start
    // grant and changes its own permissions (public #67), and with owner authority for all projects changes any identity's.
    if(projects.length&&selfWideningCommands.has(command)){
      const refuse=(reason:string)=>queue.superagents.refuse(name,command,reason,event);
      const self=operands[0]===name,project=fields.get('project'),ownerChange=[fields.get('grant'),fields.get('revoke')].some(list=>splitList(list).includes('owner'));
      if(!self&&!all)refuse(`Missing permission 'owner' for all projects: another identity's settings need it. ${widenHint(name,projects)}`);
      // The identity's own start grant and permissions keep the #67 record: old and new values, checks before and after, and the owner's notice.
      // Without --project, owner authority for all projects changes them as the owner does.
      if(self&&command==='superagent permissions'&&!ownerChange&&!(all&&project===undefined)){
        if(project===undefined||project===allProjects)refuse('Choose --project <id>: an identity changes its own permissions for one project at a time.');
        if(!all&&!projects.includes(project!))refuse(`Missing permission 'owner' for project ${project}. ${widenHint(name,projects)}`);
        const registration=queue.list().find(item=>item.name===name)!;
        return {actor,token:token!,scope:{project:registration.project,goal:registration.goal}} satisfies SuperagentInvocation;
      }
      // No self-lockout (public #84): a self-revoke of owner authority names the project it removes, and removing the last one is confirmed.
      if(self&&command==='superagent permissions'&&splitList(fields.get('revoke')).includes('owner')){
        if(project===undefined)refuse(`Name the owner authority to revoke: --project <id>, or --project "*" for all projects. ${name} holds owner authority for ${
          projects.map(item=>item===allProjects?'all projects ("*")':item).join(', ')}; without --project a revoke would remove all of it.`);
        // A revoke wins over a grant in the same command, as the queue applies it.
        const remaining=projects.filter(item=>item!==project);
        if(!remaining.length&&fields.get('confirm')!==name)refuse(`This removes ${name}'s last owner authority, and only the owner can grant it again. `+
          `Run it again with --confirm ${name} to go ahead.`);
      }
      // Owner authority for named projects changes owner authority alone through the owner's path; other permissions keep the #67 rules (#929 review).
      if(!all&&command==='superagent permissions'&&[...splitList(fields.get('grant')),...splitList(fields.get('revoke'))].some(item=>item!=='owner'))
        refuse(`Change owner authority on its own: crucible superagent permissions ${name} --grant owner [--project <id>] --as ${name}. Then change other permissions with --project <id>.`);
      return asOwnerOf(allProjects,all?'(all projects)':projects.join(', '));
    }
    // A notice of the identity's own owner-authority action stays closable by it with any owner authority it keeps (public #84).
    if(projects.length&&command==='notify handled'&&queue.superagents.ownNotice(positional[0]!)===name)
      return asOwnerOf(projects[0]!,`${projects.map(item=>item===allProjects?'(all projects)':item).join(', ')}, its own notice`);
    // The Council switch acts on the whole installation and on the owner's Claude Code, unlike the Council of one chat (#1311).
    if(command==='superagent council'&&(operands[0]==='on'||operands[0]==='off')){
      const instead=' The owner can run crucible superagent council '+operands[0]+' in a terminal.';
      if(process.env.CRUCIBLE_SUPERAGENT_WAKE)queue.superagents.refuse(name,command,'An automatic wake cannot switch Council, because only the owner decides it.'+instead);
      if(!all)queue.superagents.refuse(name,command,"Missing permission 'owner' for all projects: the switch applies to the whole installation."+instead);
    }
    const ownerProject=delegatedOwner(state,queue,name,command,positional,fields),asOwner=()=>ownerProject!==undefined;
    const delegated=()=>asOwnerOf(ownerProject!);
    // Owner authority for all projects lifts a wake safety stop and pauses or resumes listeners as the owner does, even with `manage` (#929).
    if(all&&(command==='superagent pause'||command==='superagent resume')&&operands.length)return delegated();
    // ...and acts on another registration's watchers and schedules (#929).
    if(all&&(command==='schedule add'||command==='schedule remove'||command.startsWith('watch '))&&fields.get('name')!==undefined&&fields.get('name')!==name)return delegated();
    // Owner authority releases another identity's claim as the owner's Release on the Superagent page does (#76).
    if(command==='superagent release'&&asOwner()){
      let holder:string|null|undefined;
      try{holder=queue.superagents.event(operands[0]!).work?.claim_name;}catch{/* The command reports an unknown event. */}
      if(holder&&holder!==name)return delegated();
    }
    // An owner round takes only the owner's own decisions, through its hold: owner authority neither continues it directly nor
    // messages its Orchestrator around it (public #77).
    const roundGoal=command==='intake'&&positional.length>2?positional[2]:command==='send'?positional[0]:undefined;
    const round=roundGoal!==undefined?openOwnerRound(state,roundGoal):undefined;
    if(round){
      const hold=queue.superagents.answerableHold(name,roundGoal!);
      queue.superagents.refuse(name,command,`${ownerRoundShape(round)} Answer it through its hold: ${hold?'':`crucible superagent resume --as ${name} names its event. Then `}crucible superagent answer ${hold?.id??'<event>'} <decision.json> --as ${name}.`,hold?.id);
    }
    // Setting a project up gives no right over it, so any identity does it on the person's word in its chat. Nobody speaks in an automatic wake.
    const verifies=command==='setup status'&&fields.has('verify-checks'),firstLimit=command==='setup budget';
    if((setupCommands.has(command)||verifies||firstLimit)&&!asOwner()){
      const refuse=(reason:string)=>queue.superagents.refuse(name,command,reason);
      const registration=queue.list().find(item=>item.name===name)!,{project,goal}=registration;
      const replaces=command==='init'?['force','yolo']:command==='dashboard'&&!fields.has('ensure')?['']:[];
      const option=replaces.find(item=>!item||fields.has(item));
      if(option!==undefined)refuse(`Missing permission 'owner' for all projects: ${option?`init --${option} replaces settings the owner chose`:'only dashboard --ensure runs without it'}. ${widenHint(name,projects)}`);
      // Looking at the installation changes nothing, and it is what names a broken helper. `--deep` asks every model, which costs.
      const wake=command==='doctor'&&!fields.has('fix')&&!fields.has('deep')?undefined:automaticWake(command);
      if(wake)refuse(wake);
      if((project||goal)&&(command==='update'||command==='doctor'&&fields.has('fix')))
        refuse(`${name} is limited to ${goal?'one goal':`project ${project}`}, so it does not change the installation.`);
      if(goal&&(command==='init'||command.startsWith('setup ')))refuse(`${name} listens to one goal, so it sets up no project.`);
      if(project&&command==='init'&&!initsProject(state,project,resolve(positional[0]??'.'),fields.get('id')))
        refuse(`${name} is limited to project ${project}, so it registers no other project. To let it work in every project, the owner runs crucible superagent scope ${name} --all-projects in their own terminal.`);
      if(project&&command.startsWith('setup ')){
        const named=verifies?positional[0]??project:commandProject(state,queue,command,positional,fields);
        if(named!==project)refuse(`${name} is limited to project ${project}, so it changes the setup of that project only.`);
      }
      if(!verifies){
        queue.superagents.record({superagent:name,action:command,result:'requested'});
        return {actor,token:token!,scope:{project,goal},...firstLimit?{firstLimit}:{}} satisfies SuperagentInvocation;
      }
    }
    if(!grant){
      if(asOwner())return delegated();
      queue.superagents.refuse(name,command,`Missing permission 'owner'${projects.length?' for all projects':''}. ${widenHint(name,projects)}`+
        (command==='superagent permissions'?' With owner authority for a project (--grant owner --project <id>), the identity re-approves its own start grant and changes its own permissions from its connected chat with --as.':'')+
        ' '+authorityRefusal(command),event);
    }
    // Owner authority starts, continues and retries any request of its project, with the owner's options.
    if(grant==='start'&&asOwner()&&!(command==='intake'&&positional.length>2&&unstartedOwnIntake(state,actor,positional[2]!)))
      return delegated();
    // A goal command on a project outside the listening scope runs only as the owner, logged as such, even with the plain permission (public #84).
    const outsideScope=()=>{
      const registration=queue.list().find(item=>item.name===name),project=commandProject(state,queue,command,positional,fields);
      return !!registration?.project&&project!==undefined&&project!==registration.project;
    };
    if(grant!=='start'&&grant!=='identity'&&asOwner()&&(!queue.superagents.get(name).permissions.includes(grant!)||delegableOwnerCommands.has(command)&&outsideScope()))return delegated();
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
          :`When that request asks something, crucible superagent resume --as ${name} names the event to answer (it only lists). Otherwise ask the owner to continue or retry it.`),hold?.id);
      }
    }else if((command==='config'||command==='contract check')&&queue.list().find(item=>item.name===name)?.project){
      queue.superagents.require(name,'status',command,event,Date.now(),authorityRefusal(command));
      const {project}=queue.list().find(item=>item.name===name)!;
      if(commandProject(state,queue,command,positional,fields)!==project&&asOwner())return delegated();
      if(commandProject(state,queue,command,positional,fields)!==project)queue.superagents.refuse(name,command,`${name} is limited to project ${project}. Name that project's file or run this in its folder.`);
    }else if(grant!=='identity')queue.superagents.require(name,grant!,command,event,Date.now(),authorityRefusal(command));
    const watcher=queue.list().find(item=>item.name===name)!;
    if(command.startsWith('watch ')&&fields.get('name')!==undefined&&fields.get('name')!==name)
      queue.superagents.refuse(name,command,'Missing permission \'owner\'. Use the registration matching your superagent name.',event);
    if(!command.startsWith('superagent ')&&!command.startsWith('schedule '))
      queue.superagents.record({superagent:name,event,action:command,reason:fields.get('reason')?superagentText(fields.get('reason'),'The reason',token):undefined,result:'requested'});
    // Reading goals is the one plain-permission route owner authority widens: status and conversation list the owner projects' goals too (public #84).
    const reads=projects.length&&(command==='status'||command==='conversation');
    return {actor,token:token!,scope:{project:watcher.project,goal:watcher.goal},...reads?{ownerProjects:projects}:{}} satisfies SuperagentInvocation;
  }finally{queue.close();}
}

/** The option values a notice names; free text (reasons, files) stays in the action log entry of the request. */
const noticedOptions=['grant','revoke','project','all-projects','goal','any-goal','events','name','remove-identity','discard-unlanded','intake','stop-only','launcher'];

/** Records a successful owner command an identity ran under owner authority, for the owner's notice (#929). Factory-wide pause and resume count only without --intake. */
export function recordOwnerAct(state:string,context:SuperagentInvocation,command:string,operands:string[],fields:Fields){
  if(!noticedOwnerCommands.has(command)||fields.has('dry-run')||(command==='pause'||command==='resume')&&fields.has('intake'))return;
  // A listing changes nothing, so it leaves no notice.
  if(command==='superagent permissions'&&!fields.has('grant')&&!fields.has('revoke'))return;
  if(command==='superagent limits'&&![...fields.keys()].some(key=>!['json','as','state'].includes(key)))return;
  if(!existsSync(join(state,'watcher','queue.sqlite')))return;
  const queue=new WatchQueue(state,{busyMs:2000});
  try{
    // A plain refresh of an identity's skills changes nothing about who may act; a new identity does.
    if(command==='superagent install'&&!fields.has('launcher')&&
      !(Date.parse(queue.superagents.get(operands[0]!).createdAt)>=Date.now()-process.uptime()*1000))return;
    const options=noticedOptions.filter(key=>fields.has(key)).map(key=>{
      const value=fields.get(key);
      return value===undefined||value===''||value==='true'?`--${key}`:`--${key} ${containsSuperagentToken(value)||value.includes(context.token)?'[redacted]':value}`;
    });
    const named=operands.slice(0,1).filter(item=>!containsSuperagentToken(item)&&!item.includes(context.token));
    queue.superagents.record({superagent:context.actor.name,action:'act as owner',authority:'owner',result:'ok',
      reason:context.owner===allProjects&&!queue.superagents.get(context.actor.name).ownerProjects?.includes(allProjects)?
        `Projects ${queue.superagents.get(context.actor.name).ownerProjects?.join(', ')||'none'}`:context.owner===allProjects?'All projects':`Project ${context.owner}`,
      decision:['crucible',command,...named,...options].join(' ')});
  }finally{queue.close();}
}

/** What the owner called off through an identity, with its title: a discarded request is on no page afterwards, so its name is kept here. */
export function recordCalledOff(state:string,context:SuperagentInvocation,command:string,goal:string,title:string,outcome?:string,ticket?:string){
  if(!existsSync(join(state,'watcher','queue.sqlite')))return;
  const queue=new WatchQueue(state,{busyMs:2000}),name=`“${title.length>120?title.slice(0,119)+'…':title}”`;
  try{
    queue.superagents.record({superagent:context.actor.name,action:command,authority:'owner',goal,...outcome?{outcome}:{},result:'ok',
      decision:command==='cancel'?`Cancelled ${ticket?`${ticket} of `:outcome&&outcome!=='outcome'?`ticket ${outcome} of `:''}${name}.`:command==='discard'?`Discarded ${name} before it started. Nothing was built.`:`Dismissed ${name}.`});
  }finally{queue.close();}
}

export function queueSuperagentEscalation(state:string,event:string,context:SuperagentInvocation,reason:string|undefined){
  const queue=new WatchQueue(state,{busyMs:750,autoOwnerWake:false});
  try{
    queue.escalateSuperagent(event,context.actor,superagentText(reason??'The superagent requested owner attention.','The reason',context.token));
    return queue.detectorRunning();
  }finally{queue.close();}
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

/** `folder` is the one the identity is woken in today: a corrected launcher stays there unless the owner names another. */
function launcherOptions(fields:Fields,tool:SuperagentTool,args:string[],folder?:string):SuperagentLauncher|undefined {
  const selected=fields.get('launcher');
  if(selected===undefined)return;
  const cwd=fields.get('launcher-cwd')??folder??process.cwd(),protocol=fields.has('launcher-protocol');
  const linux=process.platform==='linux';
  if(!existsSync(cwd))throw Error(`The launcher folder ${cwd} does not exist. Name one with --launcher-cwd <directory>.`);
  if(process.platform!=='win32'&&!linux)throw Error('Automatic superagent waking requires native Windows or Linux.');
  if(selected==='auto'&&protocol)throw Error('Pass the absolute executable for a session-aware launcher.');
  const executable=selected==='auto'?findCliExecutable(tool):selected;
  const local=(path:string)=>isAbsolute(path)&&!path.startsWith('\\\\')&&!path.startsWith('//');
  if(![executable,cwd].every(local)||[executable,cwd,...args].some(value=>value.includes('\0')||containsSuperagentToken(value)))
    throw Error('Use an absolute local executable and working directory, with arguments free of credentials.');
  // Linux keeps the named path: a CLI's own update repoints that link and removes old versions. Install checks its target.
  const binary=linux?join(lastingFolder(dirname(executable)),basename(executable)):realpathSync.native(executable),directory=realpathSync.native(cwd);
  if(![binary,directory].every(local)||!linux&&!/\.exe$/i.test(binary)||!statSync(binary).isFile()||!statSync(directory).isDirectory())
    throw Error(linux?'Choose an executable launcher file and an existing working directory.':'Choose a local .exe launcher and an existing working directory.');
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
  canStart:(intake:Intake)=>boolean,capped:boolean,planOnly:(intake:Intake)=>string|undefined,ownerStarts:(intake:Intake)=>boolean,relayed=capped):Promise<WaitingReceipt|void>{
  const {assertIntakeTarget,processTemporalConsoleTurn}=await import('../work/temporal-delegation.ts');
  assertIntakeTarget(store,id);
  let parent=store.intake(id);
  const containsDecision=(intake:Intake)=>intake.messages.some(message=>
    message.superagentDecision===key||message.superagentStart===key);
  // `crucible submit` captures no backend, and a planning turn without one runs on the built-in Copilot (#1196).
  const planningBackend=async(of:Intake)=>{
    if(of.temporalBackend!==undefined)return of.temporalBackend;
    const {resolveIntakeBackend}=await import('../agents/backend-startup.ts'),{captureInstructions}=await import('../contracts/engineering-skills.ts');
    try{return (await resolveIntakeBackend(store,state,intakeProject(store,of),of,of.instructions??captureInstructions(state))).temporalBackend;}
    catch(error){throw new SuperagentDecisionRefused((error as Error).message);}
  };
  let intake=containsDecision(parent)?parent:store.intakes(parent.project).find(item=>item.continuationOf===id&&containsDecision(item));
  if(!intake){
    if(parent.dashboardDismissedAt)throw new SuperagentDecisionRefused('The owner dismissed this planning conversation. It needs no answer.');
    const asks=(intake:Intake)=>planningQuestion(intake,store.projects().find(project=>project.id===intake.project));
    let asked=asks(parent);
    if(asked?.cause.kind==='start-failed'&&!parent.deliveryStartFailure&&asked.hold===hold){
      // Nobody recorded yet how that start ended: its route knows, and it may be at work after all.
      parent=await recoverIntakeDeliveryStart(store,parent);
      asked=asks(parent);
      if(!asked)throw new SuperagentDecisionRefused('The delivery of this plan is on its way after all. It needs no answer.');
    }
    if(asked?.cause.kind==='start-cancelled')
      throw new SuperagentDecisionRefused('The owner cancelled this delivery before it started. Only the owner restarts it, or a new request asks for the work again.');
    if(asked?.cause.kind==='start-failed'&&unissuedStart(parent)){
      // The start ended before any workflow was issued, so no planning question is open. The same settled plan starts again (public #64).
      if(decision.answer!==undefined||!hold||asked.hold!==hold||!store.temporalRouteForIntake(id))
        throw new SuperagentDecisionRefused('The planning question changed. Read a fresh brief before answering.');
      if(!/^\s*start\b/i.test(decision.decision??''))
        throw new SuperagentDecisionRefused('Write {"decision":"start","reason":"<evidence>"} to start this settled plan again; any other reply starts nothing.');
      if(!canStart(parent))
        throw new SuperagentDecisionRefused('Starting this plan needs the owner’s approval: only the start grant that admitted the request may start it.');
      fence();
      const {delegateSelectedTemporalIntake}=await import('../work/temporal-delegation.ts');
      return waitingOf(await delegateSelectedTemporalIntake(store,state,parent.id,parent.revision,undefined,false,!capped));
    }
    const cause=asked?.cause,continuing=cause?.kind==='planner-question'&&!!cause.running,start=canStart(parent);
    const kept=!continuing&&parent.ready?planOnly(parent):undefined;
    // Passed on by an identity with owner authority, "start" is what `crucible delegate --as` does: no second command (portal fault 211).
    const startsKept=kept!==undefined&&decision.answer===undefined&&isStartWord(decision.decision)&&ownerStarts(parent);
    if(kept&&!startsKept)throw new SuperagentDecisionRefused(kept);
    if(!continuing&&(parent.temporalAdmission||parent.native||parent.job||parent.jobs?.length)||!store.temporalRouteForIntake(id))
      throw new SuperagentDecisionRefused('This planning conversation needs a reply from its owner terminal.');
    if(decision.answer!==undefined||!asked||!takesPlanning(asked,'words')||!hold||asked.hold!==hold)
      throw new SuperagentDecisionRefused('The planning question changed. Read a fresh brief before answering.');
    if(startsKept){
      fence();
      const {delegateSelectedTemporalIntake}=await import('../work/temporal-delegation.ts');
      return waitingOf(await delegateSelectedTemporalIntake(store,state,parent.id,parent.revision,undefined,false,true));
    }
    // An owner round takes the owner's own decision for each question. A superagent relays them, with or without owner authority;
    // the owner's own answer needs none, and is checked only when it names questions itself (public #77).
    const round=ownerRoundOf(asked),refusal=round&&(relayed||decision.ownerDecisions)?ownerRoundRefusal(round,decision.ownerDecisions):undefined;
    if(refusal)throw new SuperagentDecisionRefused(refusal);
    if(capped&&!parent.pending&&repeatedPlanningRounds(parent)>=repeatedAnswerLimit)
      throw new SuperagentDecisionRefused(`The same question came back after ${repeatedAnswerLimit} identical answers. It needs the owner: escalate it with crucible notify escalate instead of answering again.`);
    if(capped&&!round&&failedPlanningAnswers(parent,decision.decision)>=repeatedAnswerLimit)
      throw new SuperagentDecisionRefused(`Planning failed ${repeatedAnswerLimit} times on this same answer. Escalate it with crucible notify escalate, then answer with what the owner says.`);
    // A settled plan waits for the go-ahead. The start grant that admitted the request gives it, like the owner (#824).
    if(planningAnswers(asked).some(answer=>answer.way==='words'&&answer.by==='start')&&!start)
      throw new SuperagentDecisionRefused('Starting this plan needs the owner’s approval: only the start grant that admitted the request may start it.');
    // The plan already started with a reply that kept its go question open: the grant's "start" only closes that question.
    if(continuing&&start&&goAfterStart(parent,decision.decision)){
      fence();
      store.updateIntake(id,parent.revision,{messages:answeredQuestion(parent.messages)});
      return;
    }
    // A shell the worker does not match cannot run the planning turn: refuse before the reply is stored (#1014).
    const {assertRunnerNativeEnvironment}=await import('../agents/chat.ts');
    try{assertRunnerNativeEnvironment(store);}
    catch(error){throw new SuperagentDecisionRefused((error as Error).message);}
    const backend=await planningBackend(parent);
    fence();
    // The owner's words often stand in the reason, so the planner reads it too (portal fault 220). Only the decision is an answer or a go-ahead.
    const superagent={key,start,reason:decision.reason};
    intake=continuing?store.continueIntakePlanning(id,parent.revision,decision.decision,intakeProject(store,parent),backend,superagent):
      store.requestIntakeMessage(id,decision.decision,{revision:parent.revision,backend,superagent});
    if(!containsDecision(intake))throw new SuperagentDecisionRefused('The owner already replied to this question.');
  }
  if(intake.pending){
    // An answer that an earlier version stored without a backend, and whose turn never started.
    if(intake.temporalBackend===undefined&&!intake.temporalTurnInvocation){
      const temporalBackend=await planningBackend(intake);
      fence();
      intake=store.updateIntake(intake.id,intake.revision,{temporalBackend});
    }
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
    const {delegateSelectedTemporalIntake}=await import('../work/temporal-delegation.ts');
    return waitingOf(await delegateSelectedTemporalIntake(store,state,intake.id,intake.revision,undefined,false,!capped));
  }
}

/** A chat went on saying that its escalation was open, after nothing of it was left on the dashboard. */
const escalationClosed='Its escalation is closed with it: nothing about it is open on the dashboard.';

/**
 * Run again or Continue on a needs-owner event (#973): the same code as the dashboard's buttons were and `crucible retry` and
 * `continue-dependants` are, offered only when the brief lists it. `by` names the identity acting under owner authority.
 */
async function answerOwnerWay(queue:WatchQueue,state:string,id:string,actor:SuperagentActor|undefined,by:string|undefined,
  way:Exclude<OwnerWay,'recheck'>,reason:string,scope?:{project?:string;goal?:string}){
  const name={retry:'Run again','continue-dependants':'Continue','not-now':'Not now'}[way],project=queue.superagents.event(id,actor).event.project;
  if(actor&&!ownerRuling(queue.superagents,actor,project))
    throw new Error(`${name} is the owner's. Missing owner authority for project ${project}: the owner can run crucible superagent permissions ${actor.name} --grant owner --project ${project}.`);
  const event=queue.superagents.beginOwnerWay(id,actor,Date.now(),way);
  const brief=await superagentBrief(state,queue.superagents,id,actor,scope);
  const offered=brief.ways.find(item=>item.answer===way);
  if(!offered)throw new Error(`${name} is not offered on this event. Read a fresh brief before choosing.`);
  if(way==='not-now'){
    const escalated=queue.superagents.event(id,actor).work?.escalated!=null;
    const {until}=queue.superagents.defer(id,actor!,{reason,until:Date.now()+7*86_400_000,notNow:true});
    return {event:id,status:'deferred',answer:way,until,message:'Nothing starts. The plan waits under Drafts, and the owner can order it at any time.'+(escalated?' '+escalationClosed:'')};
  }
  const store=new FactoryStore(join(state,'factory.sqlite'));
  let message:string;
  try{
    if(store.intake(event.goal!).project!==event.project)throw new Error('That goal belongs to another project now.');
    const acting=actor?.name??by??'owner';
    if(way==='continue-dependants')message=await continueDependants(state,store,event.goal!,acting);
    else{
      const {performAction}=await import('../dashboard/dashboard-actions.ts'),{inspectTemporalGoalReceipts}=await import('../work/temporal-assignment-status.ts');
      const report=await inspectTemporalGoalReceipts(store,event.goal!,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233').catch(()=>undefined);
      const result=await performAction(state,{kind:'retry',intake:event.goal!,outcome:offered.outcome??undefined},report?{report:()=>report}:{});
      if(!result.ok)throw new Error(result.message);
      message=result.message;
    }
  }finally{store.close();}
  queue.superagents.finishOwnerWay(id,actor?.name??by??'owner',way,reason,!!actor||!!by);
  return {event:id,status:'handled',answer:way,message};
}

/** What an event was raised for; an escalation speaks of the event it escalates. */
function eventHold(superagents:WatchQueue['superagents'],id:string):EventHold{
  const {event,hold,holdType,outcome}=superagents.event(id);
  return event.kind==='escalation'&&event.relatedEvent?eventHold(superagents,event.relatedEvent):{type:holdType,id:hold,outcome};
}

/** Whether a superagent's free-form ticket ruling applies under owner authority the owner delegated over the event's project. */
function ownerRuling(superagents:WatchQueue['superagents'],actor:SuperagentActor|undefined,project:string|null|undefined){
  return !!actor&&!!project&&ownsProject(superagents,actor.name,project);
}

export async function respondToSuperagentEvent(queue:WatchQueue,state:string,id:string,context:SuperagentInvocation|undefined,decision:Decision){
  const actor=context?.actor;
  return runSuperagentDecision(queue.superagents,id,actor,decision,async(key,input,target,fence)=>{
    const {event,outcome,hold,holdType}=target;
    if(event.kind!=='needs-owner')throw new SuperagentDecisionRefused('Only an owner hold takes an answer. Use an Orchestrator ticket or planning event.');
    if(holdType==='worker'){
      // A worker's permission request: owner authority for the project answers it as the owner's Approve or Decline (#929, #904).
      if(actor&&!(event.project&&ownsProject(queue.superagents,actor.name,event.project)))
        throw new SuperagentDecisionRefused(`Answering a worker prompt needs owner authority for project ${event.project??'(none)'}. Escalate it with crucible notify escalate, or the owner `+
          `delegates owner authority with crucible superagent permissions ${actor.name} --grant owner --project ${event.project??'<id>'}.`);
      if(input.action!=='answer'||(input.answer!=='approve'&&input.answer!=='decline'))
        throw new SuperagentDecisionRefused('Answer a worker prompt with {"answer":"approve"} or {"answer":"decline"}. A worker waiting at its terminal is answered in that terminal.');
      if(!event.goal||!existsSync(join(state,'factory.sqlite')))throw new SuperagentDecisionRefused('No Crucible goal was found for this event.');
      const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
      try{
        const intake=store.intake(event.goal);
        if(intake.project!==event.project)throw new SuperagentDecisionRefused('The recorded event no longer matches the goal’s project.');
        if(actor)queue.superagents.record({superagent:actor.name,event:id,action:input.answer,reason:`Project ${event.project}`,decision:'As owner',result:'requested',authority:'owner'});
        fence();
        const {answerWorkerRequestByKey}=await import('../dashboard/dashboard-actions.ts');
        const result=answerWorkerRequestByKey(state,intake,queue.superagents.eventKeys(id),input.answer);
        if(!result.ok)throw new SuperagentDecisionRefused(result.message);
        return;
      }finally{store.close();}
    }
    if(!event.goal||!existsSync(join(state,'factory.sqlite')))throw new SuperagentDecisionRefused('No Crucible goal was found for this event.');
    const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:holdType!=='planning'});
    try{
      if(store.intake(event.goal).project!==event.project)throw new SuperagentDecisionRefused('The recorded event no longer matches the goal’s project.');
      if(holdType==='planning'&&input.action==='answer'){
        // Read the grants at each check: delivery is admitted after the planning turn, which can outlive them.
        return await applyPlanningDecision(state,store,event.goal,hold,key,input,fence,
          intake=>!actor||!planOnlyRefusal(store,actor,intake)&&(holdsAdmittingStartGrant(store,queue.superagents.get(actor.name).startGrants,actor,intake,context?.scope)||
            ownsProject(queue.superagents,actor.name,intake.project)),!!actor,intake=>planOnlyRefusal(store,actor,intake,ownerRuling(queue.superagents,actor,intake.project)),
          intake=>{
            if(!ownerRuling(queue.superagents,actor,intake.project))return false;
            queue.superagents.record({superagent:actor!.name,event:id,action:'superagent answer',reason:`Project ${intake.project}`,decision:'As owner',result:'requested',authority:'owner'});
            return true;
          });
      }
      // A budget wait has no hold of its own: Re-check starts the turn that the budget held (portal faults 318 and 418).
      if(input.action==='recheck'&&waitsOn(event,{kind:'budget'})){
        const {requestTemporalRecheck}=await import('../work/temporal-assignment-status.ts');
        fence();
        const result=await requestTemporalRecheck(store,event.goal,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233');
        if(result.status==='not-applicable')throw new SuperagentDecisionRefused(result.reason);
        return;
      }
      if(!hold||holdType==='ticket'&&!outcome||input.action==='answer'&&holdType!=='ticket'&&!(holdType==='final-review'&&input.answer!==undefined)||
        input.action==='recheck'&&holdType!=='ticket'&&holdType!=='final-review')
        throw new SuperagentDecisionRefused('This event has no matching ticket or final review hold for that action.');
      // A paused goal takes no ticket or final review answer, and no worker is there to apply it.
      if(readFactoryPause(state)&&!store.runnerIsAlive())
        throw new SuperagentDecisionRefused('Crucible is paused, so this answer cannot be taken now. Send it again after crucible resume.');
      const {requestTemporalSuperagentDecision}=await import('../work/temporal-assignment-status.ts');
      // A ticket already satisfied or superseded on the tracker closes only on the owner's answer, which owner authority for the project gives (#929).
      if(beforeStartHold(hold)&&outcome!==undefined&&(!actor||ownerRuling(queue.superagents,actor,event.project))&&input.action==='answer'&&input.answer!==undefined){
        if(input.answer!=='close'&&input.answer!=='dispatch')throw new SuperagentDecisionRefused('Answer this ticket with {"answer":"close"} or {"answer":"dispatch"}.');
        if(actor)queue.superagents.record({superagent:actor.name,event:id,action:'superagent answer',reason:`Project ${event.project}`,decision:'As owner',result:'requested',authority:'owner'});
        fence();
        const {requestTemporalAnswer}=await import('../work/temporal-assignment-status.ts');
        await requestTemporalAnswer(store,event.goal,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233',outcome,{hold,answer:input.answer});
        return;
      }
      // A goal ticket takes a free-form ruling from the owner only. Delegated owner authority over the project gives it as the owner's (public #45).
      const asOwner=input.action==='answer'&&input.answer===undefined&&holdType==='ticket'&&ownerRuling(queue.superagents,actor,event.project);
      if(asOwner)queue.superagents.record({superagent:actor!.name,event:id,action:'superagent answer',reason:`Project ${event.project}`,
        decision:'As owner',result:'requested',authority:'owner'});
      await requestTemporalSuperagentDecision(store,event.goal,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233',outcome,hold,key,input,!!actor&&!asOwner,fence,
        actor&&neitherPassageChanges(queue.superagents,actor,{project:event.project,event:id,goal:event.goal,outcome}),
        // An offered answer that only the owner may give applies as the owner's too.
        ownerRuling(queue.superagents,actor,event.project)?()=>queue.superagents.record({superagent:actor!.name,event:id,action:'superagent answer',reason:`Project ${event.project}`,
          decision:'As owner',result:'requested',authority:'owner'}):undefined);
    }finally{store.close();}
  });
}

export async function superagentRecheck(queue:WatchQueue,state:string,id:string,context:SuperagentInvocation|undefined,reason:string|undefined){
  return respondToSuperagentEvent(queue,state,id,context,{action:'recheck',decision:'Re-check the same candidate.',
    reason:superagentText(reason,'The reason',context?.token)});
}

/** `owner` names the identity that runs an owner command here under owner authority, for its log entry (#76). */
export async function superagentCommand(command:string,state:string,root:string,fields:Fields,args:string[],context?:SuperagentInvocation,launcherArgs:string[]=[],
  owner?:string){
  const output=reportOutput(state);
  const print=(value:unknown,text:string)=>console.log(fields.has('json')?output.json(value):output.text(text));
  if(command==='refresh-skill'){
    const {skill,backup,backups,skills}=replaceSuperagentSkill(root,skillTool(fields));
    print({skill,backup,backups,skills},[...skills.map(path=>`Superagent skill ${path}`),...backups.map(path=>`Skill backup ${path}`)].join('\n'));
    return;
  }
  if(command==='open')process.exit(await openChat(state,args[0]!));
  const queue=new WatchQueue(state,{busyMs:750}),{superagents}=queue,actor=context?.actor,name=args[0]!;
  const event=['brief','claim','release','complete','defer','answer'].includes(command)?name:undefined;
  try{
    if(actor)superagents.assertActor(actor);
    switch(command){
      case 'install': {
        const tool=skillTool(fields);
        const launcher=launcherOptions(fields,tool,launcherArgs,superagents.launcherFolder(name));
        assertRegisteredScope(state,{project:fields.get('project'),goal:fields.get('goal')});
        await queue.requirePrivateSuperagentQueue();
        const result=installSuperagent(queue,state,root,{name,tool,project:fields.get('project'),goal:fields.get('goal'),
          events:fields.has('events')?splitList(fields.get('events')) as WatchKind[]:undefined,
          pickupMs:seconds(fields,'pickup-seconds',superagentDefaults.pickupMs),handlingMs:seconds(fields,'handling-seconds',superagentDefaults.handlingMs),
          listeningMs:seconds(fields,'listening-seconds',superagentDefaults.listeningMs),leaseMs:seconds(fields,'lease-seconds',superagentDefaults.leaseMs),
          dailyCheck:fields.has('daily-check'),keepSkill:fields.has('keep-skill'),launcher,wakeLimits:wakeLimitOptions(fields)});
        print(result,`${result.adopted?'Refreshed':'Installed'} ${name} (${result.tool}) with watcher ${name}.\n`+
          (result.skills?.map(path=>`Skill ${path}\n`).join('')??'Skill installation skipped.\n')+`Token file ${result.tokenFile}\n`+
          (launcher?(result.pauseEnded?`Automatic waking was paused and goes on: ${result.pauseEnded}\n`:'')+(result.pause
            ?`Its launcher is saved, but the superagent is paused: nothing wakes it until crucible superagent resume ${name}.`
            :'Automatic waking is enabled. See the Superagent page for its session and limits.'):
            `Load CRUCIBLE_SUPERAGENT_TOKEN from that file and use --as ${name}.`)+
          (!fields.has('daily-check')?'':result.adopted?`\nThe daily check comes with the first installation only. Add one with crucible schedule add <schedule> --name ${name} --cron '0 9 * * *'.`
            :'\nAdded a daily check at 09:00 UTC.')+(result.backups?.map(path=>`\nSkill backup ${path}`).join('')??''));
        break;
      }
      case 'council': {
        if(name===undefined||name==='on'||name==='off'){
          let cards:string|undefined,left='';
          if(name){
            const view=await import('./council-view.ts');
            if(name==='on')cards=view.installCouncilView(root,process.env);
            queue.setCouncil(name,actor?.name);
            if(actor)superagents.record({superagent:actor.name,action:'superagent council '+name,result:'ok'});
            if(name==='off'&&!view.removeCouncilView(process.env))left='\nNo message cards were found in '+view.councilViewLocation(process.env)+'.';
          }
          const on=queue.councilOn();
          print({council:on?'on':'off',experimental:true,...(cards?{cards}:{})},!on?'Council is off. It is experimental: turn it on with crucible superagent council on.'+left:
            ['Council is on. It is experimental and works only in a connected Claude Code superagent chat in a terminal or Herdr.',
              ...(cards?[`Message cards: ${cards}. They need Claude Code 2.1.287 or later. In a chat that is already open, type /reload-plugins.`]:[]),
              'Start the chat with claude --verbose, then say “Invite Codex and Copilot to …”. Each guest answer uses that provider’s plan.',
              'The Superagent guide lists its limits under Experimental Council. Turn it off with crucible superagent council off.'].join('\n'));
          break;
        }
        if(!actor)throw Error('Council requires a connected superagent.');
        const {councilCommand}=await import('./council.ts');
        const message=await councilCommand(queue,actor,args);
        superagents.record({superagent:actor.name,action:'superagent council '+name,result:'ok'});
        print({message},message);
        break;
      }
      case 'connect': {
        const identity=actor!.name,tool=superagents.credential(identity).tool,label=chatToolName[tool];
        const given=fields.has('session')?superagentText(fields.get('session'),'The session name',context?.token,256):undefined;
        // Each CLI exposes the chat's stable ID to its shell tools (chat-cli.ts); otherwise Claude Code's listing supplies it.
        // Claude Code renames sessions, so delivery resolves the ID to the current name before each send. Codex and
        // Copilot CLI chats are addressed by the ID itself.
        const sourceId=chatSessionId(tool);
        const ownId=sourceId?superagentText(sourceId,'The chat session ID',context?.token,256):undefined;
        // Every chat CLI process above this command may be the chat. Owner commands below any of them are refused even
        // with the chat's markers unset or changed (#772). A connection from a terminal or a detached process adds none.
        let above:ReturnType<typeof chatCliAncestors>=[];
        try{above=chatCliAncestors(process.pid);}
        catch(error){console.error(output.text(`Could not record the chat's ${label} process. ${(error as Error).message}`));}
        const ancestors=above.map(item=>`${item.pid} ${item.identity}`);
        // A chat that took its own name for an identity would silently become a second one (#1043). The identity's own CLI says which chat asks.
        const here=ownId?chatIdentities(state,[ownId],above):[];
        if(here.length&&!here.includes(identity)&&fields.get('confirm')!==identity)superagents.refuse(identity,'superagent connect',
          `${chatIdentityLine(here)} Only when the owner wants this one chat to be ${identity} as well, add --confirm ${identity}.`);
        // The chat needs no name to be found. Codex and Copilot CLI chats are addressed by ID, so a name given earlier stays as their label.
        const stored=tool!=='claude'&&ownId?queue.startReach(identity)?.chat:undefined;
        let session=given??(stored&&stored.sessionId===ownId?stored.session:undefined)??(tool==='claude'?undefined:ownId);
        if(!session&&!ownId)throw Error(`Run crucible superagent connect --as ${identity} from inside the ${label} chat, or name the chat with --session "<its name>".`);
        const live=(entry:string)=>{
          const [pid,identity]=entry.split(' ');
          try{return readLiveProcessIdentity(Number(pid))===identity;}catch{return true;}
        };
        const {chatSendBudgetMs,findClaudeSession}=await import('../agents/claude-sessions.ts');
        const test=(send:ChatSender,name:string,id?:string)=>send(name,'Crucible: connection test. Nothing to do; do not reply, because the sender has already ended.',AbortSignal.timeout(chatSendBudgetMs),id);
        let inbound:Awaited<ReturnType<typeof chatInbound>>,extension:{path:string;changed:boolean}|undefined;
        let found:{id:string;name?:string}|undefined,verify:(name:string)=>Promise<string|undefined>;
        if(tool==='claude'){
          const {claudeChatSender,claudeChatSessions}=await import('./superagent-chat.ts');
          const send=claudeChatSender(process.env);
          const sessions=await claudeChatSessions(process.env)(AbortSignal.timeout(15_000)).catch(()=>undefined);
          // Its own session ID finds this chat whatever name it is given; only a chat that is not listed is found by name.
          found=sessions&&(ownId&&findClaudeSession(sessions,ownId)||given&&findClaudeSession(sessions,given))||undefined;
          session=found?.name??session;
          if(!session)throw Error(`Claude Code's session list ${sessions?'does not show this chat':'could not be read'}. Add --session "<this chat's name>".`);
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
          const send=copilotChatSender(process.env),id=(ownId??(session&&copilotSessionPattern.test(session)?session:undefined))?.toLowerCase();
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
        const {terminal:shownIn}=queue.connectedChats().find(chat=>chat.name===identity)??{},terminal=ownId?chatTerminal():undefined;
        const result=await queue.verifySuperagentChat(actor!,session!,verify,tool==='copilot'?found?.id:ownId??found?.id,{ancestors,live,...(ownId?{own:ancestors[0],terminal}:{})});
        const warning=inbound&&claudeInboundWarning(inbound);
        // Without a Herdr window there is no tab to mark.
        if(shownIn&&shownIn!==terminal)await releaseChatTab(queue,state,shownIn).catch(()=>{});
        if(terminal)await markChatTab(terminal,chatTabName(queue,state,identity)).catch(()=>{});
        print({...result,tool,...(inbound?{inbound:inbound.state,...(inbound.changed?{inboundSettings:inbound.path}:{})}:{}),
          ...(extension?{extension:extension.path}:{}),...(warning?{warning}:{})},
          `Connected ${result.name} to ${label} session ${result.session}`+
          (result.sessionId?` (session ID ${result.sessionId}).`:'.')+
          '\n'+statusFirst(result.name)+
          (inbound?.changed?`\nSet crossSessionInbound to accept in ${inbound.path}, so Crucible messages arrive without approval.`:'')+
          (warning?'\n'+warning:''));
        break;
      }
      case 'list': {
        if(actor)superagents.record({superagent:actor.name,action:'list',result:'ok'});
        type ListedGrant=ProjectStartGrant&{stale?:{changes:string[];checkChanges?:string[];permissionChanges?:string[];fix:string};unverified?:string};
        // A grant whose pinned target, checks or worker permissions moved refuses the next intake.
        const checkGrants=(name:string,grants:ProjectStartGrant[])=>Promise.all(grants.map(async(grant):Promise<ListedGrant>=>{
          const freshness=await startGrantFreshness(state,name,grant);
          return !freshness?grant:'changes' in freshness?{...grant,stale:freshness}:{...grant,unverified:freshness.unverified};
        }));
        // An identity scoped to a project that is no longer registered hears nothing (#925): it is kept, and flagged here.
        // A goal-scoped identity whose goal is gone hears nothing either.
        const known=existsSync(join(state,'factory.sqlite'))?(()=>{
          const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
          try{return {projects:new Set(store.projects().map(project=>project.id)),goals:new Set(store.intakeIds())};}finally{store.close();}
        })():undefined;
        const scopeGone=(project?:string,goal?:string):{noProjects:true;removedProject?:string;removedGoal?:string}|undefined=>!known?undefined:
          project&&!known.projects.has(project)?{noProjects:true,removedProject:project}:goal&&!known.goals.has(goal)?{noProjects:true,removedGoal:goal}:undefined;
        const here=thisChat(state);
        const list=await Promise.all(superagents.registrations().flatMap(({superagent,project,goal})=>superagent&&(!actor||superagent.name===actor.name)?[{...superagent,...scopeGone(project,goal)}]:[])
          .map(async({startGrants,...item})=>({...item,...(here.includes(item.name)?{chatHere:true}:{}),tokenFile:actor?undefined:superagentTokenFile(state,superagents.credential(item.name).credential),
            ...(startGrants?{startGrants:await checkGrants(item.name,startGrants)}:{})})));
        print(list,(here.length?chatIdentityLine(here)+'\n':'')+(list.map(item=>`${item.name} (${item.tool}) ${item.listening?'listening':'not listening'}`+
          (item.tokenFile?`, token file ${item.tokenFile}`:'')+
          (item.lastHeartbeat?`, last heartbeat ${item.lastHeartbeat}`:'')+
          (item.noProjects?`\n  no projects: its ${item.removedProject?`project ${item.removedProject} is not registered (removed, or never registered)`:`goal ${item.removedGoal} no longer exists`}, so it hears nothing. Scope it again with crucible superagent scope ${item.name} ${item.removedGoal?'--goal <id> (or --any-goal)':'--project <id>'}.`:'')+
          ownerScope(item.ownerProjects).map(line=>'\n  '+line).join('')+
          ((item.startGrants??[]) as ListedGrant[]).map(grant=>grant.stale?`\n  start for ${grant.project} is stale: ${staleChangeText(grant.stale.changes,grant.stale.checkChanges,grant.stale.permissionChanges)}. `+
            grant.stale.fix:`\n  start for ${grant.project}`+(grant.unverified?` (not verified: ${grant.unverified})`:'')).join('')).join('\n')||'No superagents installed.'));
        break;
      }
      case 'permissions': {
        const grant=permissionList(fields.get('grant')),revoke=permissionList(fields.get('revoke')),project=fields.get('project');
        if(actor){
          // Self-approval (public #67): authorization already checked owner authority for the project and the name.
          const refuse=(reason:string):never=>superagents.refuse(actor.name,'superagent permissions',reason);
          const why=fields.get('reason')?.trim()?superagentText(fields.get('reason'),'The reason',context?.token):'no reason given',forbidden=[...grant,...revoke].find(item=>item==='owner');
          if(forbidden)refuse('Only the owner can grant or revoke owner authority, in their own terminal.');
          const wantsStart=grant.includes('start')&&!revoke.includes('start');
          let snapshot:ProjectStartGrant|undefined,startDetail:string|undefined;
          if(wantsStart){
            // A start grant stays inside the listening scope (public #84); said before the project's checks are read.
            const scope=queue.list().find(item=>item.name===actor.name);
            if(scope&&(scope.goal||scope.project&&scope.project!==project))refuse(`That project is outside ${actor.name}'s listening scope (${
              scope.project?`project ${scope.project}${scope.goal?` goal ${scope.goal}`:''}`:'a goal'}). Widen it first with crucible superagent scope ${actor.name} --project ${project}${scope.goal?' --any-goal':''} --as ${actor.name}, or --all-projects.`);
            const held=superagents.get(actor.name).startGrants?.find(item=>item.project===project);
            // Owner authority grants the first start grant too, as the owner would (#929): the record names the checks it approved.
            const captured=(await grantProjectStart(state,project!,actor.name)).grant;
            snapshot=captured;
            if(!held)startDetail=`First start grant\nChecks: ${checkCommandsText(captured.checkPolicy)}\nChecks SHA-256 ${captured.checksHash}`;
            else{
              const described=describeSelfApproval(held,captured,held.checkPolicy);
              startDetail=`Checks before: ${checkCommandsText(held.checkPolicy)}\nChecks after: ${checkCommandsText(captured.checkPolicy)}\n`+
                `Changes: ${described.changes.join('; ')||'none'}\n${described.weakened.length?`Weakened: ${described.weakened.join('; ')}\n`:''}Checks SHA-256 ${held.checksHash} -> ${captured.checksHash}`;
            }
          }
          try{superagents.selfApprove(actor.name,{project:project!,grant,revoke,reason:why,snapshot,startDetail});}
          catch(error){refuse((error as Error).message);}
          const identity=superagents.get(actor.name);
          print(identity.permissions,`${actor.name} permissions for ${project}: ${identity.permissions.join(', ')||'none'}. Recorded in the action log; the owner sees a notice on the dashboard.`);
          break;
        }
        if(project!==undefined&&project!==allProjects&&grant.includes('owner')&&existsSync(join(state,'factory.sqlite'))){
          const store=new FactoryStore(join(state,'factory.sqlite'),{readOnly:true});
          try{const projects=store.projects();if(!projects.some(item=>item.id===project))throw Error(unknownProject(project,projects));}finally{store.close();}
        }
        const approval=project&&grant.includes('start')&&!revoke.includes('start')?await grantProjectStart(state,project,name):undefined;
        const list=superagents.permissions(name,grant,revoke,project?{project,snapshot:approval?.grant}:undefined);
        // A target move follows the project file only once the grant that approves it is saved.
        const moved=approval?.register?.();
        const identity=superagents.get(name),starts=identity.startGrants?.map(item=>
          `start for ${item.project}\n  Checks SHA-256 ${item.checksHash}\n  Worker permissions SHA-256 ${item.permissionsHash}`);
        // What remains is always said, so a revoke never removes more than the output shows (public #84).
        const owners=ownerScope(identity.ownerProjects);
        print(list,[`${name} permissions: ${list.join(', ')||'none'}`,...starts??[],...owners.length||!revoke.includes('owner')?owners:['owner authority: none'],...moved?[moved]:[]].join('\n'));
        break;
      }
      case 'limits': {
        const limits=superagents.setWakeLimits(name,wakeLimitOptions(fields));
        print(limits,'Wake limits for '+name+' '+JSON.stringify(limits));
        break;
      }
      // biome-ignore lint/suspicious/noFallthroughSwitchClause: with a name, resume is the opposite of pause and shares its code.
      case 'resume':
        if(!args.length){
          // The catch-up digest a connect sends once, on demand: read-only and chat-safe (public #55).
          if(!actor)throw Error('Use --as <name> for the catch-up digest, or name the listener to resume.');
          const {ownerProjects,startGrants}=superagents.get(actor.name),sight={scope:context?.scope??{},ownerProjects};
          const digest=await nameWaiting(state,await completeResumeDigest(state,queue.resumeDigest(actor.name),startGrants,ownerProjects),
            event=>eventHold(superagents,event),goal=>superagentSees(sight,goal));
          // Events the chat never got are listed here; having read them, the identity's missed-chat warning clears (public #83).
          const missed=superagents.missedChatEvents(Date.now(),Number.MAX_SAFE_INTEGER).get(actor.name)??[];
          if(missed.length)digest.missed=missed.map(({event,kind,goal})=>({event,kind,goal}));
          superagents.record({superagent:actor.name,action:'resume digest',result:'ok'});
          // What is listed here the chat has heard of; what ended is not listed, so it needs no message.
          queue.superagents.forgetChatTold(actor.name,Object.values(queue.superagents.chatOver(actor.name)).flat().map(item=>item.seq));
          superagents.chatTold(actor.name,[...digest.decisions,...digest.waiting].map(item=>item.event));
          // The identity has read the catch-up, so the chat is not sent it again.
          superagents.clearResumePending(actor.name,Date.parse(digest.at));
          superagents.settleChatReminders(actor.name);
          print(digest,`${renderResume(digest)}\n\n${renderWaiting(digest)}`);
          if(missed.length)queue.clearMissedChatEvents(actor.name,'Shown by crucible superagent resume.',Date.now(),missed.map(item=>item.event));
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
        // The project and goal must fit together also when only one of them changes.
        const current=queue.list().find(item=>item.name===name);
        if(fields.has('project')||fields.has('goal'))assertRegisteredScope(state,{project:fields.has('all-projects')?undefined:fields.get('project')??current?.project,
          goal:fields.has('any-goal')?undefined:fields.get('goal')??current?.goal},
          fields.has('goal')?' Add --all-projects or its --project to change the project too.':' Add --any-goal to listen to the whole project.');
        const scope=queue.changeSuperagentScope(name,{...fields.has('project')?{project:fields.get('project')}:fields.has('all-projects')?{project:null}:{},
          ...fields.has('goal')?{goal:fields.get('goal')}:fields.has('any-goal')?{goal:null}:{},
          ...fields.has('events')?{events:fields.get('events')!.split(',') as WatchKind[]}:{}});
        print({name,project:scope.project??null,goal:scope.goal??null,events:scope.events},
          `${name} now listens for ${scope.project??'all projects'}${scope.goal?`, goal ${scope.goal}`:''}: ${scope.events.join(', ')}.`);
        const terminal=queue.connectedChats().find(chat=>chat.name===name)?.terminal;
        if(terminal)await markChatTab(terminal,chatTabName(queue,state,name)).catch(()=>{});
        break;
      }
      case 'reset-session':
        superagents.resetSession(name);
        print({name,session:null},'Reset the standing session for '+name+'.');
        break;
      case 'remove': {
        const terminal=queue.connectedChats().find(chat=>chat.name===name)?.terminal;
        print(removeSuperagent(queue,state,name),`Removed the superagent identity for ${name}.`);
        if(terminal)await releaseChatTab(queue,state,terminal).catch(()=>{});
        break;
      }
      case 'reopen': {
        if(name!==undefined&&name!=='on'&&name!=='off')throw Error('Use crucible superagent reopen on, or off.');
        if(name){
          queue.setReopensChats(name,actor?.name);
          if(actor)superagents.record({superagent:actor.name,action:`superagent reopen ${name}`,result:'ok'});
        }
        const reopens=queue.reopensChats()??'off',chats=queue.connectedChats();
        const refused=chats.flatMap(({name,reopen})=>reopen?.refused?[{name,reason:reopen.refused}]:[]);
        const closed=chats.filter(chat=>chat.reopen?.closed&&chat.reopen.closed===chat.process).map(chat=>chat.name);
        print({reopen:reopens,...(refused.length?{refused}:{}),...(closed.length?{closed}:{})},reopens==='off'?'Crucible does not open superagent chats again.':
          ['When you open Herdr after a restart, Crucible opens every connected superagent chat again in its tab. The dashboard has to run for it.',
            ...refused.map(({name,reason})=>`Not ${name}: ${reason}`),
            ...closed.map(name=>`${name} is closed, so it stays closed. To open it in this terminal, run crucible superagent open ${name}.`)].join('\n'));
        break;
      }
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
        const asked=await nameEvent(state,superagents.event(name,actor).event,eventHold(superagents,name));
        print({event:name,...claim,...asked},`Claimed ${name} until ${claim.until}.${renderAsked(asked)}`);
        break;
      }
      case 'release':
        superagents.release(name,actor,undefined,owner);
        print({event:name,status:'released'},`Released ${name}.`);
        break;
      case 'complete':
        {
          const {openHold}=superagents.complete(name,actor!,superagentText(fields.get('reason'),'The reason',context?.token));
          // Closing an escalation leaves the hold it escalated open, as the dashboard's Mark handled does: say so and name its answer (#76 review).
          print({event:name,status:'handled',...openHold?{openHold}:{}},`Handled ${name}.`+(openHold?` The hold ${openHold} it escalated is still open: answer it with `+
            `crucible superagent answer ${openHold} <decision.json> --as ${actor!.name}, or ask the owner.`:''));
        }
        break;
      case 'defer': {
        // A time without a zone is read in the host's local zone, so require one.
        const until=fields.get('until'),at=until===undefined?undefined:
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(until)?Date.parse(until):Number.NaN;
        if(at!==undefined&&!Number.isFinite(at))
          throw Error('Use --until with a date, time and time zone, such as 2026-01-31T09:00:00Z or 2026-01-31T10:00:00+01:00.');
        // The owner's "later" holds for an escalated hold too, and owner authority for the project passes it on.
        const {event:held,work}=superagents.event(name,actor),later=work?.escalated!=null&&ownerRuling(superagents,actor,held.project);
        const deferred=superagents.defer(name,actor!,{reason:superagentText(fields.get('reason'),'The reason',context?.token),
          goal:fields.get('until-goal'),until:at,...later?{notNow:true as const}:{}});
        print({event:name,status:'deferred',...deferred},`Deferred ${name} ${deferred.until?'until '+deferred.until:'until goal '+deferred.goal+' ends'}. `+
          'It stays visible to the owner, who can answer it at any time.'+(later?' '+escalationClosed:''));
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
        if(actor)superagents.chatTold(actor.name,[name]);
        // A brief of an event the chat never got clears it from the missed-chat warning (public #83).
        if(actor)queue.clearMissedChatEvents(actor.name,'Read with crucible superagent brief.',Date.now(),[name]);
        // An owner round leads the text brief, so it is read before the JSON (public #77).
        const round=brief.ownerRound?`Owner round: ${brief.ownerRound.route}, ${ownerRoundQuestions(brief.ownerRound.questions)}. ${ownerRoundShape(brief.ownerRound)}\n`:'';
        print(brief,`${brief.event.reason} (${name})\n${round}${output.json(brief,2)}`);
        break;
      }
      case 'answer': {
        const input=readSuperagentDecision(args[1]!,context?.token);
        // Every way out of a Needs you item is an answer (#973): Re-check keeps its own permission and fenced path, and
        // Run again, Continue and Dispatch as is are the owner's, or a superagent's under owner authority for the project.
        // Authorization read the file once to pick the permission; the answer it carries now must still need that permission.
        if(actor)superagents.require(actor.name,input.answer==='recheck'?'recheck':'answer','superagent answer',name);
        // Read before the answer takes the question away.
        const asks=()=>nameEvent(state,superagents.event(name,actor).event,eventHold(superagents,name));
        if(isOwnerWay(input.answer)){
          const asked=await asks();
          const result=input.answer==='recheck'?await superagentRecheck(queue,state,name,context,input.reason)
            :await answerOwnerWay(queue,state,name,actor,owner,input.answer,superagentText(input.reason,'The reason',context?.token),context?.scope);
          print({...result,...asked},`${name} ${result.status}.${'message' in result?' '+result.message:''}${renderAsked(asked)}`);
          break;
        }
        const target=superagents.event(name,actor);
        superagents.assertNotResolvedByAnother(target.resolution,actor);
        // A ruling that is not an offered answer amends the ticket's assignment. It needs the owner's scoped grant, or owner
        // authority the owner delegated over the project, under which it applies as the owner's (public #45).
        const ruling=!!actor&&input.decision!==undefined&&target.holdType==='ticket';
        if(input.ownerDecisions&&target.holdType!=='planning')
          throw Error('ownerDecisions answer an owner round of a planning hold. Use answer or decision for this hold.');
        if(ruling&&!ownerRuling(superagents,actor,target.event.project))superagents.require(actor!.name,'amend','superagent answer',name);
        if(actor&&target.work?.applied==null)superagents.assertClaim(name,actor,undefined,true);
        // The brief offers the same rulings the hold accepts; a stale one is refused here, before anything is recorded.
        if(ruling&&(await superagentBrief(state,superagents,name,actor,context?.scope)).rulingRefused)
          throw Error(offeredAnswersOnly+' A ruling that is not an offered answer needs the owner: escalate it with crucible notify escalate.');
        const prior=actor||target.work?.intent_by==='owner'?
          target.work?.applied!=null&&target.work.intent?JSON.parse(target.work.intent) as Decision:superagents.pendingDecision(target.work):null;
        // A planning hold offers no answer ids, so its refusal needs no brief: each brief reads the whole dashboard, and a slow refusal outlasts the claim's lease.
        // A worker prompt takes approve or decline, checked where it is answered (#929).
        const offersIds=target.holdType!=='planning'&&target.holdType!=='worker';
        const offered=input.answer===undefined||prior?.answer===input.answer||!offersIds?undefined:
          (await superagentBrief(state,superagents,name,actor,context?.scope)).proposal?.suggestions.find(answer=>answer.id===input.answer);
        const owners=!actor||input.answer===undefined||offered||!offersIds?undefined:await superagentBrief(state,superagents,name,undefined,context?.scope);
        const owned=offered??owners?.proposal?.suggestions.find(answer=>answer.id===input.answer);
        // The owner's answer that integrates on the reviewer's pass is refused to a superagent without owner authority, even from a stale read.
        const ownerOnly=owned&&ownerOnlyAnswerRefusal(superagents,actor,target.event.project,owned,owners?.waitsFor as QuestionCause|undefined);
        if(ownerOnly)throw Error(ownerOnly);
        const chosen=input.ownerDecisions?ownerDecisionsReply(input.ownerDecisions,actor?.name):input.answer===undefined?input.decision:prior?.answer===input.answer?prior?.decision:target.holdType==='worker'?input.answer:offered&&(offered.amendment||offered.label);
        if(chosen===undefined){
          superagents.assertNotResolvedByAnother(superagents.event(name,actor).resolution,actor);
          if(target.holdType==='planning')throw Error(planningReplyShape);
          throw Error('That answer is not offered. Read a fresh brief before choosing.');
        }
        // An offered answer with no amendment (Run the review again) is recorded by its label: the workflow applies it by its id.
        const decision=superagentText(chosen,'The decision',context?.token,64*1024);
        const asked=await asks();
        const result=await respondToSuperagentEvent(queue,state,name,context,{action:'answer',answer:input.answer,decision,reason:input.reason,
          ...input.ownerDecisions?{ownerDecisions:input.ownerDecisions}:{}});
        // The title of a wait belongs to the goal it names, so it stays above the title of the request that was answered.
        print({...asked,...result},(result.status==='waiting'?`${name} waiting on goal ${result.goal}. ${result.message}`:
          `${name} ${result.status}.${readFactoryPause(state)?' '+pausedNote:''}`)+renderAsked(asked));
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

/** `owner` names the identity that runs an owner-only schedule command under owner authority (#76). */
export function scheduleCommand(command:string,state:string,fields:Fields,name:string|undefined,context?:SuperagentInvocation,owner?:string){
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
    }else if(command==='pause'||command==='resume'){
      // The owner's Pause schedule on the Superagent page; under --as it runs with owner authority for all projects (#76).
      const paused=command==='pause';
      superagents.pauseSchedule(name!,paused,Date.now(),owner);
      print({name,paused},`${paused?'Paused':'Resumed'} schedule ${name}.`);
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
