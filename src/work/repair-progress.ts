// Every repair has to earn the next one (#1181): what one failed round leaves behind, and whether the next failure is any closer.
import type {RepairKinds} from './loop-controller.ts';
import type {FailurePrint} from '../checks/failure-print.ts';

/** One failed round of the current brief. */
export interface RepairMark {
  kind:keyof RepairKinds;
  /** The failing check, or the review or submission that sent the work back. */
  key:string;
  candidate?:string;
  /** Absent when the failure cannot be compared, such as a timeout or a remote job. */
  print?:FailurePrint;
  findings:number;
  /** The Verifier names every finding of this round as a repeat of an earlier one. */
  repeats?:boolean;
}

/** Two runs of the same code differ by a few percent at most; a larger step in a timing is movement. */
const noise=0.05;

/**
 * Whether two failures are certainly the same: everything they said matches and their timings differ only by noise.
 * In doubt the answer is no. One repair too many costs a round, while a wrong "same" stops work that moves on.
 */
export function sameFailure(before:FailurePrint|undefined,now:FailurePrint|undefined):boolean{
  if(!before||!now||before.text!==now.text)return false;
  const old=before.times??[],times=now.times??[];
  return old.length===times.length&&times.every((time,index)=>Math.abs(time-old[index]!)<=noise*Math.max(time,old[index]!));
}

/** Why the last repair brought the work no closer, or undefined when it did or when nothing earlier compares. */
export function noProgress(earlier:readonly RepairMark[],now:RepairMark):string|undefined{
  // The target moved: the merge is new work each time.
  if(now.kind==='merge')return;
  const before=earlier.filter(mark=>mark.kind===now.kind&&mark.key===now.key),last=before.at(-1);
  if(!last)return;
  if(now.candidate&&before.some(mark=>mark.candidate===now.candidate))return 'the last repair changed no code and the same problem is still there';
  if(before.some(mark=>sameFailure(mark.print,now.print)))return 'the same failure came back after a repair';
  if(now.repeats&&now.findings>=last.findings)return 'every finding repeats an earlier one after a repair';
}

/** A build, a type check or a linter answers the same way every time, so one failure is proof enough. */
export function certainFailure(check:{name?:string;executable:string;args:readonly string[]}):boolean{
  const words=[check.name??'',check.executable,...check.args].join(' ');
  // Only the check's name and whole command words say what it is, not a folder or an option that contains such a word.
  const commands=[check.name??'',check.executable.replace(/^.*[\\/]/,'').replace(/\.(?:exe|cmd|bat)$/i,''),
    ...check.args.filter((arg,index)=>/^[\w:-]+$/.test(arg)&&!arg.startsWith('-')&&!check.args[index-1]?.startsWith('--'))].join(' ');
  return !/\b(?:\w*tests?|jest|mocha|playwright|cypress|spec|bench\w*|perf\w*|speed|load|e2e|smoke)\b/i.test(words)&&
    /\b(?:build|compile|lint\w*|eslint|type-?check|types|tsc|fmt|format\w*|vet|clippy|install)\b/i.test(commands);
}
