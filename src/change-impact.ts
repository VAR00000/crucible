import type { GitDelivery } from './git.ts';

/** The committed file changes between a candidate and its base. */
export interface ChangeImpact {
  candidate: string;
  base: string;
  files: { status: string; path: string; previousPath?: string }[];
}

export async function changeImpact(git: GitDelivery, workspace: string, base: string, candidate: string): Promise<ChangeImpact> {
  const tokens = (await git.command(workspace, 'diff', '--name-status', '-z', '--find-renames', base, candidate, '--')).split('\0').filter(Boolean);
  const files: ChangeImpact['files'] = [];
  for (let index = 0; index < tokens.length;) {
    const status = tokens[index++]!, first = tokens[index++]!;
    if (/^[RC]/.test(status)) files.push({ status, path: tokens[index++]!, previousPath: first });
    else files.push({ status, path: first });
  }
  return { candidate, base, files };
}
