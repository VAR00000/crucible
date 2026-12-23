#!/usr/bin/env node
import './platform/local-app-data.ts';
import {invocationSpendReport} from './runtime/invocation-cost.ts';
import {openOnDesktop} from './platform/desktop-browser.ts';
import {installedGit} from './platform/windows-long-paths.ts';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync,mkdirSync, readFileSync,statSync,writeFileSync } from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { FactoryStore } from './store.ts';
import { GitDelivery } from './project/git.ts';
import {deliveryProject,discardCreatedDelivery,retainCreatedDelivery} from './project/delivery-branch.ts';
import { loadProject, projectFileName, type Project } from './project/project.ts';
import {samePath} from './platform/path-identity.ts';
import { attachOrchestrator, callerCoreTerminal } from './agents/chat.ts';
import {chat} from './frontend/console-chat.ts';
import { ensureTemporalRoute } from './project/temporal-route.ts';
import { prepareProject, repositoryOrchestrator, repositoryState, rememberState } from './project/startup.ts';
import {watchWorker} from './runtime/worker-watch.ts';
import {openWorkerView} from './agents/herdr-view.ts';
import {failedTurn,intakeReplyText,writeIntakeReply} from './work/intake-output.ts';
import {requestedIssueLine,requestedIssueNotice,resolveRequestedIssue} from './project/tracker.ts';
import {answeredQuestion,goAfterStart,openIntakeQuestion,retireIntake,retryOrigin} from './work/intake-workflow.ts';
import {isStartWord} from './state/intake-question.ts';
import {activeRelease,formatVersion,installationRelease,installedCommit,readPackageVersion} from './platform/release.ts';
import {formatWhatsNew,fragmentNotes,precedingCommit,precedingVersion,readChangelog,releaseNotes,withFragmentNotes} from './install/changelog.ts';
import {releaseVersion} from './contracts/release-version.ts';
import {nativeChat} from './frontend/native-frontend.ts';
import {nativeChildEnvironment} from './platform/native-launch-environment.ts';
import {describeBackendConfiguration,projectBackendLayer,readBackendConfiguration,sameBackendBinding,sameBackendSelection,startupProjectFile,type BackendConfiguration} from './agents/backend-config.ts';
import {installationSelfTarget} from './platform/self-target.ts';
import {retainedIntakeBackend} from './agents/backend-startup.ts';
import {configureStartupBackend,prepareStartupBackend} from './work/startup-backend.ts';
import {launchOptions} from './agents/launch-options.ts';
import {resolvePermissions} from './guard/permissions.ts';
import {splitList} from './platform/option-list.ts';
import {watchKinds} from './superagent/watch-events.ts';
import {superagentPermissions} from './superagent/superagent-queue.ts';
import {checkAndNotifySkillFreshness,launchSkillFreshnessCheck,shouldStartSkillFreshnessCheck} from './superagent/skill-freshness.ts';
import {factoryHome,stateOverride} from './platform/state-home.ts';
import {dashboardPreview} from './platform/dashboard-auth.ts';
import {startupStateHome} from './install/state-migration.ts';
import {windowsLongPathWarning} from './platform/windows-long-paths.ts';
import {assertRecoveredWorker,lockOrchestratorStartup,matchingOrchestrator,openOrchestrator,startupWorkerPath,validateOrchestratorLaunch,type OrchestratorLaunch} from './work/orchestrator-startup.ts';
import {applyInstallationEnvironment, distributionRoot, readInstallation, registerInstallationState,
  type Installation} from './platform/installation-profile.ts';

import {watchCommand,type WatchCommand} from './superagent/watch-cli.ts';
import {connectedChatBlocking,drainOwnerWakes,isConnectedSuperagentChat,readRemoteWriterRequests,superagentInstalled,WatchQueue,type ChatMatch} from './superagent/watch-queue.ts';
import type {RemoteWriterReport} from './agents/remote-writer.ts';
import {leaseKinds,type LeaseKind} from './runtime/machine-leases.ts';
import {machineLeasesEnabled} from './runtime/machine-lease-settings.ts';
import type {LeaseCommand} from './runtime/lease-cli.ts';
import type {SuperagentInvocation} from './superagent/superagent-cli.ts';
import {SuperagentTokenPathError} from './superagent/superagent-queue.ts';
import {assertSuperagentStartText,captureSuperagentStart,planOnlyRefusal,retainSuperagentStart,SuperagentStartRefused} from './superagent/superagent-start.ts';
import {chatCliAncestors,inSuperagentWake} from './platform/windows-job.ts';
import {chatMarked,chatSessionIds} from './contracts/chat-cli.ts';
import {redactCredentials,reportOutput} from './platform/report-output.ts';

