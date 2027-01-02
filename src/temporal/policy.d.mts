import type {Invocation} from '../agents/herdr.ts';
import type {Project} from '../project/project.ts';
import type {ChangeImpact} from '../checks/change-impact.ts';
import type {CiCheck} from '../checks/ci-check.ts';

export interface Policy {checks?:Invocation[];ciChecks?:CiCheck[];reuseOnIntegration?:boolean[];impact?:ChangeImpact;policyHash?:string;
  lessonScopeExempt?:true;finding?:string;repairRequired?:true;verificationSlot?:true}
export function preparePolicy(author:Pick<Invocation,'id'|'directory'|'cwd'>,candidate:string,base:string,project:Project,
  verificationSlot?:true,admitChecks?:'target'|'workspace'|'contribution',retainedPolicyHash?:string,bindWorkspace?:boolean,members?:string[]):Promise<Policy>;

export function bootstrapChecks(git:import('../project/git.ts').GitDelivery,workspace:string,candidate:string,project:Project):Promise<Project|string>;
