import {checkFingerprint} from '../checks/check-fingerprint.ts';
import {ticketDemand} from '../work/ticket-demand.ts';
import {unissued} from '../work/unissued-planning-turns.ts';
import {setTimeout as delay} from 'node:timers/promises';
import {costBanners,goalSpendBreakdown,normalizedCostState,readCostLedger,type BudgetState,type CostPolicy} from '../checks/cost-budget.ts';
import {budgetRaise,plainAmount} from '../checks/planning-budget.ts';
import {withCostHolds,type CostHold} from './cost-hold-view.ts';
import {goalCostPolicy} from '../runtime/invocation-cost.ts';
import {caseTickets,matchesCaseIdentity} from '../checks/case-dispatch.ts';
import {withoutCaseBlocks} from '../checks/closed-cases.ts';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import type {CiCheck,CiReceipt,CiRunProgress} from '../checks/ci-check.ts';
import {readFactoryPause,readGoalPauses} from '../work/factory-pause.ts';
import {readParallelism,readSlotWait} from '../runtime/machine-probe.ts';
import {execFile} from 'node:child_process';
import {projectGitEnvironment} from '../platform/project-git-environment.ts';
import {GitDelivery} from '../project/git.ts';
import {remoteIdentity} from '../project/publication-readback.ts';
import {deliveryMatch} from '../project/delivery-match.ts';
import {affectedChecksForCandidate} from '../project/startup.ts';
import {verificationPolicyHash} from '../checks/verification-policy.ts';
import {existsSync,lstatSync,mkdirSync,readdirSync,readFileSync,realpathSync,renameSync,statSync,watch,writeFileSync,type FSWatcher} from 'node:fs';
import {mutationReportLimit} from '../checks/mutation-check.ts';
import {basename,dirname,isAbsolute,join,relative} from 'node:path';
import {canonicalPath,samePath} from '../platform/path-identity.ts';
import {promisify} from 'node:util';
import {codexLog,roleLog} from './dashboard-activity.ts';
import {roleResult} from '../checks/role-result.ts';
import {guardDenials,guardDenialsByRelease} from '../guard/mvp-guard-denial.ts';
import {readableText} from '../platform/outcome-text.ts';
import {approvalPresentation,ownerWaiting,readApprovalAnswer,type NativeApprovalView} from '../guard/native-command-approvals.ts';
import {FactoryStore,localLandingKey,unansweredPlannerChat,type Intake,type TemporalAdmission,type TicketLanding} from '../store.ts';
import {readRemoteWriterRequests} from '../superagent/watch-queue.ts';
import {remoteWriterFallbackFile,remoteWriterGuardFile,remoteWriterRunnerLabel,type RemoteWriterRequest} from '../agents/remote-writer.ts';
import {RepositoryOwnership} from '../state/repository-ownership.ts';
import {shownCloseFailure,type TicketBinding} from '../work/tickets.ts';
import {missingProjectFolder,projectLabel} from '../state/project-identity.ts';
import {boundTicketIdentity,withoutRequestedIssueLine} from '../project/tracker.ts';
import {pullRequestView} from '../contracts/pull-request.ts';
import {waitingFor} from '../work/shared-work.ts';
import {remarkNews} from '../contracts/remarks.ts';
import {azureWorkItem,openUntilShared,sharedByPush} from '../contracts/ticket-binding.ts';
import type {GoalOutcomeReceipt} from '../work/assignment-result.ts';
import {mainBranchOf,mainBranchRefs} from '../work/delivered-subjects.ts';
import {ticketDecisions,ticketLedgerName} from '../work/ticket-verdict.ts';
import {requestTitle,rounds,withoutHeader} from '../work/ticket-status.ts';
import type {TemporalReportSnapshot} from '../work/temporal-workflow-reports.ts';
import type {IntegratedDelivery} from '../temporal/ticket-integration.ts';
import {projectFile} from './dashboard-actions.ts';
import {checkRuns,checkTiming} from '../checks/check-budget.ts';
import {currentEvidence,noVerdict,dashboardView,goalView,goalViewExpiry,markSuperseded,shortTitle,verdictView,type CheckMeasure,type CheckTime,type DashboardView,type GoalFacts,type GoalSpendMap,type GoalView,type Health,type OutcomeFacts,type Repair,type StepView,type TicketLink,type TimedEvent,type TriageTurnView} from './dashboard-model.ts';
import {cliSignIn,type CliBackend} from '../agents/backend-config.ts';
import {lastWorkerExit,readWorkerLog,workerLogger} from '../runtime/worker-log.ts';
import {workerStartCommand,type WorkerStart,type WorkerSupervisor} from '../runtime/worker-supervision.ts';
import {liveWorkerModel} from '../agents/native-worker-model.ts';
import {archivedProjects} from '../project/dashboard-archive.ts';
import {committedInvariants} from '../checks/architecture.ts';
import {loadProject} from '../project/project.ts';
import {brokenProjectFile} from '../platform/configuration-file-error.ts';
import {projectSetupFindings,projectSetupFiles} from '../project/project-setup-findings.ts';
import type {Invocation} from '../agents/herdr.ts';
import {readInvocationInput} from '../contracts/invocation-input.ts';
import {suffixedArtifactDirectory} from '../work/temporal-planning-artifact.ts';
import {classifyCaseFindings,verdictFindings} from '../checks/findings-ledger.ts';
import {briefCaseList,closedCaseBlock,verificationCaseList} from '../checks/closed-cases.ts';
import {dispatchedIssueLocation,issueBudget,readDispatchedIssue,validateSourceArtifact} from '../project/issues.ts';
import {MERGE_CONFLICT_STAGE,SENT_BACK_STAGE,submissionRejection} from '../work/loop-controller.ts';
import {inScopeReports,suppliedAssignment,suppliedInvariants,type Invariant} from '../checks/invariant-verdict.ts';
import {measureFindings} from '../checks/measure-verdict.ts';
import {installedGit,windowsLongPathWarning} from '../platform/windows-long-paths.ts';
import {planningQuestion} from '../state/planning-question.ts';
import {dependentOffers,retainedGoalCapture,retainedPlan,settledRetryReport,verifyDependentOffer} from '../work/dependent-tickets.ts';
import {readCodebaseMemoryUsage} from '../memory/codebase-memory-usage.ts';
import {installationRelease,formatVersion,installedCommit,readPackageVersion} from '../platform/release.ts';
import {pendingWhatsNew} from './dashboard-release.ts';
import {namesCandidate} from '../checks/source-verdict.ts';
import {collectPlanningStalls,collectStalls,failingSamples,StallCiReads} from './dashboard-stall-data.ts';
import type {StallGoal} from '../superagent/watch-events.ts';
import type {WorkflowClient} from '@temporalio/client';
import {reconcileTemporalPlanningTurn} from '../work/temporal-delegation.ts';
import {distributionRoot} from '../platform/installation-profile.ts';
import {runStartedAt} from '../work/temporal-rpc.ts';
import {deliveryState} from '../project/delivery-start.ts';
import {directAddress} from '../platform/temporal-address.ts';

export {runStartedAt};

export function temporalWorkflowUrl(ui:string,namespace:string,workflowId:string,runId:string){
  return new URL(`/namespaces/${encodeURIComponent(namespace)}/workflows/${encodeURIComponent(workflowId)}/${encodeURIComponent(runId)}`,ui).href;
}

const run = promisify(execFile);
const now = () => new Date().toISOString();
const validTime = (value?:string):value is string => typeof value==='string' && Number.isFinite(Date.parse(value));
interface Sample<T> {value?:T; at?:string; unavailable?:boolean; /** Why the last read failed, for a goal shown as unknown. */ reason?:string}
const firstLine = (error:unknown) => (error instanceof Error?error.message:String(error)).split(/\r?\n/,1)[0]!.trim()||'no error message';
type Report = TemporalReportSnapshot;

function json<T>(path:string):T|undefined {
  try {
    if (statSync(path).size>4*1024*1024) return;
    return JSON.parse(readFileSync(path,'utf8').replace(/^﻿/,''));
  } catch {return;}
}
/** The wait of a request whose ticket cannot be read because its tracker is away. */
function trackerWait(directory:string):TimedEvent|undefined {
  const wait = json<{service?:string;since?:string}>(join(directory,'tracker-wait.json'));
  if (wait?.service) return {stage:'Waiting',directory,offline:true,service:wait.service,...(validTime(wait.since)?{at:wait.since}:{}),
    detail:`${wait.service} can't be reached, so the ticket of this request can't be read yet. Crucible tries again every 30 seconds, for up to an hour.`};
}

/**
 * The wait that a worker records in its directory until it ends: its provider's usage limit, a missing sign-in, or no connection to it.
 * A wait for a sign-in or a connection ends with the provider's first answer, not with the next try, which can fail again.
 */
export function providerWait(directory:string):TimedEvent|undefined {
  const wait = json<{provider?:string;reason?:string;offline?:boolean;signedOut?:boolean;untilAnswered?:boolean;resumeAt?:string;since?:string;attempt?:number}>(join(directory,'provider-wait.json'));
  // A worker of an older release records no answer after a lost connection.
  const ended = json<{attempt?:number}>(join(directory,wait?.signedOut||wait?.untilAnswered?'provider-answered.json':'provider-wait-ended.json'));
  // Claude Code tries again by itself for some minutes before it gives up and the wait begins.
  const silent = json<{since?:string;ended?:boolean}>(join(directory,'provider-retry.json'));
  if (!wait?.attempt || wait.attempt<=(ended?.attempt??0)) {
    return silent&&!silent.ended ? {stage:'Waiting',directory,...(validTime(silent.since)?{at:silent.since}:{}),
      detail:'Claude cannot be reached. Claude Code tries again by itself.',cli:'claude',offline:true} : undefined;
  }
  const cli:CliBackend = wait.provider==='codex'||wait.provider==='copilot' ? wait.provider : 'claude';
  const cause = wait.signedOut ? cliSignIn[cli].name+' is signed out: ' : wait.offline ? cliSignIn[cli].name+' cannot be reached: ' : cliSignIn[cli].name+' usage limit: ';
  const since = wait.offline&&silent&&!silent.ended&&validTime(silent.since)&&!(Date.parse(silent.since)>Date.parse(wait.since??'')) ? silent.since : wait.since;
  // While the next try runs, its time is over.
  const trying = json<{attempt?:number}>(join(directory,'provider-wait-ended.json'))?.attempt===wait.attempt;
  return {stage:'Waiting',directory,...(validTime(since)?{at:since}:{}),detail:cause+(wait.reason??'reached'),cli,
    ...(wait.offline?{offline:true}:{}),...(wait.signedOut?{signedOut:cli}:{}),...(validTime(wait.resumeAt)&&!trying?{resumeAt:wait.resumeAt}:{})};
}
/** How long the worker waited for its provider: that wait is over, so its time is no work. A worker of an older release records only its last wait. */
export function providerWaited(directory:string):number|undefined {
  const wait = json<{attempt?:number;since?:string}>(join(directory,'provider-wait.json')), ended = json<{attempt?:number;at?:string;waitedMs?:number}>(join(directory,'provider-wait-ended.json'));
  // A wait that goes on counts from its own start. The tries for one missing sign-in share that start, so their earlier part is not counted twice.
  const further = !!wait?.attempt&&wait.attempt!==ended?.attempt;
  if (ended?.waitedMs!==undefined&&Number.isFinite(ended.waitedMs)&&!(further&&!(Date.parse(wait!.since??'')>=Date.parse(ended.at??'')))) return Math.max(0,ended.waitedMs);
  return wait?.attempt&&wait.attempt===ended?.attempt&&validTime(wait.since)&&validTime(ended.at) ? Math.max(0,Date.parse(ended.at!)-Date.parse(wait.since!)) : undefined;
}
/** A finished check's recorded command never changes, so its fingerprint is kept per directory. */
const checkCommands=new Map<string,string|null>();
function checkCommand(native:string,directory:string):string|undefined {
  let command=checkCommands.get(directory);
  if(command===undefined){
    const path=contained(native,directory,'invocation.json'),run=path?json<{executable?:unknown;args?:unknown}>(path):undefined;
    command=run&&typeof run.executable==='string'&&Array.isArray(run.args)?checkFingerprint(run.executable,run.args):null;
    checkCommands.set(directory,command);
  }
  return command??undefined;
}
/** A finished check's retained report never changes, so its reading is kept per directory. */
const checkMeasures=new Map<string,CheckMeasure|null>();
/**
 * The command each finished check ran (#1359), and what coverage and mutation checks measured (#989): the coverage summary the check wrote beside its logs, and the
 * number of surviving mutants in a mutation command's JSON report. A missing or malformed report leaves the event as it was.
 */
export function measuredChecks(native:string,events:TimedEvent[]):TimedEvent[] {
  return events.map(original=>{
    if(!original.check||!['CheckPassed','CheckFailed'].includes(original.stage))return original;
    const command=checkCommand(native,original.directory);
    const event=command?{...original,check:{...original.check,command}}:original;
    if(!original.check.coverage&&!original.check.mutation)return event;
    let measured=checkMeasures.get(event.directory);
    if(measured===undefined){
      measured=null;
      if(contains(native,event.directory)){
        if(event.check!.coverage){
          const summary=json<{format?:unknown;total?:{lines?:{percent?:unknown}};minimums?:{lines?:unknown}}>(join(event.directory,'coverage.json'));
          const lines=summary?.total?.lines?.percent,minimum=summary?.minimums?.lines;
          if(summary&&(lines===null||typeof lines==='number'))measured={coverage:{lines:lines as number|null,
            ...(typeof minimum==='number'?{minimum}:{}),...(typeof summary.format==='string'?{format:summary.format}:{})}};
        }else try{
          const report=join(event.directory,'stdout.log');
          const survivors=statSync(report).size<=mutationReportLimit?JSON.parse(readFileSync(report,'utf8')):undefined;
          if(Array.isArray(survivors)&&survivors.every(item=>typeof item==='string'))measured={mutation:{survivors:survivors.length}};
        }catch{/* No readable report: nothing measured. */}
      }
      if(measured||event.stage==='CheckPassed')checkMeasures.set(event.directory,measured);
    }
    return measured?{...event,check:{...event.check!,measured}}:event;
  });
}
function contains(root:string,path:string) {
  try {
    const target=realpathSync.native(path);
    const local = relative(realpathSync.native(root),target);
    return !!local && !isAbsolute(local) && !local.startsWith('..');
  } catch {return false;}
}

/** A ticket's decision records, kept with its findings ledger across reruns; a finished ticket shows them from there. */
export {ticketDecisions} from '../work/ticket-verdict.ts';
export function ticketLink(binding:TicketBinding|undefined,inReview?:TicketLink['inReview']):TicketLink|undefined {
  if (!binding?.ticket) return;
  const {tracker,id,url} = binding.ticket;
  const identity=boundTicketIdentity(binding.ticket);
  return {label:tracker==='github'?'#'+id:'AB#'+id,url,title:binding.title,...(identity?{identity}:{}),
    ...(binding.settlement?.closed?{closed:true}:inReview?{inReview}:{}),...(binding.unassigned?{unassigned:binding.unassigned}:{})};
}

/** How people name the ticket at an address: #12 on GitHub, AB#12 in Azure DevOps. */
export function ticketAddressLabel(url=''):string|undefined {
  const issue=/\/issues\/(\d+)$/.exec(url)?.[1],item=issue?undefined:azureWorkItem(url)?.id;
  return issue?'#'+issue:item&&'AB#'+item;
}

/** The item a request named, shown beside the tickets unless one of them is bound to it (a project with no tracker keeps it as a link only). */
export function requestedIssueLink(issue:Intake['requestedIssue'],bindings:TicketBinding[],item?:TicketBinding):TicketLink|undefined {
  if (!issue||bindings.some(({ticket})=>ticket&&(ticket.url===issue.url||issue.id!==undefined&&ticket.tracker===issue.tracker&&ticket.id===issue.id))) return;
  const tail=issue.id??new URL(issue.url).pathname.split('/').filter(Boolean).at(-1)??'';
  const label=issue.tracker==='github'?'#'+issue.id:issue.tracker==='azure-devops'?'AB#'+issue.id:/^\d+$/.test(tail)?'#'+tail:new URL(issue.url).hostname;
  return {label,url:issue.url,title:(item?.title!=='Requested item'&&item?.title)||issue.title||'Requested item'+(issue.tracker?'':' (link only)'),...(item?.settlement?.closed?{closed:true}:{}),...(issue.tracker?{}:{external:true as const}),requested:true};
}

