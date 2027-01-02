#!/usr/bin/env node
import './platform/local-app-data.ts';
import {invocationSpendReport} from './runtime/invocation-cost.ts';
import {openOnDesktop} from './platform/desktop-browser.ts';
import {installedGit} from './platform/windows-long-paths.ts';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync,mkdirSync, readFileSync,statSync,writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FactoryStore,type Intake } from './store.ts';
import { GitDelivery } from './project/git.ts';
import {deliveryProject,discardCreatedDelivery,retainCreatedDelivery} from './project/delivery-branch.ts';
import { loadProject, projectFileName, type Project } from './project/project.ts';
import {insidePath,samePath} from './platform/path-identity.ts';
import { ensureTemporalRoute } from './project/temporal-route.ts';
import { prepareProject, repositoryState } from './project/startup.ts';
import {watchWorker} from './runtime/worker-watch.ts';
import {openWorkerView} from './agents/herdr-view.ts';
import {failedTurn,intakeReplyText,startNotice,writeIntakeReply} from './work/intake-output.ts';
import {requestedIssueLine,requestedIssueNotice,resolveRequestedIssue,withIssueTitle} from './project/tracker.ts';
import {runningQuestion} from './state/planning-question.ts';
import {answeredQuestion,goAfterStart,retireIntake,retryOrigin} from './work/intake-workflow.ts';
import {isStartWord} from './state/intake-question.ts';
import {activeRelease,formatVersion,installationRelease,installedCommit,readPackageVersion} from './platform/release.ts';
import {formatWhatsNew,fragmentNotes,precedingCommit,precedingVersion,readChangelog,releaseNotes,withFragmentNotes} from './install/changelog.ts';
import {releaseVersion} from './contracts/release-version.ts';
import {describeBackendConfiguration,projectBackendLayer,readBackendConfiguration,sameBackendSelection,startupProjectFile,type BackendConfiguration} from './agents/backend-config.ts';
import {installationSelfTarget} from './platform/self-target.ts';
import {retainedIntakeBackend} from './agents/backend-startup.ts';
import {goalOrchestrator} from './work/goal-orchestrator.ts';
import {prepareStartupBackend} from './work/startup-backend.ts';
import {launchOptions} from './agents/launch-options.ts';
import {resolvePermissions} from './guard/permissions.ts';
import {actsAsOwner} from './guard/outward-commands.ts';
import {splitList} from './platform/option-list.ts';
import {watchKinds} from './superagent/watch-events.ts';
import {superagentSees} from './contracts/superagent-scope.ts';
import {superagentPermissions} from './superagent/superagent-queue.ts';
import {factoryHome,stateOverride} from './platform/state-home.ts';
import {dashboardPreview} from './platform/dashboard-auth.ts';
import {windowsLongPathWarning} from './platform/windows-long-paths.ts';
import {applyInstallationEnvironment, distributionRoot, readInstallation, registerInstallationState,
  type Installation} from './platform/installation-profile.ts';

import {watchCommand,type WatchCommand} from './superagent/watch-cli.ts';
import {connectedChatBlocking,drainOwnerWakes,isConnectedSuperagentChat,readRemoteWriterRequests,superagentInstalled,superagentOfToken,WatchQueue,type ChatMatch} from './superagent/watch-queue.ts';
import {calledOffBy} from './contracts/ticket-binding.ts';
import type {RemoteWriterReport} from './agents/remote-writer.ts';
import type {SuperagentInvocation} from './superagent/superagent-cli.ts';
import {commandAuthority} from './superagent/superagent-authority.ts';
import {SuperagentTokenPathError} from './superagent/superagent-queue.ts';
import {deliveredResult,type GoalOutcomeReceipt} from './work/assignment-result.ts';
import {chosenForYou} from './contracts/choices.ts';
import {deliveredSubjects,deliveredSubjectsOf,shownPullRequest} from './work/delivered-subjects.ts';
import {assertRequestIsNew,assertSuperagentStartText,captureSuperagentStart,goOnWith,mayStartItself,planOnlyRefusal,requestTitle,retainSuperagentStart,SuperagentStartRefused,ticketHeldRefusal} from './superagent/superagent-start.ts';
import {chatCliAncestors,inSuperagentWake} from './platform/windows-job.ts';
import {chatMarked,chatSessionIds} from './contracts/chat-cli.ts';
import {maskCredentials} from './checks/ci-log.ts';
import {redactCredentials,reportOutput} from './platform/report-output.ts';

interface CommandSyntax {
  usage: string;
  operands?: [min: number, max: number];
  options?: string[];
  requires?: string;
  installer?: true;
  internal?: true;
}
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error);
/** Everything this file says on stderr. An error can quote a command, an address, a path or a file with a credential in it. */
const printError=(text:string)=>console.error(maskCredentials(text,process.env));
const permissions = ['yolo','no-yolo'];
const permissionUsage = ' [--yolo | --no-yolo]';
const superagentUsage=' [--as <name>]';
const wakeLimitOptions=['min-interval-seconds','runs-per-hour','runs-per-day','max-run-seconds'];
const wakeLimitUsage=' [--min-interval-seconds <seconds>] [--runs-per-hour <count>] [--runs-per-day <count>] [--max-run-seconds <seconds>]';
const jsonUsage=' [--json]';
const commands: Record<string, CommandSyntax> = {
  init: {usage: ' [directory] [--id <id>] [--check "<name>=<command line>"]... [--backend-cli <cli>] [--model <model>] [--reasoning <effort>] [--github [owner/name]] [--private | --public] [--azure-devops <organization/project[/repository]>] [--force] [--yes] [--dry-run] [--json]'+permissionUsage,
    operands: [0,1], options: ['id','check','backend-cli','model','reasoning','github','private','public','azure-devops','force','yes','dry-run','json',...permissions]},
  intake: {usage: ' <project.json> <message.txt> [intake-id] [--delivery-branch <branch>] [--issue <id or URL>] [--pull-request] [--json]'+permissionUsage+superagentUsage, operands: [2,3], options: ['json','retry-from','retry-report','delivery-branch','issue','pull-request',...permissions]},
  conversation: {usage: ' [intake-id]'+superagentUsage, operands: [0,1]},
  delegate: {usage: ' <intake-id> <revision> [--dispatch-as-is]'+permissionUsage, operands: [2,2], options: [...permissions,'dispatch-as-is']},
  submit: {usage: ' <project.json> <brief.json> [--delivery-branch <branch>] [--issue <id or URL>] [--pull-request]'+permissionUsage+superagentUsage, operands: [2,2], options: ['delivery-branch','issue','pull-request',...permissions]},
  status: {usage: ' [--intake <intake-id> [outcome]]'+superagentUsage, operands: [0,1], options: ['intake','json']},
  version: {usage: ' [--json]', options: ['json']},
  '--version': {usage: ' [--json]', options: ['json']},
  whatsnew: {usage: ' [--since <version>] [--json]', options: ['since','json']},
  discard: {usage: ' <intake-id>', operands: [1,1]},
  dismiss: {usage: ' <intake-id>', operands: [1,1]},
  land: {usage: ' <goal> (<base>..<tip> | --in-progress) [--outcome <key>]'+superagentUsage,operands:[1,2],options:['in-progress','outcome']},
  'pull-request': {usage: ' <goal> (<address> | --wanted | --none)'+superagentUsage,operands:[1,2],options:['wanted','none']},
  dashboard: {usage: ' [--no-open | --origin <origin> | --revoke | --ensure [--json] [--no-open]]', options: ['no-open','origin','revoke','ensure','json']},
  tray: {usage: ' [on | off]'+superagentUsage, operands: [0,1]},
  'project archive': {usage: ' <project-id>', operands: [1,1]},
  'project unarchive': {usage: ' <project-id>', operands: [1,1]},
  'project remove': {usage: ' <project-id> [--dry-run] [--json] [--confirm <project-id>] [--remove-identity <name>[,<name>]] [--discard-unlanded]'+superagentUsage,
    operands: [1,1], options: ['dry-run','json','confirm','remove-identity','discard-unlanded']},
  'contract check': {usage: ' [project] [--json]', operands: [0,1], options: ['json']},
  'env list': {usage: ' [project] [--json]'+superagentUsage, operands: [0,1], options: ['json']},
  'env check': {usage: ' <name> [project] [--yes] [--json]'+superagentUsage, operands: [1,2], options: ['yes','json']},
  'architecture check': {usage: ' [directory] [--words <n>]', operands: [0,1], options: ['words']},
  'architecture template': {usage:' <type> <name> [area]',operands:[2,3]},
  'architecture knowledge': {usage:' [directory] [--id <id>] [--baseline <commit>] [--json]',operands:[0,1],options:['id','baseline','json']},
  'architecture copies': {usage: ' [directory]', operands: [0,1]},
  open: {usage: ' <intake-id>', operands: [1,1]},
  config: {usage: ' [project.json] [--json]'+permissionUsage, operands: [0,1], options: ['json',...permissions]},
  cleanup: {usage: ' [--scratch | <project.json>]', options: ['scratch'], operands: [0,1]},
  release: {usage: ' [project.json]', operands: [0,1]},
  run: {usage: ' --intake <intake-id> [--event <id> --reason <text>]'+superagentUsage, options: ['intake','event','reason'], requires: 'intake'},
  pause: {usage: ' --intake <intake-id> <revision> <request-id> [outcome]\n       crucible pause [--timeout <seconds>] [--json] [--state <directory>]...   (the whole installation: the owner, or --as <name> with owner authority for all projects)', operands: [2,3], options: ['intake'], requires: 'intake'},
  resume: {usage: ' --intake <intake-id> <revision> <request-id> [outcome]\n       crucible resume [--json] [--state <directory>]...   (the whole installation: the owner, or --as <name> with owner authority for all projects)', operands: [2,3], options: ['intake'], requires: 'intake'},
  cancel: {usage: ' --intake <intake-id> [<outcome> [--dependents <build|cancel>]] [--reason <text>]', operands: [0,1], options: ['intake','dependents','reason'], requires: 'intake'},
  amend: {usage: ' --intake <intake-id> <revision> <request-id> <message.txt> [outcome]', operands: [3,4], options: ['intake'], requires: 'intake'},
  recheck: {usage: ' --intake <intake-id> [<outcome>] [--event <id> --reason <text>]'+superagentUsage, operands: [0,1], options: ['intake','event','reason'], requires: 'intake'},
  retry: {usage: ' --intake <intake-id> <outcome>', operands: [1,1], options: ['intake'], requires: 'intake'},
  narrow: {usage: ' --intake <intake-id> <outcome>', operands: [1,1], options: ['intake'], requires: 'intake'},
  revoke: {usage: ' --intake <intake-id> <outcome> <decision-id>'+superagentUsage, operands: [2,2], options: ['intake'], requires: 'intake'},
  'continue-dependants': {usage: ' <intake-id>'+superagentUsage, operands: [1,1]},
  watch: {usage: ' <job-id> [--once]', operands: [1,1], options: ['once']},
  'watch register': {usage: ' --name <name> [--project <id>] [--goal <id>] [--events <a,b>] [--wake <method>] [--command "<cmd>" [--log-output]] [--yes]',
    options: ['name','project','goal','events','wake','command','log-output','yes'], requires: 'name'},
  'watch list': {usage: ' [--name <name> --progress]'+superagentUsage, options: ['name','progress']},
  'watch unregister': {usage: ' --name <name>', options: ['name'], requires: 'name'},
  'watch wait': {usage: ' --name <name> [--timeout <seconds>] [--no-detector-check]'+superagentUsage, options: ['name','timeout','no-detector-check'], requires: 'name'},
  'watch ack': {usage: ' [--name <name>] <event-id-or-hold>'+superagentUsage, operands: [1,1], options: ['name']},
  'notify test': {usage: ' [--json]', options: ['json']},
  'notify escalate': {usage: ' <event-id>'+superagentUsage+' [--reason <text>] [--json]', operands: [1,1], options: ['reason','json']},
  'notify handled': {usage: ' <event-id>'+superagentUsage+' [--reason <text>] [--json]', operands: [1,1], options: ['reason','json']},
  'superagent install': {usage:' <name> --tool <codex|claude|copilot> [--project <id>] [--goal <id>] [--events <a,b>] [--daily-check] [--keep-skill] '+
    '[--pickup-seconds <seconds>] [--handling-seconds <seconds>] [--listening-seconds <seconds>] [--lease-seconds <seconds>]'+
    ' [--launcher <auto|absolute executable> [--launcher-cwd <directory>] [--launcher-protocol]]'+wakeLimitUsage+jsonUsage,
    operands:[1,1],requires:'tool',options:['tool','project','goal','events','daily-check','keep-skill','pickup-seconds','handling-seconds','listening-seconds','lease-seconds',
      'launcher','launcher-cwd','launcher-protocol',...wakeLimitOptions,'json']},
  'superagent refresh-skill': {usage:' --tool <codex|claude|copilot>'+jsonUsage,requires:'tool',options:['tool','json']},
  'superagent council': {usage:' [on|off]'+superagentUsage+jsonUsage+'\n       crucible superagent council <action> [revision or guests] [choice] --as <name>',operands:[0,3],options:['json']},
  'superagent connect': {usage:' [--session <chat name>] [--accept-messages] [--confirm <name>] --as <name>'+jsonUsage,requires:'as',options:['session','accept-messages','confirm','json']},
  'superagent reopen': {usage:' [on|off]'+superagentUsage+jsonUsage,operands:[0,1],options:['json']},
  'superagent open': {usage:' <name>',operands:[1,1]},
  'superagent list': {usage:superagentUsage+jsonUsage,options:['json']},
  'superagent remove': {usage:' <name>'+jsonUsage,operands:[1,1],options:['json']},
  'superagent permissions': {usage:' <name> [--grant <a,b>] [--revoke <a,b>] [--project <id>|"*"] [--reason <text> --as <name> [--confirm <name>]]'+jsonUsage,operands:[1,1],options:['grant','revoke','project','reason','confirm','json']},
  'superagent heartbeat': {usage:' --as <name>'+jsonUsage,requires:'as',options:['json']},
  'superagent log': {usage:superagentUsage+jsonUsage,options:['json']},
  'superagent claim': {usage:' <event> --as <name>'+jsonUsage,operands:[1,1],requires:'as',options:['json']},
  'superagent release': {usage:' <event>'+superagentUsage+jsonUsage,operands:[1,1],options:['json']},
  'superagent complete': {usage:' <event> --as <name> --reason <text>'+jsonUsage,operands:[1,1],requires:'as',options:['reason','json']},
  'superagent defer': {usage:' <event> --as <name> --reason <text> (--until-goal <goal-id> | --until <time>)'+jsonUsage,operands:[1,1],requires:'as',
    options:['reason','until-goal','until','json']},
  'superagent brief': {usage:' <event>'+superagentUsage+jsonUsage,operands:[1,1],options:['json']},
  'superagent note': {usage:' <text> --as <name>'+jsonUsage,operands:[1,1],requires:'as',options:['json']},
  'superagent answer': {usage:' <event> <decision.json>'+superagentUsage+jsonUsage,operands:[2,2],options:['json']},
  'superagent limits': {usage:' <name>'+wakeLimitUsage+jsonUsage,operands:[1,1],options:[...wakeLimitOptions,'json']},
  'superagent scope': {usage:' <name> [--project <id>|--all-projects] [--goal <id>|--any-goal] [--events <a,b>]'+jsonUsage,operands:[1,1],
    options:['project','all-projects','goal','any-goal','events','json']},
  'superagent reset-session': {usage:' <name>'+jsonUsage,operands:[1,1],options:['json']},
  'superagent pause': {usage:' <name>'+superagentUsage+jsonUsage,operands:[1,1],options:['json']},
  // With --as and no name it prints the catch-up digest (it changes no request, only what the chat has read); with a name it resumes that listener.
  'superagent resume': {usage:' [<name>]'+superagentUsage+jsonUsage,operands:[0,1],options:['json']},
  'remote-run list': {usage:' --as <name>',operands:[0,0],requires:'as'},
  'remote-run brief': {usage:' <request-id> --as <name>',operands:[1,1],requires:'as'},
  'remote-run started': {usage:' <request-id> --session <id> [--url <url>] --as <name>',operands:[1,1],requires:'as',options:['session','url']},
  'remote-run finished': {usage:' <request-id> [--commit <sha>] [--branch <copilot-branch>] [--patch <file>] --as <name>',operands:[1,1],requires:'as',options:['commit','branch','patch']},
  'remote-run failed': {usage:' <request-id> --reason <text> --as <name>',operands:[1,1],requires:'as',options:['reason']},
  'remote-run cancel-request': {usage:' <request-id>',operands:[1,1]},
  'schedule add': {usage:' <schedule> --name <watcher> (--cron <expression> | --at <time>) [--note <text>]'+superagentUsage+jsonUsage,
    operands:[1,1],requires:'name',options:['name','cron','at','note','json']},
  'schedule list': {usage:superagentUsage+jsonUsage,options:['json']},
  'schedule remove': {usage:' <schedule>'+superagentUsage+jsonUsage,operands:[1,1],options:['json']},
  'schedule pause': {usage:' <schedule>'+superagentUsage+jsonUsage,operands:[1,1],options:['json']},
  'schedule resume': {usage:' <schedule>'+superagentUsage+jsonUsage,operands:[1,1],options:['json']},
  'setup checks add': {usage:' <name> [--property] [--project <project>] -- <command> [args...]',operands:[1,1],options:['property','project']},
  'setup coverage': {usage:' --report <path> [--min-lines <percent>] [--min-branches <percent>] [--baseline <file>] [--project <project>] -- <command> [args...]',
    requires:'report',options:['report','min-lines','min-branches','baseline','project']},
  'setup budget': {usage:' [--goal <tokens|usd:amount>] [--day <tokens|usd:amount>] [--project <project>]',options:['goal','day','project']},
  'setup decline': {usage:' <stage> [--project <project>]',operands:[1,1],options:['project']},
  'setup tracker none': {usage:' [--project <project>]',options:['project']},
  'setup tracker scope': {usage:' <parent:<id>|area:<path>|tag:<tag>|query:<id>|infer> [--project <project>]',operands:[1,1],options:['project']},
  'setup intake': {usage:' <suggest|auto|skip> [--project <project>]',operands:[1,1],options:['project']},
  'setup reviewers': {usage:' <name...|none> [--project <project>]',operands:[1,10],options:['project']},
  'setup sync': {usage:' [--project <project>]',options:['project']},
  'setup status': {usage:' [<project>] [--verify-checks]'+jsonUsage,operands:[0,1],options:['json','verify-checks']},
  setup: {usage: ' [--install <checkout>] [--yes | --answers <file>] [--dry-run] [--use-existing | --separate]',
    options: ['install','yes','answers','dry-run','use-existing','separate'], installer: true},
  doctor: {usage: ' [--install <checkout>] [--offline | [--deep] [--fix]] [--json]', options: ['install','offline','deep','fix','json'], installer: true},
  update: {usage: ' [<version>] [--channel canary|stable] [--check | --dry-run | --list-states] [--verbose] [--json] [--install <checkout>] [--state <directory>]...',
    operands: [0,1], options: ['install','state','list-states','channel','check','dry-run','json','verbose'], installer: true},
  uninstall: {usage: ' [--install <checkout>] [--state <directory>]... [--stop-only]',
    options: ['install','state','stop-only'], installer: true},
};
const valueOptions = new Set(['dependents','words','state','delivery-branch','issue','request','id','check','backend-cli','model','reasoning','origin','azure-devops','intake','retry-from','retry-report',
  'name','project','goal','day','events','wake','command','timeout','install','answers','channel','since',
  'until-goal','until',
  'as','confirm','remove-identity','session','url','commit','branch','patch','tool','grant','revoke','cron','at','note','reason','event','outcome','pickup-seconds','handling-seconds','listening-seconds','lease-seconds',
  'launcher','launcher-cwd','report','min-lines','min-branches','baseline',...wakeLimitOptions]);
