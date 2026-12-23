// No Node imports: the dashboard model and workflow-bundled code read these names.
import type {RemoteWriterRunner} from '../contracts/invocation.ts';
export type {RemoteWriterRunner} from '../contracts/invocation.ts';

export const remoteWriterRunners: readonly RemoteWriterRunner[] = ['claude', 'codex', 'copilot'];
export const remoteWriterRunnerLabel: Record<RemoteWriterRunner, string> = {
  claude: 'Claude cloud', codex: 'Codex cloud', copilot: 'Copilot coding agent',
};
