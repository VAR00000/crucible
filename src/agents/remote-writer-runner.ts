// No Node imports: the dashboard model and workflow-bundled code read these names.
import type {RemoteWriterRunner} from '../contracts/invocation.ts';
export type {RemoteWriterRunner} from '../contracts/invocation.ts';

export const remoteWriterRunners: readonly RemoteWriterRunner[] = ['claude', 'codex', 'copilot'];
export const remoteWriterRunnerLabel: Record<RemoteWriterRunner, string> = {
  claude: 'Claude cloud', codex: 'Codex cloud', copilot: 'Copilot coding agent',
};

/** Where `remoteWriters.repository` is pushed: a short owner/name uses HTTPS and the saved GitHub sign-in. */
export const remoteWriterRepositoryUrl=(repository:string)=>/^[^/:]+\/[^/]+$/.test(repository)?
  `https://github.com/${repository.replace(/\.git$/,'')}.git`:repository;