/** List options and the names they accept. PowerShell forwards an unquoted `a,b` as "a b" or separate arguments (public #44), so the words after the option that are all names of its list belong to it. */
const listOptions:Readonly<Record<string,readonly string[]>> = {events:watchKinds,grant:superagentPermissions,revoke:superagentPermissions};
const exclusiveOptions = [
  permissions, ['private','public'], ['no-open','origin','revoke'], ['origin','revoke','ensure'],
  ['yes','answers'], ['use-existing','separate'], ['cron','at'],
];

/** Commands a later release removed, with what to use instead. */
const removedCommands:Record<string,string>={
  chat:'The planner chat in the terminal was removed in Crucible 1.5.1. Ask in your superagent chat (crucible superagent connect), or send a request with crucible intake.',
  send:'crucible send was removed in Crucible 1.5.1 with the planner chat in the terminal. Send the question as a new request with crucible intake.',
};

/** Every command an identity runs with --as also takes --json, so a chat never has to know which of them does. `uninstall` reports as it goes. */
const takesJson=(name:string)=>!!commands[name]?.options?.includes('json')||Object.hasOwn(commandAuthority,name)&&name!=='uninstall';
/** The usage with what the parser accepts beside the command's own options. `as` is the name of the chat that asks. */
function usageOf(name:string,spec:CommandSyntax,command:string|undefined,as:string|undefined){
  const [first,...more]=spec.usage.split('\n');
  const extra=(Object.hasOwn(commandAuthority,name)&&!first!.includes('--as ')?superagentUsage:'')+(takesJson(name)&&!first!.includes('--json')?jsonUsage:'')+
    (command&&!spec.installer?' [--state <directory>]':'');
  const usage=[first!.includes(' -- ')?first!.replace(' -- ',extra+' -- '):first+extra,...more].join('\n');
  return as&&/^[\w.-]+$/.test(as)?usage.replaceAll('--as <name>','--as '+as):usage;
}
function showUsage(command?: string, error?: string, as=process.env.CRUCIBLE_SUPERAGENT_NAME): never {
  const lines = Object.entries(commands).flatMap(([name,spec]) => {
    if (command ? name!==command&&!name.startsWith(command+' ') : spec.internal) return [];
    return ['crucible '+name+usageOf(name,spec,command,as)];
  });
  const usage = lines.length&&command ? 'Usage: '+lines.join('\n       ') :
    ['Usage: crucible [command] [--state <directory>]','crucible --help',...lines].join('\n');
  const direct = command==='watch'||command==='watch register'
    ? '\nFor a direct command, put --command <executable> -- <arg> [args...] last.' :
    command==='superagent install'?'\nReinstall with the same tool and scope to refresh the identity’s skills, and with --launcher to change how it is woken. Pass fixed launcher arguments after --.':
    command==='superagent council'?'\nExperimental and off until on: it lets a connected Claude Code chat invite Codex and Copilot, and installs the message cards. In that chat, run status, invite <guests>, or begin|say|next|ask|debate|retry|skip|end <revision> [choice]. Pipe the text for invite, say and ask on stdin.':
    command==='superagent connect'?'\nRun it inside the chat: it finds the chat by its session ID, so --session is only needed from elsewhere. A chat that already is another identity needs --confirm <name> to be this one as well.'+
      '\nIn the owner context, connect reads the selected identity’s stored token when the environment token is unset.':
    command==='superagent reopen'?'\nOne switch for all superagents, now and later. When you open Herdr after a restart of the computer or of Herdr, each connected chat that was lost opens again in its tab.':
    command==='superagent resume'?'\nWithout a name it only lists what waits: it answers, claims and changes no request. With a name it lets that paused listener go on.':
    command==='superagent open'?'\nOpens the superagent’s connected chat in this terminal, as the same conversation with the options it was started with.':
    command==='setup status'?'\nUse --verify-checks after saving approved local checks.':
    command==='intake'?'\nIn a superagent chat, use --as <name> to dispatch with the identity’s project grant.':'';
  writeFileSync(error?2:1, (error ? error+'\n' : '')+usage+direct+'\n');
  process.exit(error?1:0);
}

function parseCommandLine(input: string[]) {
  const delimiter = input.indexOf('--');
  const head = delimiter<0 ? input : input.slice(0,delimiter);
  const tail = delimiter<0 ? undefined : input.slice(delimiter+1);
  const words: string[] = [];
  const flags: {name: string; typed: string; value?: string; inline: boolean}[] = [];
  const isFlag = (arg: string) => arg.startsWith('-')&&arg!=='-';
  for (let index=0; index<head.length; index++) {
    const arg = head[index]!;
    if (!isFlag(arg)||arg==='--version'&&!words.length) {
      words.push(arg);
      continue;
    }
    const equals = arg.indexOf('=');
    const name = arg.slice(arg.startsWith('--')?2:0, equals<0?undefined:equals);
    const next = head[index+1];
    const takesNext = next!==undefined&&!isFlag(next)&&(valueOptions.has(name)&&!(name==='check'&&words[0]==='update')||
      name==='github'&&next.includes('/'));
    let value = equals>=0 ? arg.slice(equals+1) : takesNext ? head[++index] : undefined;
    const names = Object.hasOwn(listOptions,name) ? listOptions[name] : undefined;
    if (names&&value!==undefined)
      while (index+1<head.length&&!isFlag(head[index+1]!)&&splitList(head[index+1]).length&&splitList(head[index+1]).every(item=>names.includes(item)))
        value+=','+head[++index];
    flags.push({name,typed:equals<0?arg:arg.slice(0,equals),value,inline:equals>=0});
  }
  const base = words.shift();
  const setupAction='setup '+words.slice(0,2).join(' ');
  const actionWords=base==='setup'&&Object.hasOwn(commands,setupAction)?2:1;
  const child = base+' '+words.slice(0,actionWords).join(' ');
  const grouped=['watch','project','contract','env','architecture','notify','superagent','schedule','remote-run'].includes(base??'');
  const subcommand = (grouped||base==='setup')&&Object.hasOwn(commands,child);
  const name = subcommand ? child : base;
  if (subcommand) words.splice(0,actionWords);
  if (name===undefined&&!input.length) showUsage();
  const command = name??'';
  // Without --intake, pause and resume act on the whole installation through the installer (#60).
  const factoryWide=(command==='pause'||command==='resume')&&!flags.some(flag=>flag.name==='intake');
  const spec = factoryWide ? {...commands[command]!,installer:true,operands:[0,0] as [number,number],options:['install','state','timeout'],requires:undefined} :
    (subcommand||!command.includes(' '))&&Object.hasOwn(commands,command) ? commands[command] : undefined;
  const known = spec||grouped ? name : undefined;
  const fail = (message: string): never => showUsage(known,message,flags.find(flag=>flag.name==='as')?.value);
  if (head.some(arg => arg==='--help'||arg==='-h')||input.length===1&&base==='help') showUsage(known);
  if (grouped&&!subcommand&&input.length===1&&name!=='project') showUsage(name);
  if (!spec) return fail(name==='project'?'Choose archive, unarchive or remove.':name==='notify'?'Choose test, escalate or handled.':removedCommands[command]??(command?'Unknown command.':'Provide a command.'));
  if (name===undefined&&tail) fail('Provide a command before --.');
  if (tail?.length===0) fail('Provide arguments after --.');

  const options = new Map<string,string>();
  const allowed = new Set(spec.options);
  allowed.add('as');
  if(takesJson(command))allowed.add('json');
  if (!spec.installer) allowed.add('state');
  for (const {name:flag,typed,value,inline} of flags) {
    if (!allowed.has(flag)) fail(`Unknown option ${redactCredentials(typed)} for crucible ${command}.`);
    const takesValue = valueOptions.has(flag)&&!(flag==='check'&&command==='update')&&!(flag==='revoke'&&command==='dashboard');
    if (takesValue&&!value) fail('--'+flag+' requires a value.');
    if ((inline&&(!spec.installer||!takesValue))||(!takesValue&&value!==undefined&&flag==='check'))
      fail('Use --'+flag+' without a value.');
    if (options.has(flag)&&!spec.installer&&!['check',...permissions].includes(flag))
      fail('--'+flag+' may be specified once.');
    options.set(flag,value??'true');
  }
  for (const group of exclusiveOptions) {
    const found = group.filter(flag => options.has(flag));
    if (found.length>1) fail('Choose one of '+found.map(flag => '--'+flag).join(', ')+'.');
  }
  if (spec.requires&&!options.has(spec.requires)) fail('--'+spec.requires+' is required.');
  if (name==='remote-run started'&&!options.has('session')) fail('--session is required.');
  if (name==='remote-run failed'&&!options.has('reason')) fail('--reason is required.');
  if (name==='schedule add'&&!options.has('cron')&&!options.has('at')) fail('Choose --cron or --at.');
  if (name==='superagent complete'&&!options.has('reason')) fail('--reason is required.');
  if (name==='superagent defer'&&!options.has('reason')) fail('--reason is required.');
  if (name==='superagent defer'&&options.has('until-goal')===options.has('until')) fail('Choose --until-goal <goal-id> or --until <time>.');
  if (name==='notify escalate'&&options.has('reason')&&!options.has('as')) fail('Use --as with --reason.');
  if (name==='superagent install'&&!options.has('launcher')&&
      (tail||['launcher-cwd','launcher-protocol',...wakeLimitOptions].some(flag=>options.has(flag)))) fail('Use --launcher to configure automatic waking.');

  const watcher = name?.startsWith('watch ') ? name.slice(6) as WatchCommand : undefined;
  const forwarding = watcher==='register'&&options.has('command')||
    name==='superagent install'&&options.has('launcher')||name==='setup checks add'||name==='setup coverage';
  if((name==='setup checks add'||name==='setup coverage')&&!tail?.[0])fail('Use -- followed by a check command.');
  if(name==='setup budget'&&!options.has('goal')&&!options.has('day'))fail('Provide --goal or --day.');
  if(name?.startsWith('setup ')&&name!=='setup checks add'&&name!=='setup coverage'&&tail)fail('Only setup checks add and setup coverage accept a command after --.');
  const operands = forwarding ? words : [...words,...(tail??[])];
  if (name==='superagent council'&&operands.length&&(operands[0]==='on'||operands[0]==='off'?operands.length>1:!options.has('as')))
    fail('Use on or off, or a Council action with --as <name>.');
  if (name==='superagent resume'&&!operands.length&&!options.has('as')) fail('Name the listener to resume, or use --as <name> for the catch-up digest.');
  const [min,max] = spec.operands??[0,0];
  const limit = name==='status'&&!options.has('intake') ? 0 : max;
  if (operands.length<min||operands.length>limit||operands.includes(''))
    fail('Unexpected or missing positional arguments.');
  if(name==='tray'&&operands.length&&!['on','off'].includes(operands[0]!))fail('Choose on or off.');
  if(name==='cleanup'&&options.has('scratch')&&operands.length)
    fail('Use --scratch without a project file.');
  if(name==='land'&&options.has('in-progress')===(operands.length===2))
    fail('Provide a commit range or use --in-progress.');
  if(name==='pull-request'&&Number(options.has('wanted'))+Number(options.has('none'))+operands.length!==2)
    fail('Give the address of the pull request, or use --wanted or --none.');
  if (watcher==='list'&&options.has('name')!==options.has('progress'))
    fail('--name and --progress must be used together.');
  if(watcher==='ack'&&options.has('as')&&!options.has('name'))fail('--name is required with --as.');
  if (watcher==='register') {
    if (tail&&!forwarding) fail('Use --command <executable> to pass arguments after --.');
    if (options.has('log-output')&&!forwarding) fail('--log-output requires --command.');
    if (options.has('yes')&&!forwarding) fail('--yes requires --command.');
    const wake = options.get('wake');
    if (wake!==undefined&&wake!==(forwarding?'command':'wait'))
      fail('--wake must match the configured wait or command method.');
  }
  const timeout = options.get('timeout');
  if (timeout!==undefined&&(!/^\d+(?:\.\d+)?$/.test(timeout)||!Number.isFinite(Number(timeout)*1000)))
    fail('--timeout requires a non-negative number of seconds.');
  const since = options.get('since');
  if (since!==undefined&&!releaseVersion(since)) fail('--since requires a version or release tag.');
  if ((options.has('private')||options.has('public'))&&!options.has('github'))
    fail('--private and --public require --github.');
  if (name==='dashboard'&&options.has('json')&&!options.has('ensure')) fail('--json requires --ensure.');
  const revision = name==='delegate' ? operands[1] : ['pause','resume','amend'].includes(name??'') ? operands[0] : undefined;
  if (revision!==undefined&&(!revision.trim()||!Number.isSafeInteger(Number(revision))||Number(revision)<0))
    fail('Provide a non-negative integer revision.');

  const intake = options.get('intake');
  // Superagent commands read --intake as an option; the goal commands take it as their first operand.
  const args = [...command.split(' '),...(intake===undefined||command.startsWith('superagent ')?[]:['--intake',intake]),...operands];
  return {args, options, spec, command, factoryWide, watcher, commandArgs: forwarding?tail:undefined, flags};
}

