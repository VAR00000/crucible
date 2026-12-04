import {ticketAdmission} from '../../src/machine-probe.ts';
import { ApplicationFailure, Context } from '@temporalio/activity';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stateLocation } from '../../src/path-identity.ts';
import { assignmentWait, evidenceStrings, type GoalOutcomeReceipt } from '../../src/assignment-result.ts';
import { backendAgentCommand } from '../../src/backend-command.ts';
import type { BoundedFinalReviewRead, FinalReviewRead, FinalReviewVerdict } from '../../src/final-review.ts';
import type { GoalReview } from '../../src/goal-review.ts';
import type { Invocation } from '../../src/herdr.ts';
import { retainInvocationInput } from '../../src/invocation-input.ts';
import { isGoalRoleInvocationIds, isNativeSessionUuid, type GoalRoleInvocationIds } from '../../src/native-model.ts';
import { assertTemporalIssueSources, captureGithubIssue, githubIssueBudget, issueReviewSource, type RetainedIssue } from '../../src/issues.ts';
import { roleInvocationPolicy } from '../../src/role-invocation-policy.ts';
import { roleResult } from '../../src/role-result.ts';
import { namesCandidate } from '../../src/source-verdict.ts';
import { invocationTimeouts } from '../../src/timeouts.ts';
import { MILLISECONDS_PER_HOUR } from '../../src/owner-hold.ts';
import { resolveOwnerTimeoutHours, type BackendSelection } from '../../src/backend-config.ts';
import { GitDelivery } from '../../src/git.ts';
import { validatePlan } from '../../src/planning.ts';
import type { Project } from '../../src/project.ts';
import { isDeepStrictEqual } from 'node:util';
import { RepositoryOwnership, type TemporalRoute } from '../../src/repository-ownership.ts';
import { retainTemporalEvidenceReader, supplyTemporalEvidenceReader } from '../../src/recovery-evidence.ts';
import { FactoryStore, type Intake, type Job } from '../../src/store.ts';
import { refreshInferredNodeChecks } from '../../src/startup.ts';
import { openTracker, projectTracker, validatedTicketRef } from '../../src/tracker.ts';
import { prepareRootAssignment } from './root-assignment.ts';
import {acquireSourceSlot,releaseSourceSlot,type SourceSlot,type SourceSlotExecution,type SourceSlotWaiter} from './source-slots.mjs';
import {temporalWorkerAddress} from './worker-connection.mjs';
import type { GoalManifest, GoalOutcome } from './workflows.ts';
import { WorkflowNotFoundError, type WorkflowClient } from '@temporalio/client';
import { notifySlotChange, waitForActivityAdmission } from './goal-admission.ts';

interface GoalInput {
  intake: Intake;
  project: Project;
  directory: string;
  parent?: string;
  backend?: BackendSelection;
  route: TemporalRoute;
}

function evidenceReader(goal:GoalInput){
  return retainTemporalEvidenceReader(goal.directory,{state:goal.route.state,intake:goal.intake.id,
    project:goal.project.id,routeAttempt:goal.route.attempt,address:process.env.HERDR_TEMPORAL_ADDRESS??'127.0.0.1:7233'});
}