/** An address as Crucible keeps it for a source: without the query, the fragment, a closing slash or the sentence's own punctuation. */
function plainAddress(text=''):string {
  const address=text.replace(/[\]),.;!?]+$/,'');
  return URL.canParse(address)?address.replace(/[?#].*$/,'').replace(/\/$/,''):address;
}
/**
 * A request that is little more than a work item's address ("Build this: <address>"), or that names the item beside a few words
 * (`--issue`), is named by that item, as far as its title is known.
 */
export function workItemTitle(request:string|undefined,{sources=[],requestedIssue}:Pick<Intake,'sources'|'requestedIssue'>,requested?:TicketLink):string|undefined {
  const own=withoutHeader(withoutRequestedIssueLine(request??'').split(/\r?\n/)).join('\n'),[found,...others]=own.match(/https?:\/\/[^\s<>()]+/g)??[];
  const address=plainAddress(found??requestedIssue?.url),label=ticketAddressLabel(address);
  if (!label||others.length||[...new Intl.Segmenter(undefined,{granularity:'word'}).segment(own.replace(found??'',''))].filter(word=>word.isWordLike).length>3) return;
  const title=sources.findLast(source=>source.url===address&&source.title)?.title??
    (requestedIssue?.url===address?requestedIssue.title??(requested?.title!=='Requested item'?requested?.title:undefined):undefined);
  return title??(label.startsWith('#')?'Issue '+label:'Work item '+label);
}

/** Fill gaps in the workflow window with terminal receipts from the same delivery scope. */
type RetainedCiEvent = TimedEvent & {identity:string;at:string};
function retainedCiEvents(native:string,bindings:TicketBinding[],checks:CiCheck[],candidate:string,base:string,policyHash:string):RetainedCiEvent[] {
  const indexed=Object.assign({},...bindings.map(binding=>binding.ciEvidence)) as NonNullable<TicketBinding['ciEvidence']>;
  return Object.entries(indexed).flatMap(([identity,item])=>{
    if(item.candidate!==candidate)return [];
    const path=contained(native,item.directory,'ci-evidence.json');
    const receipt=path?json<CiReceipt>(path):undefined;
    if(!receipt||receipt.identity!==identity||receipt.candidate!==candidate||receipt.policyHash!==policyHash||receipt.base!==base||
      !checks.some(check=>isDeepStrictEqual(check,receipt.check))||!validTime(receipt.startedAt)||!validTime(receipt.completedAt))return [];
    const ci={name:receipt.check.name,url:receipt.run?.url};
    const stage=receipt.status==='passed'?'CI passed':receipt.status==='failed'?'CI failed':'CI unavailable';
    const scope={directory:item.directory,identity,candidate,base,policyHash};
    return [{...scope,stage:'Waiting for CI',at:receipt.startedAt,ci},
      {...scope,stage,at:receipt.completedAt,ci:{...ci,conclusion:receipt.conclusion},github:receipt.run?.github,detail:receipt.reason}];
  });
}

function currentCiReceipts(retained:RetainedCiEvent[],events:TimedEvent[],attempt:TimedEvent[]):TimedEvent[] {
  const observed=attempt.filter(event=>event.ci);
  const seen=new Set(observed.map(event=>event.directory));
  const latest=observed.at(-1);
  // CI directories are derived from the validation owner, which is renewed on Re-check.
  const owner=latest?.directory.replace(/-ci-[a-f0-9-]{36}$/i,'');
  const prior=events.slice(0,events.length-attempt.length);
  const lastHold=prior.findLast(event=>event.stage==='NeedsOwner');
  const oldRuns=new Set(prior.filter(event=>event.ci).map(event=>event.directory));
  const cutoff=attempt[0]?.stage==='Submitted'||attempt[0]?.stage==='Working' ? attempt[0].at??lastHold?.at : lastHold?.at;
  const firstObservation=observed[0]?.at;
  // The Runner finishes local checks before launching hosted CI. A window that
  // starts with local checks can outlive the Re-check submission and owner hold.
  const beforeCi=observed.length?attempt.slice(0,attempt.indexOf(observed[0]!)):attempt;
  const localBoundary=beforeCi.filter(event=>event.check).flatMap(event=>[event.at,event.check?.startedAt])
    .filter(validTime).sort().at(-1);
  const launches=new Map(retained.filter(event=>event.stage==='Waiting for CI').map(event=>[event.directory,event.at]));
  // A bounded workflow window and a shortened artifact name can hide the boundary.
  // A terminal failure ends that CI loop, so it cannot precede a later run in the same attempt.
  const earlierFailure=firstObservation&&retained.filter(event=>
    (event.stage==='CI failed'||event.stage==='CI unavailable')&&event.at<firstObservation&&!seen.has(event.directory))
    .map(event=>event.at).sort().at(-1);
  const boundary=cutoff||earlierFailure;
  return retained.filter(event=>{
    if(seen.has(event.directory))return true;
    if(oldRuns.has(event.directory))return false;
    if(owner&&owner!==latest?.directory&&event.directory!==suffixedArtifactDirectory(owner,'-ci-'+event.identity))return false;
    const launched=launches.get(event.directory)!;
    return (!boundary||launched>boundary)&&(!localBoundary||launched>=localBoundary);
  });
}

function retainedReviewScope(native:string,directory:string|undefined,candidate:string|undefined):
  {base:string;policyHash:string}|undefined {
  if(!directory||!candidate)return;
  const path=contained(native,directory,'invocation.json');
  if(!path)return;
  try{
    const invocation=json<Invocation>(path);
    if(!invocation||invocation.directory!==directory)return;
    const input=readInvocationInput(invocation), marker='\n\nVerification candidate:\n';
    const index=input?.lastIndexOf(marker)??-1;
    if(!input||index<0)return;
    const scope=JSON.parse(input.slice(index+marker.length));
    if(scope.candidate===candidate&&typeof scope.base==='string'&&typeof scope.policyHash==='string')return scope;
  }catch{return;}
}

/** The target's commit and the files in conflict, from the retained output of Crucible's own merge (`prepareSourceReconciliation`). */
function targetConflict(root:string,verification:{base?:unknown;directory?:unknown;findings?:unknown[]}|undefined):Pick<Repair,'target'> {
  const {base,directory,findings}=verification??{};
  if(typeof base!=='string'||!/^[0-9a-f]{40,64}$/.test(base)||typeof directory!=='string'||
    !/^Reconcile the candidate with the current target/.test(String(findings?.[0])))return {};
  const path=contained(root,directory,'stdout.log');
  const files=new Set<string>();
  if(path&&statSync(path).size<=1024*1024)for(const [,merged,removed] of readFileSync(path,'utf8')
    .matchAll(/^CONFLICT (?:\([^)]*\): Merge conflict in (.+?)|\(modify\/delete\): (.+?) deleted in .+)\r?$/gm))files.add(merged??removed!);
  return {target:{commit:base,files:[...files].slice(0,5)}};
}

/** The findings the repairing Developer received: the evidence JSON appended to its input after "Repair evidence:". */
export function repairEvidence(directory:string):Omit<Repair,'round'|'at'>|undefined {
  let input:string;
  try {
    const path = join(directory,'stdin.txt');
    const {size} = statSync(path);
    if (size>16*1024*1024) return;
    input = readFileSync(path,'utf8');
  } catch {return;}
  const marker = input.lastIndexOf('Repair evidence:\n');
  if (marker<0) return;
  try {
    const evidence = JSON.parse(input.slice(marker+'Repair evidence:\n'.length));
    const findings = (evidence?.verification?.findings ?? []).filter((item:unknown)=>typeof item==='string').map(trimFinding).slice(0,8);
    const check = findings.some((item:string)=>/^(Required check |Check failed after a passed review)/.test(item));
    const merge = findings.some((item:string)=>/^Reconcile the candidate with the current target/.test(item)) || !!evidence?.verification?.reconciliation;
    // A rejection recorded in the Developer's own directory came before any review: the Factory could not take the submission.
    return {cause:merge?'Merge':check||evidence?.verification?.checkFailure?'Check':submissionRejection(evidence?.verification)?'Submission':'Verifier',findings,
      ...targetConflict(dirname(directory),evidence?.verification)};
  } catch {return;}
}
/** Long findings keep their start and the end of any command output, which is where failures show. */
function trimFinding(text:string):string {
  const value = text.replace(/\r/g,'').trim();
  if (value.length<=1600) return value;
  const split = value.indexOf('Its output ends:');
  if (split>=0) return value.slice(0,Math.min(split,400))+'\n…\n'+value.slice(-1100);
  return value.slice(0,1500)+'…';
}

const roleOf = (directory:string) => {
  const name = basename(directory);
  if (/-triage-\d+$/.test(name)) return 'Orchestrator';
  if (/^(verifier|developer|check)(?:-|$)/.test(name) || /-ruling-review-\d+$/.test(name)) {
    return contributionName(directory) ?? (/^verifier/.test(name)||/-ruling-review-\d+$/.test(name)?'Verifier':/^developer/.test(name)?'Developer':'Runner');
  }
  const role = json<{agent?:{role?:string}}>(join(directory,'invocation.json'))?.agent?.role;
  return role ? role[0]!.toUpperCase()+role.slice(1) : 'Worker';
};

/** The input a role invocation received: its retained launch input, else the stdin it was given. */
function invocationInput(directory:string):string|undefined {
  try {
    const spec = json<Invocation>(join(directory,'invocation.json'));
    const input = spec ? readInvocationInput({...spec,directory}) : undefined;
    if (input) return input;
  } catch {/* The retained input is gone or changed; fall back to stdin. */}
  try {
    const path = join(directory,'stdin.txt');
    return statSync(path).size<=16*1024*1024 ? readFileSync(path,'utf8') : undefined;
  } catch {return;}
}

function contributionName(directory:string):string|undefined {
  const parent = dirname(directory);
  if (basename(dirname(parent))!=='team') return;
  const assignment = suppliedAssignment(invocationInput(directory))?.assignment;
  const key = (assignment as {key?:unknown}|undefined)?.key;
  return typeof key==='string'&&key ? 'Helper '+key : undefined;
}

const committed = new Map<string,Invariant[]>();
/**
 * The invariants a review was judged against: the ones its own assignment carried, or, when that input is not retained,
 * the ARCHITECTURE.md at the reviewed candidate, read the same way the Factory supplies it. Empty when neither is known.
 */
export function reviewedInvariants(directory:string,candidate?:string,repo?:string):Invariant[] {
  const assignment = suppliedAssignment(invocationInput(directory));
  if (assignment) return suppliedInvariants(assignment).invariants;
  if (!repo || !candidate || !/^[0-9a-f]{7,64}$/i.test(candidate)) return [];
  const key = repo+'\0'+candidate;
  if (!committed.has(key)) {
    try {committed.set(key,committedInvariants(repo,candidate));}
    catch {return [];}
  }
  return committed.get(key)!;
}

/** The open budget waits of a state. A foreground Orchestrator session shows its own wait in its terminal; a re-checked one resumes. */
export const openCostHolds=(state:string,policyOf?:(goal:string)=>CostPolicy|undefined):CostHold[]=>readCostLedger(state,ledger=>ledger.holds(normalizedCostState(state))
  .filter(hold=>!hold.recheck&&!hold.id.startsWith('foreground:'))
  .map(hold=>{
    const policy=policyOf?.(hold.scope.goal),raise=policy&&budgetRaise(ledger.suggestRaise(hold.scope,policy),hold.scope.project);
    return {id:hold.id,...(hold.since?{since:hold.since}:{}),goal:hold.scope.goal,...(hold.scope.ticket?{ticket:hold.scope.ticket}:{}),reason:hold.reason,
      ...(policy?{limits:reachedLimits(ledger.budgets(hold.scope,policy),hold.scope.project)}:{}),...(raise?{raise}:{})};
  }))??[];
/** The limits that still stop a held turn, as they are set now; none when the owner raised them or a new day began. */
const reachedLimits=(budgets:BudgetState[],project:string):NonNullable<CostHold['limits']>=>budgets.filter(budget=>budget.state==='held').map(({scope,role,limits,spend})=>({
  of:scope==='machine'?'the limit for this computer':scope==='project'?`the limit for project ${project}`:`${scope==='role'?`the ${role}'s part of `:''}the limit for one request in project ${project}`,
  daily:scope==='project'||scope==='machine',
  used:costUnits.filter(unit=>limits[unit]!==undefined&&spend[unit]>=limits[unit]).map(unit=>plainAmount(unit,spend[unit])).join(' and '),
  limit:costUnits.filter(unit=>limits[unit]!==undefined&&spend[unit]>=limits[unit]).map(unit=>plainAmount(unit,limits[unit]!)).join(' and ')}));
const costUnits=['tokens','usd'] as const;

/** A Verifier's verdict JSON; a verdict recorded against the author's directory belongs to its sibling Verifier. */
/** The largest Verifier log the dashboard parses; a larger one reads as no valid verdict. */
export const VERDICT_LOG_LIMIT = 8*1024*1024;
/** Parses of role logs, for tests: each file version is parsed once. */
export const verdictReads = {count:0};
const verdicts = new Map<string,{key:string;value:Record<string,unknown>|undefined}>();
/** A role's structured result, parsed once per file version (device, inode, size, modification time) and never past the size bound. */
export function roleOutcome(directory:string,decisionField?:'decision'):Record<string,unknown>|undefined {
  const path = join(directory,'stdout.log');
  let stat;
  try {stat = statSync(path,{bigint:true});} catch {return;}
  const key = [stat.dev,stat.ino,stat.size,stat.mtimeNs].join(':');
  const cacheKey = decisionField ? path+'\0'+decisionField : path;
  const known = verdicts.get(cacheKey);
  if (known?.key===key) return known.value;
  let value:Record<string,unknown>|undefined;
  if (stat.size<=BigInt(VERDICT_LOG_LIMIT)) {
    verdictReads.count++;
    try {value = roleResult(directory,decisionField);} catch {value = undefined;}
  }
  verdicts.set(cacheKey,{key,value});
  if (verdicts.size>800) verdicts.delete(verdicts.keys().next().value!);
  return value;
}
function retainedReviewInput(native:string,directory:string){
  const path=contained(native,directory,'invocation.json');
  const spec=path?json<Invocation>(path):undefined;
  try{return spec?readInvocationInput({...spec,directory}):undefined;}catch{return;}
}

function capturedTicketCases(native:string,revision:number,url:string){
  const {directory,invocation}=dispatchedIssueLocation(join(native,'temporal-'+revision),url);
  if(!contained(native,directory,'issue.json')||!contained(native,directory,'dispatch.sha256'))return;
  const source=readDispatchedIssue(url,invocation,directory,issueBudget());
  if(source.status!=='read')return;
  try{
    const {body}=JSON.parse(validateSourceArtifact(source)!.toString('utf8'));
    return typeof body==='string'?closedCaseBlock(body):undefined;
  }catch{return;}
}

function readVerdict(native:string,directory:string,rejected=false,repo?:string){
  const name = basename(directory);
  const candidates = /^developer/.test(name) ? [join(dirname(directory),name.replace(/^developer/,'verifier')),join(dirname(directory),'verifier')] : [directory];
  for (const candidate of candidates) {
    if (!contained(native,candidate,'stdout.log')) continue;
    const raw = roleOutcome(candidate);
    if (!raw) continue;
    const reported = Array.isArray(raw?.invariants) && raw.invariants.length;
    try {return verdictView(raw,rejected,reported?reviewedInvariants(candidate,typeof raw?.candidate==='string'?raw.candidate:undefined,repo):[],
      retainedReviewInput(native,candidate));}
    // One unreadable verdict reads as such; it never leaves the whole dashboard on its last snapshot.
    catch(error) {return {pass:raw.pass===true&&!rejected,summary:`Verdict unreadable: ${error instanceof Error?error.message:String(error)}`,points:[],followUps:[],details:[]};}
  }
  return;
}

function invocationStarted(native:string,directory:string) {
  const path=contained(native,directory,'started.json');
  return path?json<{id?:string;startedAt?:string}>(path):undefined;
}

/** The Factory rejects this review whatever it passed: a weakened measure (#1183) or a reported invariant broke it. Reports on invariants the ticket left out of scope are ignored, as the Factory ignores them. */
const factoryRejects = (raw:Record<string,unknown>,input?:string) => {
  const reported = inScopeReports(raw.invariants,suppliedAssignment(input));
  return measureFindings(raw).length>0 || Array.isArray(reported) && reported.some(item=>
    !!item&&typeof item==='object'&&['violated','changed'].includes((item as {status?:unknown}).status as string));
};

/** Count a recorded individual pass while the workflow is still collecting the other reviews. */
function recordedReviewPass(native:string,event:Pick<TimedEvent,'directory'|'candidate'>):boolean {
  const raw = contained(native,event.directory,'stdout.log') ? roleOutcome(event.directory) : undefined;
  if(!raw)return false;
  const {verdict}=classifyCaseFindings(raw,retainedReviewInput(native,event.directory));
  return verdict.pass===true && !verdict.waiting && (!event.candidate||namesCandidate(verdict.candidate,event.candidate)) &&
    !verdictFindings(verdict.findings).length && !factoryRejects(verdict,retainedReviewInput(native,event.directory));
}

