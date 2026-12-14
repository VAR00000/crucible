// No Node imports: the dashboard model and workflow-bundled code read these names.

/** The hosted runner that writes a remote Developer turn: one per CLI (invariant 12). */
export type RemoteWriterRunner = 'claude' | 'codex' | 'copilot';
export const remoteWriterRunners: readonly RemoteWriterRunner[] = ['claude', 'codex', 'copilot'];
export const remoteWriterRunnerLabel: Record<RemoteWriterRunner, string> = {
  claude: 'Claude cloud', codex: 'Codex cloud', copilot: 'Copilot coding agent',
};
