import type {Invocation} from '../../src/herdr.ts';
import type {Project} from '../../src/project.ts';
import type {ChangeImpact} from '../../src/change-impact.ts';

export interface Policy {checks?:Invocation[];reuseOnIntegration?:boolean[];impact?:ChangeImpact;policyHash?:string;
  finding?:string;repairRequired?:true;verificationSlot?:true}
export function preparePolicy(author:Pick<Invocation,'id'|'directory'|'cwd'>,candidate:string,base:string,project:Project,
  verificationSlot?:true,admitChecks?:'target'|'workspace'|'contribution',retainedPolicyHash?:string):Promise<Policy>;