// Resolve help and reject malformed input before selecting a state or dispatching a command.
const input = process.argv.slice(2);
const {args,options,spec,command:commandName,factoryWide,watcher,commandArgs,flags} = parseCommandLine(input);
const startupCommand = args[0]!;
// A project check: it reads only the repository, before any Factory state or startup work.
if(commandName==='architecture template'||commandName==='architecture knowledge'){
  try{
    if(commandName==='architecture template'){
      const {template}=await import('./checks/knowledge-ontology.ts');
      console.log(JSON.stringify(template(args[2] as Parameters<typeof template>[0],args[3]!,args[4])));
    }else{
      const {knowledge,newFindings}=await import('./checks/knowledge.ts');
      const repo=resolve(args[2]??'.'),graph=knowledge(repo);
      const base=options.get('baseline');
      if(base)graph.findings=newFindings(graph,knowledge(repo,base));
      const id=options.get('id');
      if(id){
        const node=graph.nodes.find(n=>n.id===id);
        if(!node)throw Error('Unknown knowledge ID '+id);
        graph.nodes=[node];
        graph.edges=graph.edges.filter(e=>e.from===id||e.to===id);
        graph.findings=graph.findings.filter(f=>f.id===id);
      }
      if(options.has('json'))console.log(reportOutput().json(graph));
      else {
        if(id){
          const node=graph.nodes[0]!;
          console.log(redactCredentials([node.type+' '+id+' · '+node.path,node.text,
            ...graph.edges.map(e=>e.from+' '+e.kind+' '+e.to)].filter(Boolean).join('\n')));
        }
        for(const f of graph.findings){
          console.log(redactCredentials(f.level+' '+f.id+' '+f.message));
          if(f.comparison)console.log(redactCredentials('  Rule    '+f.comparison.rule+'\n  Passage '+f.comparison.passage));
        }
      }
      if(graph.findings.some(f=>f.level==='block'))process.exitCode=1;
    }
  }catch(error){printError(errorText(error));process.exitCode=1;}
  await new Promise<void>(done=>process.stdout.write('',()=>done()));
  process.exit(process.exitCode??0);
}
if(commandName==='architecture copies'){
  const {invariantCopiesCheck}=await import('./checks/invariant-copies.ts');
  process.exit(invariantCopiesCheck(args[2]));
}
if(commandName==='architecture check'){
  const {architectureCheck}=await import('./checks/architecture-budget.ts');
  process.exit(architectureCheck(args[2],options.get('words')));
}
// A worker of this state shares the owner's account, so only its marker tells them apart. Another state, such as one a project's tests make, is not its own.
function refuseWorkerOf(selected:string){
  const worker=process.env.CRUCIBLE_WORKER_INVOCATION;
  if(!worker||!actsAsOwner(input)||!insidePath(selected,worker))return;
  printError('A Crucible worker cannot run this command: it acts as the owner. Report what the owner has to decide in your result.');
  process.exit(1);
}
refuseWorkerOf(resolve(options.get('state')??stateOverride()??process.env.CRUCIBLE_DEFAULT_STATE??factoryHome(process.env.LOCALAPPDATA??'.')));
const asSuperagent=options.get('as'),superagentToken=process.env.CRUCIBLE_SUPERAGENT_TOKEN,superagentRun=process.env.CRUCIBLE_SUPERAGENT_RUN;
/** The refused command as the person can run it at once (a backslash stays single in Bash and PowerShell): the same words, under the identity of this chat (portal fault 71). */
const sameCommandAs=(name:string|undefined)=>name&&!asSuperagent&&/^[\w.-]+$/.test(name)?`\nRun it as this chat's identity: crucible ${redactCredentials((input.includes('--')?input.toSpliced(input.indexOf('--'),0,'--as',name):[...input,'--as',name]).map(word=>/^[\w./:@=-]+$/.test(word)?word:word.includes('\\')&&!word.includes("'")?`'${word}'`:JSON.stringify(word)).join(' '))}`:'';
/** The identity this shell's token belongs to, so the refusal gives the command that works instead of sending the person to a terminal. */
const setupWithoutIdentity='crucible setup takes no superagent identity. Run it in a shell that has not loaded the superagent token.';
const tokenIdentity=()=>{
  if(!superagentToken)return;
  try{return superagentOfToken(resolve(options.get('state')??stateOverride()??process.env.CRUCIBLE_DEFAULT_STATE??factoryHome(process.env.LOCALAPPDATA??'.')),superagentToken);}
  catch{return undefined;}
};
const missingIntakeIdentity='Intake without --as would act as owner. Use --as <name> for the scoped superagent identity or ask the owner to run this command.';
/** Owner commands that a connected superagent chat may not run without --as: goal and hold control and permission changes. */
const ownerControlCommands=new Set(['intake','submit','delegate','amend','pause','resume','cancel','retry','narrow','recheck','run','discard','dismiss','land','pull-request',
  'revoke','continue-dependants','notify handled','schedule pause','schedule resume',
  'superagent answer','superagent permissions','superagent remove','superagent limits','superagent scope','superagent reset-session',
  'superagent pause','superagent resume','superagent reopen','superagent council','schedule add','schedule remove','watch register','watch unregister','remote-run cancel-request','project archive','project unarchive','project remove']);
/** Why a chat counts as the connected one, in the owner's words (#42). */
const chatMatchReason=(blocking:{name:string;match:ChatMatch}|undefined)=>{
  if(!blocking)return '';
  const {name,match}=blocking;
  return ` This window counts as the connected chat of ${name}: `+(match==='process'
    ?'it runs in the same Claude Code, Codex or Copilot CLI process as that chat (process ancestry), even if its session ID differs. After /clear the window is still the connected chat, '+
      'because a cleared conversation runs in the same process and Crucible cannot tell it from a chat that changed its own session ID.'
    :match==='session'?'its session ID is the one the chat connected with.'
    :match==='unrecorded'?'the connection recorded no session ID, so this chat cannot be ruled out.'
    :'it runs in a chat CLI without a session ID, so any connected chat may be it.')+
    ' The owner runs it in their own terminal.'+(match==='process'||match==='session'?sameCommandAs(name):'');
};
const ownerOnlyInChat=(command:string,blocking?:{name:string;match:ChatMatch})=>`${command[0]!.toUpperCase()+command.slice(1)} without --as would act as owner, and a connected superagent chat `+
  'cannot act as owner without its identity, even when the person approves it in the chat. Use --as <name>: with owner authority (crucible superagent permissions <name> --grant owner, '+
  'from the owner\'s terminal or setup) the identity runs every owner command as the owner would, for the projects its owner authority covers. For a ruling on a held ticket, '+
  'answer the hold with {"decision":"<ruling>"} under the identity\'s amend permission. Otherwise ask the owner to run this command in their own terminal.'+
  chatMatchReason(blocking);