interface CommandSyntax {
  usage: string;
  operands?: [min: number, max: number];
  options?: string[];
  requires?: string;
  installer?: true;
  internal?: true;
}
const permissions = ['yolo','no-yolo'];
const permissionUsage = ' [--yolo | --no-yolo]';
const superagentUsage=' [--as <name>]';
const wakeLimitOptions=['min-interval-seconds','runs-per-hour','runs-per-day','max-run-seconds'];
const wakeLimitUsage=' [--min-interval-seconds <seconds>] [--runs-per-hour <count>] [--runs-per-day <count>] [--max-run-seconds <seconds>]';
const jsonUsage=' [--json]';
const commands: Record<string, CommandSyntax> = {
  chat: {usage: ' [project.json] [intake-id] [--plain | --native]'+permissionUsage,
    operands: [0,2], options: ['plain','native','internal-foreground',...permissions]},
  init: {usage: ' [directory] [--id <id>] [--check "<name>=<command line>"]... [--backend-cli <cli>] [--model <model>] [--reasoning <effort>] [--github [owner/name]] [--private | --public] [--force] [--yes] [--dry-run] [--json]'+permissionUsage,
    operands: [0,1], options: ['id','check','backend-cli','model','reasoning','github','private','public','force','yes','dry-run','json',...permissions]},
  intake: {usage: ' <project.json> <message.txt> [intake-id] [--delivery-branch <branch>] [--issue <id or URL>] [--json]'+permissionUsage+superagentUsage, operands: [2,3], options: ['json','retry-from','retry-report','delivery-branch','issue',...permissions]},
  send: {usage: ' <intake-id> [<session-id> <request-uuid>] <message.txt> [--request <uuid>] [--reason <text>]'+superagentUsage, operands: [2,4], options: ['reason','request']},
  conversation: {usage: ' [intake-id]'+superagentUsage, operands: [0,1]},
  delegate: {usage: ' <intake-id> <revision> [--dispatch-as-is]'+permissionUsage, operands: [2,2], options: [...permissions,'dispatch-as-is']},
  submit: {usage: ' <project.json> <brief.json> [--delivery-branch <branch>] [--issue <id or URL>]'+permissionUsage+superagentUsage, operands: [2,2], options: ['delivery-branch','issue',...permissions]},
  status: {usage: ' [--intake <intake-id> [outcome]]'+superagentUsage, operands: [0,1], options: ['intake','json']},
  'backfill-acceptance': {usage: ' [--apply]', options: ['apply']},
  version: {usage: ' [--json]', options: ['json']},
  '--version': {usage: ' [--json]', options: ['json']},
  whatsnew: {usage: ' [--since <version>] [--json]', options: ['since','json']},
  discard: {usage: ' <intake-id>', operands: [1,1]},
  dismiss: {usage: ' <intake-id>', operands: [1,1]},
  land: {usage: ' <goal> (<base>..<tip> | --in-progress) [--outcome <key>]'+superagentUsage,operands:[1,2],options:['in-progress','outcome']},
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
  open: {usage: ' <intake-id>', operands: [1,1]},
  config: {usage: ' [project.json] [--json]'+permissionUsage, operands: [0,1], options: ['json',...permissions]},
  cleanup: {usage: ' [--scratch | <project.json>]', options: ['scratch'], operands: [0,1]},
  release: {usage: ' [project.json]', operands: [0,1]},
  'promote-lesson': {usage: ' [project.json] <line-or-text>', operands: [1,2]},
  run: {usage: ' --intake <intake-id> [--event <id> --reason <text>]'+superagentUsage, options: ['intake','event','reason'], requires: 'intake'},
  pause: {usage: ' --intake <intake-id> <revision> <request-id> [outcome]\n       crucible pause [--timeout <seconds>] [--state <directory>]...   (the whole Factory: the owner, or --as <name> with owner authority for all projects)', operands: [2,3], options: ['intake'], requires: 'intake'},
  resume: {usage: ' --intake <intake-id> <revision> <request-id> [outcome]\n       crucible resume [--state <directory>]...   (the whole Factory: the owner, or --as <name> with owner authority for all projects)', operands: [2,3], options: ['intake'], requires: 'intake'},
  cancel: {usage: ' --intake <intake-id> [outcome]', operands: [0,1], options: ['intake'], requires: 'intake'},
  amend: {usage: ' --intake <intake-id> <revision> <request-id> <message.txt> [outcome]', operands: [3,4], options: ['intake'], requires: 'intake'},
  recheck: {usage: ' --intake <intake-id> [<outcome>] [--event <id> --reason <text>]'+superagentUsage, operands: [0,1], options: ['intake','event','reason'], requires: 'intake'},
  retry: {usage: ' --intake <intake-id> <outcome>', operands: [1,1], options: ['intake'], requires: 'intake'},
  narrow: {usage: ' --intake <intake-id> <outcome>', operands: [1,1], options: ['intake'], requires: 'intake'},
  revoke: {usage: ' --intake <intake-id> <outcome> <decision-id>'+superagentUsage, operands: [2,2], options: ['intake'], requires: 'intake'},
  'continue-dependants': {usage: ' <intake-id>'+superagentUsage, operands: [1,1]},
  watch: {usage: ' <job-id> [--once]', operands: [1,1], options: ['once']},
  'watch register': {usage: ' --name <name> [--project <id>] [--goal <id>] [--events <a,b>] [--wake <method>] [--command "<cmd>" [--log-output] | --webhook <url> --secret-file <path>] [--yes]',
    options: ['name','project','goal','events','wake','command','webhook','secret-file','log-output','yes'], requires: 'name'},
  'watch list': {usage: ' [--name <name> --progress]'+superagentUsage, options: ['name','progress']},
  'watch unregister': {usage: ' --name <name>', options: ['name'], requires: 'name'},
  'watch wait': {usage: ' --name <name> [--timeout <seconds>] [--no-detector-check]'+superagentUsage, options: ['name','timeout','no-detector-check'], requires: 'name'},
  'watch ack': {usage: ' [--name <name>] <event-id-or-hold>'+superagentUsage, operands: [1,1], options: ['name']},
  'notify test': {usage: ' [--json]', options: ['json']},
  'notify escalate': {usage: ' <event-id>'+superagentUsage+' [--reason <text>] [--json]', operands: [1,1], options: ['reason','json']},
  'notify handled': {usage: ' <event-id>'+superagentUsage+' [--reason <text>] [--json]', operands: [1,1], options: ['reason','json']},
  'lease acquire': {usage: ' --kind <suite|scenario|browser|agent|build> [--exclusive] [--urgent] [--max-wait <seconds>] [--max-duration <seconds>] [--owner-pid <pid>] [--json]',
    options: ['kind','exclusive','urgent','max-wait','max-duration','owner-pid','json'], requires:'kind'},
  'lease release': {usage: ' <id> [--owner-pid <pid> | --stale] [--json]', operands:[1,1], options:['owner-pid','stale','json']},
  'lease run': {usage: ' --kind <suite|scenario|browser|agent|build> [--exclusive] [--urgent] [--max-wait <seconds>] -- <command> [args...]',
    options: ['kind','exclusive','urgent','max-wait'], requires:'kind'},
  'lease list': {usage: ' [--json]', options:['json']},
  'superagent install': {usage:' <name> --tool <codex|claude|copilot> [--project <id>] [--goal <id>] [--events <a,b>] [--daily-check] [--keep-skill] '+
    '[--pickup-seconds <seconds>] [--handling-seconds <seconds>] [--listening-seconds <seconds>] [--lease-seconds <seconds>]'+
    ' [--launcher <auto|absolute executable> [--launcher-cwd <directory>] [--launcher-protocol]]'+wakeLimitUsage+jsonUsage,
    operands:[1,1],requires:'tool',options:['tool','project','goal','events','daily-check','keep-skill','pickup-seconds','handling-seconds','listening-seconds','lease-seconds',
      'launcher','launcher-cwd','launcher-protocol',...wakeLimitOptions,'json']},
  'superagent refresh-skill': {usage:' --tool <codex|claude|copilot>'+jsonUsage,requires:'tool',options:['tool','json']},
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
  // With --as and no name it prints the catch-up digest (read-only); with a name it resumes that listener.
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
  'setup checks add': {usage:' <name> [--project <project>] -- <command> [args...]',operands:[1,1],options:['project']},
  'setup coverage': {usage:' --report <path> [--min-lines <percent>] [--min-branches <percent>] [--baseline <file>] [--project <project>] -- <command> [args...]',
    requires:'report',options:['report','min-lines','min-branches','baseline','project']},
  'setup budget': {usage:' [--goal <tokens|usd:amount>] [--day <tokens|usd:amount>] [--project <project>]',options:['goal','day','project']},
  'setup decline': {usage:' <stage> [--project <project>]',operands:[1,1],options:['project']},
  'setup tracker none': {usage:' [--project <project>]',options:['project']},
  'setup tracker scope': {usage:' <parent:<id>|area:<path>|tag:<tag>|query:<id>|infer> [--project <project>]',operands:[1,1],options:['project']},
  'setup intake': {usage:' <suggest|auto|skip> [--project <project>]',operands:[1,1],options:['project']},
  'setup sync': {usage:' [--project <project>]',options:['project']},
  'setup status': {usage:' [<project>] [--verify-checks]'+jsonUsage,operands:[0,1],options:['json','verify-checks']},
  setup: {usage: ' [--install <checkout>] [--yes | --answers <file>] [--dry-run] [--use-existing | --separate]',
    options: ['install','yes','answers','dry-run','use-existing','separate'], installer: true},
  doctor: {usage: ' [--install <checkout>] [--offline | [--deep] [--fix]] [--json]', options: ['install','offline','deep','fix','json'], installer: true},
  update: {usage: ' [<version>] [--channel canary|stable] [--check | --dry-run | --list-states] [--verbose] [--json] [--install <checkout>] [--state <directory>]...',
    operands: [0,1], options: ['install','state','list-states','channel','check','dry-run','json','verbose'], installer: true},
  uninstall: {usage: ' [--install <checkout>] [--state <directory>]... [--stop-only]',
    options: ['install','state','stop-only'], installer: true},
  'skill-freshness-check': {usage: '', internal: true},
};
const valueOptions = new Set(['words','state','delivery-branch','issue','internal-foreground','request','id','check','backend-cli','model','reasoning','origin','intake','retry-from','retry-report',
  'name','project','goal','day','events','wake','command','webhook','secret-file','timeout','install','answers','channel','since',
  'kind','max-wait','max-duration','owner-pid','until-goal','until',
  'as','confirm','remove-identity','session','url','commit','branch','patch','tool','grant','revoke','cron','at','note','reason','event','outcome','pickup-seconds','handling-seconds','listening-seconds','lease-seconds',
  'launcher','launcher-cwd','report','min-lines','min-branches','baseline',...wakeLimitOptions]);