function triageTurn(result:{exitCode?:number;failure?:string;failureCode?:string}|undefined,raw?:Record<string,unknown>):TriageTurnView {
  if (result?.exitCode!==0||result.failure||result.failureCode) return {status:'Ended without completing'};
  const status = 'Completed' as const;
  const text = (value:unknown) => typeof value==='string' ? readableText(value).trim()||undefined : undefined;
  const reason = text(raw?.why) ?? text(raw?.separable) ?? text(raw?.problemSummary);
  const title = text(raw?.title);
  switch (raw?.decision) {
    case 'decline-narrowing':
      return {status,decision:'Kept the acceptance',reason,direction:'Continue repairs under the current acceptance.'};
    case 'recheck':
      return {status,decision:'Requested a re-check',reason,direction:'Run the check again.'};
    case 'ask':
    case 'ask-owner':
      return {status,decision:'Asked for your decision',reason,direction:text(raw.question)};
    case 'rule':
      return {status,decision:title?'Proposed a ruling · '+title:'Proposed a ruling',reason,direction:text(raw.rule)};
    case 'split':
    case 'narrow': {
      const remainder = raw.remainder as {outcome?:unknown}|undefined;
      const proposal = raw.decision==='split'?'Proposed splitting the work':'Proposed narrowing the ticket';
      const followUp = text(remainder?.outcome);
      const direction = [text(raw.loss),followUp?'Follow-up work · '+followUp:undefined].filter(Boolean).join('\n');
      const keptAcceptance = Array.isArray(raw.acceptance) ? raw.acceptance.flatMap(item=>text(item)??[]) : [];
      const offByDefault = raw.decision==='narrow' ? text(raw.offByDefault) : undefined;
      if (offByDefault) keptAcceptance.push(offByDefault);
      return {status,decision:title?proposal+' · '+title:proposal,reason,direction:direction||undefined,
        ...(keptAcceptance.length?{keptAcceptance}:{})};
    }
    default:
      return {status};
  }
}

/** Event times come from the invocation receipts when the workflow did not stamp them. */
export function timedEvents(native:string,events:NonNullable<Report['progress']>[number]['events'],closedAt?:string,repo?:string):TimedEvent[] {
  const observations=new Map<string,ReturnType<typeof guardDenials>>();
  const timed = events.map((event,index)=>{
    const started=invocationStarted(native,event.directory);
    // A resumed Developer reports the invocation it resumes; the newest Working directory's own receipt still gives its start.
    if (event.stage==='Working' && !event.at && started?.startedAt && event.invocation && started.id!==event.invocation &&
      !events.slice(index+1).some(other=>other.stage==='Working')) event = {...event,at:started.startedAt};
    const resultPath = contained(native,event.directory,'result.json');
    const result = resultPath ? json<UsageReceipt & {id:string;completedAt?:string;exitCode?:number;failure?:string;failureCode?:string;
      verificationTiming?:{startedAt?:string;runMs?:number}}>(resultPath) : undefined;
    // Events rebuilt from a finished result carry no invocation ID; their directory alone identifies the receipt.
    const start = !event.invocation||started?.id===event.invocation ? started?.startedAt : undefined;
    const matchingResult = !event.invocation||result?.id===event.invocation ? result : undefined;
    const end = matchingResult?.completedAt;
    const triage = event.stage==='Triage'&&validTime(end)
      ? triageTurn(matchingResult,contained(native,event.directory,'stdout.log') ? roleOutcome(event.directory,'decision') : undefined)
      : undefined;
    const reviewPassed = event.stage==='Verifying' && validTime(end) && matchingResult?.exitCode===0 &&
      !matchingResult.failure && !matchingResult.failureCode && recordedReviewPass(native,event);
    const timing = matchingResult?.verificationTiming;
    const checkStart = event.stage==='Checking' ? event.check?.startedAt??timing?.startedAt??(validTime(end)?start:undefined) : undefined;
    const check = event.check && {...event.check,
      ...(validTime(checkStart)?{startedAt:checkStart}:{}),
      ...(Number.isFinite(timing?.runMs)?{runMs:timing!.runMs}:{})};
    const usage = matchingResult?.codebaseMemoryUsage ? usageEvidence(matchingResult) :
      (!event.invocation||started?.id===event.invocation) ? observedUsage(native,event.directory) : {};
    let guardEvents=observations.get(event.directory);
    if(!guardEvents){
      guardEvents=contained(native,event.directory)?guardDenials(event.directory):[];
      observations.set(event.directory,guardEvents);
    }
    const observedGuardDenials=guardEvents.filter(row=>row.observed===true&&
      (!event.invocation||row.invocation===event.invocation)).length;
    const at = event.at ?? (['Submitted','Verified','Rejected',MERGE_CONFLICT_STAGE,SENT_BACK_STAGE,'Unavailable','CheckPassed','CheckFailed','CheckSuperseded'].includes(event.stage) ? end :
      event.stage==='Contribution integrated' ? closedAt :
      ['Delivered','Completed','Contributed'].includes(event.stage) ? closedAt ?? end : start);
    const progress=ciRunProgress(native,event);
    const fallbackPath=event.stage==='Working'&&contained(native,event.directory,remoteWriterFallbackFile);
    const remoteWriterFallback=fallbackPath?json<string>(fallbackPath):undefined;
    return {stage:event.stage,directory:event.directory,...(validTime(at)?{at}:{}),
      ...(['Working','Submitted','Verifying','Triage','Reviewing ruling'].includes(event.stage)&&validTime(end)?{end}:{}),...usage,
      ...(reviewPassed?{reviewPassed:true}:{}),...(observedGuardDenials?{observedGuardDenials}:{}),
      ...(event.detail?{detail:event.detail.replace(/\s+/g,' ').trim().slice(0,600)}:{}),
      ...(typeof remoteWriterFallback==='string'?{remoteWriterFallback:remoteWriterFallback.replace(/\s+/g,' ').trim().slice(0,600)}:{}),
      ...(event.candidate?{candidate:event.candidate}:{}),...(event.base?{base:event.base}:{}),...(check?{check}:{}),...(event.resumeAt?{resumeAt:event.resumeAt}:{}),
      ...(event.ci?{ci:event.ci}:{}),...(event.policyHash?{policyHash:event.policyHash}:{}),
      ...(progress?.lockWait&&event.stage==='Waiting for CI'?{detail:progress.lockWait,ci:{...event.ci!,state:'locked'}}:
        progress?.github?{github:progress.github,ci:{...event.ci!,url:progress.url,...(progress.ended?{state:'ended'}:{})},...(event.stage==='Waiting for CI'?{at:progress.at}:{})}:
        progress&&event.stage==='Waiting for CI'?{at:progress.at,ci:{...event.ci!,url:progress.url,state:progress.state}}:{}),
      ...(triage?{triage}:{}),
      ...(['Verified','Rejected'].includes(event.stage)?(verdict=>verdict?{verdict}:{})(readVerdict(native,event.directory,event.stage==='Rejected',repo)):{})} as TimedEvent;
  });
  // A hold for the owner starts when the rejection that caused it came back, not when its Developer started.
  timed.forEach((event,index)=>{if (event.stage==='NeedsOwner' && !events[index]!.at && index) {const before = timed.slice(0,index).flatMap(item=>[item.at,item.end]).filter(validTime).sort().at(-1);if (before) event.at = before; else delete event.at;}});
  return timed;
}

