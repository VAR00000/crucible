import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { ApplicationFailure } from '@temporalio/activity';
import { prototypeBootstrapRefusal } from '../project/prototype-delivery.ts';
import { PROTOTYPE_BOOTSTRAP_REFUSED } from '../contracts/temporal-evidence-signatures.ts';
import {suppliesScopedInvariants} from '../checks/invariant-verdict.ts';
import {currentRuleNumbers,numberedRules,ruleNames} from '../checks/architecture.ts';
import {reviewGuideAt} from '../checks/review-guide.ts';
import {readInvocationInput} from '../contracts/invocation-input.ts';
import { dirname, join } from 'node:path';
import { caseTickets, caseWasOverridden } from '../checks/case-dispatch.ts';
import { backendAgentCommand } from '../agents/backend-command.ts';
import type { BackendSelection } from '../agents/backend-config.ts';
import { briefCaseList, closedCaseBlock, formatCaseBlock, omitCaseBlocks } from '../checks/closed-cases.ts';
import { factoryWorkspaceBranch, GitDelivery } from '../project/git.ts';
import type { GoalRoleInvocationIds } from '../agents/native-model.ts';
import type { Invocation } from '../agents/herdr.ts';
import { validateSourceArtifact } from '../project/issues.ts';
import { builtWithoutText, validatePlan } from '../work/planning.ts';
import { bootstrapAcceptance, missingChecks, type Project } from '../project/project.ts';
import { roleInvocationPolicy } from '../guard/role-invocation-policy.ts';
import { supplyTemporalEvidenceReader, type RecoveryReaderBinding } from '../checks/recovery-evidence.ts';
import type { AgreedDocument, Intake, Job } from '../store.ts';
import { invocationTimeouts } from '../platform/timeouts.ts';
import type { invocationProof } from './workflows.ts';

interface RootAssignment {
  id: string;
  base: string;
  directory: string;
  workspaceRoot?: string;
  parent?: string;
  planKey?: string;
  backend?: BackendSelection;
  evidenceReader?: RecoveryReaderBinding;
  roleIds?: GoalRoleInvocationIds;
  remainingAcceptance?:string[];
  /** Tickets this one was planned to wait for, which the owner cancelled and wants left out (#1246). */
  without?:string[];
  ticketSource?: Job['ticketSource'];
  ownerRequest?: Job['ownerRequest'];
  /** Undelivered commits of earlier requests for the same ticket (#1465). */
  earlier?: string[];
}

export {bootstrapAcceptance} from '../project/project.ts';

const SEED_MESSAGE = 'Record the architecture agreed at intake';
/**
 * Commits the documents agreed at intake verbatim as the candidate's first commit, so the Developer builds on the agreed
 * text instead of retyping it. Repeating preparation finds the same commit; any other commit on the draft is refused.
 */
export async function seedAgreedDocuments(git: GitDelivery, path: string, base: string,
  documents: AgreedDocument[] | undefined): Promise<{ commit: string; paths: string[] } | undefined> {
  const head = await git.candidate(path, true);
  const paths = (documents ?? []).map(document => document.path.replaceAll('\\', '/'));
  if (!documents?.length) {
    if (head !== base) throw new Error('Root assignment no longer matches its reserved draft');
    return;
  }
  if (head !== base) {
    const parent = (await git.command(path, 'rev-parse', head + '^')).trim();
    const subject = (await git.command(path, 'log', '-1', '--format=%s', head)).trim();
    if (parent !== base || subject !== SEED_MESSAGE) throw new Error('Root assignment no longer matches its reserved draft');
    return { commit: head, paths };
  }
  for (const document of documents) {
    const file = join(path, document.path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, document.content.endsWith('\n') ? document.content : document.content + '\n', 'utf8');
  }
  await git.command(path, 'add', '--', ...paths);
  await git.command(path, '-c', 'user.name=Herdr Factory', '-c', 'user.email=factory@herdr-factory.invalid', '-c', 'core.autocrlf=false',
    'commit', '-m', SEED_MESSAGE, '--', ...paths);
  return { commit: await git.candidate(path, true), paths };
}

/** The tickets of the plan that are delivered before `item`, directly or through another ticket. */
function prerequisites(plan: NonNullable<Intake['plan']>, item: NonNullable<Intake['plan']>[number]) {
  const found = new Set([item]);
  for (const {dependencies} of found) for (const other of plan) if (dependencies.includes(other.key)) found.add(other);
  found.delete(item);
  return [...found];
}

