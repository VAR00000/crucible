import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { backendAgentCommand } from '../../src/backend-command.ts';
import type { BackendSelection } from '../../src/backend-config.ts';
import { factoryWorkspaceBranch, GitDelivery } from '../../src/git.ts';
import type { GoalRoleInvocationIds } from '../../src/native-model.ts';
import type { Invocation } from '../../src/herdr.ts';
import { validatePlan } from '../../src/planning.ts';
import { missingChecks, projectFileName, type Project } from '../../src/project.ts';
import { roleInvocationPolicy } from '../../src/role-invocation-policy.ts';
import { supplyTemporalEvidenceReader, type RecoveryReaderBinding } from '../../src/recovery-evidence.ts';
import type { AgreedDocument, Intake, Job } from '../../src/store.ts';
import { invocationTimeouts } from '../../src/timeouts.ts';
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
}

/** In a bootstrap repository every assignment also declares the project's checks, which its delivery then runs. */
export function bootstrapAcceptance(project: Pick<Project, 'bootstrap'|'repo'>, acceptance: string[]): string[] {
  return project.bootstrap ? [...acceptance, projectFileName(project.repo)+' declares under `checks` the real commands that build and test ' +
    'this project, each as {"name": "...", "executable": "...", "args": ["..."]} run from the repository root without a shell; ' +
    "they pass on the candidate, they actually run the project's tests (not vacuous), and the `bootstrap` field is removed. " +
    'Files the project generates when it builds or runs (caches, build output) are listed in .gitignore and not committed.'] : acceptance;
}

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
  const {effect: _effect, ...change} = brief;
  const assignment = planned ? { ...change, outcome: planned.outcome, acceptance: bootstrapAcceptance(project, planned.acceptance),
      changesDecision: planned.changesDecision }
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
  const artifactDirectory = join(root.directory, 'artifacts');
  mkdirSync(artifactDirectory, { recursive: true });
  const job: Job = {
    ...assignment, id: root.id, project: project.id, phase: 'Working', revision: 0, generation: 1, briefRevision: 1,
    instructions, workspace, artifactDirectory, sources: intake.sources, context: [intake.notes, plannedContext(planned ?? brief)].filter(Boolean).join('\n\n'),
    ...(seeded ? { seededDocuments: seeded } : {}),
  };
  const commandForRole = backendAgentCommand(root.backend?.configuration, root.backend?.commands ?? {}, root.backend?.admitted);
  const deadlines = invocationTimeouts(project);
  const make = (role: 'developer'|'verifier'): Invocation => {
    const command = commandForRole(role, job, project);
    return supplyTemporalEvidenceReader({
      ...command, id: root.roleIds?.[role] ?? root.id + '-' + role, directory: join(root.directory, role), cwd: workspace.path,
      timeoutMs: deadlines[role], instructions, codebaseMemory: project.codebaseMemory,
      ...(intake.sources?.length ? { temporalIssueSources: intake.sources } : {}),
      ...(command.backend || command.nativeCopilot ? { modelObservation: 1 } : {}),
      ...roleInvocationPolicy(role, job, project, root.parent),
    },root.evidenceReader);
  };
  const resultBrief = { id: job.id, outcome: job.outcome, acceptance: job.acceptance, briefRevision: job.briefRevision };
  return [make('developer'), [], {
    invocation: make('verifier'), base: root.base, project, repair: true, deliver: true,
    team: { ...resultBrief, project, directory: join(root.directory, 'team'), owner: job.id,
      ...(root.workspaceRoot ? {workspaceRoot:root.workspaceRoot} : {}),
      effect: 'change', backend: root.backend, rolePolicy: 1,
      ...(root.evidenceReader?{evidenceReader:root.evidenceReader}:{}) },
  }];
}

/** What the plan settled for this ticket beyond its acceptance: accepted input forms and team slices. */
export function plannedContext(planned:{inputs?:import('../../src/store.ts').InputForm[];team?:import('../../src/store.ts').TeamSlice[]}):string{
  return [
    ...(planned.inputs?.length?['Accepted input forms (settled in the plan; everything else is handled as stated):',
      ...planned.inputs.map(item=>`- ${item.input}: ${item.accepted}. Otherwise: ${item.otherwise}`)]:[]),
    ...(planned.team?.length?['Team slices for this ticket: delegate each as a contribution (assignments) in parallel, each in its own files, then integrate and own the result:',
      ...planned.team.map(slice=>`- ${slice.key}: files ${slice.files.join(', ')}; acceptance share: ${slice.acceptance.join('; ')}`)]:[]),
  ].join('\n');
}