class OwnerRefusal extends Error {}
let ownerConnect=false;
if(!asSuperagent||commandName==='superagent connect'&&superagentToken===undefined){
  const marker=superagentToken!==undefined||superagentRun!==undefined||process.env.CRUCIBLE_SUPERAGENT_NAME!==undefined||
    process.env.CRUCIBLE_SUPERAGENT_SESSION!==undefined;
  let protectedWake=marker;
  try{
    protectedWake||=inSuperagentWake(process.pid);
    ownerConnect=commandName==='superagent connect'&&!protectedWake;
  }
  catch(error){
    if(commandName!=='doctor')printError(`Could not check superagent wake membership. ${errorText(error)} Run crucible doctor for details.`);
  }
  if(!asSuperagent&&protectedWake){
    printError(commandName==='setup'&&process.env.CRUCIBLE_SUPERAGENT_WAKE===undefined?setupWithoutIdentity:(startupCommand==='intake'?missingIntakeIdentity:
      'Use --as <name> in a superagent session or ask the owner to run this command.')+sameCommandAs(process.env.CRUCIBLE_SUPERAGENT_NAME??tokenIdentity()));
    process.exit(1);
  }
}
if(asSuperagent&&commandName==='setup'){
  printError(setupWithoutIdentity);
  process.exit(1);
}
if(asSuperagent){
  delete process.env.CRUCIBLE_SUPERAGENT_TOKEN;
  delete process.env.CRUCIBLE_SUPERAGENT_RUN;
}
// Installation-wide pause, resume and stop-only under --as run as the owner's, with owner authority for all projects (#929); checked once the state is known.
const installationControl=asSuperagent!==undefined&&(factoryWide||commandName==='uninstall'&&options.has('stop-only'));
// Doctor and update run from the owner's chat with and without its identity; the identity gains nothing by them. Setup also answers who may act as
// owner, so it has no such route.
const installationSetup=asSuperagent!==undefined&&!!spec.installer&&!!commandAuthority[commandName]?.setup;
if (spec.installer&&!asSuperagent) {
  const {installer} = await import('./install/installer.ts');
  const code=await installer(input);
  // When stdout is piped, console.log can return before the report has been written.
  await new Promise<void>((resolve,reject)=>process.stdout.write('',error=>error?reject(error):resolve()));
  process.exit(code);
}
if(startupCommand==='cleanup'&&options.has('scratch')&&!asSuperagent){
  try{
    const {formatScratchCleanup,pruneTestScratch,scratchRegistries}=await import('./install/test-scratch.ts');
    writeFileSync(1,formatScratchCleanup(await pruneTestScratch(scratchRegistries(process.cwd())))+'\n');
    process.exit(0);
  }catch(error){
    writeFileSync(2,maskCredentials(errorText(error),process.env)+'\n');
    process.exit(1);
  }
}
const stateOption = options.get('state');
const explicitState = stateOption ?? stateOverride();
const previewDashboard = startupCommand==='dashboard'&&dashboardPreview();
const readOnly = previewDashboard||['status','version','--version','whatsnew','config','conversation','watch'].includes(startupCommand);
let installation: Installation | undefined;
try {
  installation = readInstallation(distributionRoot);
  if (installation) applyInstallationEnvironment(installation);
} catch (error) {
  printError(errorText(error));
  process.exit(1);
}
// --yolo/--no-yolo decide one start; otherwise the configured permissions.yolo (project, then global, built-in on) applies.
const {yolo}=launchOptions([...options.keys()].map(flag=>'--'+flag));
const yoloFlag=yolo?true:options.has('no-yolo')?false:undefined;
const assignmentLaunch:{inheritSelection:true;yolo?:boolean;permissions?:{network:string[];approvalWaitMinutes:number}}={inheritSelection:true,yolo:yoloFlag};
let effectiveYolo=yoloFlag??false;
let state:string;
try{
  state = resolve(explicitState ?? process.env.CRUCIBLE_DEFAULT_STATE ?? factoryHome(process.env.LOCALAPPDATA??'.'));
}catch(error){printError(errorText(error));process.exit(1);}
// The installation or the repository can name another state than the environment did.
refuseWorkerOf(state);
if(installationControl||installationSetup){
  try{
    const {authorizeSuperagent,recordOwnerAct}=await import('./superagent/superagent-cli.ts');
    const context=await authorizeSuperagent(state,installationControl?`installation ${commandName}`:commandName,asSuperagent!,superagentToken,superagentRun,options,[],input,false,[]);
    if(installationControl&&context.owner!=='*')throw Error(`Installation-wide ${commandName} needs owner authority for all projects.`);
    const {installer}=await import('./install/installer.ts');
    // The installer reads the owner's own command line; the identity was authorized above.
    const owned=input.filter((arg,index)=>!(arg==='--as'||arg.startsWith('--as=')||input[index-1]==='--as'));
    const code=await installer(owned,installationControl?{delegatedOwner:asSuperagent}:{});
    await new Promise<void>((resolve,reject)=>process.stdout.write('',error=>error?reject(error):resolve()));
    if(code===0&&context.owner)recordOwnerAct(state,context,commandName,[],options);
    process.exit(code);
  }catch(error){
    printError(errorText(error));
    process.exit(1);
  }
}
// --yes on an ask-first environment check is the owner's go, which a connected superagent chat cannot give (#615).
const ownerGoCommand=commandName==='env check'&&options.has('yes');
// Another launcher for an installed identity runs with that identity's token and ends a waking pause (#1090).
const relaunchCommand=commandName==='superagent install'&&options.has('launcher');
if((ownerControlCommands.has(commandName)||ownerGoCommand||relaunchCommand)&&!asSuperagent){
  // A connected superagent chat acts through its scoped identity. Goal control, hold answers and permission changes
  // without --as would act as owner, whatever the person typed in the chat (#767). The owner uses the dashboard or a
  // terminal outside the connected chat. Claude Code, Codex and Copilot CLI mark their shell tools (chat-cli.ts),
  // which an agent can unset or change, so a live chat CLI ancestor counts too, and the chat's own CLI process,
  // recorded at connect, is refused whatever the environment says (#772, #779).
  const sessionIds=chatSessionIds(),marked=chatMarked();
  try{
    // Intake resolves its state from the repository, as before. The others keep their state but are checked against both.
    const repository=explicitState===undefined?await repositoryState(process.cwd(),state).catch(error=>{if(marked&&commandName==='intake')throw error;return state;}):state;
    if(marked&&commandName==='intake')state=repository;
    refuseWorkerOf(repository);
    const states=repository===state?[state]:[state,repository];
    // Without markers this check is new (#772); a state it cannot read keeps the earlier behaviour and lets the command run.
    const connected=(...args:Parameters<typeof isConnectedSuperagentChat>)=>{
      try{return isConnectedSuperagentChat(...args);}catch(error){if(marked)throw error;return false;}
    };
    if(states.some(item=>connected(item,sessionIds))&&(!relaunchCommand||states.some(item=>superagentInstalled(item,args[2]!)))){
      let ancestors:{pid:number;identity:string}[]=[];
      // Without the helper only the markers decide, as before.
      try{ancestors=chatCliAncestors(process.pid);}
      catch(error){printError(`Could not check for a chat CLI parent process. ${errorText(error)} Run crucible doctor for details.`);}
      if(states.some(item=>connected(item,sessionIds,marked,ancestors))){
        const blocking=states.map(item=>{try{return connectedChatBlocking(item,sessionIds,marked,ancestors);}catch{return undefined;}}).find(Boolean);
        throw new OwnerRefusal(commandName==='intake'?missingIntakeIdentity+chatMatchReason(blocking):ownerOnlyInChat(commandName,blocking));
      }
    }
  }catch(error){
    printError(errorText(error));
    if(error instanceof OwnerRefusal){
      const {auditSuperagentCommand}=await import('./superagent/superagent-actions.ts');
      auditSuperagentCommand(state,'owner',commandName,undefined,'Refused in a connected superagent chat','refused');
    }
    process.exit(1);
  }
}
/** The live chat CLI processes above this command, for the same match as the owner-only guard; none where the helper is unavailable. */
function statusAncestors(){
  try{return chatCliAncestors(process.pid);}catch{return [];}
}
const jsonOutput = options.has('json');
const output=()=>reportOutput(state);
/** What a command that only says one thing prints, as JSON when asked. */
const sayDone=(message:string)=>writeFileSync(1,(jsonOutput?output().json({message}):output().text(message))+'\n');
const root = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../' : '../../', import.meta.url));
let superagentContext:SuperagentInvocation|undefined,delegatedOwner:SuperagentInvocation|undefined;
/** Who the audit names for an owner action: the identity acting with delegated owner authority, else the owner (#828). */
const ownerActor=()=>delegatedOwner?.actor.name??'owner';
/** Whose troubles of one project the caller is told. */
const troubleSight=(project:string)=>superagentSees(superagentContext,{project,id:''});
/** Leaves the owner a named line for what an identity called off on their word. The command itself is done, so a busy log never fails it. */
const calledOff=async(intake:Intake,outcome?:string)=>{
  if(delegatedOwner)try{(await import('./superagent/superagent-cli.ts')).recordCalledOff(state,delegatedOwner,commandName,intake.id,requestTitle(intake),outcome,(await import('./dashboard/dashboard-data.ts')).ticketAddressLabel(store.tickets(intake.id).find(ticket=>ticket.outcome===outcome)?.ticket?.url));}catch{/* The request for it is in the log. */}
};
/** A plan that came back because a teammate has its ticket has a new revision, so the refusal names the owner's command that starts it anyway (#1113). */
async function startPlan<T>(store:FactoryStore,id:string,start:()=>Promise<T>):Promise<T>{
  try{return await start();}
  catch(error){
    const {PlanReturned,TicketHeld}=await import('./work/goal-dependencies.ts'),plan=store.intake(id);
    if(error instanceof TicketHeld)error.message+='\n'+goOnWith(state,store.intake(error.holder.id),(superagentContext??delegatedOwner)?.actor.name);
    else if(!superagentContext&&error instanceof PlanReturned&&plan.messages.at(-1)?.content===error.message)
      error.message+=`\nTo start it anyway: crucible delegate ${id} ${plan.revision}${stateOption!==undefined?` --state "${state}"`:''}`;
    throw error;
  }
}
/**
 * Checks every file a delegated owner command names for credentials, as the handlers will read them: the raw text and,
 * for JSON, the decoded text, so an escaped token (\uXXXX) is caught too, and without NULs (UTF-16 text read as UTF-8).
 * Operands that name a directory are ids, not files. A pipe or device is refused, since it gives the handler other text than the check.
 */