function ciRunProgress(native:string,event:NonNullable<Report['progress']>[number]['events'][number]):CiRunProgress|undefined {
  if(!['Waiting for CI','CI passed','CI failed','CI unavailable'].includes(event.stage)||
    !event.ci||!event.candidate||!event.base)return;
  const path=contained(native,event.directory,'ci-progress.json');
  const progress=path?json<CiRunProgress>(path):undefined;
  // Each wait has an identity of its own, so times need no comparison: the file is written before the workflow shows what it says (portal fault 430).
  if(!progress||progress.identity!==event.invocation||progress.candidate!==event.candidate||progress.base!==event.base||
    progress.name!==event.ci.name||!validTime(progress.at))return;
  if(typeof progress.lockWait==='string'&&
    /^waiting for the export lock \(held by (?:(?:AB)?#\d+|a local ticket|CI branch cleanup), since [\d:T.Z-]+\)$/.test(progress.lockWait))return progress;
  if((typeof progress.github?.status==='string'||['queued','running','unavailable'].some(state=>state===progress.state))&&
    typeof progress.url==='string'&&/^https:\/\/(?:github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/|dev\.azure\.com\/[\w-]+\/[\w.~()%-]+\/_build\/results\?buildId=)[1-9]\d*$/.test(progress.url))return progress;
}

type UsageReceipt = Pick<TimedEvent,'codebaseMemoryUsage'|'codebaseMemoryRole'>;
function usageEvidence(result?:UsageReceipt):UsageReceipt {
  if(!result?.codebaseMemoryUsage)return {};
  return {codebaseMemoryUsage:result.codebaseMemoryUsage,codebaseMemoryRole:result.codebaseMemoryRole};
}

function observedUsage(native:string,directory:string):UsageReceipt {
  if(!contained(native,directory,'codebase-memory-lifecycle.jsonl'))return {};
  const guard=join(directory,'mvp-guard');
  try{
    const codebaseMemoryUsage=readCodebaseMemoryUsage(contained(native,guard,'codebase-memory-usage.jsonl')?guard:undefined,directory);
    return {codebaseMemoryUsage};
  }catch{return {};}
}

/**
 * The invocations of a ticket that ran before the workflow's own events begin (an earlier run of the same outcome, or one
 * resumed after an amendment), rebuilt in time order from their receipts: each Developer and each Verifier with its verdict.
 */
/**
 * A path under the artifact root, or undefined: the directory and (when named) the file must be real, not a link (a symbolic
 * link, a junction, or a file with more than one hard link), and both must resolve inside the root.
 */
export function contained(root:string,directory:string,file?:string):string|undefined {
  try {
    const folder = lstatSync(directory,{throwIfNoEntry:false});
    if (!folder?.isDirectory() || folder.isSymbolicLink()) return;
    if (!file) return contains(root,directory)?directory:undefined;
    const path = join(directory,file), entry = lstatSync(path,{throwIfNoEntry:false});
    if (!entry?.isFile() || entry.isSymbolicLink() || entry.nlink>1 || !contains(root,directory) || !contains(root,path)) return;
    return path;
  } catch {return;}
}

/** Contribution reviews and triage can run outside the ticket's reported delivery rounds. */
export function ticketRelatedSteps(native:string,events:TimedEvent[],active:string[]=[],closedAt?:string,repo?:string):StepView[] {
  const author = events.find(event=>event.stage==='Working'&&contains(native,event.directory));
  if (!author) return [];
  const root = dirname(author.directory), team = join(root,'team');
  const hold = events.findLast(event=>event.stage!=='Contribution integrated');
  const cutoff = closedAt ?? (hold?.stage==='NeedsOwner'?hold.at:undefined);
  const directories = invocationDirectories(team,'started.json').filter(directory=>
    dirname(dirname(directory))===team&&/^verifier(?:-|$)/.test(basename(directory)) ||
    dirname(dirname(dirname(directory)))===team&&/^developer(?:-|$)/.test(basename(dirname(directory)))&&/^reconcile-/.test(basename(directory)));
  try {
    directories.push(...readdirSync(root,{withFileTypes:true}).filter(entry=>entry.isDirectory()&&/-triage-\d+(?:-correction)?$/.test(entry.name))
      .map(entry=>join(root,entry.name)));
  } catch {/* No retained triage directories. */}
  const steps = directories.flatMap((directory):StepView[]=>{
    const read = <T>(file:string) => {const path=contained(native,directory,file);return path?json<T>(path):undefined;};
    const started=invocationStarted(native,directory);
    const result = read<{id?:string;completedAt?:string;exitCode?:number;failure?:string;failureCode?:string}>('result.json');
    const at = started?.startedAt, end = started?.id===result?.id ? result?.completedAt : undefined;
    if (!validTime(at) || (cutoff&&(at>cutoff||end&&end>cutoff)) || (!validTime(end)&&!active.includes(directory))) return [];
    const id = 'related-'+createHash('sha256').update(relative(root,directory)).digest('hex').slice(0,16);
    if (basename(directory).startsWith('reconcile-')) {
      const invocation = read<{id?:string;args?:string[]}>('invocation.json');
      // The retained command binds this successful merge to the lead head it was given.
      const base = /'Reconcile contribution with lead head','--',"([a-f0-9]{40,64})"\]/.exec(invocation?.args?.[1]??'')?.[1];
      if (!base || !started?.id || invocation?.id!==started.id || !validTime(end) || result?.exitCode!==0 || result.failure || result.failureCode) return [];
      const developer = dirname(directory);
      const contribution = contributionName(developer)??'Helper '+basename(dirname(developer));
      return [{id,name:contribution,contribution,state:'done',at,end,note:'reconciled onto lead head '+base}];
    }
    const isTriage = dirname(directory)===root;
    const raw = end&&contained(native,directory,'stdout.log') ? roleOutcome(directory,isTriage?'decision':undefined) : undefined;
    if (isTriage) {
      const triage = end ? triageTurn(result,raw) : undefined;
      const proposal = typeof raw?.title==='string' && ['rule','split','narrow'].includes(String(raw.decision))
        ? 'proposed: '+raw.title : undefined;
      const note = triage?.status==='Completed' ? proposal??triage.decision : undefined;
      return [{id,name:'Orchestrator triage',state:end?'done':'current',at,end,note,...(triage?{triage}:{})}];
    }
    const contribution = contributionName(directory)??'Helper '+basename(dirname(directory));
    const verdict = typeof raw?.pass==='boolean' ? readVerdict(native,directory,!raw.pass||factoryRejects(raw,retainedReviewInput(native,directory)),repo) : undefined;
    return [{id,name:contribution+' · Verifier',contribution,state:!end?'current':verdict?.pass?'done':'failed',at,end,verdict,
      note:verdict?(verdict.pass?'passed: ':'rejected: ')+verdict.summary:end?noVerdict:undefined}];
  });
  const integrated = new Map<string,StepView>();
  for (const event of events) {
    if (event.stage!=='Contribution integrated'||!event.detail||!contained(native,event.directory)||!contains(team,event.directory)||
      (cutoff&&event.at&&event.at>cutoff)) continue;
    const contribution = 'Helper '+event.detail;
    const id = 'integrated-'+createHash('sha256').update(relative(root,event.directory)+'\0'+event.at).digest('hex').slice(0,16);
    integrated.set(id,{id,name:contribution,contribution,state:'done',at:event.at,note:'closed as integrated'});
  }
  const timestamp = (step:StepView) => step.at ? Date.parse(step.at) : Infinity;
  return [...steps,...integrated.values()].sort((a,b)=>timestamp(a)-timestamp(b));
}
/**
 * The newest final review of a split request: the aggregate Verifier the goal workflow starts once every ticket is checked
 * (a run directory with aggregate-base.txt beside the outcome directories). Running while it has no result.
 */
export function aggregateReview(native:string,revision?:number):NonNullable<GoalFacts['aggregateReview']>|undefined {
  let runs:string[];
  try {runs = readdirSync(native).filter(name=>revision===undefined?/^temporal-\d+$/.test(name):name==='temporal-'+revision);} catch {return;}
  let newest:NonNullable<GoalFacts['aggregateReview']>|undefined;
  for (const run of runs) {
    let names:string[];
    try {names = readdirSync(join(native,run));} catch {continue;}
    for (const name of names) {
      const base = join(native,run,name), directory = join(base,'verifier');
      if (!contained(native,base,'aggregate-base.txt')) continue;
      const started=invocationStarted(native,directory);
      if (!validTime(started?.startedAt) || newest && Date.parse(newest.at)>=Date.parse(started.startedAt)) continue;
      const resultPath = contained(native,directory,'result.json');
      const end = resultPath ? json<{completedAt?:string}>(resultPath)?.completedAt : undefined;
      const raw = end && contained(native,directory,'stdout.log') ? roleOutcome(directory) : undefined;
      const rawFindings = Array.isArray(raw?.findings) ? raw.findings : [];
      const findings = rawFindings.filter((line):line is string=>typeof line==='string'&&!!line.trim());
      const summary = typeof raw?.summary==='string'&&raw.summary.trim() || findings[0];
      const waiting = raw?.waiting as {kind?:string;reason?:string}|undefined;
      newest = {directory,at:started.startedAt,...(validTime(end)?{end}:{}),
        ...(typeof raw?.pass==='boolean'?{pass:raw.pass&&!rawFindings.length,...(findings.length?{findings}: {})}:{}),
        ...(validTime(end)&&waiting?.kind==='external'&&typeof raw?.pass!=='boolean'
          ?{unavailable:typeof waiting.reason==='string'&&waiting.reason.trim()?trimFinding(waiting.reason):'The Verifier was waiting for external evidence.'}:{}),
        ...(summary?{summary:readableText(summary.trim())}:{}),
        ...(typeof raw?.repairOutcome==='string'?{sendsBack:raw.repairOutcome}:{})};
    }
  }
  if (newest && !newest.end) {
    const live = latestActivity([newest.directory],newest.directory), wait = providerWait(newest.directory);
    if (wait) newest.wait = wait;
    if (live?.now) newest.tail = {role:'Verifier',text:live.now,at:live.at,...(live.command?{command:live.command}:{})};
  }
  return newest;
}
export function earlierInvocations(native:string,events:TimedEvent[],repo?:string):TimedEvent[] {
  const first = events.find(event=>/^(developer|verifier)/.test(basename(event.directory)));
  if (!first || !contains(native,first.directory)) return [];
  const parent = dirname(first.directory), known = new Set(events.map(event=>basename(event.directory)));
  const begins = Date.parse(first.at ?? invocationStarted(native,first.directory)?.startedAt ?? '');
  if (!Number.isFinite(begins)) return [];
  let names:string[];
  try {names = readdirSync(parent);} catch {return [];}
  const rebuilt = names.filter(name=>/^(developer|verifier)/.test(name) && !/-(?:triage|ruling-review)-\d+$/.test(name) && !known.has(name)).flatMap(name=>{
    const directory = join(parent,name);
    // Every candidate and every file is checked before it is opened: a sibling junction or a linked receipt is not this ticket's.
    if (!contained(native,directory)) return [];
    const read = <T>(file:string) => {const path = contained(native,directory,file);return path ? json<T>(path) : undefined;};
    const started=invocationStarted(native,directory),result=read<UsageReceipt & {completedAt?:string;id?:string}>('result.json');
    if (!validTime(started?.startedAt) || Date.parse(started.startedAt)>=begins) return [];
    const done = validTime(result?.completedAt) ? result.completedAt : undefined;
    const raw = contained(native,directory,'stdout.log') ? roleOutcome(directory) : undefined;
    const observedGuardDenials=guardDenials(directory,started.id).filter(row=>row.observed===true).length;
    const usage = {...(started.id===result?.id ? usageEvidence(result) : {}),
      ...(observedGuardDenials?{observedGuardDenials}:{})};
    // A Developer submitted only when its result names a candidate; a run that merely ended says the result is unavailable.
    if (name.startsWith('developer')) return [{stage:'Working',directory,at:started.startedAt,...usage},
      ...(done?[{stage:typeof raw?.candidate==='string'&&raw.candidate||raw?.coordination?'Submitted':'Ended',directory,at:done}]:[])];
    if (!done) return [{stage:'Verifying',directory,at:started.startedAt,...usage}];
    // The run ended but left no readable verdict: say so, never a pass.
    if (typeof raw?.pass!=='boolean') return [{stage:'Verifying',directory,at:started.startedAt,...usage},{stage:'Unavailable',directory,at:done}];
    // The Factory enforces invariants itself: a raw pass with a broken invariant was a rejection.
    const passed = raw.pass && !factoryRejects(raw,retainedReviewInput(native,directory));
    const verdict = readVerdict(native,directory,!passed,repo);
    return [{stage:'Verifying',directory,at:started.startedAt,...usage},{stage:passed?'Verified':'Rejected',directory,at:done,...(verdict?{verdict}:{})}];
  });
  return rebuilt.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
}

/** Names the cloud and session of each hosted Developer. The run branch, kept in its own folder, finds the request also after the goal ended. */
export function hostedDevelopers(native:string,events:TimedEvent[],requests:readonly RemoteWriterRequest[]):TimedEvent[] {
  if(!requests.length)return events;
  return events.map(event=>{
    const path=event.stage==='Working'&&contained(native,event.directory,remoteWriterGuardFile);
    const branch=path?json<{branch?:string}>(path)?.branch:undefined;
    const request=branch?requests.find(item=>item.runBranch===branch):undefined;
    return request?{...event,hosted:{runner:remoteWriterRunnerLabel[request.runner??'claude'],...(request.sessionUrl?{url:request.sessionUrl}:{})}}:event;
  });
}

export const missingRetry = 30*60_000;
export function runNotFound(error:unknown):boolean {
  for (let cause=error as {message?:unknown;cause?:unknown}|undefined,depth=0; cause&&depth<5; cause=cause.cause as typeof cause,depth++) {
    if (/not ?found/i.test(String(cause.message??''))) return true;
  }
  return false;
}
/** 0 skips a run this refresh; higher values are read first. Live runs lead, then stale RUNNING caches, then unread runs. */
export function readPriority(run:string|undefined,reports:Map<string,Sample<Report>>,running:Set<string>,
  missing:Map<string,number>,at=Date.now()):number {
  if (!run) return 0;
  if (running.has(run)) return 4;
  const known = reports.get(run)?.value;
  if (known?.status==='RUNNING') return 3;
  if (known) return 0;
  const lost = missing.get(run);
  return lost!==undefined && at-lost<missingRetry ? 0 : lost!==undefined ? 1 : 2;
}

export class DashboardData {
  sampledAt?:string;
  stallObservations:ReadonlyMap<string,StallGoal>=new Map();
  /** Since when the worker is up without a gap, as far as the stall looks saw it. A gap is a restart or a sleep of the machine. */
  private workerSeen?:{since:number;last:number};
  private readonly decodedIntakes=new Map<string,Intake>();
  private readonly history=new Map<string,{inputs:unknown[];facts:GoalFacts;checkedAt:number;ledgers:string[];ledgerRevision:number}>();
  private readonly artifactVersions=new Map<string,number>();
  private artifactEpoch=0;
  private readonly ledgerVersions=new Map<string,number>();
  private ledgerRevision=0;
  private readonly listeners=new Map<string,FSWatcher>();
  private classified?:{facts:GoalFacts[];changes:unknown;goals:GoalView[];at:number;expires:number};
  private readonly views=new Map<boolean,{goals:GoalView[];context:Omit<Parameters<typeof dashboardView>[1],'at'>;view:DashboardView}>();
  private recovery?:string;
  private workerStart?:WorkerStart;
  private needsRetention=true;
  private readonly stallCiReads=new StallCiReads();
  private readonly idleSince=new Map<string,{since:string;seen:number}>();
  private readonly pendingStallReports=new Map<string,Report>();
  readonly reports = new Map<string,Sample<Report>>();
  readonly missing = new Map<string,number>();
  readonly turnEnds = new Map<string,string>();
  readonly turnMissing = new Set<string>();
  /** Temporal reports no pause time; the first refresh that saw a run paused stands in for it. */
  readonly pausedSince = new Map<string,string>();
  /** The last ten distinct activities of each live ticket, kept across refreshes for the detail's scrolling tail. */
  readonly activity = new Map<string,{role:string;text:string;at?:string;command?:string}[]>();
  remember(key:string,tail:{role:string;text:string;at?:string;command?:string}|undefined) {
    const list = this.activity.get(key) ?? [];
    if (tail && (list.at(-1)?.text!==tail.text||list.at(-1)?.command!==tail.command)) {list.push(tail);if (list.length>10) list.shift();this.activity.set(key,list);}
    if (this.activity.size>400) this.activity.delete(this.activity.keys().next().value!);
    return [...list];
  }
  readonly pushed = new Map<string,{refs:string;branches:string[]}>();
  private readonly remotes = new Map<string,{at:number;refs:Promise<string|undefined>}>();
  private readonly mainBranches = new Map<string,Promise<{main?:string;remote:boolean}>>();
  private readonly azureRepositories = new Map<string,Promise<string|undefined>>();
  readonly reading = new Set<string>();
  private readonly workerRecoveryProblems = new Map<string,string>();
  health:Sample<{runs:Set<string>;unavailableBindings?:Set<string>}> = {};
  readonly retainedFile:string;
  retainedKey = '';

  readonly state:string;
  readonly temporalUi:string;
  private readonly runtime={address:process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233',
    namespace:process.env.HERDR_TEMPORAL_NAMESPACE??'default',taskQueue:''};
  readonly build:string;
  private readonly install:string;
  private readonly version=readPackageVersion();
  private fallbackVersionLabel?:string;
  private guardSummary?:{release:string;expires:number;line?:string};
  private readonly spendCache=new Map<string,{expires:number;value:GoalSpendMap[string]|undefined}>();
  /** The last budget waits read: a ledger that cannot be read for a moment does not close and reopen them. */
  private costHolds:CostHold[]=[];
  private remoteWriterRequests:RemoteWriterRequest[]=[];
  /**
   * Recorded agent spend per goal, ticket and repair round (#619), as `crucible status --json` reports it. Each goal is read
   * again at most every 10 s, with one ledger connection per refresh and one policy read per project file.
   */
  spendByGoal(store:FactoryStore,intakes:Intake[],sampled:number):GoalSpendMap|undefined{
    const stale=intakes.filter(intake=>(this.spendCache.get(intake.id)?.expires??0)<=sampled);
    if(stale.length)try{
      const identity=normalizedCostState(this.state),prices=new Map<string,CostPolicy['prices']>();
      const priced=(intake:Intake)=>{
        const key=intake.projectConfigFile??intake.project;
        if(!prices.has(key)){
          try{prices.set(key,goalCostPolicy(store,intake).prices);}catch{prices.set(key,undefined);}
        }
        return prices.get(key);
      };
      readCostLedger(this.state,ledger=>{
        for(const intake of stale){
          const report=goalSpendBreakdown(ledger,identity,intake.id,priced(intake));
          this.spendCache.set(intake.id,{expires:sampled+10_000,value:report});
        }
      });
      for(const intake of stale)if(!this.spendCache.has(intake.id)||(this.spendCache.get(intake.id)!.expires<=sampled))
        this.spendCache.set(intake.id,{expires:sampled+10_000,value:undefined});
    }catch{return;}
    const value=Object.fromEntries(intakes.flatMap(intake=>{
      const recorded=this.spendCache.get(intake.id)?.value;
      return recorded?[[intake.id,recorded]]:[];
    }));
    return Object.keys(value).length?value:undefined;
  }
  readonly longPathWarning:string|undefined;
  /** A preview of a copied state reads, read-only, the live state its workflows name: the Temporal route its repositories record
   * and the invocation artifacts (receipts with every step's start and end) under that state's paths. */
  routeState?:string;
  /** Where an intake's invocation artifacts are: the directories its workflow events name lie inside it. */
  artifactRoot(intake:string) {return join(this.routeState??this.state,'native',intake,'artifacts');}

  constructor(state:string, temporalUi:string, build='', checkLongPaths=windowsLongPathWarning, install=distributionRoot) {
    this.state = state;
    this.temporalUi = temporalUi;
    this.build = build;
    this.install = install;
    this.longPathWarning = checkLongPaths();
    this.retainedFile = join(state,'dashboard','retained-reports.json');
    // Finished reports outlive Temporal's retention, so old work keeps its final stage and history.
    const saved = json<{reports?:Record<string,{value:Report;at:string}>;turns?:Record<string,string>}>(this.retainedFile);
    const reports = saved?.reports ?? (saved && !saved.turns ? saved as Record<string,{value:Report;at:string}> : {});
    for (const [run,entry] of Object.entries(reports)) {
      if (entry?.value?.runId===run && entry.value.status!=='RUNNING' && !entry.value.progressUnavailable) this.reports.set(run,{value:entry.value,at:entry.at});
    }
    for (const [run,end] of Object.entries(saved?.turns??{})) if (validTime(end)) this.turnEnds.set(run,end);
  }

  /** A running goal's invocation directories as last read from Temporal. */
  activeInvocations(runId:string):string[]|undefined {
    const report=this.reports.get(runId)?.value;
    return report && report.status!=='RUNNING' ? [] : report?.invocations?.map(item=>item.directory);
  }

  close(){
    this.decodedIntakes.clear();
    for(const listener of this.listeners.values())listener.close();
    this.listeners.clear();
  }

  private watchArtifacts(root:string){
    if(this.listeners.has(root))return;
    try{
      const artifactChanged=(_event:string,file:string|null)=>{
        const [area,id]=file?.split(/[\\/]/)??[];
        if(area==='native'&&id){
          this.artifactVersions.set(id,(this.artifactVersions.get(id)??0)+1);
        }else if(area==='ledgers'&&root===this.state&&id&&/^[a-f0-9]{32}\.json$/.test(id)){
          this.ledgerVersions.set(id,++this.ledgerRevision);
        }else if(area==='native')this.artifactEpoch++;
      };
      const listener=watch(root,{recursive:true,persistent:false},artifactChanged);
      this.listeners.set(root,listener);
      listener.on('error',()=>{
        listener.close();
        this.listeners.delete(root);
      });
    }catch{/* Periodic history reads also cover unavailable filesystem notifications. */}
  }

  private readFacts(store:FactoryStore,intakes:Intake[],projects:ReturnType<FactoryStore['projects']>,names:Map<string,string>,
    bindings:ReadonlyMap<string,TicketBinding[]>,reuse:boolean,at:number,watchOnly:boolean){
    const landings=new Map([...new Set(intakes.map(intake=>intake.project))].map(project=>[project,store.ticketLandings(project)]));
    const stacked=this.deliveredPools(store,intakes,bindings);
    if(!reuse)return Promise.all(intakes.map(intake=>this.goalFacts(store,intake,names.get(intake.project)??intake.project,bindings.get(intake.id)??[],landings.get(intake.project),stacked)));
    this.watchArtifacts(this.state);
    if(this.routeState)this.watchArtifacts(this.routeState);
    const byProject=new Map(projects.map(project=>[project.id,project]));
    const seen=new Set(intakes.map(intake=>intake.id));
    for(const id of this.history.keys())if(!seen.has(id))this.history.delete(id);
    for(const id of this.artifactVersions.keys())if(!seen.has(id))this.artifactVersions.delete(id);
    // Reconcile Git and other inputs outside the watched state, and recover from missed file events.
    // Visit the least recently refreshed records first, including after a long gap between refreshes.
    const due=new Set<string>();
    // With no viewer, keep observing live inputs and unconfirmed deliveries. Defer the
    // rolling detail refresh until a poll, unless file notifications are unavailable.
    const deferHistory=watchOnly&&this.listeners.has(this.state)&&(!this.routeState||this.listeners.has(this.routeState));
    for(const [id,cached] of this.history){
      if(at-cached.checkedAt<60_000)continue;
      if(!deferHistory||cached.facts.outcomes.some(outcome=>outcome.deliveryMatch==='missing'))due.add(id);
      if(due.size===8)break;
    }
    // Events received while reading facts stay newer than this pass.
    const ledgerRevision=this.ledgerRevision;
    return Promise.all(intakes.map(async intake=>{
      const id=intake.id,admission=intake.temporalAdmission,binding=admission??intake.temporalTurn;
      const report=admission?.runId?this.reports.get(admission.runId):undefined;
      const tickets=bindings.get(id)??[],cached=this.history.get(id);
      const project=byProject.get(intake.project);
      const inputs=[intake,project,deliveryState(intake,project,at,report?.value),tickets,report?.value,report?.unavailable,report?.reason,
        binding&&this.bindingUnavailable(binding),admission?.runId&&this.missing.has(admission.runId),admission?.runId&&this.health.value?.runs.has(admission.runId),
        turnsOf(intake).map(turn=>this.turnEnds.get(turn.runId!)),this.artifactEpoch,this.artifactVersions.get(id),
        tickets.map(item=>item.ticket&&landings.get(intake.project)?.get(item.ticket.url)),
        [...landings.get(intake.project)?.entries()??[]].filter(([key])=>key.startsWith(localLandingKey(id,'')))];
      const live=intake.pending||report?.value?.status==='RUNNING';
      const unchanged=cached&&isDeepStrictEqual(inputs,cached.inputs)&&
        (cached.ledgerRevision===ledgerRevision||!cached.ledgers.some(name=>(this.ledgerVersions.get(name)??0)>cached.ledgerRevision));
      if(unchanged&&!live&&!due.has(id)){
        cached.ledgerRevision=ledgerRevision;
        return cached.facts;
      }
      const result=await this.goalFacts(store,intake,names.get(intake.project)??intake.project,tickets,landings.get(intake.project),stacked);
      const facts=cached&&isDeepStrictEqual(result,cached.facts)?cached.facts:result;
      const ledgers=facts.outcomes.map(({key})=>ticketLedgerName(tickets.find(ticket=>ticket.outcome===key)?.ticket?.url??id+'/'+key));
      this.history.delete(id);
      this.history.set(id,{inputs,facts,checkedAt:at,ledgers,ledgerRevision});
      return facts;
    }));
  }

  private async classify(store:FactoryStore,intakes:Intake[],facts:GoalFacts[],bindings:ReadonlyMap<string,TicketBinding[]>,reuse:boolean,at:number){
    const offers=dependentOffers(store,intakes,runId=>this.reports.get(runId)?.value,bindings);
    const continuation=new Map<string,Pick<GoalFacts,'dependentContinuation'|'dependentContinuationProblem'>>();
    await Promise.all([...offers].map(async ([id,offer])=>{
      const problem='reason' in offer?offer:await verifyDependentOffer(offer);
      continuation.set(id,problem?{dependentContinuationProblem:problem.reason}:
        'summary' in offer?{dependentContinuation:offer.summary}:{});
    }));
    const recovery=new Map<string,GoalFacts['workerRecovery']>();
    for(const goal of facts){
      const reason=this.workerRecoveryProblems.get(goal.id);
      if(!reason)continue;
      if(goal.historyMissing||goal.ended||goal.status&&goal.status!=='RUNNING'||!goal.admitted&&!goal.pending)
        this.workerRecoveryProblems.delete(goal.id);
      else recovery.set(goal.id,{reason,command:workerStartCommand(this.state,goal.id)});
    }
    // The answer to a running goal's question plans on as a request of its own.
    const continued=new Set(intakes.filter(intake=>!intake.dashboardDismissedAt).map(intake=>intake.continuationOf));
    const answered=intakes.map(intake=>!!intake.temporalAdmission?.runId&&continued.has(intake.id));
    const previous=this.classified,changes=[continuation,recovery,answered];
    if(reuse&&previous&&at>=previous.at&&at<previous.expires&&facts.length===previous.facts.length&&
      facts.every((goal,index)=>goal===previous.facts[index])&&isDeepStrictEqual(changes,previous.changes))return previous.goals;
    const current=facts.map((goal,index)=>({...goal,...continuation.get(goal.id),workerRecovery:recovery.get(goal.id),
      ...(answered[index]?{planningQuestion:undefined}:{}),outcomes:goal.outcomes.map(outcome=>outcome.checkTime?
        {...outcome,checkTime:{...outcome.checkTime}}:outcome)}));
    markSuperseded(current);
    checkTrends(current);
    const selected=current.filter(goal=>goal.admitted||goal.withdrawn||goal.turns.length||goal.pending||goal.starting||goal.startWait||goal.planningQuestion||
      goal.caseOverrides?.length||goal.ready&&goal.ticketsTaken);
    const goals=selected.map(goal=>goalView(goal,at));
    const expires=selected.reduce((expiry,goal)=>Math.min(expiry,goalViewExpiry(goal,at)),Infinity);
    if(reuse)this.classified={facts,changes,goals,at,expires};
    return goals;
  }

  retain() {
    const finished = [...this.reports].filter(([,entry])=>entry.value && entry.value.status!=='RUNNING' && entry.at)
      .sort(([,a],[,b])=>Date.parse(b.at!)-Date.parse(a.at!)).slice(0,500);
    const key = finished.map(([run,entry])=>run+entry.at).join()+'|'+this.turnEnds.size;
    if (key===this.retainedKey) return true;
    try {
      mkdirSync(dirname(this.retainedFile),{recursive:true});
      const temporary = this.retainedFile+'.tmp';
      writeFileSync(temporary,JSON.stringify({reports:Object.fromEntries(finished.map(([run,entry])=>[run,{value:entry.value,at:entry.at}])),
        turns:Object.fromEntries(this.turnEnds)}));
      renameSync(temporary,this.retainedFile);
      this.retainedKey = key;
      return true;
    } catch {return false;}
  }

  private bindingKey(binding:Pick<TemporalAdmission,'address'|'namespace'>) {
    return JSON.stringify([binding.address??this.runtime.address,binding.namespace]);
  }

  private bindingUnavailable(binding:Pick<TemporalAdmission,'address'|'namespace'>) {
    return this.health.value?.unavailableBindings?.has(this.bindingKey(binding)) ?? !!this.health.unavailable;
  }

  /** Lists running workflows and closes finished planning turns, one connection per Temporal binding. */
  async observeTemporal(bindings:Pick<TemporalAdmission,'address'|'namespace'|'taskQueue'>[],turns:TemporalAdmission[],
    reconcile?:(client:WorkflowClient,turn:TemporalAdmission)=>Promise<void>) {
    const runs = new Set<string>();
    const unavailableBindings = new Set<string>();
    try {
      const {Client,Connection,WorkflowNotFoundError} = await import('@temporalio/client');
      const groups = new Map<string,{binding:typeof bindings[number];turns:TemporalAdmission[]}>();
      for (const binding of bindings) groups.set(this.bindingKey(binding),{binding,turns:[]});
      for (const turn of turns) groups.get(this.bindingKey(turn))?.turns.push(turn);
      await Promise.all([...groups].map(async ([key,{binding,turns:pending}])=>{
        try {
          const connection = Connection.lazy({...directAddress(binding.address??this.runtime.address),connectTimeout:2500});
          const listed:string[] = [];
          try {
            const workflow = new Client({connection,namespace:binding.namespace}).workflow;
            await connection.withDeadline(Date.now()+5000,async ()=>{
              await connection.ensureConnected();
              for await (const execution of workflow.list({query:'ExecutionStatus = "Running"'})) listed.push(execution.runId);
              const running=new Set(listed);
              for (const turn of pending.filter(turn=>!running.has(turn.runId!)).slice(0,10)) {
                if(!this.turnEnds.has(turn.runId!)&&!this.turnMissing.has(turn.runId!)){
                  try {
                    const described = await workflow.getHandle(turn.workflowId,turn.runId).describe();
                    if (described.closeTime) {
                      this.turnEnds.set(turn.runId!,described.closeTime.toISOString());
                      this.needsRetention=true;
                    }
                  } catch (error) {
                    if (error instanceof WorkflowNotFoundError) this.turnMissing.add(turn.runId!);
                  }
                }
                if(this.turnEnds.has(turn.runId!)||this.turnMissing.has(turn.runId!))await reconcile?.(workflow,turn);
              }
            });
          } finally {await connection.close();}
          for (const runId of listed) runs.add(runId);
        } catch {unavailableBindings.add(key);}
      }));
      this.health = {value:{runs,unavailableBindings},at:now(),unavailable:unavailableBindings.size>0};
    } catch {
      this.health = {unavailable:true};
    }
  }

  /** A work item belongs to a project, not to a repository, so the origin tells where an Azure DevOps commit is. */
  private azureRepository(repo:string):Promise<string|undefined> {
    let address=this.azureRepositories.get(repo);
    if(!address)this.azureRepositories.set(repo,address=run(installedGit(repo),['-C',repo,'remote','get-url','origin'],
      {env:projectGitEnvironment(),windowsHide:true,timeout:5000}).then(({stdout})=>{
      const origin=remoteIdentity(stdout.trim());
      return origin.provider==='azure'?`https://dev.azure.com/${encodeURIComponent(origin.organization)}/${encodeURIComponent(origin.project)}/_git/${encodeURIComponent(origin.repository)}`:undefined;
    }).catch(()=>undefined));
    return address;
  }

  async commitLink(repo:string,sha:string,ticket?:TicketLink):Promise<{sha:string;url?:string}> {
    const base = /^(https:\/\/github\.com\/[^/]+\/[^/]+)\/issues\/\d+$/.exec(ticket?.url??'')?.[1]??await this.azureRepository(repo);
    const short = {sha:sha.slice(0,10)};
    if (!base) return short;
    return (await this.remoteBranches(repo,sha))?.length ? {...short,url:`${base}/commit/${sha}`} : short;
  }

  /** What the remote branches of a repository point at, read at most once a minute; undefined when Git did not say. */
  private remoteRefs(repo:string):Promise<string|undefined> {
    const known = this.remotes.get(repo);
    if (known&&Date.now()-known.at<60_000) return known.refs;
    const refs = run(installedGit(repo),['-C',repo,'for-each-ref','--format=%(objectname) %(refname)','refs/remotes'],
      {env:projectGitEnvironment(),windowsHide:true,timeout:5000,maxBuffer:64*1024*1024}).then(({stdout})=>stdout,()=>undefined);
    this.remotes.set(repo,{at:Date.now(),refs});
    // A failure is no answer: the next look asks again.
    void refs.then(value=>{if (value===undefined&&this.remotes.get(repo)?.refs===refs) this.remotes.delete(repo);});
    return refs;
  }

  /**
   * The remote branches with this commit, as this repository last saw them; undefined when Git did not say. A push can come later, so one
   * that is missing is looked for again once the remote branches changed.
   */
  private async remoteBranches(repo:string,sha:string,wanted?:string):Promise<string[]|undefined> {
    const key = JSON.stringify([repo,sha]), known = this.pushed.get(key);
    if (known&&(wanted?known.branches.includes(wanted):known.branches.length)) return known.branches;
    const refs = await this.remoteRefs(repo);
    if (refs===undefined) return;
    if (known?.refs===refs) return known.branches;
    const branches = await run(installedGit(repo),['-C',repo,'branch','-r','--contains',sha],{env:projectGitEnvironment(),windowsHide:true,timeout:5000})
      .then(({stdout})=>stdout.split(/\r?\n/).map(line=>line.trim()).filter(Boolean),()=>undefined);
    if (branches) this.pushed.set(key,{refs,branches});
    return branches;
  }

  /** Where a delivery stands beyond its target branch here: the main branch it left alone, and whether origin has it. */
  private async landing(repo:string,sha:string,target:string,exact:boolean):Promise<NonNullable<OutcomeFacts['landing']>> {
    let refs = this.mainBranches.get(repo);
    if (!refs) this.mainBranches.set(repo,refs=run(installedGit(repo),['-C',repo,...mainBranchRefs],{env:projectGitEnvironment(),windowsHide:true,timeout:5000})
      .then(({stdout})=>mainBranchOf(stdout)).catch(()=>({remote:false})));
    const {main,remote} = await refs;
    if (!remote) this.mainBranches.delete(repo); // the first push may still come
    const branches = remote&&exact ? await this.remoteBranches(repo,sha,'origin/'+target) : undefined;
    return {...(main?{main}:{}),...(branches?{pushed:branches.includes('origin/'+target)}:{})};
  }

  async refresh(supervisor?:WorkerSupervisor,watcherWarning?:string,options:{
    project?:string;intake?:string;readOnly?:boolean;copiedState?:boolean;watchStalls?:boolean;mode?:'observe'|'publish'|'both'
  }={}) {
    const observe=options.mode!=='publish',reuse=options.mode!==undefined,watchOnly=options.mode==='observe';
    const store = new FactoryStore(join(this.state,'factory.sqlite'),{readOnly:true,copiedState:options.copiedState});
    if (this.routeState) Object.assign(store as unknown as {repositories:RepositoryOwnership},{repositories:new RepositoryOwnership(join(this.routeState,'factory.sqlite'))});
    try {
      const projects = store.projects().filter(project=>!options.project||project.id===options.project);
      const decoded=reuse&&options.project===undefined?this.decodedIntakes:undefined;
      let intakes = store.intakes(options.project,decoded);
      const owner = store.runnerOwner();
      if(observe){
        const bindings = new Map<string,Pick<TemporalAdmission,'address'|'namespace'|'taskQueue'>>();
        const observed=options.intake?intakes.filter(intake=>intake.id===options.intake):intakes;
        for (const binding of [owner?.temporal,...observed.map(intake=>intake.temporalAdmission??intake.temporalTurn)]) {
          if (binding) bindings.set(this.bindingKey(binding),binding);
        }
        const pending = new Map(intakes.flatMap(intake=>intake.pending&&!intake.native&&!intake.temporalAdmission&&
          intake.temporalTurn?.runId?[[intake.temporalTurn.runId,intake.id] as const]:[]));
        const writable=!options.readOnly&&!options.copiedState&&!this.routeState;
        const turnsToClose = observed.flatMap(turnsOf).filter(turn=>turn.runId&&
          (writable&&pending.has(turn.runId)||!this.turnEnds.has(turn.runId)&&!this.turnMissing.has(turn.runId))).reverse();
        let writer:FactoryStore|undefined;
        try {
          await this.observeTemporal(bindings.size?[...bindings.values()]:[this.runtime],turnsToClose,writable?async (workflow,turn)=>{
            const id=pending.get(turn.runId!);
            if(!id)return;
            try{
              writer??=new FactoryStore(store.filename);
              const latest=writer.intake(id);
              if(latest.pending&&latest.temporalTurn?.runId===turn.runId)
                await reconcileTemporalPlanningTurn(workflow,writer,id);
            }catch(error){workerLogger(this.state)('observation-error',{detail:String(error)});}
          }:undefined);
          if(writer)intakes=store.intakes(options.project,decoded);
        }finally{writer?.close();}
      }
      const running = this.health.value?.runs ?? new Set<string>();
      let worker:Health['worker'] = 'down';
      try {worker = owner && store.runnerIsAlive() ? 'up' : 'down';} catch {worker = 'unknown';}
      if(observe)this.recovery=this.workerStart=undefined;
      if(observe && supervisor && (worker==='down'||this.workerRecoveryProblems.size))try{
        const {activeWorkerIntake,keptWorkerIntake,workerIntakeCandidates,workerIntakeHasRoute}=await import('../work/temporal-assignment-status.ts');
        const candidates=workerIntakeCandidates(store);
        const eligible=new Set(candidates.map(({id})=>id));
        let candidate:string|undefined;
        for(const entry of candidates){
          if(!entry.retained.runId||!running.has(entry.retained.runId))continue;
          if(worker!=='down'&&!this.workerRecoveryProblems.has(entry.id))continue;
          if(workerIntakeHasRoute(store,entry)){
            candidate??=entry.id;
            this.workerRecoveryProblems.delete(entry.id);
          }else this.workerRecoveryProblems.set(entry.id,'The retained project route is unavailable.');
        }
        if(worker==='down'){
          for(const intake of intakes){
            const retained=intake.temporalAdmission??(intake.pending?intake.temporalTurn:undefined);
            if(retained?.runId&&running.has(retained.runId)&&!eligible.has(intake.id))
              this.workerRecoveryProblems.set(intake.id,'The retained run uses a different Temporal worker binding.');
          }
          const unacknowledged=candidates.filter(({retained})=>!retained.runId&&!this.bindingUnavailable(retained));
          if(!candidate && unacknowledged.length)
            candidate=await activeWorkerIntake(store,unacknowledged).catch(()=>undefined);
          candidate??=keptWorkerIntake(store);
          this.recovery=supervisor.update(this.state,store,candidate);
          if(this.recovery)this.workerStart=supervisor.start;
        }
      }catch(error){
        workerLogger(this.state)('observation-error',{detail:String(error)});
      }
      const lastRead=(run:string|undefined)=>run?this.reports.get(run)?.at??'':'';
      const toRead = observe?intakes.filter(({id,temporalAdmission:admission})=>(!options.intake||id===options.intake)&&admission?.runId&&!this.bindingUnavailable(admission)&&
        !this.reading.has(admission.runId)&&readPriority(admission.runId,this.reports,running,this.missing)>0)
        .sort((a,b)=>readPriority(b.temporalAdmission?.runId,this.reports,running,this.missing)-readPriority(a.temporalAdmission?.runId,this.reports,running,this.missing)||
          lastRead(a.temporalAdmission?.runId).localeCompare(lastRead(b.temporalAdmission?.runId))):[];
      let readerProblem:string|undefined;
      const reader=toRead.length?await import('../work/temporal-assignment-status.ts').catch(error=>{readerProblem=firstLine(error);return undefined;}):undefined;
      if(readerProblem)for(const intake of toRead.slice(0,12)){
        const runId=intake.temporalAdmission!.runId!;
        this.reports.set(runId,{...this.reports.get(runId),at:now(),unavailable:true,reason:`The workflow reader could not load: ${readerProblem}`});
      }
      const reads = reader?toRead.slice(0,12).map(async intake=>{
        const runId = intake.temporalAdmission!.runId!;
        if(this.reading.has(runId))return;
        this.reading.add(runId);
        try {
          const address = intake.temporalAdmission!.address??this.runtime.address;
          const value = await reader.inspectTemporalGoalReports(store,intake.id,address,'dashboard');
          const prior = this.reports.get(runId)?.value;
          if (value.runId!==runId) this.reports.set(runId,{...this.reports.get(runId),at:now(),unavailable:true,
            reason:`Workflow run ${runId} was not found; Temporal answered with ${value.runId?'run '+value.runId:'no run'}.`});
          else {
            if(options.watchStalls)this.pendingStallReports.set(runId,value);
            // A run that was stopped has no result to rebuild its tickets from, so what they did until then is kept.
            const progress = !value.progress && value.status!=='RUNNING' && prior?.progress ?
              prior.progress.map(({needs:_needs,status:_status,activityWait:_wait,legacyCheck:_check,...item})=>({...item,paused:false})) :
              value.progressUnavailable && prior?.progress?.length ?
              [...value.progress??[],...prior.progress.filter(item=>
                (value.unavailableOutcomes?.includes(item.key)??true)&&!value.progress?.some(current=>current.key===item.key))] : value.progress;
            const report={...value,progress};
            const next=prior&&isDeepStrictEqual(prior,report)?prior:report;
            this.reports.set(runId,{value:next,at:now(),...(value.progressUnavailable&&!value.unavailableOutcomes?.length?{unavailable:true}:{})});
            if(next!==prior&&next.status!=='RUNNING')this.needsRetention=true;
            this.missing.delete(runId);
          }
        } catch (error) {
          const missing=runNotFound(error);
          if (missing) this.missing.set(runId,Date.now());
          this.reports.set(runId,{...this.reports.get(runId),at:now(),unavailable:true,
            reason:missing?`Workflow run ${runId} was not found in Temporal.`:`Reading workflow run ${runId} failed: ${firstLine(error)}`});
          // A goal whose own workflow fails answers no query, but Temporal still says what fails.
          if(options.watchStalls&&!missing&&worker==='up'){
            const failing=await reader.inspectFailingSteps(intake.temporalAdmission!,this.runtime.address).catch(()=>[]);
            if(failing.length){
              const report={runId,status:'RUNNING' as const,receipts:[],failing};
              this.pendingStallReports.set(runId,report);
              // Without an earlier report, as after a restart, the goal would not count as running and nobody would be told.
              const known=this.reports.get(runId);
              if(!known?.value)this.reports.set(runId,{...known,at:now(),unavailable:true,value:{runId,status:'RUNNING',receipts:[]}});
            }
          }
        } finally {this.reading.delete(runId);}
      }):[];
      // A run without a live worker can take many seconds to answer; it lands in a later refresh instead of holding this one.
      if(reads.length){
        if(options.intake)await Promise.all(reads);
        else await Promise.race([Promise.all(reads),new Promise(resolve=>setTimeout(resolve,4000).unref())]);
      }
      if(!options.readOnly&&(!reuse||this.needsRetention))this.needsRetention=!this.retain();
      const log=readWorkerLog(this.state);
      const health:Health = {temporal:this.health.unavailable?'down':this.health.value?'up':'unknown',temporalAddress:this.runtime.address,worker,longPathWarning:this.longPathWarning,watcherWarning,
        workerRecovery:worker==='down'?this.recovery:undefined,workerStart:worker==='down'?this.workerStart:undefined,lastWorkerExit:lastWorkerExit(log.events,{includeClean:false}),
        workerLogWarning:log.unavailable&&!(log.absent&&!store.runnerOwner())?'Worker log unavailable.':undefined};
      const names = new Map(projects.map(project=>[project.id,projectLabel(project)]));
      const sampled=Date.now();
      const bindings=store.dashboardTickets();
      this.remoteWriterRequests=readRemoteWriterRequests(this.state,{project:options.project,goal:options.intake},{copiedState:options.copiedState});
      const facts=await this.readFacts(store,intakes,projects,names,bindings,reuse,sampled,watchOnly);
      const goals=await this.classify(store,intakes,facts,bindings,reuse,sampled);
      const archived=watchOnly?[]:archivedProjects(this.state);
      const release=watchOnly?undefined:installationRelease(this.state);
      const versionLabel=watchOnly?undefined:release?formatVersion(release.version??this.version,release.commit,release.activatedAt):
        (this.fallbackVersionLabel??=formatVersion(this.version,installedCommit()));
      if(release&&(!this.guardSummary||this.guardSummary.release!==release.id||Date.now()>=this.guardSummary.expires)){
        const counts=guardDenialsByRelease([this.state],[release]).find(row=>row.release===release.id);
        // Guard events record tool decisions without establishing their effect on delivery.
        const line=counts&&(counts.enforced||counts.observed)
          ?`Worker guard, ${release.version??this.version} (${release.id}): ${counts.enforced} refused · ${counts.observed} observed`
          :undefined;
        this.guardSummary={release:release.id,expires:Date.now()+30_000,line};
      }
      let budgetBanners:string[]=[];
      if(!options.copiedState)try{
        this.costHolds=openCostHolds(this.state,goal=>{
          const intake=intakes.find(item=>item.id===goal);
          try{return intake&&goalCostPolicy(store,intake);}catch{return;} // An unreadable settings file leaves the recorded reason.
        });
        budgetBanners=readCostLedger(this.state,ledger=>costBanners(ledger,normalizedCostState(this.state),new Date(sampled).toISOString(),
          projects.map(project=>canonicalPath(project.repo)),new Set([...goals.filter(goal=>goal.endedAt||goal.hidden),...intakes.filter(intake=>intake.dashboardDismissedAt)].map(goal=>goal.id))))??[];
      }catch{budgetBanners=['Agent spend is unavailable.'];}
      const spend=options.copiedState?undefined:this.spendByGoal(store,intakes,sampled);
      const pause=options.copiedState?undefined:readFactoryPause(this.state);
      const context={budgetBanners,...(pause?{factoryPause:{since:pause.since,by:pause.by,...(pause.phase==='pausing'?{pausing:true as const}:{}),...(worker!=='down'?{working:true as const}:{})}}:{}),...(spend?{spend}:{}),...(this.costHolds.length?{costHolds:this.costHolds}:{}),state:this.state,build:this.build,release,versionLabel,temporalUi:this.temporalUi,health,
        remoteWriterRequests:this.remoteWriterRequests,
        whatsNew:watchOnly?undefined:pendingWhatsNew(this.state,release??null),
        projects:watchOnly?[]:await Promise.all(projects.map(async project=>{
          const file = projectFile(this.state,project);
          let configured=project;
          let broken:string|undefined;
          // The registered project stays visible.
          if(file)try{configured=loadProject(file,undefined,this.state);}catch{broken=brokenProjectFile(file,project.id);}
          const missing=missingProjectFolder(project);
          const warnings=missing??broken?[(missing??broken)!]:projectSetupFindings(configured,await projectSetupFiles(configured.repo)).map(finding=>finding.line);
          const summary={id:project.id,name:names.get(project.id)!,...(warnings.length?{warnings}:{}),...(missing?{missing:true as const}:{})};
          if(options.readOnly)return summary;
          // The scheduler's last decision for this project, while it is recent.
          const scheduled = readParallelism(this.state,project.id), fresh = scheduled && Date.now()-Date.parse(scheduled.at)<10*60_000;
          return {...summary,...(fresh?{parallelism:scheduled.line}:{}),...(archived.includes(project.id)?{archived:true as const}:{})};
        }))};
      const guardInfo=release?this.guardSummary?.line:undefined;
      const previous=this.views.get(watchOnly),at=new Date(sampled).toISOString();
      const view=reuse&&previous?.goals===goals&&previous.view.guardInfo===guardInfo&&isDeepStrictEqual(previous.context,context)
        ?previous.view:withCostHolds(dashboardView(goals,{at,...context}),this.costHolds);
      if(guardInfo)view.guardInfo=guardInfo;
      if(reuse)this.views.set(watchOnly,{goals,context,view});
      if(options.watchStalls){
        const stalls=new Map<string,StallGoal>(),seen=Date.now(),before=this.workerSeen;
        this.workerSeen=worker==='up'?{since:before&&seen-before.last<60_000?before.since:seen,last:seen}:undefined;
        const byId=new Map(goals.map(goal=>[goal.id,goal]));
        const reportsForStalls=new Map(this.pendingStallReports);
        const byProject=new Map(projects.map(project=>[project.id,project]));
        await Promise.all(intakes.map(async intake=>{
          const goal=byId.get(intake.id),report=reportsForStalls.get(intake.temporalAdmission?.runId??'');
          if(!goal?.active&&!intake.temporalTurn)return;
          const turn=intake.temporalTurn,worker=intake.temporalTurnInvocation;
          const project=intake.temporalProject??byProject.get(intake.project);
          const directory=(path:string)=>contained(this.artifactRoot(intake.id),path);
          if(!intake.temporalAdmission){
            if(turn?.runId&&this.turnEnds.has(turn.runId))stalls.set(intake.id,{samples:[]});
            else if(goal?.active&&turn?.runId&&worker&&running.has(turn.runId)&&!this.bindingUnavailable(turn)){
              const planningDirectory=(path:string)=>/^[a-f0-9-]{36}$/i.test(worker.id)&&
                samePath(path,join(this.routeState??this.state,'invocations',worker.id))
                ?contained(join(this.routeState??this.state,'invocations'),path):undefined;
              const dir=planningDirectory(worker.directory);
              const waiting=dir&&ownerWaiting(dir);
              // Without an answer what was told before stays open (partial). One slow answer must not hold this refresh.
              const failing=await Promise.race([delay(4000,undefined,{ref:false}),
                import('../work/temporal-assignment-status.ts').then(work=>work.inspectFailingSteps(turn,this.runtime.address)).catch(()=>undefined)]);
              stalls.set(intake.id,{samples:[...failingSamples(failing,this.workerSeen?.since),
                ...waiting?[]:collectPlanningStalls(worker,{directory:planningDirectory})],thresholds:project?.stall,
                ...(failing?{}:{partial:true as const})});
            }
            return;
          }
          if(!goal?.active||report?.status!=='RUNNING'){if(report)this.idleSince.delete(report.runId);return;}
          const captured=retainedGoalCapture(this.routeState??this.state,intake)?.project??project;
          const sample=await collectStalls(goal,report,captured,{state:store.filename,now:Date.parse(at),
            directory,ownerWaiting,ciReads:this.stallCiReads,idleSince:this.idleSince,workerSince:this.workerSeen?.since});
          if(sample)stalls.set(goal.id,sample);
        }));
        for(const [run,report] of reportsForStalls)if(this.pendingStallReports.get(run)===report)this.pendingStallReports.delete(run);
        this.stallObservations=stalls;
      }
      this.sampledAt=at;
      return view;
    } finally {store.close();}
  }

  /**
   * Every candidate that a goal of the project reports or settled as delivered, newest goal first, for stacked squash
   * deliveries. One refresh pass reads each project's pool once.
   */
  private deliveredPools(store:FactoryStore,intakes?:readonly Intake[],ticketBatch?:ReadonlyMap<string,TicketBinding[]>):(project:string)=>string[]{
    const pools=new Map<string,string[]>();
    return project=>{
      let pool=pools.get(project);
      if(!pool)pools.set(project,pool=this.deliveredCandidates(store,intakes?intakes.filter(intake=>intake.project===project):store.intakes(project),ticketBatch));
      return pool;
    };
  }

  private deliveredCandidates(store:FactoryStore,intakes:readonly Intake[],ticketBatch?:ReadonlyMap<string,TicketBinding[]>):string[]{
    const delivered=new Set<string>();
    // Intakes come oldest first.
    for(const intake of [...intakes].reverse()){
      const bindings=ticketBatch?.get(intake.id)??store.tickets(intake.id),runId=intake.temporalAdmission?.runId;
      const report=(runId?this.reports.get(runId)?.value:undefined)??settledRetryReport(intake,bindings);
      for(const receipt of report?.receipts??[])if(receipt.status==='Delivered'&&receipt.deliveredCommit)delivered.add(receipt.deliveredCommit);
      for(const child of report?.progress??[])for(const event of child.events)
        if(event.stage==='Delivered'&&event.candidate)delivered.add(event.candidate);
      for(const binding of bindings)if(binding.settlement?.outcome==='Delivered'&&binding.settlement.commit)delivered.add(binding.settlement.commit);
    }
    return [...delivered];
  }

  /** Who paused this goal and since when: the installation's pause record, or the goal's own. */
  private pauseOf(intake:string):{by:string;since?:string;crucible?:true} {
    const factory=readFactoryPause(this.state);
    if(factory?.goals.some(goal=>goal.intake===intake))return {by:factory.by,since:factory.since,crucible:true};
    const note=readGoalPauses(this.state)[intake];
    return note?{by:note.by,since:note.at}:{by:'unknown'};
  }

  async goalFacts(store:FactoryStore,intake:Intake,projectName:string,bindings=store.tickets(intake.id),
    landings:ReadonlyMap<string,TicketLanding>=store.ticketLandings(intake.project),
    stacked:(project:string)=>string[]=this.deliveredPools(store)):Promise<GoalFacts> {
    const admission = intake.temporalAdmission;
    const binding = admission ?? intake.temporalTurn;
    const endpointUnavailable = !!binding && this.bindingUnavailable(binding);
    const sample = admission?.runId ? this.reports.get(admission.runId) : undefined;
    const report = sample?.value??settledRetryReport(intake,bindings);
    const capture = retainedGoalCapture(this.routeState??this.state,intake);
    const capturedProject = capture?.project ?? intake.temporalProject;
    const project = capturedProject ?? (()=>{try {return store.project(intake.project);} catch {return undefined;}})();
    const delivery=deliveryState(intake,project,Date.now(),report);
    const messages = intake.messages ?? [], scopedMessages=messages.slice(intake.continuationMessageIndex??0);
    const tickets = bindings.map(binding=>ticketLink(binding)).filter((item):item is TicketLink=>!!item);
    const requested = requestedIssueLink(intake.requestedIssue,bindings,intake.requestedIssue&&store.requestedTicket(intake.id));
    if (requested) tickets.push(requested);
    const native = this.artifactRoot(intake.id);
    const reply = [...messages].reverse().find(message=>message.role==='assistant')?.content;
    const firstUser = scopedMessages.find(message=>message.role==='user')?.content;
    const single = bindings.length===1 ? bindings[0] : undefined;
    const title = (admission?.runId ? single?.title : undefined)
      ?? shortTitle(withoutCaseBlocks(intake.brief?.outcome??'').trim() || intake.retryFrom?.title || workItemTitle(firstUser,intake,requested) || requestTitle(firstUser) || 'Crucible goal',Infinity);
    const retained = !intake.plan && (report?.receipts.length??0)>1 ? retainedPlan(this.routeState??this.state,intake) : undefined;
    const plan = intake.plan ?? retained?.plan ?? (intake.brief ? [{key:'outcome',outcome:intake.brief.outcome,acceptance:intake.brief.acceptance,dependencies:[] as string[],ticket:intake.brief.ticket}] : []);
    // The new plan's own words: a request often opens with what is already done (portal fault 324).
    const [planned,...more]=plan, asked=planned&&!more.length&&!intake.retryFrom&&
      shortTitle(withoutCaseBlocks((planned.ticket&&'title' in planned.ticket?planned.ticket.title:undefined)||planned.outcome).trim(),120)||undefined;
    const children = report?.progress ?? [];
    const unavailableOutcomes = new Set(report?.unavailableOutcomes);
    const keys = [...new Set([...plan.map(item=>item.key),...children.map(child=>child.key),
      ...(report?.receipts??[]).map(receipt=>receipt.key),...unavailableOutcomes,
      ...bindings.filter(item=>landings.has(item.ticket?item.ticket.url:localLandingKey(intake.id,item.outcome))).map(item=>item.outcome)])];
    const temporal = (workflowId:string,runId:string) => admission
      ? temporalWorkflowUrl(this.temporalUi,admission.namespace,workflowId,runId) : undefined;
    const paused = report?.controlPhase==='Pausing'?'pausing':report?.pausedByUser?'user':report?.paused?'paused':undefined;
    if (admission?.runId) {
      if (paused && !this.pausedSince.has(admission.runId)) this.pausedSince.set(admission.runId,now());
      if (!paused) this.pausedSince.delete(admission.runId);
    }
    // Why an admitted goal has no workflow status: the endpoint, the run, or the read error, so it never looks like 'Starting'.
    const unavailableReason = report?.status ? undefined : endpointUnavailable ? `Temporal at ${binding!.address??this.runtime.address} is unreachable.`
      : sample?.reason ?? (admission?.runId ? `The workflow for run ${admission.runId} has not been read yet.` : undefined);
    // Temporal lists the run, so it is at work; only its first report is still on its way (#1100).
    const unread = !sample && !endpointUnavailable && !!admission?.runId && !!this.health.value?.runs.has(admission.runId);
    const ended = report?.status==='RUNNING' && !!this.health.value && !endpointUnavailable && !this.health.value.runs.has(admission!.runId!);
    const launched:string[] = [];
    const outcomes:OutcomeFacts[] = await Promise.all(keys.map(async key=>{
      const item = plan.find(entry=>entry.key===key);
      const child = children.find(entry=>entry.key===key);
      const binding = bindings.find(entry=>entry.outcome===key);
      const closeFailure=shownCloseFailure(binding);
      const receipt:GoalOutcomeReceipt|undefined = report?.receipts.find(entry=>entry.key===key)??(binding?.settlement?.outcome==='Superseded'&&binding.settlement.closed
        ?{key,status:'Superseded',replacement:binding.settlement.replacement}:undefined);
      const ticketHold = report?.ticketHolds&&Object.hasOwn(report.ticketHolds,key)?report.ticketHolds[key]:undefined;
      const liveChecks = report?.ticketChecks&&Object.hasOwn(report.ticketChecks,key)?report.ticketChecks[key]:undefined;
      const ticket = ticketLink(binding,binding&&openUntilShared(binding)?waitingFor(store,binding.intake,binding.settlement!.share!):undefined);
      const manualLanding=landings.get(ticket?ticket.url:localLandingKey(intake.id,key));
      const reported = child ? timedEvents(native,child.events,report?.closedAt,project?.repo) : [];
      const deliveryEvents = reported.filter(event=>event.stage!=='Contribution integrated');
      const contributionEvents = reported.filter(event=>event.stage==='Contribution integrated');
      const currentAttempt=currentEvidence(deliveryEvents);
      const observedMerge=currentAttempt.findLast(event=>event.stage==='Delivered');
      const settlement=binding?.settlement?.outcome==='Delivered'?binding.settlement:undefined;
      const mergedCommit=(receipt?.status==='Delivered'?receipt.deliveredCommit??receipt.satisfaction?.commit:undefined)??settlement?.commit;
      const deliveredCandidate=observedMerge?.candidate??mergedCommit;
      const git=new GitDelivery();
      const member=receipt?.verifiedCandidate??settlement?.verifiedCandidate;
      const review=retainedReviewScope(native,receipt?.evidenceDirectory??settlement?.evidenceDirectory,member??deliveredCandidate);
      const recordedBase=observedMerge?.base??review?.base??currentAttempt.findLast(event=>event.candidate===deliveredCandidate&&event.base)?.base;
      const match=deliveredCandidate?project?await deliveryMatch(project,this.install,deliveredCandidate,recordedBase,receipt?.deliveredCommits??settlement?.deliveredCommits,
        !!receipt?.satisfaction||settlement?.alreadySatisfied===true,git,()=>stacked(intake.project)):'missing':undefined;
      const verifiedMerge=match==='missing'?undefined:mergedCommit;
      let retainedCi:TimedEvent[]|undefined;
      let earlierCi:TimedEvent[]|undefined;
      let deliveryCi:TimedEvent[]|undefined;
      if(capturedProject?.ciChecks?.length){
        if(observedMerge||mergedCommit)deliveryCi=[];
        const scope=currentAttempt.findLast(event=>event.candidate);
        const landed=observedMerge?.candidate??verifiedMerge;
        const candidate=landed??scope?.candidate;
        const integration=child?.ticketIntegration;
        const publicationPath=integration?.state==='delivered'&&integration.workflowId&&integration.keys.includes(key)&&
          contained(native,integration.directory,'joint-publication.json');
        const publication=publicationPath?json<{workflowId:string;delivery?:IntegratedDelivery}>(publicationPath):undefined;
        const joint=publication?.workflowId===integration?.workflowId&&publication?.delivery?.status==='delivered'&&
          publication.delivery.commit===landed?publication.delivery:undefined;
        const base=joint?.base??observedMerge?.base??receipt?.satisfaction?.commit??review?.base??
          (!landed&&scope?.candidate===candidate?scope?.base:undefined);
        if(candidate&&base){
          // The integration worker indexes CI on its lead ticket. Members share its merge and CI scope.
          const sources=member&&member!==landed?bindings.filter(other=>{
            const delivered=report?.receipts.find(item=>item.key===other.outcome);
            return other===binding||integration?.state==='delivered'&&integration.keys.includes(other.outcome)||
              !!delivered?.verifiedCandidate&&delivered.deliveredCommit===landed||
              other.settlement?.outcome==='Delivered'&&!!other.settlement.verifiedCandidate&&other.settlement.commit===landed;
          }):binding?[binding]:[];
          // Only a bound Runner record can establish a historical policy. Never adopt a CI receipt's own hash.
          const recordedPolicy=joint?.policyHash??observedMerge?.policyHash??
            (landed&&review?.base===base&&(!member||member===landed)?review.policyHash:undefined);
          const policyHash=landed&&recordedPolicy?recordedPolicy:verificationPolicyHash(
            receipt?.satisfaction||settlement?.alreadySatisfied?capturedProject:
              await affectedChecksForCandidate(capturedProject,capturedProject.repo,base,candidate,git));
          if(!recordedPolicy||recordedPolicy===policyHash){
            const retained=retainedCiEvents(native,sources,capturedProject.ciChecks,candidate,base,policyHash);
            retainedCi=currentCiReceipts(retained,deliveryEvents,currentAttempt);
            const currentDirectories=new Set(retainedCi.map(event=>event.directory));
            earlierCi=retained.filter(event=>!currentDirectories.has(event.directory));
            if(landed)deliveryCi=[...retainedCi,...currentAttempt.filter(event=>event.ci&&
              event.candidate===candidate&&event.base===base&&event.policyHash===policyHash)];
          }
        }
      }
      const events = hostedDevelopers(native,measuredChecks(native,[...earlierInvocations(native,deliveryEvents,project?.repo),...deliveryEvents]),
        this.remoteWriterRequests.filter(request=>request.goal===intake.id));
      // Every Developer invocation after the first is a repair, numbered in the order they ran, unless it takes over an interrupted one.
      const repairs:Repair[] = [];
      const resumed = new Set(rounds(events).filter(round=>round.resumed).map(([working])=>working!.directory));
      const developers = [...new Set(events.filter(event=>event.stage==='Working'&&/^developer/.test(basename(event.directory))&&!resumed.has(event.directory))
        .map(event=>event.directory))];
      developers.slice(1).forEach((directory,index)=>{
        if (!contains(native,directory)) return;
        const evidence = repairEvidence(directory);
        if (evidence) repairs.push({round:index+1,at:events.find(event=>event.directory===directory&&event.stage==='Working')?.at,...evidence});
      });
      for (const event of events) if (event.stage==='Working' && contains(native,event.directory)) {
        const waited = providerWaited(event.directory);
        if (waited) event.waited = waited;
      }
      const working = events.at(-1);
      if (report?.status==='RUNNING' && !receipt && working && contains(native,working.directory)) {
        const wait = providerWait(working.directory);
        if (wait) events.push(wait);
      }
      const last = events.at(-1);
      // Every live invocation of this ticket, the Developer's delegated team members included.
      const workers = report?.status==='RUNNING' && !ended && !receipt && last && contains(native,last.directory) ? liveInvocations(native,events,report?.invocations) : [];
      launched.push(...workers);
      const asking = workers.flatMap(directory=>pendingApprovals(directory)).sort((a,b)=>Date.parse(a.at??'')-Date.parse(b.at??''))[0];
      const prompt = asking ? undefined : workers.map(terminalPrompt).find(Boolean);
      const live = report?.status==='RUNNING' && !ended && !receipt && last && contains(native,last.directory) && (workers.length>0 || ['Working','Verifying','Waiting'].includes(last.stage)) ? latestActivity(workers,last.directory) : undefined;
      const workerOutput = receipt || (report && report.status!=='RUNNING') ? finishedWorkerOutput(native,events) : undefined;
      // A ticket with a team: every live contributor besides the lead gets its own line.
      const team = workers.length>1 ? workers.filter(directory=>directory!==last?.directory).map(directory=>{
        const activity = latestActivity([directory],directory);
        return {name:contributionName(directory)??basename(directory),...(activity?.now?{tail:{role:activity.role,text:activity.now,at:activity.at,...(activity.command?{command:activity.command}:{})}}:{})};
      }) : [];
      const delivered = manualLanding?.commit??events.findLast(event=>event.stage==='Delivered')?.candidate??binding?.settlement?.commit;
      const paths=[...new Set([
        ...(item&&'team' in item?item.team?.flatMap(slice=>slice.files)??[]:[]),
        ...(item&&'documents' in item?item.documents?.map(doc=>doc.path)??[]:[]),
      ])];
      // A shared delivery or an already satisfied ticket has no attributable per-ticket diff.
      const comparison=delivered&&delivered===deliveredCandidate&&recordedBase&&match==='exact'&&
        (!member||member===delivered)&&!receipt?.satisfaction&&!settlement?.alreadySatisfied&&!receipt?.unchanged&&!settlement?.unchanged
        ?{revision:delivered,base:recordedBase}:undefined;
      const stop = child?.stop;
      const judged = [...events].reverse().find(event=>['Verified','Rejected'].includes(event.stage));
      const said = judged && !live && contained(native,judged.directory,'stdout.log') ? roleLog(judged.directory)?.final : undefined;
      // A verdict that was only its JSON says nothing; the Verifier's recorded evidence does.
      const verdict = said && !/^Returned a /.test(said) ? said : child?.stop?.verification?.evidence?.length ? child.stop.verification.evidence.join('\n') : said;
      const aggregate = stop?.aggregate;
      const queued=!child&&report?.queued?.includes(key);
      const slotWait=child&&report?.status==='RUNNING'&&!ended&&!receipt?readSlotWait(this.state,child.workflowId):undefined;
      const reviewDirectory = aggregate?.directory && contains(native,aggregate.directory) ? aggregate.directory : undefined;
      const finalReview = aggregate ? {...(reviewDirectory?(times=>times)({at:invocationStarted(native,reviewDirectory)?.startedAt,
        end:json<{completedAt?:string}>(join(reviewDirectory,'result.json'))?.completedAt}):{}),
        verdict:(reviewDirectory?(()=>{try {const raw = roleResult(reviewDirectory);
          return verdictView(raw,false,Array.isArray(raw.invariants)&&raw.invariants.length?reviewedInvariants(reviewDirectory,typeof raw.candidate==='string'?raw.candidate:undefined,project?.repo):[],
            retainedReviewInput(native,reviewDirectory));} catch {return undefined;}})():undefined)
          ?? {pass:aggregate.pass,summary:aggregate.pass?'Passed: the delivered tickets together meet the goal.'
            :aggregate.findings?.[0]??'The final review rejected the goal.',points:aggregate.findings?.map(detail=>readableText(detail))??[],followUps:[],details:[]}} : undefined;
      const decided=child?.decided?.length?child.decided:ticketDecisions(this.state,binding?.ticket?.url??intake.id+'/'+key)?.filter(decision=>
        decision.kind!=='narrow'||(receipt?!!receipt.narrowed&&decision.remainder?.url===receipt.narrowed.followUp.url
          :!!child&&decision.approvedFor?.run===child.runId));
      const briefCases=item&&briefCaseList(item);
      const firstDecision=decided?.[0]?.at;
      const caseReview=events.find(event=>['Verifying','Verified','Rejected'].includes(event.stage)&&
        (!firstDecision||event.at&&event.at<firstDecision));
      const capturedCases=briefCases===undefined&&admission&&binding?.ticket
        ?capturedTicketCases(native,admission.revision,binding.ticket.url):undefined;
      const originalCases=briefCases===undefined?capturedCases:briefCases;
      const caseList=originalCases===undefined&&caseReview?verificationCaseList(retainedReviewInput(native,caseReview.directory)):originalCases;
      const dispatchedAt=runStartedAt(child?.runId);
      const plannedSize=intake.plan?.find(entry=>entry.key===key)?.size??(!intake.plan&&key==='outcome'?intake.brief?.size:undefined);
      const planned=item&&item.acceptance.filter((_,index)=>!('factoryObligations' in item&&item.factoryObligations?.includes(index)));
      return {key,...(plannedSize?{plannedSize}:{}),...(planned?{demand:ticketDemand(planned,'ticket' in item?item.ticket?.body:undefined)}:{}),acceptance:item?.acceptance ?? [],...(item&&'factoryObligations' in item&&item.factoryObligations?.length?{factoryObligations:item.factoryObligations}:{}),...(finalReview?{finalReview}:{}),title:ticket?.title ?? binding?.title ?? item?.ticket?.title ?? (plan.length===1&&key==='outcome'?title:shortTitle(withoutCaseBlocks(item?.outcome??key))),
        ...(dispatchedAt?{dispatchedAt}:{}),
        ...(caseList!==undefined?{caseList}:{}),
        ...(receipt?.cancelled||receipt?.status==='Cancelled'||binding?.settlement?.outcome==='Cancelled'?{cancelled:true as const,
          ...(binding?.settlement?.outcome==='Cancelled'?{cancellation:{at:binding.settlement.at,...(binding.settlement.by?{by:binding.settlement.by}:{}),...(binding.settlement.why?{why:binding.settlement.why}:{})}}:{})}:{}),
        ...(ticket?{ticket}:{}),...(manualLanding?{manualLanding}:{}),dependencies:item?.dependencies??[],events,started:!!child,
        ...(unavailableOutcomes.has(key)?{stale:true as const}:{}),
        ...(item&&'dependencyReasons' in item&&item.dependencyReasons?{dependencyReasons:item.dependencyReasons}:{}),
        ...(child?.ticketIntegration?{integration:child.ticketIntegration}:{}),
        relatedSteps:ticketRelatedSteps(native,[...events,...contributionEvents],workers,report?.closedAt,project?.repo),
        needChecks:liveChecks??receipt?.needChecks??binding?.needChecks,
        ...(binding?.checkSuggestions?.length?{checkSuggestions:binding.checkSuggestions}:{}),
        ...(project&&!project.checks.some(check=>check.mutation)&&!events.some(event=>event.check?.mutation)
          ?{mutation:'not configured' as const}:{}),
        ...(project&&!project.checks.some(check=>check.property)&&!events.some(event=>event.check?.property)
          ?{property:'not configured' as const}:{}),
        ...(project&&!project.checks.some(check=>check.coverage)&&!events.some(event=>event.check?.coverage)
          ?{coverage:'not configured' as const}:{}),
        ...(settlement?.choices?.length?{choices:settlement.choices}:{}),
        ...(settlement?.openBoxes?{openBoxes:{reason:settlement.openBoxes,at:settlement.at}}:{}),
        ...(closeFailure&&binding?.settlement?{trackerCloseFailure:{reason:closeFailure,at:binding.settlement.at,...(binding.settlement.nextTry?{nextTry:binding.settlement.nextTry}:{})}}:{}),
        workerActive:workers.length>0,
        ...(workerOutput?.length?{workerOutput}:{}),
        ...(receipt?{receipt:{status:receipt.status,failureCode:receipt.failureCode,...(receipt.waiting?{waiting:receipt.waiting}:{}),...(receipt.reason?{reason:receipt.reason}:{}),
          ...(receipt.followUps?.length?{followUps:receipt.followUps}:{}),
          ...(receipt.replacement?{replacement:receipt.replacement}:{}),
          ...(receipt.narrowed?{narrowed:receipt.narrowed}:{}),
          ...(receipt.blockedBy?.length?{blockedBy:receipt.blockedBy}:{})}}:{}),
        paused:child?.paused,pausing:child?.pausing,...(child?.status?{status:child.status}:{}),activityWait:child?.activityWait?(child.activityWait.at??now()):undefined,
        ...(ticketHold?{needs:ticketHold}:child?{needs:child.needs??null}:{}),...(team.length?{team}:{}),
        ...(ticketHold&&sample&&!sample.unavailable&&!endpointUnavailable?{parentHold:{kind:ticketHold.kind,id:ticketHold.id}}:{}),
        ...(queued?{queued:'machine limit' as const}:{}),
        ...(slotWait?{slotWait}:{}),
        ...(decided?.length?{decided}:{}),
        ...(stop?{stop:{findings:stop.verification?.findings?.map(trimFinding).slice(0,8),failure:stop.failure??stop.checkFailure??stop.deliveryFailure,
          status:stop.verification?.status,resumeCondition:stop.verification?.resumeCondition}}:{}),
        repairs,...(verdict?{verdict}:{}),...(live?.now?{tail:{role:live.role,text:live.now,at:live.at,...(live.command?{command:live.command}:{})},activity:this.remember(intake.id+'/'+key,{role:live.role,text:live.now,at:live.at,...(live.command?{command:live.command}:{})})}:{}),
        ...(asking?{approval:asking}:{}),...(prompt?{prompt}:{}),
        ...(delivered&&project?{commit:await this.commitLink(project.repo,delivered,ticket),landing:await this.landing(project.repo,delivered,project.target,match==='exact')}:{}),
        ...(paths.length||comparison?{knowledge:{paths,...comparison}}:{}),
        mergedCommit:verifiedMerge,...(receipt?.unchanged||settlement?.unchanged?{unchanged:true as const}:{}),deliveryMatch:match,deliveredAt:observedMerge?.at??settlement?.at,retainedCi,earlierCi,deliveryCi,
        ...(delivered&&project?(timing=>timing?{checkTime:timing}:{})(deliveryCheckTime(native,events,project,delivered)):{}),
        ...(child?{temporal:temporal(child.workflowId,child.runId)}:{})};
    }));
    const turns = turnsOf(intake).map(turn=>({at:runStartedAt(turn.runId),end:turn.runId?this.turnEnds.get(turn.runId):undefined}));
    const turnDirectory = intake.temporalTurnInvocation?.directory;
    const planning = intake.pending && turnDirectory ? roleLog(turnDirectory) : undefined;
    // The turn begins with the owner's words; its agent starts later, after a wait for a place or for the budget.
    // Until it runs the turn has no start, first not even a directory. A copy of the state never has one, so it says nothing there.
    const planner = intake.pending && (!this.routeState || turnDirectory && statSync(turnDirectory,{throwIfNoEntry:false}))
      ? (turnDirectory?json<{startedAt?:string}>(join(turnDirectory,'started.json')):undefined)??{} : undefined;
    // Its places on the machine are counted under the planning run, also for a turn whose first reply had to be corrected.
    const plannerSlot = intake.pending && intake.temporalTurn ? readSlotWait(this.state,intake.temporalTurn.workflowId.split('/')[0]!) : undefined;
    const workers=report?.status==='RUNNING'&&!ended ? [...new Set([...launched,
      ...(report.invocations??[]).map(item=>item.directory).filter(directory=>contains(native,directory))])].flatMap(directory=>liveWorkerModel(directory)??[])
      : intake.pending&&intake.temporalTurnInvocation ? [liveWorkerModel(intake.temporalTurnInvocation.directory,intake.temporalTurnInvocation.id)].flatMap(worker=>worker??[]) : [];
    const ticketsAt = bindings.length ? runStartedAt(admission?.runId) : undefined;
    // The route the Orchestrator suggested or announced, in its own words.
    const route = messages.filter(message=>message.role==='assistant').map(message=>/(?:Suggested route|Route|Method):\s*([^.\n]+?)(?:\s+-\s|\.|\n)/i.exec(message.content)?.[1]?.trim()).find(Boolean);
    // Sandboxed only when a Codex worker role runs without --yolo; Claude and Copilot workers never stop for approvals.
    const selection = intake.temporalBackend ?? undefined;
    const roles = (['developer','verifier'] as const).map(role=>selection?.configuration?.roles[role].cli??'copilot');
    const captured = admission?.runId && selection ? roles.some(cli=>cli==='codex'&&!selection.commands.codex?.args.includes('--yolo')) ? 'sandboxed' as const : 'yolo' as const : undefined;
    // What the live workers were actually launched with wins over the capture.
    const modes = launched.map(launchedMode).filter((mode):mode is 'yolo'|'sandboxed'=>!!mode);
    const permission = modes.includes('sandboxed') ? (modes.includes('yolo') ? 'mixed' : 'sandboxed') : modes.length ? 'yolo' : captured;
    const recordedFinding=report?.aggregateFinding?.trim();
    const legacyAggregate=report?.status==='COMPLETED'&&report.aggregate===false&&!recordedFinding&&report.aggregateFindings===undefined&&
      report.receipts.length>1&&report.receipts.every(receipt=>receipt.status==='Delivered');
    const review=outcomes.length>1&&(report?.status==='RUNNING'||legacyAggregate)
      ? aggregateReview(native,legacyAggregate?admission?.revision:undefined) : undefined;
    const aggregateUnavailable=report?.aggregateUnavailable??(legacyAggregate?review?.unavailable:undefined);
    const retainedFindings=legacyAggregate&&review?.pass===false ? review.findings??(review.summary?[review.summary]:undefined) : undefined;
    const caseOutcomes=intake.caseOverrides?.length?caseTickets(project,intake):[];
    const caseOverrides=intake.caseOverrides?.map(override=>({
      ...override,key:caseOutcomes.find(ticket=>matchesCaseIdentity(ticket,override.key))?.key??override.key,
    }));
    return {id:intake.id,project:intake.project,projectName,title,...(asked?{asked}:{}),target:project?.target??'the target branch',...(permission?{permission}:{}),
      ...(intake.release?{release:intake.release}:{}),
      ...(intake.continuationOf?{continuationOf:intake.continuationOf}:{}),
      ...(intake.ticketsTaken?{ticketsTaken:true}:{}),
      ...(workers.length?{workers}:{}),
      pending:intake.pending,...(asks=>asks?{planningQuestion:asks}:{})(planningQuestion(intake,project,unansweredPlannerChat(intake))),planningClosed:!!intake.temporalTurn?.runId&&
        (this.turnEnds.has(intake.temporalTurn.runId)||this.turnMissing.has(intake.temporalTurn.runId)),
      starting: delivery.kind==='queued'||delivery.kind==='starting',lastReply:reply?.trim().slice(0,6000),
      deliveryStartUnissued:delivery.kind==='queued',
      ...(delivery.kind==='queued'&&intake.temporalTurn?.startProblem?{startProblem:intake.temporalTurn.startProblem}:{}),
      ...(!admission&&intake.ready&&!intake.start&&intake.brief?.dependencies.length?{planDependsOn:intake.brief.dependencies}:{}),
      ...(delivery.kind==='waiting'?{startWait:{goal:delivery.goal,title:delivery.title,since:intake.startWait?.since}}:{}),
      ...(intake.selfStarted?{selfStarted:true as const}:{}),...(messages.at(-1)?.role==='assistant'&&messages.at(-1)!.ownerPending===false?{settled:true as const}:{}),caseOverrides,
      caseOverrideAllowed:!!intake.caseHold&&!intake.native?.discussionOnly&&!intake.native?.codexGoalPaused&&existsSync(store.project(intake.project).repo)&&!!store.temporalRouteForIntake(intake.id),
      ready:intake.ready,revision:intake.revision,
      dismissed:!!intake.dashboardDismissedAt,
      ...(intake.withdrawn?{withdrawn:intake.withdrawn}:{}),
      // A closed request records why in its outcome; a question can carry an empty placeholder brief.
      noWork:!admission && !!intake.brief?.outcome?.trim() && !intake.brief.acceptance?.length,
      turns,ticketsAt,tickets,admitted:delivery.kind==='running'||delivery.kind==='ended'&&!!delivery.admission,status:report?.status,...(report?.failure?{failure:report.failure}:{}),
      ciChecks:capture? (capture.project.ciChecks??[]).map(check=>check.name)
        : (capturedProject??(!admission?project:undefined))?.ciChecks?.map(check=>check.name),
      startedAt:report?.startedAt??runStartedAt(admission?.runId),closedAt:report?.closedAt,
      paused,...(paused&&admission?.runId?{pausedAt:this.pausedSince.get(admission.runId)}:{}),
      ...(paused?{pause:this.pauseOf(intake.id)}:{}),
      ...(intake.waitsForResume&&!admission&&(intake.pending?!intake.temporalTurn?.runId&&!intake.temporalTurn?.startIssued:intake.ready&&intake.start)&&
        readFactoryPause(this.state)?{waitsForResume:true as const}:{}),
      ...(unissued(intake)?{turnUnissued:true as const}:{}),
      ended,unavailable:endpointUnavailable||sample?.unavailable,
      ...(unavailableReason?{unavailableReason}:{}),...(unread?{unread:true as const}:{}),aggregatePassed:aggregateUnavailable?undefined:report?.aggregate,
      aggregateUnavailable,aggregateContractCoverage:report?.aggregateContractCoverage,aggregateConformance:report?.aggregateConformance,aggregateFindings:(report?.aggregateFindings??(recordedFinding?[recordedFinding]:retainedFindings))?.map(trimFinding),
      aggregateHold:report?.aggregateHold,
      historyMissing:!!admission?.runId && !endpointUnavailable && this.missing.has(admission.runId) && !this.health.value?.runs.has(admission.runId),
      temporal:admission?.runId?temporal(admission.workflowId,admission.runId):undefined,
      ...(intake.choices?.length?{choices:intake.choices}:{}),
      ...(pull=>pull?{pullRequest:pull}:{})(pullRequestView(intake.pullRequest,sharedByPush(bindings))),
      ...(intake.remarks?.latest.length?{remarks:remarkNews(intake.remarks)}:{}),
      ...(route?{route}:{}),conversation:messages.map(message=>({role:message.role,text:message.content.trim().replace(/^([^]{8000})[^]+$/,'$1…')})),
      ...(plannerSlot?{plannerSlot}:{}),...(planner?planner.startedAt?{plannerStartedAt:planner.startedAt}:{plannerWaits:true as const}:{}),
      ...((wait=>wait?{plannerWait:wait}:{})(planner&&turnDirectory?(intake.temporalTurnIssue?trackerWait:providerWait)(turnDirectory):undefined)),
      ...(planning?.now?{planningTail:{role:'Orchestrator',text:planning.now,at:planning.at}}:{}),
      // A split request that resolves a parent ticket names it, so the project graph can show the parent resolved.
      ...((label=>label&&plan.length>1?{parent:{label,url:intake.brief!.ticket!.ref!,title:intake.brief!.ticket!.title??''}}:{})(ticketAddressLabel(intake.brief?.ticket?.ref))),
      ...(review&&(!legacyAggregate||review.pass===false||review.unavailable)?{aggregateReview:review}:{}),
      outcomes};
  }
}

/** Invocation directories under one ticket's artifact root that have started and not finished (bounded walk). */
export function liveInvocations(native:string,events:TimedEvent[],active?:{directory:string}[]):string[] {
  const author = events.find(event=>event.stage==='Working'&&contains(native,event.directory));
  if (!author) return [];
  const root = dirname(author.directory);
  const live = (directory:string) => {try {return statSync(join(directory,'started.json')).isFile() && !statSync(join(directory,'result.json'),{throwIfNoEntry:false});} catch {return false;}};
  // The run's active invocations from Temporal, at any delegation depth.
  if (active) return active.map(item=>item.directory).filter(directory=>(directory===root||contains(root,directory))&&live(directory));
  return invocationDirectories(root).filter(live);
}
/** Every invocation directory under a root, without a depth limit (bounded by the number of directories visited). */
export function invocationDirectories(root:string, marker='invocation.json'):string[] {
  const found:string[] = [];let visited = 0;
  const walk = (directory:string) => {
    if (++visited>5000) return;
    let entries;
    try {entries = readdirSync(directory,{withFileTypes:true});} catch {return;}
    if (entries.some(entry=>entry.name===marker)) found.push(directory);
    for (const entry of entries) if (entry.isDirectory() && !['work','mvp-guard','native-tmp','artifacts','codex-skills'].includes(entry.name)) walk(join(directory,entry.name));
  };
  walk(root);
  return found;
}
type Approval = NonNullable<OutcomeFacts['approval']>;
/** A live model worker's launch mode from its retained manifest and any backend rebinding: sandboxed only for Codex without --yolo. */
export function launchedMode(directory:string):'yolo'|'sandboxed'|undefined {
  const spec = json<{backend?:{cli?:string};args?:string[];backendCommand?:{args?:string[]};nativeCopilot?:boolean}>(join(directory,'invocation.json'));
  const rebind = json<{backend?:{cli?:string};args?:string[]}>(join(directory,'backend-rebind.json'));
  const cli = rebind?.backend?.cli ?? spec?.backend?.cli ?? (spec?.nativeCopilot?'copilot':undefined);
  if (!cli) return;
  const args = rebind?.args ?? spec?.args ?? spec?.backendCommand?.args ?? [];
  return cli==='codex' && !args.includes('--yolo') ? 'sandboxed' : 'yolo';
}
/** Requests a worker is waiting on a person for, with what it asks to do and why. */
export function pendingApprovals(directory:string):Approval[] {
  const record = json<{invocation?:string;requests?:NativeApprovalView[]}>(join(directory,'native-approvals.json'));
  return (record?.requests??[]).filter(item=>item.status==='pending'&&typeof item.thread==='string'&&item.requestId!==undefined&&record?.invocation).map(item=>{
    // The owner approves exactly what is shown: a request too long to show in full, or one the page cannot represent, is declined here or answered in the terminal.
    const {command,cwd,scopes,truncated,declineOnly}=approvalPresentation(item);
    const answered = readApprovalAnswer(directory,{...item,invocation:record!.invocation!})?.decision;
    return {invocation:record!.invocation!,thread:item.thread!,requestId:item.requestId!,method:item.method??'',role:roleOf(directory),
      ...(command?{command}:{}),...(cwd?{cwd}:{}),...(scopes?{scopes}:{}),
      ...(item.reason?{reason:item.reason.slice(0,2000)}:{}),
      ...(validTime(item.observedAt)?{at:item.observedAt}:{}),...(validTime(item.waitUntil)?{until:item.waitUntil}:{}),
      ...(truncated?{truncated:true}:{}),...(answered==='accept'||answered==='decline'?{answered}:{}),
      ...(declineOnly?{declineOnly:true}:{})};
  });
}
/** A prompt the worker terminal shows (Herdr reports it blocked) that no recorded request explains. */
function terminalPrompt(directory:string):OutcomeFacts['prompt'] {
  const status = json<{state?:string;kind?:string;at?:string}>(join(directory,'terminal-prompt.json'));
  return status?.state==='blocked' ? {role:roleOf(directory),kind:status.kind??'prompt',...(validTime(status.at)?{at:status.at}:{})} : undefined;
}
/** The newest thing any live worker of the ticket did: Claude and Copilot write stdout.log as they go; Codex writes it per turn, so its event journal leads. */
function latestActivity(directories:string[],fallback:string):{now?:string;at?:string;command?:string;role:string}|undefined {
  const newest = (list:string[]) => list.flatMap(directory=>{
    return [codexLog(directory),roleLog(directory)]
      .flatMap(item=>item?.now?[{now:item.now,at:item.at,...(item.command?{command:item.command}:{}),role:roleOf(directory)}]:[]);
  }).sort((a,b)=>(Date.parse(b.at??'')||0)-(Date.parse(a.at??'')||0))[0];
  const log = roleLog(fallback);
  return newest(directories) ?? newest([fallback]) ?? (log ? {...log,role:roleOf(fallback)} : undefined);
}

/** The last output of each role is in the invocation artifacts, independently of the live activity feed. */
function finishedWorkerOutput(native:string,events:TimedEvent[]):NonNullable<OutcomeFacts['workerOutput']> {
  const developer = events.findLast(event=>event.stage==='Working'||event.stage==='Submitted');
  const verifier = events.findLast(event=>['Verifying','Verified','Rejected'].includes(event.stage)&&!/^developer/.test(basename(event.directory)));
  return ([['Developer',developer],['Verifier',verifier]] as const).flatMap(([role,event])=>{
    if (!event) return [];
    const {directory} = event;
    const stdout = contained(native,directory,'stdout.log');
    const journal = contained(native,directory,'codex-events.jsonl');
    const log = stdout ? roleLog(directory) : undefined;
    const candidate = role==='Developer' && stdout && !log?.final ? roleOutcome(directory)?.candidate : undefined;
    const text = log?.final ?? (stdout?event.verdict?.summary:undefined) ??
      (typeof candidate==='string'?'Submitted candidate '+candidate.slice(0,7):undefined) ??
      (journal?codexLog(directory)?.now:undefined) ?? log?.now;
    return [{role,retained:!!(stdout||journal),...(text?{text}:{})}];
  });
}

/** How long the delivered candidate's checks took per tier, read from the outcome's retained check receipts. */
function deliveryCheckTime(native:string,events:TimedEvent[],project:{checks:{name:string;tier?:'fast'|'full'}[];checkBudget?:import('../checks/check-budget.ts').CheckBudget},delivered:string):CheckTime|undefined {
  const author = events.find(event=>event.stage==='Working'&&contains(native,event.directory));
  if (!author || !project.checks?.length) return;
  const timing = checkTiming(checkRuns(dirname(author.directory)),project.checks,project.checkBudget,delivered);
  if (timing.fast===undefined && timing.full===undefined && !timing.flaky.length) return;
  return {...timing,...(events.at(-1)?.at?{at:events.at(-1)!.at}:{})};
}
/** Each delivery's check time carries its project's last eight deliveries, oldest first, so a slowdown shows as a trend. */
function checkTrends(goals:GoalFacts[]):void {
  const byProject = new Map<string,CheckTime[]>();
  for (const goal of goals) for (const outcome of goal.outcomes) if (outcome.checkTime){
    const times=byProject.get(goal.project);
    if(times)times.push(outcome.checkTime);
    else byProject.set(goal.project,[outcome.checkTime]);
  }
  for (const times of byProject.values()) {
    const trend = times.sort((a,b)=>(Date.parse(a.at??'')||0)-(Date.parse(b.at??'')||0)).slice(-8).map(({fast,full})=>({fast,full}));
    for (const time of times) time.trend = trend;
  }
}

function turnsOf(intake:Intake):TemporalAdmission[] {
  const all = [...(intake.temporalTurnHistory??[]),...(intake.temporalTurn?[intake.temporalTurn]:[])];
  return all.filter((turn,index)=>turn.runId && all.findIndex(other=>other.runId===turn.runId)===index);
}
