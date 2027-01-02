import type { GitDelivery } from '../project/git.ts';

export const LESSONS_FILE='.factory/lessons.md';

/** The committed file changes between a candidate and its base. */
export interface ChangeImpact {
  candidate: string;
  base: string;
  files: { status: string; path: string; previousPath?: string }[];
}

export function fileScopeImpact(impact:ChangeImpact|undefined,lessonScopeExempt?:true):ChangeImpact|undefined{
  return impact&&lessonScopeExempt
    ?{...impact,files:impact.files.filter(file=>file.path!==LESSONS_FILE)}
    :impact;
}

export async function changeImpact(git: GitDelivery, workspace: string, base: string, candidate: string): Promise<ChangeImpact> {
  const tokens = (await git.command(workspace, 'diff', '--ignore-submodules=none', '--name-status', '-z', '--find-renames', base, candidate, '--')).split('\0').filter(Boolean);
  const files: ChangeImpact['files'] = [];
  for (let index = 0; index < tokens.length;) {
    const status = tokens[index++]!, first = tokens[index++]!;
    if (/^[RC]/.test(status)) files.push({ status, path: tokens[index++]!, previousPath: first });
    else files.push({ status, path: first });
  }
  return { candidate, base, files };
}
