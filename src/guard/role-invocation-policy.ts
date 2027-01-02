import type { Invocation } from '../agents/herdr.ts';
import { hasMvpReviewPolicy } from './mvp-verdict.ts';
import { requiredProjectChecks, type Project } from '../project/project.ts';
import { serializedCheckShell } from '../checks/serialized-check.ts';
import type { Job } from '../store.ts';
import {factoryWorkspaceBranch} from '../project/git.ts';
import { factoryPaneTitle } from '../platform/terminal-appearance.ts';

export function roleInvocationPolicy(
  role: 'developer'|'verifier', job: Pick<Job,'id'|'outcome'|'effect'|'instructions'|'workspace'|'artifactDirectory'|'assignment'>
    & Partial<Pick<Job,'prototype'|'generation'|'phase'|'control'|'pausedBy'|'candidate'|'development'>>,
  project: Project, parent?: string, earlier?: readonly string[],
): Pick<Invocation,'agent'|'mvpMode'|'mvpChecks'|'mvpArtifactDirectory'|'mvpGit'|'routineApproval'> {
  const routineApproval=role==='developer'&&job.workspace&&job.generation
    &&['Queued','Working'].includes(job.phase??'')&&!job.control&&!job.pausedBy
    &&job.workspace.branch===factoryWorkspaceBranch(job.id)&&job.workspace.branch!==project.target
    ?{job:job.id,generation:job.generation,workspace:job.workspace,repository:project.repo,target:project.target,
      ...(project.upstream?{upstream:{...project.upstream}}:{}),
      commits:[...new Set([job.candidate,job.workspace.base,...(job.development??[]).map(item=>item.candidate)]
        .filter((id):id is string=>typeof id==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)))]}:undefined;
  return {
    ...(routineApproval?{routineApproval}:{}),
    ...(job.workspace?{mvpGit:{branch:job.workspace.branch,base:job.workspace.base,target:project.target,
      ...(project.delivery?{integration:project.delivery.integration}:{}),...(earlier?.length?{earlier}:{})}}:{}),
    ...(hasMvpReviewPolicy(job.instructions) ? {
      mvpMode: role === 'verifier' ? 'review' : 'change',
      // A prototype Developer may write its throwaway code only to the artifact directory, outside the worktree.
      ...(role==='developer'&&job.prototype&&job.artifactDirectory?{mvpArtifactDirectory:job.artifactDirectory}:{}),
      mvpChecks: role==='verifier'?[]:requiredProjectChecks(project,!!job.assignment)
        .map(check => serializedCheckShell(job.workspace!.path,check,project.repo)),
    } : {}),
    agent: { role, name: factoryPaneTitle(role==='verifier'?'Verifier':'Developer',job.outcome), task: job.outcome, parent },
  };
}