/** List options and the names they accept. PowerShell forwards an unquoted `a,b` as "a b" or separate arguments (public #44), so the words after the option that are all names of its list belong to it. */
const listOptions:Readonly<Record<string,readonly string[]>> = {events:watchKinds,grant:superagentPermissions,revoke:superagentPermissions};
const exclusiveOptions = [
  ['plain','native'], permissions, ['private','public'], ['no-open','origin','revoke'], ['origin','revoke','ensure'],
  ['yes','answers'], ['use-existing','separate'], ['command','webhook'],['cron','at'],['owner-pid','stale'],
];

function showUsage(command?: string, error?: string): never {
  const lines = Object.entries(commands).flatMap(([name,spec]) => {
    if (command ? name!==command&&!name.startsWith(command+' ') : spec.internal) return [];
    const state = command&&!spec.installer&&!name.startsWith('lease ') ? ' [--state <directory>]' : '';
    const syntax=name==='setup checks add'||name==='setup coverage'?spec.usage.replace(' -- ',state+' -- '):spec.usage+state;
    return ['crucible '+name+syntax];
  });
  const usage = lines.length&&command ? 'Usage: '+lines.join('\n       ') :
    ['Usage: crucible [command] [--state <directory>]','crucible --help',...lines].join('\n');
  const direct = command==='watch'||command==='watch register'
    ? '\nFor a direct command, put --command <executable> -- <arg> [args...] last.' :
    command==='superagent install'?'\nReinstall with the same tool and scope to refresh the identity’s skills, and with --launcher to change how it is woken. Pass fixed launcher arguments after --.':
    command==='superagent connect'?'\nRun it inside the chat: it finds the chat by its session ID, so --session is only needed from elsewhere. A chat that already is another identity needs --confirm <name> to be this one as well.'+
      '\nIn the owner context, connect reads the selected identity’s stored token when the environment token is unset.':
    command==='superagent reopen'?'\nOne switch for all superagents, now and later. When you open Herdr after a restart of the computer or of Herdr, each connected chat that was lost opens again in its tab.':
    command==='superagent open'?'\nOpens the superagent’s connected chat in this terminal, as the same conversation with the options it was started with.':
    command==='setup status'?'\nUse --verify-checks in the owner context after saving approved local checks.':
    command==='intake'?'\nIn a superagent chat, use --as <name> to dispatch with the identity’s project grant.':'';
  writeFileSync(error?2:1, (error ? error+'\n' : '')+usage+direct+'\n');
  process.exit(error?1:0);
}

function parseCommandLine(input: string[]) {
  const delimiter = input.indexOf('--');
  const head = delimiter<0 ? input : input.slice(0,delimiter);
  const tail = delimiter<0 ? undefined : input.slice(delimiter+1);
  const words: string[] = [];
  const flags: {name: string; value?: string; inline: boolean}[] = [];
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
    flags.push({name,value,inline:equals>=0});
  }
  const base = words.shift();
  if(base==='lease'&&!machineLeasesEnabled()){
    writeFileSync(2,'Machine leases are off. Set CRUCIBLE_MACHINE_LEASES=1 to enable them.\n');
    process.exit(1);
  }
  const setupAction='setup '+words.slice(0,2).join(' ');
  const actionWords=base==='setup'&&Object.hasOwn(commands,setupAction)?2:1;
  const child = base+' '+words.slice(0,actionWords).join(' ');
  const grouped=['watch','project','contract','env','architecture','notify','lease','superagent','schedule','remote-run'].includes(base??'');
  const subcommand = (grouped||base==='setup')&&Object.hasOwn(commands,child);
  const name = subcommand ? child : base;
  if (subcommand) words.splice(0,actionWords);
  const command = name??'chat';
  // Without --intake, pause and resume act on the whole installation through the installer (#60).
  const factoryWide=(command==='pause'||command==='resume')&&!flags.some(flag=>flag.name==='intake');
  const spec = factoryWide ? {...commands[command]!,installer:true,operands:[0,0] as [number,number],options:['install','state','timeout'],requires:undefined} :
    (subcommand||!command.includes(' '))&&Object.hasOwn(commands,command) ? commands[command] : undefined;
  const known = spec||grouped ? name : undefined;
  const fail = (message: string): never => showUsage(known,message);
  if (head.some(arg => arg==='--help'||arg==='-h')||input.length===1&&base==='help') showUsage(known);
  if (grouped&&!subcommand&&input.length===1&&name!=='project') showUsage(name);
  if (!spec) return fail(name==='project'?'Choose archive, unarchive or remove.':name==='notify'?'Choose test, escalate or handled.':'Unknown command.');
  if (name===undefined&&tail) fail('Provide a command before --.');
  if (tail?.length===0) fail('Provide arguments after --.');

  const options = new Map<string,string>();
  const allowed = new Set(spec.options);
  allowed.add('as');
  if (!spec.installer) allowed.add('state');
  for (const {name:flag,value,inline} of flags) {
    if (!allowed.has(flag)) fail('Unknown option for this command.');
    const takesValue = valueOptions.has(flag)&&!(flag==='check'&&command==='update');
    if (takesValue&&!value) fail('--'+flag+' requires a value.');
    if ((inline&&(!spec.installer||!takesValue))||(!takesValue&&value!==undefined&&flag==='check'))
      fail('Use --'+flag+' without a value.');
    if (options.has(flag)&&!spec.installer&&!['check','plain','native',...permissions].includes(flag))
      fail('--'+flag+' may be specified once.');
    options.set(flag,value??'true');
  }
  for (const group of exclusiveOptions) {
    const found = group.filter(flag => options.has(flag));
    if (found.length>1) fail('Choose one of '+found.map(flag => '--'+flag).join(', ')+'.');
  }
  if (spec.requires&&!options.has(spec.requires)) fail('--'+spec.requires+' is required.');
  if (name==='setup status'&&options.has('verify-checks')&&options.has('as')) fail('--verify-checks requires the owner context.');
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
  const lease = name?.startsWith('lease ') ? name.slice(6) as LeaseCommand : undefined;
  const forwarding = watcher==='register'&&options.has('command')||lease==='run'||
    name==='superagent install'&&options.has('launcher')||name==='setup checks add'||name==='setup coverage';
  if((name==='setup checks add'||name==='setup coverage')&&!tail?.[0])fail('Use -- followed by a check command.');
  if(name==='setup budget'&&!options.has('goal')&&!options.has('day'))fail('Provide --goal or --day.');
  if(name?.startsWith('setup ')&&name!=='setup checks add'&&name!=='setup coverage'&&tail)fail('Only setup checks add and setup coverage accept a command after --.');
  if(lease==='run'&&!tail?.[0])fail('Use -- followed by a command.');
  if(lease&&lease!=='run'&&tail)fail('Only lease run accepts a command after --.');
  if(options.has('kind')&&!leaseKinds.includes(options.get('kind') as LeaseKind))fail('Choose suite, scenario, browser, agent or build for --kind.');
  const wait=options.get('max-wait');
  if(wait!==undefined&&(!/^\d+(?:\.\d+)?$/.test(wait)||Number(wait)*1000>Number.MAX_SAFE_INTEGER-Date.now()))
    fail('--max-wait requires a non-negative number of seconds.');
  const duration=options.get('max-duration');
  if(duration!==undefined&&(!/^\d+(?:\.\d+)?$/.test(duration)||Number(duration)<=0||Number(duration)*1000>8.64e15-Date.now()))
    fail('--max-duration requires a positive number of seconds.');
  const pid=options.get('owner-pid');
  if(pid!==undefined&&(!/^[1-9]\d*$/.test(pid)||Number(pid)>0xffffffff))fail('--owner-pid requires a process ID.');
  const operands = forwarding ? words : [...words,...(tail??[])];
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
  if(lease==='release'){
    const id=options.has('stale')?/^[a-z0-9-]+$/i:/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
    if(!id.test(operands[0]??''))fail('Provide a machine lease ID from lease acquire or lease list.');
  }
  if (watcher==='list'&&options.has('name')!==options.has('progress'))
    fail('--name and --progress must be used together.');
  if(watcher==='ack'&&options.has('as')&&!options.has('name'))fail('--name is required with --as.');
  if (watcher==='register') {
    if (tail&&!forwarding) fail('Use --command <executable> to pass arguments after --.');
    if (options.has('webhook')!==options.has('secret-file')) fail('--webhook and --secret-file must be used together.');
    if (options.has('log-output')&&!forwarding) fail('--log-output requires --command.');
    if (options.has('yes')&&!forwarding&&!options.has('webhook')) fail('--yes requires --command or --webhook.');
    const wake = options.get('wake');
    if (wake!==undefined&&wake!==(forwarding?'command':options.has('webhook')?'webhook':'wait'))
      fail('--wake must match the configured wait, command or webhook method.');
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

  let foregroundLaunch: OrchestratorLaunch | undefined;
  const foreground = options.get('internal-foreground');
  if (foreground!==undefined) {
    try { foregroundLaunch = JSON.parse(foreground) as OrchestratorLaunch; }
    catch { fail('--internal-foreground requires a launch request.'); }
    if (!foregroundLaunch?.name||!foregroundLaunch.context) fail('--internal-foreground requires a launch request.');
  }
  const intake = options.get('intake');
  // Superagent commands read --intake as an option; the goal commands take it as their first operand.
  const args = [...command.split(' '),...(intake===undefined||command.startsWith('superagent ')?[]:['--intake',intake]),...operands];
  return {args, options, spec, command, factoryWide, watcher, lease, commandArgs: forwarding?tail:undefined, foregroundLaunch, flags};
}