function assertDelegatedFiles(state:string,token:string,paths:string[]){
  for(const path of paths){
    if(!existsSync(path))continue;
    const stat=statSync(path);
    if(stat.isDirectory())continue;
    if(!stat.isFile())throw new SuperagentStartRefused(`${path} is not a regular file. Pass request and brief files as regular files.`);
    const text=readFileSync(path,'utf8');
    assertSuperagentStartText(state,token,text);
    if(text.includes('\0'))assertSuperagentStartText(state,token,text.replaceAll('\0',''));
    let decoded:string|undefined;
    try{decoded=JSON.stringify(JSON.parse(text));}catch{/* not JSON */}
    if(decoded!==undefined)assertSuperagentStartText(state,token,decoded);
  }
}
/** A superagent's new request that is already there is refused, and the refusal says how to answer the one that waits. */
async function refuseRepeatedRequest(project:Project,text:string,start?:Awaited<ReturnType<typeof captureSuperagentStart>>){
  const context=superagentContext??delegatedOwner;
  if(!context)return;
  const {superagentSees}=await import('./superagent/superagent-cli.ts');
  return assertRequestIsNew(store,state,context.actor,project.id,text,{grant:start?.grant,sees:intake=>superagentSees(superagentContext,intake),
    running:async intake=>{
      const {temporalConversationStatus}=await import('./work/temporal-assignment-status.ts');
      const status=await temporalConversationStatus(store,intake,process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233',undefined,{readOnly:true});
      return ['RUNNING','START_NOT_ISSUED','START_UNACKNOWLEDGED'].includes(String(status?.status));
    }});
}
/** Nobody's new request takes over a ticket that another open request works on (portal fault 142). */
async function refuseHeldTicket(project:Project,text:string,issue:string|undefined){
  const {requestTicketHolder}=await import('./work/tickets.ts'),{goalStillRuns}=await import('./work/temporal-assignment-status.ts');
  const holder=await requestTicketHolder(store,project,text,issue,goal=>goalStillRuns(store,goal));
  if(!holder)return;
  const refusal=ticketHeldRefusal(state,holder,(superagentContext??delegatedOwner)?.actor.name);
  throw superagentContext??delegatedOwner?new SuperagentStartRefused(refusal):Error(refusal);
}
/** Owner authority for one project acts only on that registered project, as its file named it when the command was authorized. */
function assertDelegatedProject(store:FactoryStore,owner:string,project:Project){
  if(owner==='*')return;
  const registered=store.projects().find(item=>item.id===owner);
  if(project.id!==owner||!registered||!samePath(project.repo,registered.repo)||project.target!==registered.target)
    throw new SuperagentStartRefused(`Owner authority for project ${owner} does not cover this project file. Use the registered project file of ${owner}.`);
}
const watcherCommand=watcher||startupCommand==='superagent'||startupCommand==='schedule'||startupCommand==='remote-run';
const remoteWriterStatus=(goal?:string)=>readRemoteWriterRequests(state,{...superagentContext?.scope,
  goal:goal??superagentContext?.scope.goal,superagent:superagentContext?.actor.name});
async function ownerWakeExit(code:number,retryState?:string){
  try{
    const undelivered=await drainOwnerWakes(retryState);
    if(!undelivered)return code;
    writeFileSync(2,`${undelivered} undelivered owner ${undelivered===1?'wake':'wakes'}.\n`);
  }catch(error){
    writeFileSync(2,maskCredentials(`Offline owner notification delivery is unavailable: ${errorText(error)} Check Owner notifications in crucible doctor.`,process.env)+'\n');
  }
  return code||1;
}
if(asSuperagent||watcherCommand){
  try{
    if(explicitState===undefined&&(watcherCommand||commandName.startsWith('setup ')||commandName.startsWith('env ')||options.has('intake')||['status','conversation','discard','dismiss','notify','land','pull-request','continue-dependants'].includes(startupCommand)))
      state=await repositoryState(process.cwd(),state);
      refuseWorkerOf(state);
    if(asSuperagent){
      const {authorizeSuperagent,queueSuperagentEscalation}=await import('./superagent/superagent-cli.ts');
      superagentContext=await authorizeSuperagent(state,commandName,asSuperagent,superagentToken,superagentRun,options,args.slice(2),input,ownerConnect,
        args.slice(commandName.split(' ').length));
      // Owner authority the owner delegated to this identity runs the command as the owner would, audited under the identity (#826).
      if(superagentContext.owner){
        delegatedOwner=superagentContext;superagentContext=undefined;
        // A successful owner command that changes who may do what leaves the owner a notice (#929). It runs at exit, after the command.
        const {recordOwnerAct}=await import('./superagent/superagent-cli.ts'),acting=delegatedOwner;
        process.on('exit',code=>{if(code===0)try{recordOwnerAct(state,acting,commandName,args.slice(commandName.split(' ').length),options);}catch{/* The command's own log entry stays. */}});
        // Files the command reads go into goal text and prompts, so they must not carry credentials either (#828).
        assertDelegatedFiles(state,delegatedOwner.token,[...args.slice(commandName.split(' ').length),
          ...['retry-report'].flatMap(name=>options.get(name)??[])]);
      }
      const {noteChatCommand}=await import('./superagent/superagent-actions.ts');
      noteChatCommand(state,asSuperagent,commandName,args,options.get('intake'),'started');
      if(commandName==='notify escalate'&&superagentContext){
        const queued=queueSuperagentEscalation(state,args[2]!,superagentContext,options.get('reason'));
        const {notifyCommand}=await import('./superagent/notify-command.ts');
        const result=await notifyCommand(state,args[2],jsonOutput,queued,true);
        process.exit(await ownerWakeExit(result));
      }
    }
    if(watcher){
      const result=await watchCommand(watcher,options,args[2],commandArgs,state,superagentContext?.actor);
      process.exit(await ownerWakeExit(result??0,state));
    }
    if(startupCommand==='remote-run'){
      if(commandName==='remote-run list'){
        const pending=remoteWriterStatus().filter(request=>request.state==='requested');
        writeFileSync(1,output().json(pending)+'\n');
        process.exit(0);
      }
      if(commandName==='remote-run brief'){
        const request=remoteWriterStatus().find(item=>item.id===args[2]);
        if(!request)throw Error('No hosted Developer request with that ID is in scope.');
        writeFileSync(1,jsonOutput?output().json({brief:request.brief})+'\n':output().text(request.brief).replace(/\r?\n?$/,'\n'));
        process.exit(0);
      }
      if(!existsSync(join(state,'watcher','queue.sqlite')))throw Error('No hosted Developer request with that ID is in scope.');
      const reports:Record<string,()=>RemoteWriterReport>={
        started:()=>({state:'started',sessionId:options.get('session')!,sessionUrl:options.get('url')}),
        finished:()=>({state:'finished',commit:options.get('commit'),
          ...(options.has('branch')?{branch:options.get('branch')!}:{}),...(patch?{patchSha256:patch.sha256}:{})}),
        failed:()=>({state:'failed',reason:options.get('reason')!}),
        'cancel-request':()=>({state:'cancelled'}),
      };
      // A Codex cloud result is a diff. It is stored before the report, so a recorded hash always has its file.
      let patch:{sha256:string}|undefined;
      if(commandName==='remote-run finished'&&options.has('patch')){
        const request=remoteWriterStatus().find(item=>item.id===args[2]);
        if(!request)throw Error('No hosted Developer request with that ID is in scope.');
        if((request.runner??'claude')!=='codex')throw Error('Only a Codex request takes --patch.');
        if(request.state!=='started'&&request.state!=='finished')throw Error(`Cannot report finished for a ${request.state} hosted Developer request.`);
        patch=(await import('./agents/remote-writer-cli.ts')).storeRemoteWriterPatch(state,request.id,options.get('patch')!,request.state==='finished');
      }
      const queue=new WatchQueue(state,{busyMs:750});
      try{
        const request=queue.reportRemoteWriter(args[2]!,reports[args[1]!]!(),superagentContext?.actor);
        const {id,state:requestState,sessionId}=request;
        const confirmation=requestState==='started'||requestState==='finished'?{id,state:requestState,sessionId}:request;
        writeFileSync(1,output().json(confirmation)+'\n');
      }finally{queue.close();}
      process.exit(0);
    }
    if(startupCommand==='superagent'||startupCommand==='schedule'){
      const {superagentCommand,scheduleCommand}=await import('./superagent/superagent-cli.ts');
      if(startupCommand==='superagent')await superagentCommand(args[1]!,state,root,options,args.slice(2),superagentContext,commandArgs,delegatedOwner?.actor.name);
      else scheduleCommand(args[1]!,state,options,args[2],superagentContext,delegatedOwner?.actor.name);
      process.exit(await ownerWakeExit(0,state));
    }
  }catch(error){
    const message=error instanceof Error?error.message:String(error);
    const secret=error instanceof SuperagentTokenPathError?undefined:superagentToken;
    printError(output().text(secret?message.replaceAll(secret,'[credential redacted]'):message));
    process.exit(await ownerWakeExit(1));
  }
}
if(commandName==='setup status'){
  try{
    const {readSetupStatus,formatSetupStatus}=await import('./install/setup-status.ts');
    if(superagentContext?.scope.goal)throw Error('Setup status needs a project or installation scope.');
    const scope=superagentContext?.scope.project;
    if(scope&&args[2]&&args[2]!==scope)throw Error('Use the project ID assigned to this superagent.');
    const selector=args[2]??scope;
    if(explicitState===undefined&&!asSuperagent)state=await repositoryState(selector&&existsSync(selector)
      ?resolve(/\.json$/i.test(selector)?join(selector,'..'):selector):process.cwd(),state);
    refuseWorkerOf(state);
    const status=await readSetupStatus(state,selector,{identity:superagentContext?.actor.name,registeredOnly:!!scope,
      verifyChecks:options.has('verify-checks'),sessionIds:chatSessionIds(),marked:chatMarked(),ancestors:statusAncestors()});
    if(jsonOutput&&status.repository.registered&&status.dashboard.projectPath){
      const {ensureDashboard}=await import('./dashboard-launch.ts');
      try{
        const dashboard=await ensureDashboard(state,{startOnly:true});
        if(dashboard){
          status.dashboard.url=new URL(status.dashboard.projectPath,dashboard.url).href;
          status.dashboard.superagentUrl=new URL(status.dashboard.superagentPath,dashboard.url).href;
          status.dashboard.reason=null;
        }
      }catch(error){
        if(error instanceof Error)status.dashboard.reason=error.message.split(/\r?\n/,1)[0]||status.dashboard.reason;
      }
    }
    writeFileSync(1,(jsonOutput?output().json(status):output().text(formatSetupStatus(status)))+'\n');
    process.exit(0);
  }catch(error){
    writeFileSync(2,maskCredentials(errorText(error),process.env)+'\n');
    process.exit(1);
  }
}
if(commandName.startsWith('setup ')){
  try{
    const selector=options.get('project');
    // An identity was authorized in one state, so the project it names is looked up there and nowhere else.
    if(explicitState===undefined&&!asSuperagent)state=await repositoryState(selector&&existsSync(selector)
      ?resolve(/\.json$/i.test(selector)?join(selector,'..'):selector):process.cwd(),state);
    refuseWorkerOf(state);
    const {writeSetupSettings,syncSetupRecord}=await import('./install/setup-settings.ts');
    const recorded=(fields:string[]|undefined)=>fields===undefined?'':fields.length?' The stored project record now matches it ('+fields.join(', ')+').':
      ' The stored project record already matched it.';
    if(commandName==='setup sync'){
      const {file,fields,moved,warnings=[]}=await syncSetupRecord(state,selector);
      sayDone((moved?`Moved project ${moved.id} from ${moved.from} to ${moved.to}. Its goals and settings came along. `+
        'If a superagent may start work for it, approve that again: crucible setup status names the command.':fields.length?'Updated the stored project record from '+file+' ('+fields.join(', ')+').':
        'The stored project record already matches '+file+'.')+warnings.map(warning=>' Warning: '+warning).join(''));
    }else{
      const {file,synced,note,warning,kept,personal}=await writeSetupSettings(state,selector,commandName,args.slice(commandName.split(' ').length),options,commandArgs,superagentContext?.firstLimit);
      // Unlike init, setup commands leave the edit uncommitted, so the owner reviews it with their other changes (#864).
      sayDone(personal?note!:(note?note+' ':'')+'Saved project setup in '+file+'. The change is not committed; commit it once you approve it.'+
        (kept?' Until then it stops no delivery that leaves this file alone.':'')+recorded(synced)+(warning?' '+warning:''));
    }
  }catch(error){
    writeFileSync(2,maskCredentials(output().text(errorText(error)),process.env)+'\n');
    process.exitCode=1;
  }
  process.exit();
}
if(startupCommand==='dashboard'&&options.has('ensure')){
  try {
    const {createInstallerSystem}=await import('./install/installer-system.ts');
    const {autostartTemporalRetry,ensureServingDashboard}=await import('./dashboard-launch.ts');
    const temporal=installation?.answers.Q3??{mode:'existing' as const,address:process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233',
      namespace:process.env.HERDR_TEMPORAL_NAMESPACE??'default'};
    const result=await ensureServingDashboard(state,temporal,createInstallerSystem({}),{retry:autostartTemporalRetry(state)});
    console.log(jsonOutput?output().json(result):result.status==='waiting'?result.message:
      (result.status==='started'?'Dashboard started at ':'Dashboard already serving at ')+result.url);
    // Boot step, after the result is printed: the connected chats learn about the restart without polling (public #55 item E).
    // A failure here only logs: the dashboard is already serving.
    if(result.status!=='waiting'){
      try{
        const {queueBootResume}=await import('./superagent/superagent-boot.ts');
        const {servingDashboardInstance}=await import('./dashboard-launch.ts');
        queueBootResume(state,servingDashboardInstance(state),autostartTemporalRetry(state).log);
      }catch(error){
        try{autostartTemporalRetry(state).log('The resume digest could not be queued: '+maskCredentials(errorText(error),process.env));}catch{/* The boot goes on. */}
      }
    }
  } catch(error) {
    const message=error instanceof Error?error.message:String(error);
    if(jsonOutput)console.log(output().json({status:'error',state,message}));
    else printError(message);
    process.exitCode=1;
  }
  process.exit();
}
if(startupCommand==='tray'){
  try{
    if(process.platform!=='win32')throw Error('The tray icon needs Windows. On Linux, crucible doctor shows whether the dashboard runs.');
    const {createInstallerSystem}=await import('./install/installer-system.ts');
    const {trayInstalled,turnTrayOff,turnTrayOn}=await import('./dashboard/dashboard-tray.ts');
    const host=createInstallerSystem({}),choice=args[1];
    if(choice===undefined)sayDone(trayInstalled(host,state)?'The tray icon is on. Turn it off with crucible tray off.':'The tray icon is off. Turn it on with crucible tray on.');
    else if(choice==='off'){turnTrayOff(host,state);sayDone('The tray icon is off.');}
    else{
      if(!existsSync(join(state,'factory.sqlite')))throw Error('No Crucible state found at '+state);
      const {running}=turnTrayOn(host,state,distributionRoot);
      sayDone((running?'The tray icon is on, now and at every sign-in.':'The tray icon is on. It appears the next time you sign in to Windows.')+
        ' Windows may put it behind the ^ arrow next to the clock: drag it onto the taskbar to keep it in sight.');
    }
  }catch(error){
    printError(errorText(error));
    process.exitCode=1;
  }
  process.exit();
}
let startupConfiguration:BackendConfiguration|undefined;
if(startupCommand==='version'||startupCommand==='--version'){
  const release=installationRelease(state);
  const version=release?.version??readPackageVersion(), commit=release?.commit??installedCommit();
  const channel=release?.channel??installation?.channel??'stable', activatedAt=release?.activatedAt;
  console.log(jsonOutput ? output().json({version:version??null,channel,commit:commit??null,activatedAt:activatedAt??null}) :
    formatVersion(version,commit,activatedAt)+' · '+channel+' channel');
  process.exit(0);
}
if(startupCommand==='whatsnew'){
  try {
    const release = installationRelease(state), since = options.get('since');
    const version = release?.version??readPackageVersion(), home = process.env.CRUCIBLE_DEFAULT_STATE??state;
    let notes = releaseNotes(readChangelog()??[],version,since??precedingVersion(home,release),since!==undefined);
    // Canaries of one version share a CHANGELOG section: the changes between two of them are the fragments added between their commits (public #51).
    const from = since===undefined ? precedingCommit(home,release) : undefined;
    if (version&&release?.commit&&from) notes = withFragmentNotes(notes,fragmentNotes(args=>{
      try { return execFileSync(installedGit(distributionRoot),args,{cwd:distributionRoot,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','ignore']}).trim(); }
      catch { return undefined; }
    },from,release.commit,version));
  console.log(jsonOutput ? output().json(notes,2) : formatWhatsNew(notes));
  } catch (error) {printError(errorText(error));process.exit(1);}
  process.exit(0);
}
const temporalIntakeCommand = options.has('intake');
try{
  if(!jsonOutput&&(startupCommand==='config'||startupCommand==='init')){
    const warning=windowsLongPathWarning();
    if(warning)console.warn(warning);
  }
  if(startupCommand==='config'){
    const localAppData=process.env.LOCALAPPDATA!;
    const backend=describeBackendConfiguration(localAppData,startupProjectFile(args[1]),yoloFlag);
    const selfTarget=installationSelfTarget(localAppData,state);
    console.log(output().json({...backend,...(selfTarget===undefined?{}:{selfTarget})},2));process.exit(0);
  }
  if(startupCommand==='init'){
    const {initCommand}=await import('./init.ts');
    const initFlags=flags.filter(({name})=>name!=='state'&&name!=='json'&&name!=='as'&&!permissions.includes(name))
      .flatMap(({name,value})=>value===undefined?['--'+name]:['--'+name,value]);
    await initCommand([...args.slice(1).map(directory=>resolve(directory)),...initFlags],process.env.LOCALAPPDATA!,yoloFlag,jsonOutput,state);
    process.exit(0);
  }
  // Project settings (crucible.json, herdr-factory.json or an explicit project.json) refine the global file per role and field.
  if(!superagentContext&&!temporalIntakeCommand&&startupCommand==='intake'){
    const projectFile=args[1]?resolve(args[1]):startupProjectFile(undefined);
    startupConfiguration=readBackendConfiguration(process.env.LOCALAPPDATA!,projectFile?projectBackendLayer(projectFile):undefined);
    const permissions=resolvePermissions(process.env.LOCALAPPDATA!,projectFile,yoloFlag);
    effectiveYolo=permissions.yolo;
    assignmentLaunch.yolo=effectiveYolo;
    assignmentLaunch.permissions={network:permissions.network,approvalWaitMinutes:permissions.approvalWaitMinutes};
  }
}catch(error){printError(String(error));process.exit(1);}
if(!superagentContext&&explicitState===undefined&&(temporalIntakeCommand||
  ['status','conversation','watch','open','cleanup','dashboard','notify','project','discard','dismiss','continue-dependants','land','pull-request'].includes(startupCommand))){
  state=await repositoryState(process.cwd(),state);
  refuseWorkerOf(state);
}
if(commandName==='env list'||commandName==='env check'){
  const {envCheck,envList}=await import('./checks/env-cli.ts');
  const context={identity:superagentContext?.actor.name,scopeProject:superagentContext?.scope.project,ownerGo:options.has('yes'),
    discoverState:explicitState===undefined&&!superagentContext,goalOnly:!!superagentContext?.scope.goal&&!superagentContext.scope.project};
  process.exit(commandName==='env list'?await envList(state,args[2],jsonOutput,context):await envCheck(state,args[2]!,args[3],jsonOutput,context));
}
if(commandName==='contract check'){
  const {contractCheck}=await import('./checks/contract-cli.ts');
  process.exit(await contractCheck(state,args[2],jsonOutput,explicitState===undefined));
}
if(startupCommand==='land'){
  try{
    const {landTicket}=await import('./work/land-cli.ts');
    sayDone(await landTicket(state,args[1]!,args[2],options.get('outcome'),superagentContext));
  }catch(error){printError(output().text((error as Error).message));process.exitCode=1;}
  process.exit();
}
if(startupCommand==='pull-request'){
  try{
    const file=join(state,'factory.sqlite');
    if(!existsSync(file))throw Error('No Crucible state exists here.');
    const {setPullRequest}=await import('./work/pull-requests.ts'),store=new FactoryStore(file);
    try{sayDone(await setPullRequest(store,args[1]!,options.has('wanted')?{wanted:true}:options.has('none')?{none:true}:{url:args[2]!},(superagentContext??delegatedOwner)?.actor.name??'owner',superagentContext));}
    finally{store.close();}
  }catch(error){printError(output().text((error as Error).message));process.exitCode=1;}
  process.exit();
}
if(commandName==='notify handled'){
  // The owner's Mark handled on a dashboard warning, notice banner or escalation; under --as, owner authority covering it (#76).
  const {WatchQueue}=await import('./superagent/watch-queue.ts'),{superagentText}=await import('./superagent/superagent-actions.ts');
  try{
    const queue=new WatchQueue(state,{busyMs:750});
    try{
      const reason=options.has('reason')?superagentText(options.get('reason'),'The reason',delegatedOwner?.token):undefined;
      if(!queue.superagents.markWarningHandled(args[2]!,Date.now(),ownerActor(),reason))
        throw Error('No open warning, notice or escalation has that event ID. crucible superagent brief <event-id> shows the event.');
      console.log(jsonOutput?JSON.stringify({event:args[2],status:'handled',by:ownerActor()}):`Marked ${args[2]} handled.`);
    }finally{queue.close();}
  }catch(error){printError(output().text((error as Error).message));process.exit(1);}
  process.exit(0);
}
if(startupCommand==='notify'){
  const {notifyCommand}=await import('./superagent/notify-command.ts');
  process.exit(await notifyCommand(state,args[2],jsonOutput));
}
const stateFile = join(state, 'factory.sqlite');
if (installation && !superagentContext && ['intake', 'submit'].includes(startupCommand)) {
  try { registerInstallationState(installation, state); }
  catch (error) { printError(errorText(error)); process.exit(1); }
}
if(readOnly&&!existsSync(stateFile)){
  if(previewDashboard||temporalIntakeCommand||startupCommand==='watch'||(startupCommand==='conversation'&&args[1])){
    printError('No Crucible state found at '+state);
    process.exit(1);
  }
  if(startupCommand==='status'){
    console.log(output().json({release:activeRelease(state),goals:[],...(jsonOutput?{cost:invocationSpendReport(state),remoteWriterRequests:remoteWriterStatus()}:{})},2));
  }else console.log('[]');
  process.exit(0);
}
if(!readOnly)mkdirSync(state, { recursive: true });
const store = new FactoryStore(stateFile,{readOnly,copiedState:previewDashboard});
// The dashboard starts with the Factory and keeps running after this command exits.
if(!superagentContext&&!readOnly&&(['intake','submit','delegate'].includes(startupCommand)||(temporalIntakeCommand&&startupCommand==='run'))){
  const {announceDashboard}=await import('./dashboard-launch.ts');
  await announceDashboard(state);
}
try {
  const command = startupCommand;
  const branch=options.get('delivery-branch');
  const caller=superagentContext??delegatedOwner;
  if(branch&&caller)assertSuperagentStartText(state,caller.token,branch);
  const issueOption=options.get('issue');
  /** `--pull-request`: the owner asked for one in this request. */
  const wantPullRequest=(intake:Intake)=>{
    if(!options.has('pull-request'))return intake;
    store.recordPullRequest(intake.id,{wanted:{at:new Date().toISOString(),by:caller?.actor.name??'owner'}});
    return store.intake(intake.id);
  };
  if(issueOption!==undefined&&caller)assertSuperagentStartText(state,caller.token,issueOption);
  // A delegated identity's request is already logged under its own name when it is authorized (#828).
  if(!superagentContext&&!delegatedOwner&&['status','conversation','run','pause','resume','cancel','discard','dismiss','submit','delegate'].includes(command)){
    const {auditSuperagentCommand}=await import('./superagent/superagent-actions.ts');
    auditSuperagentCommand(state,'owner',command,undefined,undefined,'requested');
  }
  if(superagentContext){
    const intake=options.get('intake')??(['conversation','delegate','discard','dismiss'].includes(command)?args[1]:undefined);
    const {superagentSees}=await import('./superagent/superagent-cli.ts');
    if(intake&&!superagentSees(superagentContext,store.intake(intake)))throw Error(`That goal is outside this superagent's scope (${[superagentContext!.scope.project&&'project '+superagentContext!.scope.project,superagentContext!.scope.goal&&'goal '+superagentContext!.scope.goal].filter(Boolean).join(', ')}). The owner can widen it with crucible superagent scope.`);
    const event=options.get('event');
    if(event&&command==='run'){
      const {WatchQueue}=await import('./superagent/watch-queue.ts');
      const queue=new WatchQueue(state,{busyMs:750});
      try{
        const target=queue.superagents.assertClaim(event,superagentContext.actor);
        if(target.event.goal&&target.event.goal!==intake)throw Error('The claimed event belongs to a different goal.');
      }finally{queue.close();}
    }
  }
  if (command === 'watch') {
    await watchWorker(store,args[1]!,options.has('once'));
  } else if (command === 'project' && (args[1]==='archive'||args[1]==='unarchive')) {
    // Hides a project from the dashboard (or brings it back); its history stays. The dashboard itself refuses while work runs there.
    const id=args[2];
    if(!id||!store.projects().some(item=>item.id===id))throw Error('Usage: crucible project archive|unarchive <project-id>');
    const {setArchived}=await import('./project/dashboard-archive.ts');
    sayDone(setArchived(state,id,args[1]==='archive')?(args[1]==='archive'?id+' is archived; its history stays.':id+' is back on the dashboard.'):id+' was already '+(args[1]==='archive'?'archived.':'shown.'));
    store.close();process.exit(0);
  } else if (command === 'project' && args[1]==='remove') {
    const id=args[2]!,{previewProjectRemoval,formatRemovalPreview,removeProject,RemovalRefused,keptIdentityNotice}=await import('./install/project-removal.ts');
    const identities=(options.get('remove-identity')??'').split(',').map(item=>item.trim()).filter(Boolean);
    if(!store.projects().some(item=>item.id===id)&&!existsSync(join(state,'project-removals')))throw Error(`Project ${id} is not registered.`);
    // Removing identities acts across projects: owner authority for all projects does it, as the owner (#929).
    if(delegatedOwner&&delegatedOwner.owner!=='*'&&identities.length)throw new SuperagentStartRefused('Removing superagent identities needs owner authority for all projects. '+
      `Widen it with crucible superagent scope ${delegatedOwner.actor.name} --all-projects --as ${delegatedOwner.actor.name}, then crucible superagent permissions ${delegatedOwner.actor.name} --grant owner --as ${delegatedOwner.actor.name}, or run this command without --remove-identity.`);
    const settings={removeIdentities:identities,discardUnlanded:options.has('discard-unlanded'),actor:delegatedOwner?.actor.name};
    try{
      if(options.has('dry-run')){
        const preview=await previewProjectRemoval(state,store,id,settings);
        console.log(jsonOutput?output().json(preview,2):output().text(formatRemovalPreview(preview)));
      }else{
        if(options.get('confirm')!==id)throw new RemovalRefused(`Removing a project is permanent. Repeat the project ID to confirm: crucible project remove ${id} --confirm ${id} (add --dry-run to see what goes first).`);
        const result=await removeProject(state,store,id,settings);
        console.log(jsonOutput?output().json(result,2):output().text(`Project ${id} is removed: ${result.goals} goal(s), ${result.branches.length} branch(es), ${result.directories.length} folder(s).\n`+
          `Database backup: ${result.backups.join(', ')||'none'}\nThe repository and its files were not touched. The ID can be registered again as a new project.`+
          (result.identitiesKept.length?'\n'+keptIdentityNotice(id,result.identitiesKept):'')));
      }
    }catch(error){
      if(error instanceof RemovalRefused)throw delegatedOwner?new SuperagentStartRefused(error.message):error;
      throw error;
    }
  } else if (command === 'dashboard') {
    const {ensureDashboard,startDashboardPreview}=await import('./dashboard-launch.ts');
    const {dashboardCredentials,dashboardOrigins,ownerKey,ownerLink,ownerOrigin,revokeSessions}=await import('./platform/dashboard-auth.ts');
    if(options.has('revoke')){
      if(previewDashboard)throw Error('Preview sessions expire when the preview stops.');
      // Every browser and phone signed in to this state's dashboard is signed out; the running dashboard notices at once.
      revokeSessions(dashboardCredentials(state));
      console.log('Signed out every dashboard session for '+state+'.');
      store.close();process.exit(0);
    }
    const origin=options.get('origin');
    let requested=origin?.replace(/\/$/,'');
    const configured=!!requested&&dashboardOrigins(process.env.LOCALAPPDATA).includes(requested);
    // This computer's own owner origin is what a plain `crucible dashboard` opens; naming it is not an error (#53).
    const localOrigin=/^http:\/\/hf-[0-9a-f]{16}\.localhost:\d+$/.test(requested??'');
    if(origin!==undefined&&(!requested||(!configured&&!(localOrigin&&!previewDashboard))))
      throw Error('Choose an origin listed under dashboard.origins in config.json, or run crucible dashboard with no --origin to open this computer\'s own address.');
    let link:string;
    if(previewDashboard){
      const preview=await startDashboardPreview(state,requested);
      if(requested)printError(`Preview listening at ${preview.url}`);
      link=preview.link;
    }else{
      if((await import('./worker-ownership.ts')).activationInProgress())
        throw Error('Crucible is being updated. The dashboard starts again when the update is done.');
      const key=ownerKey(dashboardCredentials(state));
      const result=await ensureDashboard(state,{force:true});
      if(!result)throw Error('The dashboard could not start. Check its selected port with crucible doctor.');
      if(requested&&!configured&&requested!==ownerOrigin(state,result.port))
        throw Error('That origin belongs to another dashboard. Run crucible dashboard with no --origin to open this one at '+ownerOrigin(state,result.port)+'.');
      if(!configured)requested=undefined;
      link=ownerLink(requested??ownerOrigin(state,result.port),key,result.instance);
    }
    console.log(link);
    if(origin===undefined&&!options.has('no-open')){
      if(process.platform==='win32')spawn('cmd.exe',['/d','/c','start','',link],{detached:true,stdio:'ignore',windowsHide:true}).unref();
      // The page offers the sign-in; the printed link signs in at once.
      else await openOnDesktop(new URL('/',link).href);
    }
  } else if (command === 'open') {
    const intake=store.intakes().find(item=>item.id===args[1]);
    if(intake?.temporalAdmission){const {openGoalWorkers}=await import('./work/goal-workers.ts');console.log(output().json(await openGoalWorkers(store,intake.id),2));}
    else console.log(await openWorkerView(store,args[1]!));
  } else if (command === 'intake') {
    const file=resolve(args[1]!);
    const message = readFileSync(args[2]!, 'utf8');
    if(!message.trim())throw Error('Intake needs a user message');
    if(superagentContext)assertSuperagentStartText(state,superagentContext.token,message);
    const start=superagentContext?await captureSuperagentStart(store,state,superagentContext.actor,file):undefined;
    const project=start?.project??loadProject(file,undefined,state);
    if(delegatedOwner)assertDelegatedProject(store,delegatedOwner.owner!,project);
    const actingAs=(superagentContext??delegatedOwner)?.actor.name;
    const reachWarnings=actingAs?await (await import('./superagent/superagent-start-reach.ts')).checkIdentityReach(state,actingAs):[];
    const {uncommittedProjectFile}=await import('./project/project-setup-findings.ts');
    const uncommitted=uncommittedProjectFile(project.repo,file,project.target);
    if(uncommitted)printError(output().text(
      `Warning: ${JSON.stringify(uncommitted.path)} differs from the committed version on ${project.target}. Commit it to align the project file with the delivery branch.`));
    const previous = args[3] ? store.intake(args[3]) : undefined;
    if(start&&previous)(await import('./superagent/superagent-start.ts')).retrySuperagentStart(state,start,previous);
    const retried = options.get('retry-from');
    if(previous&&retried)throw Error('Run again starts a fresh intake.');
    const stillNew=!previous&&!retried?await refuseRepeatedRequest(project,message,start):undefined;
    const reportFile=options.get('retry-report');
    let report:import('./work/temporal-workflow-reports.ts').TemporalReportSnapshot|undefined;
    if(reportFile){
      if(!retried)throw Error('A retry report needs the original Run again goal and ticket.');
      try{report=JSON.parse(readFileSync(reportFile,'utf8'));}catch{/* The retained report may still be available. */}
    }
    if(branch&&(previous||retried))throw Error('Choose a delivery branch only on a fresh request. Replies and retries keep their branch.');
    if(options.has('pull-request')&&(previous||retried))throw Error('Ask for a pull request on a fresh request, or afterwards with crucible pull-request <goal> --wanted. Run again keeps the wish.');
    if(issueOption!==undefined&&(previous||retried))throw Error('Name an existing issue only on a fresh request. Replies and retries keep the goal\'s link.');
    const requestedIssue=issueOption===undefined?undefined:await withIssueTitle(project,await resolveRequestedIssue(project,issueOption));
    if(!previous&&!retried)await refuseHeldTicket(project,message,requestedIssue?.tracker?requestedIssue.url:undefined);
    const retryId=retried?.match(/^([^/]+)\/(.+)$/)?.[1];
    const prior=(previous??(retryId?store.intake(retryId):undefined))?.temporalProject;
    const retainedProject=prior?.delivery?await deliveryProject(store,project,undefined,prior,!!retried):project;
    const retryFrom = retried ? retryOrigin(store,retried,retainedProject,message,report) : undefined;
    if (previous && previous.project !== project.id) throw new Error('Conversation belongs to another project');
    if (previous?.dashboardDismissedAt) throw Error('This conversation has been closed. Start a new intake.');
    if (previous?.projectConfigFile && previous.projectConfigFile.toLowerCase() !== project.configFile?.toLowerCase())
      throw new Error(`Continue this conversation with its project file ${previous.projectConfigFile}`);
    // The owner kept the start of a plan-only request, so what a superagent writes there starts nothing (#1125).
    const kept=previous&&!previous.temporalAdmission&&delegatedOwner?planOnlyRefusal(store,delegatedOwner.actor,previous,true):undefined;
    if(kept&&previous!.ready&&isStartWord(message))throw new SuperagentStartRefused(kept);
    ensureTemporalRoute(store, project);
    // Recorded only once the request is known to belong to the project, so a refused one changes nothing (#1045).
    if(!start)(await import('./dashboard/dashboard-actions.ts')).rememberProjectFile(state,project.id,file);
    {
      const continuing=!!previous&&!!runningQuestion(previous);
      if (previous && (!store.temporalRouteForIntake(previous.id) || !continuing && (previous.native&&!(previous.caseHold&&previous.native.input?.completed) || previous.job ||
          previous.jobs?.length || previous.temporalAdmission || previous.invocation))) {
        throw new Error(`Start separate work with crucible intake "${args[1]}" "${args[2]}"${stateOption!==undefined?` --state "${state}"`:''}. To change an assigned outcome, use crucible amend --intake ${previous.id} <revision> <request-id> <message.txt> <outcome>.`);
      }
      if (!continuing && previous?.pending && (previous.messages.at(-1)?.role !== 'user' || previous.messages.at(-1)?.content !== message)) {
        throw new Error('Wait for the current intake turn before replying');
      }
      // A pending turn, or one without a qualified selection, keeps its captured permissions unless a flag explicitly asks for a change.
      const retained = previous ? retainedIntakeBackend(previous,yoloFlag ?? (previous.pending || !previous.temporalBackend ? undefined : assignmentLaunch.yolo),assignmentLaunch.permissions) : undefined;
      const backend = !start && retained === undefined
        ? await prepareStartupBackend(store, project, state, startupConfiguration, assignmentLaunch)
        : retained;
      if (!store.temporalRouteForRepository(project.repo)) throw new Error('The Temporal repository route changed during intake');
      // A project file that now names another backend is this project's latest launch: running goals of the project follow it.
      const active = store.selection();
      if (backend && retained === undefined && !active.requested && !sameBackendSelection(active.backend, backend)) {
        store.select(project, backend);
      }
      if (previous && store.intake(previous.id).revision !== previous.revision) throw new Error('Stale intake revision');
      // A shell the worker does not match cannot run the planning turn: refuse before anything is stored (#1014).
      if(!(continuing&&goAfterStart(previous!,message))){
        const {assertRunnerNativeEnvironment}=await import('./agents/chat.ts');
        assertRunnerNativeEnvironment(store);
      }
      const {recordOwnerHold}=await import('./superagent/superagent-actions.ts');
      const ownerReply=previous&&(continuing||!previous.pending)?recordOwnerHold(state,previous.id,undefined,undefined,'planning',ownerActor()):undefined;
      const selected=branch?await deliveryProject(store,project,branch):retainedProject;
      let intake = previous;
      if (!intake) {
        try{
          const requestText=requestedIssue?message.trimEnd()+'\n\n'+requestedIssueLine(requestedIssue):message;
          intake = start ? retainSuperagentStart(store,state,{...start,project:selected},requestText,undefined,requestedIssue,stillNew)
            : store.createIntake(project.id, requestText, { backend: backend ?? null, project:selected, retryFrom, requestedIssue, stillNew });
        }catch(error){await discardCreatedDelivery(store,selected);throw error;}
        retainCreatedDelivery(selected);
        intake = wantPullRequest(intake);
      } else if (continuing && goAfterStart(intake,message)) {
        // The plan already started with a reply that kept its go question open: "start" only closes that question.
        intake = store.updateIntake(intake.id,intake.revision,{messages:answeredQuestion(intake.messages)});
      } else if (continuing) {
        intake = store.continueIntakePlanning(intake.id,intake.revision,message,selected,backend??null);
      } else if (!intake.pending) {
        intake = store.requestIntakeMessage(intake.id, message, { revision: intake.revision, backend: backend ?? null, project:selected,
          ...(start||kept?{superagent:{key:`intake --as ${(superagentContext??delegatedOwner)!.actor.name}`,start:!kept}}:{}) });
      } else if (!intake.temporalProject || (intake.temporalBackend === undefined && !intake.temporalTurnInvocation)) {
        intake = store.updateIntake(intake.id, intake.revision, {
          temporalProject: intake.temporalProject ?? project,
          projectConfigFile: intake.projectConfigFile ?? project.configFile,
          ...(!intake.temporalTurnInvocation ? { temporalBackend: backend ?? null } : {}),
        });
      }
      ownerReply?.('reply',message);
      let result = intake;
      if(!intake.temporalAdmission){
        printError(`Planning turn retained as intake ${intake.id}.`);
        const {processTemporalConsoleTurn}=await import('./work/temporal-delegation.ts');
        result=await processTemporalConsoleTurn(store,state,intake.id,new AbortController().signal);
      }
      if(result.withdrawn)throw Error('This request was cancelled while it was being planned. Nothing was built, and there is nothing to answer.');
      // A start that nobody gave a word for needs what this identity's "proceed" would need, also when that ended while the plan was made.
      const starter=superagentContext??delegatedOwner;
      if(result.selfStarted&&result.start&&!result.temporalAdmission&&starter&&!mayStartItself(store,state,starter.actor,result,superagentContext?.scope)&&
        store.returnStart(result,`Plan settled, but it cannot start by itself: ${starter.actor.name} may not start work in this project any more. Start it as the owner.`))result=store.intake(result.id);
      const { temporalTurnInvocation: _invocation, ...visible } = result;
      const stateSuffix = stateOption !== undefined ? ` --state "${state}"` : '';
      // Text for the human at the terminal; --json returns the complete document on stdout instead.
      const trackerNotice=previous||retried?undefined:requestedIssueNotice(project,requestedIssue);
      const printReply = (reply: Parameters<typeof intakeReplyText>[0]) => {
        const document={...reply,...startNotice(reply,requestTitle(result)),...(trackerNotice?{trackerNotice}:{}),...(reachWarnings.length?{warnings:reachWarnings}:{})};
        const file = writeIntakeReply(state, document), failure = failedTurn(document);
        // A failed turn is an error: stderr and a non-zero exit, with the diagnostic document kept.
        if (failure) {
          if (jsonOutput) console.log(output().json(document,2));
          console.error(redactCredentials(intakeReplyText(document, file)));
          process.exitCode = 1;
          return;
        }
        console.log(jsonOutput ? output().json(document,2) : intakeReplyText(document, file));
      };
      const {planningCostHold,suggestedRaise}=await import('./runtime/invocation-cost.ts'),held=result.pending?planningCostHold(store,result):undefined;
      const paused=result.pending&&!held&&!store.runnerIsAlive()&&(await import('./work/factory-pause.ts')).readFactoryPause(state);
      if (paused) {
        const {pausedNote}=await import('./work/factory-pause.ts');
        printReply({ ...visible, need: { kind: 'paused', reason: pausedNote }, next: `crucible status --intake ${result.id}${stateSuffix}` });
      } else if (held) {
        const raise=suggestedRaise(store,result);
        printReply({ ...visible, need: { kind: 'cost-budget', reason: held, ...(raise?{suggestedAnswer:raise.say,why:raise.why,command:raise.command+(actingAs?` --as ${actingAs}`:'')+stateSuffix}:{}) },
          next: `crucible recheck --intake ${result.id}${actingAs?` --reason "<evidence>" --as ${actingAs}`:''}${stateSuffix}` });
      } else if (result.ready && result.start && !result.temporalAdmission) {
        // A settled brief the human asked to have built starts at once.
        const { delegateSelectedTemporalIntake } = await import('./work/temporal-delegation.ts');
        const receipt = await startPlan(store, result.id, () => delegateSelectedTemporalIntake(store, state, result.id, result.revision, yoloFlag));
        printReply({ ...visible, started: receipt, next: `crucible status --intake ${result.id}${stateSuffix}` });
      } else if(result.temporalAdmission){
        const {temporalConversationStatus}=await import('./work/temporal-assignment-status.ts');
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
    const { temporalConversationStatus } = await import('./work/temporal-assignment-status.ts');
    const address = process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
    const {superagentSees}=await import('./superagent/superagent-cli.ts');
    const conversations = await Promise.all((args[1] ? [store.intake(args[1])] : store.intakes())
      .filter(intake=>superagentSees(superagentContext,intake))
      // What other people wrote is no part of this conversation. The brief of its event gives it, marked as their words.
      .map(async ({remarks:_remarks,...intake}) => {
        const status = intake.temporalAdmission || (intake.pending && intake.temporalTurn)
          ? await temporalConversationStatus(store, intake.id, address, undefined, {readOnly}) : undefined;
        return { ...intake, status: status ?? store.goalStatus(intake.id) };
      }));
    console.log(output().json(args[1] ? conversations[0] : conversations,2));
  } else if (command === 'delegate') {
    const revision = Number(args[2]);
    const {delegateSelectedTemporalIntake}=await import('./work/temporal-delegation.ts');
    const actingAs=(superagentContext??delegatedOwner)?.actor.name;
    const reachWarnings=actingAs?await (await import('./superagent/superagent-start-reach.ts')).checkIdentityReach(state,actingAs):[];
    for(const line of jsonOutput?[]:reachWarnings)printError(output().text(line));
    const dispatchAsIs=options.has('dispatch-as-is'),delegate=()=>
      delegateSelectedTemporalIntake(store,state,args[1]!,revision,yoloFlag,dispatchAsIs,!superagentContext);
    // The owner's start (dashboard or terminal) answers the plan's planning hold (#38).
    const {ownerStartsPlan}=await import('./superagent/superagent-actions.ts');
    const delegated=await startPlan(store,args[1]!,()=>superagentContext?delegate():ownerStartsPlan(state,store,args[1]!,dispatchAsIs,delegate,ownerActor()));
    console.log(output().json(reachWarnings.length&&delegated&&typeof delegated==='object'&&!Array.isArray(delegated)?{...delegated,warnings:reachWarnings}:delegated,2));
  } else if (temporalIntakeCommand) {
    const intake = options.get('intake')!;
    const address = process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
    const { historyUnavailable, inspectTemporalIntake, missingHistory, requestTemporalControl, requestTemporalNarrowing, requestTemporalRecheck,
      statusReadbackUnavailable } = await import('./work/temporal-assignment-status.ts');
    if (command === 'run') {
      const { restoreTemporalWorker } = await import('./work/temporal-delegation.ts');
      const restored = await restoreTemporalWorker(store, state, intake);
      const {pausedNote,isPausedReceipt}=await import('./work/factory-pause.ts');
      // A settled plan whose start was never issued or ended has no worker to restore: run starts it from the same plan (public #64).
      const {unissuedStart}=await import('./work/intake-workflow.ts');
      const plan = store.intake(intake);
      // Only the owner, or an identity the owner delegated this project to, starts it: a superagent's default `restart` permission
      // restores the worker and nothing more, and a start grant answers the plan's planning event.
      const planProject=store.projects().find(item=>item.id===plan.project);
      if (restored === 'paused') {
        console.log(output().json({engine:'temporal',intake,worker:'paused',note:pausedNote},2));
      } else if (!superagentContext && unissuedStart(plan) && store.temporalRouteForIntake(intake)) {
        if (delegatedOwner) { if (!planProject) throw new Error(`The project of ${intake} is not registered, so the start cannot be checked against your owner authority.`); assertDelegatedProject(store, delegatedOwner.owner!, planProject); }
        const {delegateSelectedTemporalIntake}=await import('./work/temporal-delegation.ts');
        const reachWarnings=delegatedOwner?await (await import('./superagent/superagent-start-reach.ts')).checkIdentityReach(state,delegatedOwner.actor.name):[];
        if(!jsonOutput)for(const line of reachWarnings)printError(output().text(line));
        try {
          const started = await startPlan(store, intake, () => delegateSelectedTemporalIntake(store, state, intake, plan.revision, yoloFlag, false, !delegatedOwner));
          console.log(output().json({engine:'temporal',intake,worker:isPausedReceipt(started)?'paused':'ready',started,...(reachWarnings.length?{warnings:reachWarnings}:{})},2));
        } catch (error) {
          // A plan that came back with a question is not started by the same command again.
          if (error instanceof (await import('./work/goal-dependencies.ts')).PlanReturned) throw error;
          throw new Error(`${error instanceof Error ? error.message : String(error)}\nThe start was not issued. Once the cause is fixed, run crucible run --intake ${intake} again, or crucible delegate ${intake} ${store.intake(intake).revision}.`);
        }
      } else if (!restored) {
        throw new Error('Worker recovery needs a retained intake admission or issued planning turn on the selected Temporal route. A settled plan that has not started is started with crucible delegate <intake-id> <revision>; discard a draft that cannot start and send the request again.');
      } else {
        // A worker brings nothing back that has ended (#1131). An unreachable Temporal is no answer to that.
        const {observeCleanupGoal}=await import('./work/temporal-assignment-status.ts');
        const goal=await observeCleanupGoal(store,store.intake(intake)).catch(()=>undefined);
        if(goal&&!goal.active)throw new Error(`This request ${goal.cancelled?'was cancelled':'ended'}${goal.closedAt?` at ${new Date(goal.closedAt).toISOString().slice(0,16).replace('T',' ')} UTC`:''}, so nothing runs again. Send it as a new request: crucible intake <project.json> <message.txt>`);
        // A superagent's run restores the worker only: say so when this plan's start still needs issuing.
        const startNote = superagentContext && unissuedStart(plan) ? {note:`The worker is restored, but the start was not issued. The owner starts it with crucible run --intake ${intake}, or answer the planning event with the start answer (crucible superagent answer ... start).`} : {};
        console.log(output().json({engine:'temporal',intake,worker:'ready',...startNote},2));
      }
    } else if (command === 'status' && store.intake(intake).withdrawn) {
      const {withdrawn,...ended}=store.intake(intake);
      console.log(output().json({title:requestTitle(ended),result:`Cancelled${calledOffBy(withdrawn!.by??'owner')} at ${withdrawn!.at}, before any work began. Nothing was built.`,...withdrawn!.why?{reason:withdrawn!.why}:{},status:'CANCELLED'},2));
    } else if (command === 'status') {
      const {noWorkerLines}=await import('./runtime/worker-supervision.ts');
      const {TemporalConnectionError}=await import('./work/temporal-rpc.ts');
      let goalRunning: boolean | undefined;
      let unreachable: string | undefined;
      const status = await inspectTemporalIntake(store, intake, address, args[3], {
        readOnly, onGoalRunning: running => { goalRunning = running; },
      }).catch(error => {
        const historyMissing = missingHistory(error);
        if (!historyMissing && (store.runnerIsAlive() || !statusReadbackUnavailable(error))) throw error;
        if (error instanceof TemporalConnectionError) unreachable = error.address;
        const retained = store.intake(intake).temporalAdmission ?? store.intake(intake).temporalTurn;
        return { engine: 'temporal', workflowId: retained?.workflowId, runId: retained?.runId,
          ...(historyMissing ? historyUnavailable(store, intake) : { status: 'UNAVAILABLE', goal: store.goalStatus(intake) }) };
      });
      const {control,...details}='control' in status?status:{...status,control:undefined};
      const {controlRevision,revision:_appliedRevision,...controlState}=control??{};
      const receipts='outcomeReceipts' in details?details.outcomeReceipts as GoalOutcomeReceipt[]|undefined:undefined;
      const finished=args[3]===undefined&&receipts?deliveredResult(receipts,store.tickets(intake).map(({outcome,settlement})=>({outcome,commit:settlement?.commit}))):undefined;
      const {pageWords,statusTroubles}=await import('./dashboard/dashboard-troubles.ts');
      const page=pageWords(state)[intake],delivered=deliveredSubjects(store,store.intake(intake),receipts,args[3]);
      const pullRequest=shownPullRequest(store,store.intake(intake),!!finished?.result,receipts);
      const chosen=chosenForYou(store.intake(intake),store.tickets(intake).filter(ticket=>args[3]===undefined||ticket.outcome===args[3]));
      const report=output().json({...statusTroubles(state,troubleSight),title:requestTitle(store.intake(intake)),...(page?{page}:{}),...(finished?{result:finished.result}:{}),...(delivered.length?{delivered}:{}),...(pullRequest?{pullRequest}:{}),...(chosen.length?{chosenForYou:chosen}:{}),...details,...(finished?{outcomeReceipts:finished.outcomeReceipts}:{}),orchestrator:goalOrchestrator,...(control?{controlRevision,control:controlState}:{}),release:activeRelease(state),...(jsonOutput?{cost:invocationSpendReport(state,store,[store.intake(intake)],!!(superagentContext?.scope?.project||superagentContext?.scope?.goal)),remoteWriterRequests:remoteWriterStatus(intake)}:{})},2);
      if (unreachable) {
        printError(`Temporal is not reachable at ${unreachable}. Showing the last recorded state. Restore the Temporal connection first.`);
        console.log(report);
      }
      if (goalRunning ?? ['RUNNING', 'UNAVAILABLE'].includes(status.status)) {
        const {lastWorkerExit,workerEvents}=await import('./runtime/worker-log.ts');
        const lastExit=lastWorkerExit(workerEvents(state));
        if (!store.runnerIsAlive()) for (const line of noWorkerLines(state,intake,lastExit,!!unreachable)) printError(line);
        else if (lastExit) printError(lastExit);
      }
      if (!unreachable) console.log(report);
    } else if (command === 'cancel') {
      const dependents=options.get('dependents');
      if(dependents!==undefined&&dependents!=='build'&&dependents!=='cancel')throw Error('--dependents takes build (build the waiting tickets without this one) or cancel (cancel them too).');
      if(dependents&&!args[3])throw Error('--dependents belongs to one ticket: name its outcome. Cancelling a goal cancels all its open tickets.');
      const by=(superagentContext??delegatedOwner)?.actor.name??'owner';
      // The decision is on the dashboard as soon as it counts, not only once every tracker item has its comment (portal fault 305).
      let told=false;
      const tell=async()=>{if(!told){told=true;await calledOff(store.intake(intake),args[3]);}};
      // One line on the ticket's page, without what looks like a credential.
      const why=maskCredentials(options.get('reason')?.replace(/\s+/g,' ').trim()??'',process.env).slice(0,500)||undefined;
      const result=await requestTemporalControl(store,intake,address,{kind:'cancel',outcome:args[3],dependents,by,why},undefined,tell);
      const ended=!!result&&typeof result==='object'&&'status' in result&&result.status==='already-ended';
      if(!ended)await tell();
      console.log(output().json(ended||!result||typeof result!=='object'?result:{...result,message:`Cancelled${calledOffBy(by)}.`},2));
    } else if (command === 'retry') {
      const {retryStoppedTicket}=await import('./superagent/owner-ways.ts');
      sayDone(await retryStoppedTicket(state,store,intake,args[3]!,address));
    } else if (command === 'narrow') {
      console.log(output().json(await requestTemporalNarrowing(store,intake,address,args[3]!),2));
    } else if (command === 'revoke') {
      // The owner's Override on a decided ticket: the decision is revoked and the ticket asks how to continue (#76).
      const {requestTemporalAnswer}=await import('./work/temporal-assignment-status.ts'),{auditSuperagentCommand}=await import('./superagent/superagent-actions.ts');
      const applied=await requestTemporalAnswer(store,intake,address,args[3],{decision:args[4]!},
        (action,decision)=>auditSuperagentCommand(state,ownerActor(),action,undefined,decision,'ok',delegatedOwner?'owner':undefined));
      console.log(output().json({intake,outcome:args[3],decision:args[4],status:applied==='override'?'revoked':applied},2));
    } else if(command==='recheck'){
      const outcome=args[3];
      if(superagentContext){
        const event=options.get('event');
        if(!event){
          // The recheck permission covers a held ticket whether or not a watcher event was enrolled for this identity (public #56).
          const {superagentText}=await import('./superagent/superagent-actions.ts'),{WatchQueue}=await import('./superagent/watch-queue.ts');
          const reason=superagentText(options.get('reason'),'The reason (--reason <text>)',superagentContext.token);
          const queue=new WatchQueue(state,{busyMs:750});
          let result:Awaited<ReturnType<typeof requestTemporalRecheck>>|undefined;
          try{
            // An open hold event for this ticket is settled through the fenced decision path, so another identity's live claim or
            // pending decision refuses this command, naming the claimant. Without an event the direct path stands.
            const held=queue.superagents.ownerEvent(intake,outcome,undefined,outcome?'ticket':'final-review');
            if(!held){
              const {neitherPassageChanges}=await import('./superagent/superagent-start.ts');
              result=await requestTemporalRecheck(store,intake,address,outcome,undefined,
                neitherPassageChanges(queue.superagents,superagentContext.actor,{project:store.intake(intake).project,goal:intake,outcome}));
              console.log(output().json({...result,intake,outcome},2));
              queue.superagents.record({superagent:superagentContext.actor.name,action:'recheck',decision:'Re-check the same candidate.',reason,
                goal:intake,outcome,result:result.status==='not-applicable'?'failed':'ok'});
            }else{
              const {superagentRecheck}=await import('./superagent/superagent-cli.ts'),actor=superagentContext.actor;
              // The permission and scope check already passed: enrol the caller even if the hold predates its registration.
              queue.superagents.enrolHold(held,actor);
              queue.superagents.claim(held,actor);
              try{
                console.log(output().json(await superagentRecheck(queue,state,held,superagentContext,reason)));
                // The same audit entry as the direct path, so the log names the goal, ticket and reason either way.
                queue.superagents.record({superagent:actor.name,event:held,action:'recheck',decision:'Re-check the same candidate.',reason,
                  goal:intake,outcome,result:'ok'});
              }catch(error){
                // Only a refusal (or an error before the decision was recorded) leaves nothing in flight; a failure while it was being applied keeps the fence.
                const {recordedDecisionFailures}=await import('./superagent/superagent-actions.ts');
                if(!(error&&typeof error==='object'&&recordedDecisionFailures.has(error))){
                  const work=queue.superagents.event(held,actor).work;
                  if(work?.claim_name===actor.name&&work.claim_run===actor.run&&work.handled==null)queue.superagents.release(held,actor);
                }
                throw error;
              }
            }
          }finally{queue.close();}
          if(result?.status==='not-applicable'){printError(output().text(result.reason));process.exitCode=1;}
        }else{
        const {WatchQueue}=await import('./superagent/watch-queue.ts'),{superagentRecheck}=await import('./superagent/superagent-cli.ts');
        const queue=new WatchQueue(state,{busyMs:750});
        try{
          const target=queue.superagents.event(event,superagentContext.actor);
          // The event names its own ticket, so the command need not (portal fault 418).
          if(target.event.goal!==intake||outcome!==undefined&&target.outcome!==outcome)throw Error('The event does not match the selected intake and outcome.');
          console.log(output().json(await superagentRecheck(queue,state,event,superagentContext,options.get('reason'))));
        }finally{queue.close();}
        }
      }else{
        const {recordOwnerHold}=await import('./superagent/superagent-actions.ts');
        const record=recordOwnerHold(state,intake,outcome,undefined,outcome?'ticket':'final-review',ownerActor());
        const result=await requestTemporalRecheck(store,intake,address,outcome);
        console.log(output().json({...result,intake,outcome},2));
        if(result.status==='not-applicable'){
          printError(output().text(result.reason));
          process.exitCode=1;
        }else if(result.status==='recheck-requested')record('recheck','kind' in result?'Re-check the cost budget.':'Re-check the same candidate.',options.get('reason'));
      }
    } else {
      const expectedRevision = Number(args[3]);
      const updateId = args[4];
      if (!updateId?.trim()) {
        throw new Error('Temporal control needs the current control revision and a stable request ID');
      }
      const control = command === 'amend'
        ? { kind: 'amend' as const, expectedRevision, updateId, instruction: readFileSync(args[5]!, 'utf8'), outcome: args[6] }
        : { kind: command as 'pause'|'resume', expectedRevision, updateId, outcome: args[5] };
      const {recordOwnerHold}=await import('./superagent/superagent-actions.ts');
      const record=control.kind==='amend'?recordOwnerHold(state,intake,control.outcome,undefined,'ticket',ownerActor()):undefined;
      console.log(output().json(await requestTemporalControl(store,intake,address,control),2));
      // The page of a paused goal says who paused it and since when.
      if(control.kind!=='amend'&&!control.outcome)(await import('./work/factory-pause.ts')).noteGoalPause(state,intake,control.kind==='pause'?(superagentContext??delegatedOwner)?.actor.name??'owner':undefined);
      if(control.kind==='amend')record?.('amend',control.instruction,undefined);
    }
  } else if (command === 'continue-dependants') {
    // The owner's Continue on Needs you: the retained plan of a delivered rerun's dependent tickets starts with their original briefs (#76).
    const {continueDependants}=await import('./superagent/owner-ways.ts');
    sayDone(await continueDependants(state,store,args[1]!,ownerActor(),yoloFlag));
  } else if (command === 'discard' || command === 'dismiss') {
    const result=await retireIntake(store,store.intake(args[1]!),command,(superagentContext??delegatedOwner)?.actor.name??'owner');
    if(!result.ok)throw Error(result.message);
    sayDone(result.message);
    await calledOff(store.intake(args[1]!));
  } else if (command === 'status') {
    const { activeWorkerIntake,temporalConversationStatus } = await import('./work/temporal-assignment-status.ts');
    const {superagentSees}=await import('./superagent/superagent-cli.ts');
    if(!store.runnerIsAlive()){
      const intake=await activeWorkerIntake(store).catch(error=>{
        printError(`Could not confirm active work. ${String(error)}`);
      });
      if(intake &&superagentSees(superagentContext,store.intake(intake))&&!store.runnerIsAlive()){
        const {noWorkerLines,restartStatus}=await import('./runtime/worker-supervision.ts');
        const {lastWorkerExit,workerEvents}=await import('./runtime/worker-log.ts');
        const events=workerEvents(state);
        const recovery=restartStatus(events);
        if(recovery) printError(recovery);
        for(const line of noWorkerLines(state,intake,lastWorkerExit(events)))printError(line);
      }
    }
    const address = process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
    const seen=store.intakes().filter(intake=>superagentSees(superagentContext,intake));
    // A request discarded before it started is gone for the owner, so it is not listed as if it still waited.
    const visible=seen.filter(intake=>!intake.dashboardDismissedAt||intake.temporalAdmission);
    const listed=await Promise.all(visible.map(async intake => ({ intake: intake.id, title: requestTitle(intake), project: intake.project,
      ...(intake.release?{release:intake.release}:{}),orchestrator:goalOrchestrator,
      status: intake.temporalAdmission || (intake.pending && intake.temporalTurn)
        ? await temporalConversationStatus(store,intake.id,address,undefined,{readOnly}) : store.goalStatus(intake.id) })));
    const subjects=deliveredSubjectsOf(store,listed.map((goal,index)=>({intake:visible[index]!,
      receipts:(goal.status as {outcomeReceipts?:GoalOutcomeReceipt[]}|undefined)?.outcomeReceipts})));
    const {pageWords,statusTroubles}=await import('./dashboard/dashboard-troubles.ts'),page=pageWords(state);
    const goals=listed.map(goal=>({...goal,...page[goal.intake]?{page:page[goal.intake]}:{},...subjects.has(goal.intake)?{delivered:subjects.get(goal.intake)}:{}}));
    console.log(output().json({...statusTroubles(state,troubleSight),release:activeRelease(state),goals,...(jsonOutput?{cost:invocationSpendReport(state,store,seen,!!(superagentContext?.scope?.project||superagentContext?.scope?.goal)),remoteWriterRequests:remoteWriterStatus()}:{})},2));
  } else if (command === 'cleanup') {
    const project = args[1] ? loadProject(resolve(args[1]),undefined,state) : await prepareProject(process.cwd(), store);
    const { cleanupProjectWorktrees, formatCleanupResults } = await import('./work/worktree-cleanup.ts');
    console.log(formatCleanupResults(await cleanupProjectWorktrees(store, state, project)));
    if (project.codebaseMemory !== false) {
      const { pruneOrphanCodebaseMemory } = await import('./work/worktree-cleanup.ts');
      const pruned = await pruneOrphanCodebaseMemory(state, message => console.warn(message));
      if (pruned.length) console.log(`Removed ${pruned.length} orphaned Codebase Memory graph${pruned.length === 1 ? '' : 's'}.`);
    }
  } else if (command === 'release') {
    // Frees the repository from this state so another state folder can use it; refuses while work is unfinished.
    const project = loadProject(resolve(args[1] ?? projectFileName(process.cwd())),undefined,state);
    const { releaseRepository } = await import('./work/repository-release.ts');
    const result = await releaseRepository(store, project);
    console.log(result.reason);
    if (!result.released) process.exitCode = 1;
  } else if (command === 'submit') {
    const file=resolve(args[1]!);
    const text=readFileSync(args[2]!, 'utf8');
    let brief;
    try {brief=JSON.parse(text);}
    catch(error){
      if(superagentContext)throw new SuperagentStartRefused('Use a valid brief JSON file.');
      throw error;
    }
    if(superagentContext)assertSuperagentStartText(state,superagentContext.token,JSON.stringify(brief));
    if (!brief || typeof brief.outcome !== 'string' || !brief.outcome.trim()
      || !Array.isArray(brief.acceptance) || !brief.acceptance.length
      || brief.acceptance.some((item: unknown) => typeof item !== 'string' || !item.trim())) {
      throw new Error('A brief needs an outcome and observable acceptance');
    }
    const dependencies = brief.dependencies ?? [];
    if (!Array.isArray(dependencies)) throw new Error('Dependencies must be job IDs');
    const start=superagentContext?await captureSuperagentStart(store,state,superagentContext.actor,file):undefined;
    const project=start?.project??loadProject(file,undefined,state);
    if(delegatedOwner)assertDelegatedProject(store,delegatedOwner.owner!,project);
    const actingAs=(superagentContext??delegatedOwner)?.actor.name;
    const reachWarnings=actingAs?await (await import('./superagent/superagent-start-reach.ts')).checkIdentityReach(state,actingAs):[];
    if(reachWarnings.length&&!jsonOutput)for(const line of reachWarnings)printError(output().text(line));
    const stillNew=await refuseRepeatedRequest(project,brief.outcome,start);
    ensureTemporalRoute(store, project);
    {
      if (dependencies.length) throw new Error('Temporal submissions need a brief without legacy job dependencies');
      const selected=await deliveryProject(store,project,branch);
      let intake;
      try{
        await new GitDelivery().target(selected);
        if (!store.temporalRouteForRepository(project.repo)) throw new Error('The Temporal repository route changed during submission');
        const capturedBrief={outcome:brief.outcome,acceptance:brief.acceptance,dependencies,effect:brief.effect};
        const requestedIssue=issueOption===undefined?undefined:await resolveRequestedIssue(project,issueOption);
        await refuseHeldTicket(project,brief.outcome,requestedIssue?.tracker?requestedIssue.url:undefined);
        intake = start ? retainSuperagentStart(store,state,{...start,project:selected},brief.outcome,capturedBrief,requestedIssue,stillNew)
          : store.createIntake(project.id,brief.outcome,{brief:capturedBrief,project:selected,requestedIssue,stillNew});
      }catch(error){await discardCreatedDelivery(store,selected);throw error;}
      retainCreatedDelivery(selected);
      intake = wantPullRequest(intake);
      const { delegateSelectedTemporalIntake } = await import('./work/temporal-delegation.ts');
      try {
        const receipt = await startPlan(store, intake.id, () => delegateSelectedTemporalIntake(store, state, intake.id, intake.revision, yoloFlag));
        const trackerNotice=requestedIssueNotice(project,intake.requestedIssue);
        console.log(output().json({intake:intake.id,...(trackerNotice?{trackerNotice}:{}),...(selected.delivery?{deliveryBranch:selected.target}:{}),...receipt,...(reachWarnings.length?{warnings:reachWarnings}:{})},2));
      } catch (error) {
        const retained = store.intake(intake.id);
        printError(`Submission retained as intake ${retained.id}, revision ${retained.revision}.`);
        throw error;
      }
    }
  } else {
    throw new Error('No handler for '+command);
  }
  const acted=superagentContext??delegatedOwner;
  if(acted)(await import('./superagent/superagent-actions.ts')).noteChatCommand(state,acted.actor.name,commandName,args,options.get('intake'),
    process.exitCode?'failed':'succeeded');
} catch (error) {
  const audited=superagentContext??delegatedOwner;
  if(audited){
    (await import('./superagent/superagent-actions.ts')).noteChatCommand(state,audited.actor.name,commandName,args,options.get('intake'),'failed');
    const {auditError}=await import('./superagent/superagent-cli.ts');
    const message=auditError(error,audited.token);
    const {auditSuperagentCommand}=await import('./superagent/superagent-actions.ts');
    auditSuperagentCommand(state,audited.actor.name,commandName,options.get('event'),message,
      error instanceof SuperagentStartRefused?'refused':'failed',delegatedOwner?'owner':undefined);
    printError(output().text(message));
  }else printError(String(error));
  process.exitCode = 1;
} finally {
  store.close();
  const wakeExit=await ownerWakeExit(0,superagentContext?state:undefined);
  if(wakeExit)process.exitCode ||= wakeExit;
}