// The outer admission path supplies the retained identity and base. Preparation
// may be repeated before dispatch but cannot rebind an existing worktree.
export async function prepareRootAssignment(intake: Intake, project: Project, root: RootAssignment): Promise<Parameters<typeof invocationProof>> {
  const { brief, instructions, native } = intake;
  if (intake.project !== project.id || !intake.ready || intake.pending || !brief || !instructions ||
      intake.invocation || intake.job || intake.jobs?.length || native?.discussionOnly || native?.codexGoalPaused) {
    throw new Error('Root assignment preparation needs a current settled intake and captured instructions');
  }
  if (!project.checks.length && !project.bootstrap) throw new Error(missingChecks);
  validatePlan(intake.plan, brief.acceptance);
  const planned = intake.plan?.find(item => item.key === root.planKey);
  if (intake.plan && !planned) throw new Error('Root assignment requires its retained plan key');
  const {effect: _effect, numberedRules: plannedRules, ...change} = brief;
  if ((planned ? planned.prototype : brief.prototype) && project.bootstrap)
    // Retrying cannot change the plan: refuse once, and the goal blocks this ticket with the message.
    throw ApplicationFailure.create({message:prototypeBootstrapRefusal,type:PROTOTYPE_BOOTSTRAP_REFUSED,nonRetryable:true});
  const assignment = planned ? { ...change, outcome: planned.outcome, acceptance: bootstrapAcceptance(project, planned.acceptance),
      changesDecision: planned.changesDecision, prototype: planned.prototype }
    : { ...change, acceptance: bootstrapAcceptance(project, change.acceptance) };
  const git = new GitDelivery();
  const legacy = join(root.directory, 'work');
  let checkout = root.workspaceRoot ? join(root.workspaceRoot, root.id, 'work') : legacy;
  if (root.workspaceRoot && existsSync(legacy)) {
    const retained = await git.inspectWorkspace(project.repo, { path: legacy, branch: factoryWorkspaceBranch(root.id), base: root.base });
    if (retained.status !== 'MISSING') checkout = legacy;
  }
  const workspace = await git.create(project, root.id, checkout, root.base);
  const documents = planned ? planned.documents : brief.documents;
  const seeded = await seedAgreedDocuments(git, workspace.path, root.base, documents);
  // The approved rule can already have new text from this plan: an agreed ARCHITECTURE.md, or a ticket this one waits for.
  const earlier = planned ? prerequisites(intake.plan!, planned).filter(item => !root.without?.includes(item.key)) : [];
  const rewritten = [planned ?? brief, ...earlier].some(item => item.documents?.some(document => document.path === 'ARCHITECTURE.md'))
    ? assignment.changesDecision : earlier.flatMap(item => item.changesDecision ?? []);
  const rules = assignment.changesDecision && plannedRules
    ? currentRuleNumbers(assignment.changesDecision, plannedRules, numberedRules(workspace.path), rewritten) : undefined;
  if (rules) assignment.changesDecision = rules.numbers;
  // A rule that this ticket's own agreed document removes was still there before it.
  const before = rules?.gone.length ? ruleNames(await git.command(workspace.path, 'show', root.base + ':ARCHITECTURE.md').catch(() => '')) : [];
  const gone = rules?.gone.filter(name => !before.some(rule => rule.name === name)) ?? [];
  const artifactDirectory = join(root.directory, 'artifacts');
  mkdirSync(artifactDirectory, { recursive: true });
  const job: Job = {
    ...assignment, id: root.id, project: project.id, phase: 'Working', revision: 0, generation: 1, briefRevision: 1,
    instructions, workspace, artifactDirectory, sources: intake.sources, context: [intake.notes, plannedContext(planned ?? brief),
      builtWithoutText((root.without ?? []).flatMap(key => intake.plan?.find(item => item.key === key)?.outcome ?? [])),
      ...gone.map(name => `ARCHITECTURE.md no longer has the invariant ${name} that this ticket was approved to change. No other invariant may change in its place.`)].filter(Boolean).join('\n\n'),
    ...(planned ? {goal: {intake: intake.id, key: planned.key, outcome: brief.outcome, covers: planned.covers,
      acceptance: planned.covers.map(index => ({index, text: brief.acceptance[index]!}))}} : {}),
    ticketSource: root.ticketSource, ownerRequest: root.ownerRequest,
    ...(seeded ? { seededDocuments: seeded } : {}),
    ...(brief.security ? { securityReview: brief.security } : {}),
  };
  const commandForRole = backendAgentCommand(root.backend?.configuration, root.backend?.commands ?? {}, root.backend?.admitted, root.backend?.frozenPermissions);
  const deadlines = invocationTimeouts(project);
  const ticketSource = root.ticketSource;
  const sources = ticketSource?.file ? [...intake.sources ?? [], ticketSource] : intake.sources;
  const localCases=briefCaseList(job);
  let developerJob=job;
  if(root.remainingAcceptance){
    developerJob={...job,acceptance:root.remainingAcceptance};
    if(localCases&&!briefCaseList(developerJob)){
      const [outcome,...criteria]=omitCaseBlocks([job.outcome,...job.acceptance]);
      developerJob={...developerJob,outcome:outcome+'\n\n'+formatCaseBlock(localCases),
        acceptance:root.remainingAcceptance.map(text=>criteria[job.acceptance.indexOf(text)]??text).filter(text=>text.trim())};
    }
  }
  const make = (role: 'developer'|'verifier'): Invocation => {
    const assigned=role==='developer'?developerJob:job;
    const command = commandForRole(role, assigned, project);
    return supplyTemporalEvidenceReader({
      ...command, id: root.roleIds?.[role] ?? root.id + '-' + role, directory: join(root.directory, role), cwd: workspace.path,
      timeoutMs: deadlines[role], instructions, codebaseMemory: project.codebaseMemory,
      ...(sources?.length ? { temporalIssueSources: sources } : {}),
      ...(command.backend || command.nativeCopilot ? { modelObservation: 1 } : {}),
      ...roleInvocationPolicy(role, assigned, project, root.parent, root.earlier),
    },root.evidenceReader);
  };
  const resultBrief = { id: job.id, outcome: job.outcome, acceptance: job.acceptance, briefRevision: job.briefRevision };
  let caseList=localCases;
  const overrides=intake.caseOverrides?.length?caseTickets(project,intake):[];
  const ticket=overrides.find(item=>item.key===(root.planKey??'outcome'));
  // A single-ticket rerun can bind an issue from its intake message. The manifest keeps the dispatch source, not the conversation.
  const sourcedTicket=ticket&&!intake.plan&&!ticket.ticket?.ref&&ticketSource
    ?caseTickets(project,{...intake,brief:{...brief,ticket:{ref:ticketSource.url}}})[0]:undefined;
  const dispatchAsIs=ticket&&caseWasOverridden(intake,ticket)||sourcedTicket&&caseWasOverridden(intake,sourcedTicket);
  if(caseList===undefined&&!dispatchAsIs&&ticketSource?.status==='read'&&ticketSource.file){
    const {body}=JSON.parse(validateSourceArtifact(ticketSource)!.toString('utf8'));
    if(typeof body==='string')caseList=closedCaseBlock(body);
  }
  const verifier=make('verifier');
  const reviewGuide=reviewGuideAt(workspace.path,root.base);
  return [make('developer'), [], {
    invocation: verifier, base: root.base, project, repair: true, deliver: true,
    ...(suppliesScopedInvariants(readInvocationInput(verifier)) ? {scopedInvariants: true as const} : {}),
    ...(reviewGuide ? {reviewGuide} : {}),
    team: { ...resultBrief, project, directory: join(root.directory, 'team'), owner: job.id,
      ...(caseList!==undefined?{caseList}:{}),
      ...(root.workspaceRoot ? {workspaceRoot:root.workspaceRoot} : {}),
      effect: 'change', backend: root.backend, rolePolicy: 1, ...(job.prototype ? {prototype: true} : {}),
      ...(root.evidenceReader?{evidenceReader:root.evidenceReader}:{}) },
  }];
}

/** What the plan settled for this ticket beyond its acceptance: accepted input forms and team slices. */
export function plannedContext(planned:{inputs?:import('../store.ts').InputForm[];team?:import('../store.ts').TeamSlice[]}):string{
  return [
    ...(planned.inputs?.length?['Accepted input forms (settled in the plan; everything else is handled as stated):',
      ...planned.inputs.map(item=>`- ${item.input}: ${item.accepted}. Otherwise: ${item.otherwise}`)]:[]),
    ...(planned.team?.length?['Team slices for this ticket: delegate each as a contribution (assignments) in parallel, each in its own files, then integrate and own the result:',
      ...planned.team.map(slice=>`- ${slice.key}: files ${slice.files.join(', ')}; acceptance share: ${slice.acceptance.join('; ')}`)]:[]),
  ].join('\n');
}
