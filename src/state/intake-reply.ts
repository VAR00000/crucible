import type {Intake} from '../store.ts';

export type IntakeReply={
  message:string; notes:string; ready:boolean; start:boolean; ownerPending?:boolean; planOnly?:true;
  brief:Intake['brief']; plan:Intake['plan']; validation?:2|3; caseQuestion?:string;
};