export async function captureGoalManifest(store: FactoryStore, id: string, revision: number, directory: string, backend?: BackendSelection,client?:WorkflowClient): Promise<GoalManifest> {
  const intake = store.intake(id);
  const route = store.temporalRouteForIntake(id);
  if (!route || intake.revision !== revision || !intake.ready || intake.pending || !intake.instructions ||
      intake.native?.discussionOnly || intake.native?.codexGoalPaused || intake.invocation || intake.job || intake.jobs?.length) {
    throw new Error('Goal manifest needs a selected route and current settled intake');
  }
  const { notes, brief, plan, sources, instructions, project } = intake;
  if (!intake.temporalAdmission?.startIssued && !intake.temporalAdmission?.runId) {
    assertTemporalIssueSources(sources, 'goal admission');
  }
  const approvedIntake:GoalInput['intake']={id,project,revision,notes,brief,plan,sources,instructions,ready:true,pending:false,messages:[]};
  const path=join(directory,'goal.json'),currentProject=store.project(project);
  if(intake.temporalAdmission){
    if(!existsSync(path))throw new Error('Retained goal manifest is unavailable; preserve the existing admission');
    const bytes=readFileSync(path,'utf8'),retained=JSON.parse(bytes) as GoalInput;
    const manifest={path,sha256:createHash('sha256').update(bytes).digest('hex')};
    // One manifest is the sole SDK argument. Match the persisted admission
    // fingerprint before reusing its original project and provider contract.
    const fingerprint=createHash('sha256').update(JSON.stringify([[manifest]])).digest('hex');
    if(intake.temporalAdmission.workflowType!=='goalWorkflow'||intake.temporalAdmission.fingerprint!==fingerprint
      ||!isDeepStrictEqual(retained.intake,JSON.parse(JSON.stringify(approvedIntake)))||!isDeepStrictEqual(retained.route,route)
      ||retained.directory!==directory||retained.project.id!==currentProject.id||retained.project.repo!==currentProject.repo
      ||retained.project.target!==currentProject.target
       ||intake.temporalProject&&!isDeepStrictEqual(retained.project,JSON.parse(JSON.stringify(intake.temporalProject))))throw new Error('Retained goal manifest differs from the approved goal');
    return manifest;
  }
  const bound=intake.temporalGoalManifest;
  if(bound?.revision===revision){
    if(!existsSync(path))throw Error('Retained goal manifest is unavailable; preserve the existing capture');
    const sha256=createHash('sha256').update(readFileSync(path)).digest('hex');
    if(bound.path!==path||bound.routeAttempt!==route.attempt||bound.sha256!==sha256)
      throw Error('Retained goal manifest differs from the approved goal');
    return {path,sha256};
  }
  const selectedProject=intake.temporalProject??refreshInferredNodeChecks(currentProject,store);
  const goal: GoalInput = {
    intake: approvedIntake,project:selectedProject,
    directory,backend,parent:intake.native?.owner?.terminal,route,
  };
  planFor(goal);
  const bytes = JSON.stringify(goal);
  mkdirSync(directory, { recursive: true });
  try { writeFileSync(path, bytes, { flag: 'wx' }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if(readFileSync(path,'utf8')!==bytes)
      throw new Error('Retained goal manifest differs from the approved goal');
  }
  const sha256=createHash('sha256').update(bytes).digest('hex');
  store.bindTemporalGoalManifest(id,revision,path,sha256,route.attempt);
  if(!intake.temporalProject&&selectedProject!==currentProject)store.registerProject(selectedProject);
  return { path, sha256 };
}

function readGoal(manifest: GoalManifest): GoalInput {
  const bytes = readFileSync(manifest.path);
  if (createHash('sha256').update(bytes).digest('hex') !== manifest.sha256) {
    throw ApplicationFailure.nonRetryable('Retained goal manifest changed');
  }
  return JSON.parse(bytes.toString('utf8')) as GoalInput;
}

function planFor({ intake }: GoalInput): GoalOutcome[] {
  if (!intake.brief || intake.brief.dependencies.length) {
    throw ApplicationFailure.nonRetryable('Retained goal needs a brief and reconciled external dependencies');
  }
  validatePlan(intake.plan, intake.brief.acceptance);
  return intake.plan?.map(item => ({ key: item.key, dependencies: item.dependencies, effect: 'change' as const }))
    ?? [{ key: 'outcome', dependencies: [], effect: 'change' }];
}

export async function readGoalPlan(manifest: GoalManifest): Promise<GoalOutcome[]> {
  return planFor(readGoal(manifest));
}

export async function readGoalConcurrency(manifest:GoalManifest):Promise<number|undefined>{
  const concurrency=readGoal(manifest).project.concurrency;
  if(concurrency!==undefined&&(!Number.isSafeInteger(concurrency)||concurrency<1))throw ApplicationFailure.nonRetryable('Invalid goal concurrency');
  return concurrency;
}

export async function acquireGoalSlot(manifest:GoalManifest,owner:string,wait?:true):Promise<boolean>{
  const {project,route}=readGoal(manifest);
  const ctx=Context.current();
  const {workflowExecution:execution,activityId,attempt:retry}=ctx.info;
  if(!wait)return admitGoalSlot(project,route,owner);
  if(!execution||!owner.startsWith(`${execution.workflowId}/${execution.runId}/`))
    throw ApplicationFailure.nonRetryable('Goal admission needs its Temporal run');
  // The Workflow SDK generates numeric Activity IDs in schedule order; retries retain the ID.
  const attempt=`${activityId.padStart(16,'0')}:${String(retry).padStart(10,'0')}`;
  try{
    return await waitForActivityAdmission(()=>admitGoalSlot(project,route,owner,{attempt,signal:ctx.cancellationSignal}));
  }catch(error){
    // Termination cannot run the goal's normal release.
    if(ctx.cancellationSignal.reason?.message==='NOT_FOUND')await releaseSourceSlot(project,route,owner,attempt);
    throw error;
  }
}

async function isGoalRunLive(client:Context['client'],{workflowId,runId}:SourceSlotExecution):Promise<boolean>{
  try{
    const execution=await client.withDeadline(Date.now()+5_000,()=>client.workflow.getHandle(workflowId,runId).describe());
    switch(execution.status.name){
      case 'COMPLETED': case 'FAILED': case 'CANCELLED': case 'TERMINATED': case 'CONTINUED_AS_NEW': case 'TIMED_OUT':
        return false;
      default:
        return true;
    }
  }catch(error){if(!(error instanceof WorkflowNotFoundError))throw error;return false;}
}

export async function goalSlotYielded():Promise<void>{
  notifySlotChange();
}

/**
 * The machine decides how many tickets run at once (parallelism "auto" by default); a queued ticket says so on the dashboard.
 * A ticket waiting for the owner runs nothing, so it counts neither against the machine nor against an explicit concurrency.
 */
export async function admitGoalSlot(project:Project,route:GoalInput['route']|undefined,owner:string,waiter?:Pick<SourceSlotWaiter,'attempt'|'signal'>):Promise<boolean>{
  const {client,info:{workflowExecution,workflowNamespace:namespace}}=Context.current();
  if(!workflowExecution)throw ApplicationFailure.nonRetryable('Goal admission needs its Temporal run');
  const address=temporalWorkerAddress(client.workflow.connection);
  if(!address||!namespace||namespace!==client.workflow.options.namespace)
    throw ApplicationFailure.nonRetryable('Goal admission needs its Temporal binding');
  const execution={...workflowExecution,address,namespace};
  // Verify the waiting activity's own run before it can commit a grant.
  if(waiter&&!await isGoalRunLive(client,execution)){
    await releaseSourceSlot(project,route,owner,waiter.attempt);
    throw ApplicationFailure.nonRetryable('Goal closed during admission');
  }
  return acquireSourceSlot(project,route,owner,async(granted,queued)=>{
    const held=await heldTickets(client,granted.filter(slot=>slot.address===address&&slot.namespace===namespace));
    const active=granted.length-held;
    return {held,limit:held+ticketAdmission(project.parallelism,{tickets:active,agents:active,local:0},queued,
      route?.state?{state:stateLocation(route.state),project:project.id}:undefined).limit};
  },{...waiter,execution,isLive:async execution=>{
    if(waiter&&execution.workflowId===workflowExecution.workflowId&&execution.runId===workflowExecution.runId)return true;
    return isGoalRunLive(client,execution);
  }});
}

/** How many granted slots belong to outcomes that wait in their workflow for the owner; an unreadable one counts as running. */
async function heldTickets(client:Context['client'],granted:SourceSlot[]):Promise<number>{
  const held=await Promise.all(granted.map(async ({owner,workflowId,runId})=>{
    const prefix=`${workflowId}/${runId}/`;
    if(!owner.startsWith(prefix))return false;
    const outcomeKey=owner.slice(prefix.length);
    try{
      const report=await client.withDeadline(Date.now()+5_000,()=>client.workflow.getHandle(`${workflowId}/outcome/${outcomeKey}`).query<{needs?:unknown}>('workflowReports'));
      return !!report?.needs;
    }catch{return false;}
  }));
  return held.filter(Boolean).length;
}

export async function releaseGoalSlot(manifest:GoalManifest,owner:string):Promise<void>{
  const {project,route}=readGoal(manifest);
  await releaseSourceSlot(project,route,owner);
}

export async function prepareGoalOutcome(manifest: GoalManifest, outcome: GoalOutcome, identity: string, roleIds?: GoalRoleInvocationIds) {
  const goal = readGoal(manifest);
  const selected = new RepositoryOwnership(goal.route.state).selectedTemporalRoute(goal.project.repo);
  if (!isDeepStrictEqual(selected, goal.route)) throw ApplicationFailure.nonRetryable('Goal no longer owns the selected Temporal route');
  const expected = planFor(goal).find(item => item.key === outcome.key);
  if (!expected || expected.effect !== outcome.effect || !/^[a-zA-Z0-9-]+$/.test(identity)) {
    throw ApplicationFailure.nonRetryable('Goal outcome does not match its retained definition');
  }
  if (roleIds !== undefined && !isGoalRoleInvocationIds(roleIds)) {
    throw ApplicationFailure.nonRetryable('Goal outcome needs distinct native role invocation UUIDs');
  }
  assertTemporalIssueSources(goal.intake.sources, 'goal outcome preparation');
  const ownerResponseTimeoutMs = Math.round(resolveOwnerTimeoutHours(process.env.LOCALAPPDATA, goal.project.holds) * MILLISECONDS_PER_HOUR);
  const directory = join(goal.directory, identity);
  mkdirSync(directory, { recursive: true });
  // Preserve the outcome identity even when cancellation leaves no receipt.
  const keyPath = join(directory, 'outcome-key.txt');
  try { writeFileSync(keyPath, outcome.key, { flag: 'wx' }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    if (readFileSync(keyPath, 'utf8') !== outcome.key) throw Error('Prepared assignment changed outcome identity');
  }
  const basePath = join(directory, 'base.txt');
  if (!existsSync(basePath)) {
    const current = await new GitDelivery().target(goal.project);
    try { writeFileSync(basePath, current, { flag: 'wx' }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const base = readFileSync(basePath, 'utf8');
  // Keep every new Windows checkout independent of the nested artifact paths.
  // The route names the state by its identity, which for a migrated home is the old junction path; build under the real home.
  const workspaceRoot = process.platform === 'win32' ? join(stateLocation(goal.route.state), 'worktrees') : undefined;
  const [owner, children, review] = await prepareRootAssignment(goal.intake, goal.project, {
    id: identity, base, directory, workspaceRoot, planKey: outcome.key, parent: goal.parent, backend: goal.backend, evidenceReader:evidenceReader(goal), roleIds,
  });
  if (!review?.team) throw ApplicationFailure.nonRetryable('Goal outcome needs its prepared review and team');
  return [owner, children, { ...review, ownerResponseTimeoutMs, temporalRoute: goal.route, ticket: { intake: goal.intake.id, key: outcome.key } }] as const;
}

export interface AggregateOutcomeEvidence extends Omit<GoalOutcomeReceipt,'status'> {
  status: GoalOutcomeReceipt['status']|'Verified';
  candidate: string;
  briefRevision: number;
  amendments?: string[];
}

async function captureAggregateTickets(goal: GoalInput, identity: string, directory: string) {
  const store = new FactoryStore(goal.route.state, {readOnly: true});
  let tickets,projects;
  try {
    tickets = store.tickets(goal.intake.id);
    projects = [goal.project.repo,...store.projects().map(project=>project.repo)];
  }
  finally { store.close(); }
  const tracker = openTracker({type: 'github'}, goal.project.repo)!;
  const keys = new Set(goal.intake.plan!.map(item => item.key));
  const budget=githubIssueBudget();
  const captures = new Map<string, RetainedIssue>();
  const capture = async (url:string, name:string) => {
    const key=url.toLowerCase();
    let captured = captures.get(key);
    if (!captured) {
      captured = await captureGithubIssue(url, identity, join(directory, name), projects,budget);
      captures.set(key, captured);
    }
    return captured;
  };
  const entries = tickets.flatMap(({outcome, ticket}, index) => {
    if (!keys.has(outcome) || ticket?.tracker !== 'github') return [];
    const ref = validatedTicketRef(tracker, ticket);
    if (!ref) throw ApplicationFailure.nonRetryable('Invalid bound GitHub ticket for ' + outcome);
    return [{outcome, url:ref.url, name:'ticket-'+index}];
  });
  const parentRef = goal.intake.brief?.ticket?.ref;
  const configured = parentRef ? openTracker(projectTracker(goal.project), goal.project.repo) : undefined;
  const parent = parentRef && configured?.config.type==='github' ? configured.parseRef(parentRef) : undefined;
  const outcomes=new Map<string,RetainedIssue>();
  for(const {outcome,url,name} of entries)outcomes.set(outcome,await capture(url,name));
  const parentTicketSource=parent ? await capture(parent.url,'parent-ticket') : undefined;
  return {outcomes, parentTicketSource};
}

async function matchesAggregateTarget(git:GitDelivery,project:Project,target:string,delivered?:true):Promise<boolean>{
  const head=await git.target(project);
  if(head===target)return true;
  if(!delivered)return false;
  try{
    await git.command(project.repo,'merge-base','--is-ancestor',target,head);
    return true;
  }catch(error){
    if((error as {code?:number}).code===1)return false;
    throw error;
  }
}

export async function prepareAggregateGoalReview(
  manifest: GoalManifest, outcomes: AggregateOutcomeEvidence[], identity: string,
  unpublished?: { key:string; base:string; candidate:string },
  retainInput?: true, invocationId?: string, finalReview?: {expectedTarget?: string; delivered?:true},
) {
  const goal = readGoal(manifest);
  const { intake, project } = goal;
  const selected = new RepositoryOwnership(goal.route.state).selectedTemporalRoute(project.repo);
  if (!isDeepStrictEqual(selected, goal.route)) throw ApplicationFailure.nonRetryable('Goal no longer owns the selected Temporal route');
  if (!/^[a-zA-Z0-9-]+$/.test(identity) || !intake.plan || intake.plan.length < 2 || outcomes.length !== intake.plan.length) {
    throw ApplicationFailure.nonRetryable('Aggregate review needs evidence for every planned outcome');
  }
  if (invocationId !== undefined && !isNativeSessionUuid(invocationId)) {
    throw ApplicationFailure.nonRetryable('Aggregate review needs a native invocation UUID');
  }
  const original = { outcome: intake.brief!.outcome, acceptance: intake.brief!.acceptance };
  const bindings = intake.plan.map(item => {
    const receipt = outcomes.find(outcome => outcome.key === item.key);
    const status = item.key===unpublished?.key?'Verified':'Delivered';
    if (receipt?.status !== status || !receipt.workflowId || !receipt.evidenceDirectory || !/^[a-f0-9]{40,64}$/i.test(receipt.candidate) ||
        !Number.isSafeInteger(receipt.briefRevision) || receipt.briefRevision < 1) {
      throw ApplicationFailure.nonRetryable('Aggregate review needs verified evidence for ' + item.key);
    }
    return { ...receipt, id: item.key, outcome: item.outcome, acceptance: item.acceptance,
      covers: item.covers, dependencies: item.dependencies, commit: receipt.candidate };
  });
  if(unpublished&&!bindings.some(outcome=>outcome.key===unpublished.key&&outcome.status==='Verified'&&outcome.candidate===unpublished.candidate)){
    throw ApplicationFailure.nonRetryable('Unpublished candidate does not match its verified outcome');
  }
  assertTemporalIssueSources(intake.sources, 'goal aggregate preparation');
  const git = new GitDelivery();
  const directory = join(goal.directory, identity);
  mkdirSync(directory, { recursive: true });
  const basePath = join(directory, 'aggregate-base.txt');
  const delivered=unpublished?undefined:finalReview?.delivered;
  if (!existsSync(basePath)) {
    // The delivered receipts identify the newest commit even when an earlier preparation could not retain a base.
    const target=delivered?await git.command(project.repo,'merge-base','--independent',...new Set(bindings.map(outcome=>outcome.candidate)))
      :await git.target(project);
    if(delivered&&!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(target)){
      throw ApplicationFailure.nonRetryable('No delivered commit contains every outcome');
    }
    try { writeFileSync(basePath, target, { flag: 'wx' }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const target = readFileSync(basePath, 'utf8');
  const candidate = unpublished?.candidate ?? target;
  if (finalReview?.expectedTarget && finalReview.expectedTarget !== target) {
    throw ApplicationFailure.nonRetryable('Target moved while the final review waited for evidence');
  }
  if (!await matchesAggregateTarget(git,project,target,delivered) || (unpublished && unpublished.base !== target)) {
    throw ApplicationFailure.nonRetryable(delivered?'The delivered commit is no longer on the target branch':'Target changed during aggregate review preparation');
  }
  if(unpublished)await git.command(project.repo,'merge-base','--is-ancestor',target,candidate);
  for (const outcome of bindings) {
    await git.command(project.repo, 'merge-base', '--is-ancestor', outcome.candidate, candidate);
  }
  const workspace = await git.create(project, identity, join(directory, 'work'), candidate);
  if (await git.candidate(workspace.path) !== candidate) throw ApplicationFailure.nonRetryable('Aggregate review worktree changed');
  const ticketSources = finalReview ? await captureAggregateTickets(goal, identity, directory) : undefined;
  const parentTicketSource = ticketSources?.parentTicketSource;
  const reviewedOutcomes = bindings.map(item => {
    const ticketSource = ticketSources?.outcomes.get(item.key);
    return ticketSource ? {...item, ticketSource:issueReviewSource(ticketSource)} : item;
  });
  const parentEvidence = parentTicketSource ? {parentTicketSource:issueReviewSource(parentTicketSource)} : {};
  const fingerprint = createHash('sha256').update(JSON.stringify({ manifest, target, candidate, bindings: reviewedOutcomes, ...parentEvidence })).digest('hex');
  const goalReview: GoalReview = { intake: intake.id, fingerprint, original, outcomes: reviewedOutcomes, ...parentEvidence };
  const instructions = intake.instructions!;
  const job: Job = { id: identity, project: project.id, ...original, dependencies: [], phase: 'Verifying', revision: 0,
    generation: 1, candidate, workspace, instructions, goalReview, sources: intake.sources, context: intake.notes };
  const command = backendAgentCommand(goal.backend?.configuration, goal.backend?.commands ?? {}, goal.backend?.admitted)('verifier', job, project);
  const repairGuidance = unpublished
    ? '\nIf concrete findings can be repaired within the current final outcome, include repairOutcome equal to ' + JSON.stringify(unpublished.key)
      + ' in the verdict. Omit it when the finding needs work outside that outcome.'
    : '';
  const ticketGuidance = finalReview
    ? '\nUse the Factory-captured ticketSource.file for the issue body, comments and their authors. Use parentTicketSource.file for the parent issue when supplied. These local captures satisfy tracker reads requested by the brief. If a required capture is unavailable, return an external wait naming the issue and the evidence needed.'
    : '';
  const captured = new Set([...(ticketSources?.outcomes.values()??[]),parentTicketSource]
    .filter((source):source is RetainedIssue=>source?.status==='read'));
  const sources = captured.size ? [...intake.sources??[], ...captured] : intake.sources;
  const invocation: Invocation = { ...command, stdin: (command.stdin ?? '') + repairGuidance + ticketGuidance, id: invocationId ?? identity + '-verifier', directory: join(directory, 'verifier'), cwd: workspace.path,
    timeoutMs: invocationTimeouts(project).verifier, instructions, codebaseMemory: project.codebaseMemory,
    ...(sources?.length ? { temporalIssueSources: sources } : {}),
    ...(command.backend || command.nativeCopilot ? { modelObservation: 1 } : {}),
    ...roleInvocationPolicy('verifier', job, project, goal.parent) };
  const prepared = supplyTemporalEvidenceReader(invocation,evidenceReader(goal));
  return { invocation:retainInput ? retainInvocationInput(prepared) : prepared, candidate, target, fingerprint, repairOutcome: unpublished?.key,
    ...(delivered ? {delivered} : {}),
    ...(finalReview ? {ownerResponseTimeoutMs: Math.round(resolveOwnerTimeoutHours(process.env.LOCALAPPDATA, project.holds) * MILLISECONDS_PER_HOUR)} : {}) };
}

export type AggregateReviewBinding = Pick<Awaited<ReturnType<typeof prepareAggregateGoalReview>>, 'candidate' | 'target' | 'fingerprint' | 'repairOutcome' | 'delivered'> & {
  invocation: Pick<Invocation, 'id' | 'cwd' | 'directory'>;
};

export function readAggregateGoalReview(manifest: GoalManifest, prepared: AggregateReviewBinding, directory: string): Promise<FinalReviewVerdict>;
export function readAggregateGoalReview(manifest: GoalManifest, prepared: AggregateReviewBinding, directory: string, finalReview: true): Promise<FinalReviewRead>;
export function readAggregateGoalReview(manifest: GoalManifest, prepared: AggregateReviewBinding, directory: string, finalReview: 'bounded'): Promise<BoundedFinalReviewRead>;
export async function readAggregateGoalReview(manifest: GoalManifest, prepared: AggregateReviewBinding, directory: string, finalReview?: true|'bounded'): Promise<FinalReviewRead|BoundedFinalReviewRead> {
  const { project, route } = readGoal(manifest);
  const { candidate, target, fingerprint, invocation, repairOutcome, delivered } = prepared;
  const location = { candidate, fingerprint, directory };
  const fail = (reason: string) => finalReview === 'bounded' ? {...location, status: 'invalid' as const}
    : finalReview ? {...location, status: 'unavailable' as const, reason}
    : {...location, pass: false, repairable: false, findings: [reason], evidence: []};
  try {
    if (directory !== invocation.directory || !isDeepStrictEqual(new RepositoryOwnership(route.state).selectedTemporalRoute(project.repo), route)) {
      return fail('Aggregate review no longer matches its retained invocation or route');
    }
    const git = new GitDelivery();
    if (!await matchesAggregateTarget(git,project,target,delivered) || await git.candidate(invocation.cwd) !== candidate) {
      return fail('Aggregate review candidate changed');
    }
    const result = roleResult(directory);
    const external = (result.waiting as {kind?: string} | undefined)?.kind === 'external';
    if (finalReview && external && !Object.hasOwn(result, 'pass')) {
      return {...location, waiting: assignmentWait(result.waiting, [])};
    }
    if (finalReview && typeof result.pass !== 'boolean') return fail('The Verifier returned no verdict');
    if (!namesCandidate(result.candidate, candidate) || typeof result.pass !== 'boolean' || !Array.isArray(result.findings) ||
        result.findings.some(item => typeof item !== 'string' || !item.trim())) {
      return fail('Aggregate review needs a matching candidate and independent goal evidence');
    }
    const goalEvidence = evidenceStrings(result.goalEvidence) ? result.goalEvidence : [];
    const hasEvidence = evidenceStrings(result.evidence) && goalEvidence.length > 0;
    if (!finalReview && !hasEvidence || finalReview && (result.pass ? !hasEvidence || result.findings.length > 0 : !result.findings.length)) {
      return fail(finalReview ? 'The Verifier returned an incomplete aggregate verdict' : 'Aggregate review needs a matching candidate and independent goal evidence');
    }
    const pass = result.pass && result.findings.length === 0;
    const repairable = !result.pass && result.findings.length > 0 && !!repairOutcome && result.repairOutcome === repairOutcome;
    return { ...location, pass, repairable, ...(finalReview ? {status: pass ? 'passed' : 'rejected'} : {}),
      findings: result.findings as string[], evidence: goalEvidence };
  } catch (error) { return fail(finalReview && error instanceof Error ? error.message : String(error)); }
}