// Resolve help and reject malformed input before selecting a state or dispatching a command.
const input = process.argv.slice(2);
const {args,options,spec,command:commandName,factoryWide,watcher,lease,commandArgs,foregroundLaunch,flags} = parseCommandLine(input);
const startupCommand = args[0]!;
// A project check: it reads only the repository, before any Factory state or startup work.
if(commandName==='architecture check'){
  const {architectureCheck}=await import('./checks/architecture-budget.ts');
  process.exit(architectureCheck(args[2],options.get('words')));
}
const asSuperagent=options.get('as'),superagentToken=process.env.CRUCIBLE_SUPERAGENT_TOKEN,superagentRun=process.env.CRUCIBLE_SUPERAGENT_RUN;
const missingIntakeIdentity='Intake without --as would act as owner. Use --as <name> for the scoped superagent identity or ask the owner to run this command.';
/** Owner commands that a connected superagent chat may not run without --as: goal and hold control and permission changes. */
const ownerControlCommands=new Set(['intake','submit','delegate','send','amend','pause','resume','cancel','retry','narrow','recheck','run','discard','dismiss','land',
  'revoke','continue-dependants','notify handled','schedule pause','schedule resume',
  'superagent answer','superagent permissions','superagent remove','superagent limits','superagent scope','superagent reset-session',
  'superagent pause','superagent resume','superagent reopen','schedule add','schedule remove','watch register','watch unregister','remote-run cancel-request','project archive','project unarchive','project remove','promote-lesson']);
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
    ' The owner runs it in their own terminal.';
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
    if(commandName!=='doctor')console.error(`Could not check superagent wake membership. ${(error as Error).message} Run crucible doctor for details.`);
  }
  if(!asSuperagent&&protectedWake){
    console.error(startupCommand==='intake'?missingIntakeIdentity:
      'Use --as <name> in a superagent session or ask the owner to run this command.');
    process.exit(1);
  }
}
if(asSuperagent){
  delete process.env.CRUCIBLE_SUPERAGENT_TOKEN;
  delete process.env.CRUCIBLE_SUPERAGENT_RUN;
}
// Installation-wide pause, resume and stop-only under --as run as the owner's, with owner authority for all projects (#929); checked once the state is known.
const installationControl=asSuperagent!==undefined&&(factoryWide||commandName==='uninstall'&&options.has('stop-only'));
if (spec.installer&&!asSuperagent) {
  const {installer} = await import('./install/installer.ts');
  const code=await installer(input);
  // When stdout is piped, console.log can return before the report has been written.
  await new Promise<void>((resolve,reject)=>process.stdout.write('',error=>error?reject(error):resolve()));
  process.exit(code);
}
if(lease&&!asSuperagent){
  const {leaseCommand}=await import('./runtime/lease-cli.ts');
  let code=1;
  const operand=options.has('stale')?args[2]:args[2]?.toLowerCase();
  try{code=await leaseCommand(lease,options,operand,commandArgs);}
  catch(error){writeFileSync(2,(error as Error).message+'\n');}
  process.exit(code);
}
if(startupCommand==='cleanup'&&options.has('scratch')&&!asSuperagent){
  try{
    const {formatScratchCleanup,pruneTestScratch,scratchRegistries}=await import('./install/test-scratch.ts');
    writeFileSync(1,formatScratchCleanup(await pruneTestScratch(scratchRegistries(process.cwd())))+'\n');
    process.exit(0);
  }catch(error){
    writeFileSync(2,(error as Error).message+'\n');
    process.exit(1);
  }
}
const stateOption = options.get('state');
const explicitState = stateOption ?? stateOverride();
const previewDashboard = startupCommand==='dashboard'&&dashboardPreview();
const readOnly = previewDashboard||['status','version','--version','whatsnew','config','conversation','watch','backfill-acceptance'].includes(startupCommand);
let installation: Installation | undefined;
try {
  installation = readInstallation(distributionRoot);
  if (installation) applyInstallationEnvironment(installation);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
// --yolo/--no-yolo decide one start; otherwise the configured permissions.yolo (project, then global, built-in on) applies.
const {plain,nativeRequested,yolo}=launchOptions([...options.keys()].map(flag=>'--'+flag));
const yoloFlag=yolo?true:options.has('no-yolo')?false:undefined;
const assignmentLaunch:{inheritSelection:true;yolo?:boolean;permissions?:{network:string[];approvalWaitMinutes:number}}={inheritSelection:true,yolo:yoloFlag};
let effectiveYolo=yoloFlag??false;
// A human start (the Orchestrator) after the rename moves %LOCALAPPDATA%\herdr-factory to %LOCALAPPDATA%\crucible when
// that is safe; every other command uses whichever of the two is the home.
const humanStart = startupCommand === 'chat' && !foregroundLaunch&&!asSuperagent;
let state:string;
try{
  state = resolve(explicitState ?? process.env.CRUCIBLE_DEFAULT_STATE ?? (humanStart
    ? await startupStateHome(process.env.LOCALAPPDATA!) : factoryHome(process.env.LOCALAPPDATA??'.')));
}catch(error){console.error(error instanceof Error?error.message:String(error));process.exit(1);}
if(installationControl){
  try{
    const {authorizeSuperagent,recordOwnerAct}=await import('./superagent/superagent-cli.ts');
    const context=await authorizeSuperagent(state,`installation ${commandName}`,asSuperagent!,superagentToken,superagentRun,options,[],input,false,[]);
    if(context.owner!=='*')throw Error(`Installation-wide ${commandName} needs owner authority for all projects.`);
    const {installer}=await import('./install/installer.ts');
    // The installer reads the owner's own command line; the identity was authorized above.
    const owned=input.filter((arg,index)=>!(arg==='--as'||arg.startsWith('--as=')||input[index-1]==='--as'));
    const code=await installer(owned,{delegatedOwner:asSuperagent});
    await new Promise<void>((resolve,reject)=>process.stdout.write('',error=>error?reject(error):resolve()));
    if(code===0)recordOwnerAct(state,context,commandName,[],options);
    process.exit(code);
  }catch(error){
    console.error(redactCredentials(error instanceof Error?error.message:String(error)));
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
    const states=repository===state?[state]:[state,repository];
    // Without markers this check is new (#772); a state it cannot read keeps the earlier behaviour and lets the command run.
    const connected=(...args:Parameters<typeof isConnectedSuperagentChat>)=>{
      try{return isConnectedSuperagentChat(...args);}catch(error){if(marked)throw error;return false;}
    };
    if(states.some(item=>connected(item,sessionIds))&&(!relaunchCommand||states.some(item=>superagentInstalled(item,args[2]!)))){
      let ancestors:{pid:number;identity:string}[]=[];
      // Without the helper only the markers decide, as before.
      try{ancestors=chatCliAncestors(process.pid);}
      catch(error){console.error(`Could not check for a chat CLI parent process. ${(error as Error).message} Run crucible doctor for details.`);}
      if(states.some(item=>connected(item,sessionIds,marked,ancestors))){
        const blocking=states.map(item=>{try{return connectedChatBlocking(item,sessionIds,marked,ancestors);}catch{return undefined;}}).find(Boolean);
        throw new OwnerRefusal(commandName==='intake'?missingIntakeIdentity+chatMatchReason(blocking):ownerOnlyInChat(commandName,blocking));
      }
    }
  }catch(error){
    const message=redactCredentials((error as Error).message);
    console.error(message);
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
const root = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? '../' : '../../', import.meta.url));
let superagentContext:SuperagentInvocation|undefined,delegatedOwner:SuperagentInvocation|undefined;
/** Who the audit names for an owner action: the identity acting with delegated owner authority, else the owner (#828). */
const ownerActor=()=>delegatedOwner?.actor.name??'owner';
/** A plan that came back because a teammate has its ticket has a new revision, so the refusal names the owner's command that starts it anyway (#1113). */
async function startPlan<T>(store:FactoryStore,id:string,start:()=>Promise<T>):Promise<T>{
  try{return await start();}
  catch(error){
    const {PlanReturned}=await import('./work/goal-dependencies.ts'),plan=store.intake(id);
    if(!superagentContext&&error instanceof PlanReturned&&plan.messages.at(-1)?.content===error.message)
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
  }catch{
    writeFileSync(2,'Offline owner notification delivery is unavailable. Check Owner notifications in crucible doctor.\n');
  }
  return code||1;
}
if(asSuperagent||watcherCommand){
  try{
    if(explicitState===undefined&&(watcherCommand||commandName==='setup status'||commandName.startsWith('env ')||options.has('intake')||['status','conversation','discard','dismiss','notify','land','continue-dependants'].includes(startupCommand)))
      state=await repositoryState(process.cwd(),state);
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
        if(!request)throw Error('No remote writer request with that ID is in scope.');
        writeFileSync(1,output().text(request.brief).replace(/\r?\n?$/,'\n'));
        process.exit(0);
      }
      if(!existsSync(join(state,'watcher','queue.sqlite')))throw Error('No remote writer request with that ID is in scope.');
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
        if(!request)throw Error('No remote writer request with that ID is in scope.');
        if((request.runner??'claude')!=='codex')throw Error('Only a Codex request takes --patch.');
        if(request.state!=='started'&&request.state!=='finished')throw Error(`Cannot report finished for a ${request.state} remote writer request.`);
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
    console.error(output().text(secret?message.replaceAll(secret,'[credential redacted]'):message));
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
    if(explicitState===undefined&&!superagentContext)state=await repositoryState(selector&&existsSync(selector)
      ?resolve(/\.json$/i.test(selector)?join(selector,'..'):selector):process.cwd(),state);
    const status=await readSetupStatus(state,selector,{identity:superagentContext?.actor.name,registeredOnly:!!superagentContext,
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
    writeFileSync(2,redactCredentials((error as Error).message)+'\n');
    process.exit(1);
  }
}
if(commandName.startsWith('setup ')){
  try{
    const selector=options.get('project');
    if(explicitState===undefined)state=await repositoryState(selector&&existsSync(selector)
      ?resolve(/\.json$/i.test(selector)?join(selector,'..'):selector):process.cwd(),state);
    const {writeSetupSettings,syncSetupRecord}=await import('./install/setup-settings.ts');
    const recorded=(fields:string[]|undefined)=>fields===undefined?'':fields.length?' The stored project record now matches it ('+fields.join(', ')+').':
      ' The stored project record already matched it.';
    if(commandName==='setup sync'){
      const {file,fields,moved}=await syncSetupRecord(state,selector);
      writeFileSync(1,output().text(moved?`Moved project ${moved.id} from ${moved.from} to ${moved.to}. Its goals and settings came along. `+
        'If a superagent may start work for it, approve that again: crucible setup status names the command.':fields.length?'Updated the stored project record from '+file+' ('+fields.join(', ')+').':
        'The stored project record already matches '+file+'.')+'\n');
    }else{
      const {file,synced,note,warning}=await writeSetupSettings(state,selector,commandName,args.slice(commandName.split(' ').length),options,commandArgs);
      // Unlike init, setup commands leave the edit uncommitted, so the owner reviews it with their other changes (#864).
      writeFileSync(1,output().text((note?note+' ':'')+'Saved project setup in '+file+'. The change is not committed; commit it once you approve it.'+recorded(synced)+
        (warning?' '+warning:''))+'\n');
    }
  }catch(error){
    writeFileSync(2,output().text((error as Error).message)+'\n');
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
        try{autostartTemporalRetry(state).log('The resume digest could not be queued: '+(error instanceof Error?error.message:String(error)));}catch{/* The boot goes on. */}
      }
    }
  } catch(error) {
    const message=error instanceof Error?error.message:String(error);
    if(jsonOutput)console.log(output().json({status:'error',state,message}));
    else console.error(message);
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
    if(choice===undefined)console.log(trayInstalled(host,state)?'The tray icon is on. Turn it off with crucible tray off.':'The tray icon is off. Turn it on with crucible tray on.');
    else if(choice==='off'){turnTrayOff(host,state);console.log('The tray icon is off.');}
    else{
      if(!existsSync(join(state,'factory.sqlite')))throw Error('No Factory state found at '+state);
      const {running}=turnTrayOn(host,state,distributionRoot);
      console.log((running?'The tray icon is on, now and at every sign-in.':'The tray icon is on. It appears the next time you sign in to Windows.')+
        ' Windows may put it behind the ^ arrow next to the clock: drag it onto the taskbar to keep it in sight.');
    }
  }catch(error){
    console.error(error instanceof Error?error.message:String(error));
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
  } catch (error) {console.error((error as Error).message);process.exit(1);}
  process.exit(0);
}
const nativeMode=!plain&&(nativeRequested||!!(process.stdin.isTTY&&process.stdout.isTTY));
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
  if(startupCommand==='promote-lesson'){
    // Layer 3 of shared memory: only the owner promotes a project lesson into the house rules.
    const explicit=args.length>2,file=explicit?resolve(args[1]!):startupProjectFile(undefined),selector=args.at(-1)!;
    if(!file)throw Error('Provide the project file to promote its lesson.');
    const {promoteLesson}=await import('./checks/lessons.ts');
    const project=loadProject(file,undefined,state),rules=join(factoryHome(process.env.LOCALAPPDATA!),'architecture.md');
    console.log(`Promoted to ${rules}: ${promoteLesson(project.repo,selector,rules,project.id)}`);process.exit(0);
  }
  if(startupCommand==='init'){
    const {initCommand}=await import('./init.ts');
    const initFlags=flags.filter(({name})=>name!=='state'&&name!=='json'&&!permissions.includes(name))
      .flatMap(({name,value})=>value===undefined?['--'+name]:['--'+name,value]);
    await initCommand([...args.slice(1).map(directory=>resolve(directory)),...initFlags],process.env.LOCALAPPDATA!,yoloFlag,jsonOutput,state);
    process.exit(0);
  }
  // Project settings (crucible.json, herdr-factory.json or an explicit project.json) refine the global file per role and field.
  if(!superagentContext&&!temporalIntakeCommand&&['chat','intake'].includes(startupCommand)){
    const projectFile=args[1]?resolve(args[1]):startupProjectFile(undefined);
    startupConfiguration=readBackendConfiguration(process.env.LOCALAPPDATA!,projectFile?projectBackendLayer(projectFile):undefined);
    const permissions=resolvePermissions(process.env.LOCALAPPDATA!,projectFile,yoloFlag);
    effectiveYolo=permissions.yolo;
    assignmentLaunch.yolo=effectiveYolo;
    assignmentLaunch.permissions={network:permissions.network,approvalWaitMinutes:permissions.approvalWaitMinutes};
  }
}catch(error){console.error(String(error));process.exit(1);}
if(!superagentContext&&explicitState===undefined&&((startupCommand==='chat'&&!args[1])||temporalIntakeCommand||
  ['status','conversation','watch','open','send','cleanup','dashboard','notify','project','discard','dismiss','continue-dependants','land','backfill-acceptance'].includes(startupCommand))){
  state=await repositoryState(process.cwd(),state);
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
    console.log(output().text(await landTicket(state,args[1]!,args[2],options.get('outcome'),superagentContext)));
  }catch(error){console.error(output().text((error as Error).message));process.exitCode=1;}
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
  }catch(error){console.error(output().text((error as Error).message));process.exit(1);}
  process.exit(0);
}
if(startupCommand==='notify'){
  const {notifyCommand}=await import('./superagent/notify-command.ts');
  process.exit(await notifyCommand(state,args[2],jsonOutput));
}
const stateFile = join(state, 'factory.sqlite');
if (installation && !superagentContext && ['chat', 'intake', 'submit'].includes(startupCommand)) {
  try { registerInstallationState(installation, state); }
  catch (error) { console.error((error as Error).message); process.exit(1); }
}
if(startupCommand==='send'){
  try{
    // `send <goal> <message.txt>` picks the goal's only live Orchestrator session (public #63); the long form names the session.
    if(args.length===4)throw Error('Usage: crucible send <intake-id> [<session-id> <request-uuid>] <message.txt>');
    const long=args.length===5,goal=args[1]!,messageFile=long?args[4]!:args[2]!,explicitId=long?args[3]!:options.get('request');
    const {sendForeground,deliveredSendCount}=await import('./superagent/foreground-send.ts'),{resolveSendTarget}=await import('./work/goal-orchestrator.ts');
    const target=resolveSendTarget(state,goal,long?args[2]:undefined);
    if(target&&'status' in target){console.log(output().json({status:target.status,reason:target.reason,sessions:target.sessions,...target.instead?{instead:target.instead}:{}},2));process.exit(3);}
    const intake=target?.intake??goal,session=target?.session??args[2]!;
    const text=readFileSync(messageFile,'utf8');
    // The same goal, session and message since the last delivery is one request, so a re-run after a pending answer (exit 2) never sends
    // twice, while a later message repeating earlier text ("continue") is a new one.
    const id=explicitId??(()=>{const hex=createHash('sha256').update(JSON.stringify([goal,session,text,deliveredSendCount(state,intake,session)])).digest('hex');
      return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`;})();
    if(delegatedOwner){
      // Owner authority for the goal's project covers Ask the Orchestrator, as the dashboard offers it (public #54).
      const {superagentText,auditSuperagentCommand}=await import('./superagent/superagent-actions.ts');
      const reason=superagentText(options.get('reason'),'The reason (--reason <text>)',delegatedOwner.token);
      assertSuperagentStartText(state,delegatedOwner.token,text);
      const result=await sendForeground(state,{intake,session,id,text});
      auditSuperagentCommand(state,delegatedOwner.actor.name,'send',undefined,`Ask the Orchestrator of ${intake}: ${reason}`,result.status==='accepted'?'ok':'failed','owner');
      console.log(output().json(result));
      process.exit(result.status==='accepted'?0:result.status==='pending'?2:3);
    }
    const result=await sendForeground(state,{intake,session,id,text});
    console.log(output().json(result));
    process.exit(result.status==='accepted'?0:result.status==='pending'?2:3);
  }catch(error){console.error(String(error));process.exit(1);}
}
if(readOnly&&!existsSync(stateFile)){
  if(previewDashboard||temporalIntakeCommand||startupCommand==='watch'||(startupCommand==='conversation'&&args[1])){
    console.error('No Factory state found at '+state);
    process.exit(1);
  }
  if(startupCommand==='status'){
    console.log(output().json({release:activeRelease(state),goals:[],...(jsonOutput?{cost:invocationSpendReport(state),remoteWriterRequests:remoteWriterStatus()}:{})},2));
  }else if(startupCommand==='backfill-acceptance')console.log('No delivered tickets found.');
  else console.log('[]');
  process.exit(0);
}
if(!readOnly)mkdirSync(state, { recursive: true });
if(startupCommand==='skill-freshness-check'){
  if(process.platform==='win32'){
    const {attachWorkerJob,readProcessIdentity}=await import('./platform/windows-job.ts');
    const identity=readProcessIdentity(process.pid);
    if(!identity)throw Error('Skill freshness process identity is unavailable');
    attachWorkerJob(randomUUID(),process.pid,identity);
  }
  await checkAndNotifySkillFreshness(state,root);
  process.exit(0);
}
const applyBackfill=startupCommand==='backfill-acceptance'&&options.has('apply');
const store = new FactoryStore(stateFile,{readOnly:readOnly&&!applyBackfill,copiedState:previewDashboard});
// The dashboard starts with the Factory and keeps running after this command exits.
if(!superagentContext&&!readOnly&&((['chat','intake','submit','delegate'].includes(startupCommand)&&!foregroundLaunch)||(temporalIntakeCommand&&startupCommand==='run'))){
  const {announceDashboard}=await import('./dashboard-launch.ts');
  await announceDashboard(state);
}
let releaseForeground: (() => void) | undefined;
try {
  const command = startupCommand;
  const branch=options.get('delivery-branch');
  const caller=superagentContext??delegatedOwner;
  if(branch&&caller)assertSuperagentStartText(state,caller.token,branch);
  const issueOption=options.get('issue');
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
  if (command === 'chat') {
    if(!foregroundLaunch){
      const {missingPrerequisites}=await import('./install/prerequisites.ts');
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
    const project=args[1]?loadProject(resolve(args[1]),undefined,state):await prepareProject(process.cwd(),store);
    if(foregroundLaunch)await validateOrchestratorLaunch(store,state,project,startupConfiguration,foregroundLaunch);
    const implicitForeground=implicitNative&&!foregroundLaunch&&(project.concurrency??Infinity)>=2;
    const callerPty=implicitForeground?await callerCoreTerminal():undefined;
    const implicitEnvironment=explicitState===undefined;
    if(implicitForeground&&!callerPty){
      const flags=permissions.filter(flag=>options.has(flag)).map(flag=>'--'+flag);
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
    await watchWorker(store,args[1]!,options.has('once'));
  } else if (command === 'project' && (args[1]==='archive'||args[1]==='unarchive')) {
    // Hides a project from the dashboard (or brings it back); its history stays. The dashboard itself refuses while work runs there.
    const id=args[2];
    if(!id||!store.projects().some(item=>item.id===id))throw Error('Usage: crucible project archive|unarchive <project-id>');
    const {setArchived}=await import('./project/dashboard-archive.ts');
    console.log(setArchived(state,id,args[1]==='archive')?(args[1]==='archive'?id+' is archived; its history stays.':id+' is back on the dashboard.'):id+' was already '+(args[1]==='archive'?'archived.':'shown.'));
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
      if(requested)console.error(`Preview listening at ${preview.url}`);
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
    else console.log(await openWorkerView(store,state,args[1]!));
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
    if(uncommitted)console.error(output().text(
      `Warning: ${JSON.stringify(uncommitted.path)} differs from the committed version on ${project.target}. Commit it to align the project file with the delivery branch.`));
    const previous = args[3] ? store.intake(args[3]) : undefined;
    if(start&&previous)(await import('./superagent/superagent-start.ts')).retrySuperagentStart(state,start,previous);
    const retried = options.get('retry-from');
    if(previous&&retried)throw Error('Run again starts a fresh intake.');
    const reportFile=options.get('retry-report');
    let report:import('./work/temporal-workflow-reports.ts').TemporalReportSnapshot|undefined;
    if(reportFile){
      if(!retried)throw Error('A retry report needs the original Run again goal and ticket.');
      try{report=JSON.parse(readFileSync(reportFile,'utf8'));}catch{/* The retained report may still be available. */}
    }
    if(branch&&(previous||retried))throw Error('Choose a delivery branch only on a fresh request. Replies and retries keep their branch.');
    if(issueOption!==undefined&&(previous||retried))throw Error('Name an existing issue only on a fresh request. Replies and retries keep the goal\'s link.');
    const requestedIssue=issueOption===undefined?undefined:await resolveRequestedIssue(project,issueOption);
    const retryId=retried?.match(/^([^/]+)\/(.+)$/)?.[1];
    const prior=(previous??(retryId?store.intake(retryId):undefined))?.temporalProject;
    const retainedProject=prior?.delivery?await deliveryProject(store,project,undefined,prior,!!retried):project;
    const retryFrom = retried ? retryOrigin(store,retried,retainedProject,message,report) : undefined;
    if (previous && previous.project !== project.id) throw new Error('Conversation belongs to another project');
    if (previous?.dashboardDismissedAt) throw Error('This conversation has been closed. Start a new intake.');
    if (previous?.projectConfigFile && previous.projectConfigFile.toLowerCase() !== project.configFile?.toLowerCase())
      throw new Error(`Continue this conversation with its project file ${previous.projectConfigFile}`);
    // The owner kept the start of a plan-only request, so what a superagent writes there starts nothing (#1125).
    const kept=previous&&!previous.temporalAdmission&&delegatedOwner?planOnlyRefusal(store,delegatedOwner.actor,previous):undefined;
    if(kept&&previous!.ready&&isStartWord(message))throw new SuperagentStartRefused(kept);
    ensureTemporalRoute(store, project);
    // Recorded only once the request is known to belong to the project, so a refused one changes nothing (#1045).
    if(!start)(await import('./dashboard/dashboard-actions.ts')).rememberProjectFile(state,project.id,file);
    {
      const continuing=previous?.temporalAdmission?.runId&&!!openIntakeQuestion(previous);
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
        const request = store.requestSelection(project, backend);
        store.completeSelection(request.revision, project.id);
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
          intake = start ? retainSuperagentStart(store,state,{...start,project:selected},requestText,undefined,requestedIssue)
            : store.createIntake(project.id, requestText, { backend: backend ?? null, project:selected, retryFrom, requestedIssue });
        }catch(error){await discardCreatedDelivery(store,selected);throw error;}
        retainCreatedDelivery(selected);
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
        console.error(`Planning turn retained as intake ${intake.id}.`);
        const {processTemporalConsoleTurn}=await import('./work/temporal-delegation.ts');
        result=await processTemporalConsoleTurn(store,state,intake.id,new AbortController().signal);
      }
      const { temporalTurnInvocation: _invocation, ...visible } = result;
      const stateSuffix = stateOption !== undefined ? ` --state "${state}"` : '';
      // Text for the human at the terminal; --json returns the complete document on stdout instead.
      const trackerNotice=previous||retried?undefined:requestedIssueNotice(project,requestedIssue);
      const printReply = (reply: Parameters<typeof intakeReplyText>[0]) => {
        const document={...reply,...(trackerNotice?{trackerNotice}:{}),...(reachWarnings.length?{warnings:reachWarnings}:{})};
        const file = writeIntakeReply(state, document), failure = failedTurn(document);
        // A failed turn is an error: stderr and a non-zero exit, with the diagnostic document kept.
        if (failure) {
          if (jsonOutput) console.log(output().json(document,2));
          console.error(intakeReplyText(document, file));
          process.exitCode = 1;
          return;
        }
        console.log(jsonOutput ? output().json(document,2) : intakeReplyText(document, file));
      };
      if (result.ready && result.start && !result.temporalAdmission) {
        // A settled brief the human asked to have built starts at once, as in the native Orchestrator.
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
      .map(async intake => {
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
    for(const line of jsonOutput?[]:reachWarnings)console.error(output().text(line));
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
      // A settled plan whose start was never issued or ended has no worker to restore: run starts it from the same plan (public #64).
      const {unissuedStart}=await import('./work/intake-workflow.ts');
      const plan = store.intake(intake);
      // Only the owner, or an identity the owner delegated this project to, starts it: a superagent's default `restart` permission
      // restores the worker and nothing more, and a start grant answers the plan's planning event.
      const planProject=store.projects().find(item=>item.id===plan.project);
      if (!superagentContext && unissuedStart(plan) && store.temporalRouteForIntake(intake)) {
        if (delegatedOwner) { if (!planProject) throw new Error(`The project of ${intake} is not registered, so the start cannot be checked against your owner authority.`); assertDelegatedProject(store, delegatedOwner.owner!, planProject); }
        const {delegateSelectedTemporalIntake}=await import('./work/temporal-delegation.ts');
        const reachWarnings=delegatedOwner?await (await import('./superagent/superagent-start-reach.ts')).checkIdentityReach(state,delegatedOwner.actor.name):[];
        if(!jsonOutput)for(const line of reachWarnings)console.error(output().text(line));
        try {
          const started = await startPlan(store, intake, () => delegateSelectedTemporalIntake(store, state, intake, plan.revision, yoloFlag, false, !delegatedOwner));
          console.log(output().json({engine:'temporal',intake,worker:'ready',started,...(reachWarnings.length?{warnings:reachWarnings}:{})},2));
        } catch (error) {
          // A plan that came back with a question is not started by the same command again.
          if (error instanceof (await import('./work/goal-dependencies.ts')).PlanReturned) throw error;
          throw new Error(`${error instanceof Error ? error.message : String(error)}\nThe start was not issued. Once the cause is fixed, run crucible run --intake ${intake} again, or crucible delegate ${intake} ${store.intake(intake).revision}.`);
        }
      } else if (!restored) {
        throw new Error('Worker recovery needs a retained intake admission or issued planning turn on the selected Temporal route. A settled plan that has not started is started with crucible delegate <intake-id> <revision>; discard a draft that cannot start and send the request again.');
      } else {
        // A superagent's run restores the worker only: say so when this plan's start still needs issuing.
        const startNote = superagentContext && unissuedStart(plan) ? {note:`The worker is restored, but the start was not issued. The owner starts it with crucible run --intake ${intake}, or answer the planning event with the start answer (crucible superagent answer ... start).`} : {};
        console.log(output().json({engine:'temporal',intake,worker:'ready',...startNote},2));
      }
    } else if (command === 'status') {
      const {noWorker,workerStartCommand}=await import('./runtime/worker-supervision.ts');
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
      const {goalOrchestrator}=await import('./work/goal-orchestrator.ts');
      const report=output().json({...details,orchestrator:goalOrchestrator(store,intake),...(control?{controlRevision,control:controlState}:{}),release:activeRelease(state),...(jsonOutput?{cost:invocationSpendReport(state,store,[store.intake(intake)],!!(superagentContext?.scope?.project||superagentContext?.scope?.goal)),remoteWriterRequests:remoteWriterStatus(intake)}:{})},2);
      if (unreachable) {
        console.error(`Temporal is not reachable at ${unreachable}. Showing the last recorded state. Restore the Temporal connection first.`);
        console.log(report);
      }
      if (goalRunning ?? ['RUNNING', 'UNAVAILABLE'].includes(status.status)) {
        if (!store.runnerIsAlive()) console.error(unreachable
          ? `Then start the worker with ${workerStartCommand(state,intake)}.`
          : `${noWorker}. To start it, run ${workerStartCommand(state,intake)}.`);
        const {lastWorkerExit,workerEvents}=await import('./runtime/worker-log.ts');
        const lastExit=lastWorkerExit(workerEvents(state));
        if(lastExit) console.error(lastExit);
      }
      if (!unreachable) console.log(report);
    } else if (command === 'cancel') {
      console.log(output().json(await requestTemporalControl(store,intake,address,{kind:'cancel',outcome:args[3]}),2));
    } else if (command === 'retry') {
      const {retryFaultedTicket}=await import('./superagent/owner-ways.ts');
      console.log(output().text(await retryFaultedTicket(state,store,intake,args[3]!,address)));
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
              result=await requestTemporalRecheck(store,intake,address,outcome);
              console.log(output().json({...result,intake,outcome},2));
              queue.superagents.record({superagent:superagentContext.actor.name,action:'recheck',decision:'Re-check the same candidate.',reason,
                goal:intake,outcome,result:result.status==='recheck-requested'?'ok':'failed'});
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
          if(result?.status==='not-applicable'){console.error(result.reason);process.exitCode=1;}
        }else{
        const {WatchQueue}=await import('./superagent/watch-queue.ts'),{superagentRecheck}=await import('./superagent/superagent-cli.ts');
        const queue=new WatchQueue(state,{busyMs:750});
        try{
          const target=queue.superagents.event(event,superagentContext.actor);
          if(target.event.goal!==intake||target.outcome!==outcome)throw Error('The event does not match the selected intake and outcome.');
          console.log(output().json(await superagentRecheck(queue,state,event,superagentContext,options.get('reason'))));
        }finally{queue.close();}
        }
      }else{
        const {recordOwnerHold}=await import('./superagent/superagent-actions.ts');
        const record=recordOwnerHold(state,intake,outcome,undefined,outcome?'ticket':'final-review',ownerActor());
        const result=await requestTemporalRecheck(store,intake,address,outcome);
        console.log(output().json({...result,intake,outcome},2));
        if(result.status==='not-applicable'){
          console.error(result.reason);
          process.exitCode=1;
        }else record('recheck','kind' in result?'Re-check the cost budget.':'Re-check the same candidate.',options.get('reason'));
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
      if(control.kind==='amend')record?.('amend',control.instruction,undefined);
    }
  } else if (command === 'continue-dependants') {
    // The owner's Continue on Needs you: the retained plan of a delivered rerun's dependent tickets starts with their original briefs (#76).
    const {continueDependants}=await import('./superagent/owner-ways.ts');
    console.log(output().text(await continueDependants(state,store,args[1]!,ownerActor(),yoloFlag)));
  } else if (command === 'discard' || command === 'dismiss') {
    const result=await retireIntake(store,store.intake(args[1]!),command);
    if(!result.ok)throw Error(result.message);
    console.log(output().text(result.message));
  } else if (command === 'status') {
    const { activeWorkerIntake,temporalConversationStatus } = await import('./work/temporal-assignment-status.ts');
    const {superagentSees}=await import('./superagent/superagent-cli.ts');
    if(!store.runnerIsAlive()){
      const intake=await activeWorkerIntake(store).catch(error=>{
        console.error(`Could not confirm active work. ${String(error)}`);
      });
      if(intake &&superagentSees(superagentContext,store.intake(intake))&&!store.runnerIsAlive()){
        const {noWorker,restartStatus,workerStartCommand}=await import('./runtime/worker-supervision.ts');
        const {lastWorkerExit,workerEvents}=await import('./runtime/worker-log.ts');
        const events=workerEvents(state);
        const recovery=restartStatus(events);
        if(recovery) console.error(recovery);
        console.error(`${noWorker}. To start it, run ${workerStartCommand(state,intake)}.`);
        const lastExit=lastWorkerExit(events);
        if(lastExit) console.error(lastExit);
      }
    }
    const address = process.env.HERDR_TEMPORAL_ADDRESS ?? '127.0.0.1:7233';
    const visible=store.intakes().filter(intake=>superagentSees(superagentContext,intake));
    const {goalOrchestrator}=await import('./work/goal-orchestrator.ts');
    const goals=await Promise.all(visible.map(async intake => ({ intake: intake.id, project: intake.project,
      ...(intake.release?{release:intake.release}:{}),orchestrator:goalOrchestrator(store,intake.id),
      status: intake.temporalAdmission || (intake.pending && intake.temporalTurn)
        ? await temporalConversationStatus(store,intake.id,address,undefined,{readOnly}) : store.goalStatus(intake.id) })));
    console.log(output().json({release:activeRelease(state),goals,...(jsonOutput?{cost:invocationSpendReport(state,store,visible,!!(superagentContext?.scope?.project||superagentContext?.scope?.goal)),remoteWriterRequests:remoteWriterStatus()}:{})},2));
  } else if (command === 'backfill-acceptance') {
    const {backfillTicketAcceptance}=await import('./work/tickets.ts');
    const apply=applyBackfill;
    const changes=await backfillTicketAcceptance(store,{apply});
    if(!apply)console.log('Dry run. Use --apply to update the checkboxes shown below.');
    const lines:string[]=[];
    for(const {url,ticked,skipped} of changes){
      lines.push(url);
      if(skipped)lines.push('  Skipped. '+skipped);
      for(const item of ticked??[])lines.push((apply?'  Ticked ':'  Would tick ')+item);
    }
    console.log(lines.length?output().text(lines.join('\n')):'No acceptance boxes to update.');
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
    if(reachWarnings.length&&!jsonOutput)for(const line of reachWarnings)console.error(output().text(line));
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
        intake = start ? retainSuperagentStart(store,state,{...start,project:selected},brief.outcome,capturedBrief,requestedIssue)
          : store.createIntake(project.id,brief.outcome,{brief:capturedBrief,project:selected,requestedIssue});
      }catch(error){await discardCreatedDelivery(store,selected);throw error;}
      retainCreatedDelivery(selected);
      const { delegateSelectedTemporalIntake } = await import('./work/temporal-delegation.ts');
      try {
        const receipt = await delegateSelectedTemporalIntake(store, state, intake.id, intake.revision, yoloFlag);
        const trackerNotice=requestedIssueNotice(project,intake.requestedIssue);
        console.log(output().json({intake:intake.id,...(trackerNotice?{trackerNotice}:{}),...(selected.delivery?{deliveryBranch:selected.target}:{}),...receipt,...(reachWarnings.length?{warnings:reachWarnings}:{})},2));
      } catch (error) {
        const retained = store.intake(intake.id);
        console.error(`Submission retained as intake ${retained.id}, revision ${retained.revision}.`);
        throw error;
      }
    }
  } else {
    throw new Error('No handler for '+command);
  }
} catch (error) {
  const audited=superagentContext??delegatedOwner;
  if(audited){
    const {auditError}=await import('./superagent/superagent-cli.ts');
    const message=auditError(error,audited.token);
    const {auditSuperagentCommand}=await import('./superagent/superagent-actions.ts');
    auditSuperagentCommand(state,audited.actor.name,commandName,options.get('event'),message,
      error instanceof SuperagentStartRefused?'refused':'failed',delegatedOwner?'owner':undefined);
    console.error(output().text(message));
  }else console.error(redactCredentials(String(error)));
  process.exitCode = 1;
} finally {
  try { releaseForeground?.(); }
  finally { store.close(); }
  const wakeExit=await ownerWakeExit(0,superagentContext?state:undefined);
  if(wakeExit)process.exitCode ||= wakeExit;
}
