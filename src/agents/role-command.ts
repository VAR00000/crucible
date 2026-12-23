import type {FactoryStore,Intake,Job} from '../store.ts';
import type {Project} from '../project/project.ts';

/** Builds a native role invocation for a planned assignment. */
export type AgentCommand = (role: 'developer' | 'verifier', job: Job, project: Project, relatedJobs?: Job[]) => {
  executable: string; args: string[]; stdin?: string; nativeCopilot?:boolean;backend?:import('./backend-config.ts').BackendBinding;
  backendCommand?:import('../platform/cli-runtime.ts').CliCommand;
  backendAdmitted?:true;
  mvpEvidenceReader?:import('../checks/recovery-evidence.ts').RecoveryReaderBinding;
  mvpReadSources?:import('../guard/mvp-read-scope.ts').ReadSources;
};
/** Builds a background intake or coordination turn. */
export type IntakeCommand = (intake: Intake, project: Project, job?: Job, jobs?: Job[], store?: Pick<FactoryStore,'intakes'|'project'|'filename'>) =>
  Pick<import('./herdr.ts').Invocation,'executable'|'args'|'stdin'|'nativeCopilot'|'backend'|'backendCommand'|'backendAdmitted'|'instructions'|'mvpMode'|'mvpGit'|'mvpReadSources'|'planningArchitectureRules'>;
