/**
 * Throwaway prototypes (the `prototype` intake route) answer one design question. Their code is never delivered:
 * the Developer builds and runs it in the assignment's artifact directory, outside the worktree, and the candidate
 * may change nothing on the target except decision notes under `docs/prototypes/`.
 */
import {LESSONS_FILE} from '../checks/change-impact.ts';

export const prototypeNoteDirectory='docs/prototypes/';

export const prototypeDelivery=`Throwaway prototype: build and run the prototype only in the assignment's artifactDirectory, outside the worktree. The delivery changes nothing on the target except an optional decision note at ${prototypeNoteDirectory}<name>.md that records the question, what the prototype showed and the chosen design.`;

/** A prototype ticket delivers no code, so it cannot also change a recorded decision, seed documents or split into team slices. */
export function validPrototype(value:unknown,ticket?:{changesDecision?:unknown;documents?:unknown;team?:unknown}):boolean|undefined{
  if(value===undefined||value===null||value===false)return;
  if(value!==true)throw Error('prototype must be true for a throwaway prototype ticket, or left out');
  const present=(field:unknown)=>Array.isArray(field)?field.length>0:field!==undefined&&field!==null;
  if(present(ticket?.changesDecision)||present(ticket?.documents)||present(ticket?.team))
    throw Error('A prototype ticket delivers no code: put changesDecision, documents and team on a separate delivery ticket');
  return true;
}

export const prototypeBootstrapRefusal='A prototype ticket cannot set up project checks; deliver the check setup first';

/**
 * A bootstrap project gets its checks from a setup ticket, and a prototype delivers no code, so it can never be that ticket.
 * Tickets planned after a setup ticket run on the configured project, so only a goal without one is refused.
 */
export function refusesPrototypeOnBootstrap(intake:{brief?:{prototype?:boolean};plan?:readonly {prototype?:boolean;gateSetup?:boolean}[]},
  project:{bootstrap?:boolean}):boolean{
  if(!project.bootstrap)return false;
  if(!intake.plan)return intake.brief?.prototype===true;
  return !intake.plan.some(item=>item.gateSetup)&&intake.plan.some(item=>item.prototype);
}

/** Paths a prototype candidate changed that are not decision notes. */
export function prototypeCodePaths(changed:readonly string[]):string[]{
  // The Runner itself asks for the project lessons file after a recurring finding.
  return changed.map(path=>path.replaceAll('\\','/')).filter(path=>path&&path!==LESSONS_FILE&&
    !(path.startsWith(prototypeNoteDirectory)&&path.toLowerCase().endsWith('.md')&&!path.slice(prototypeNoteDirectory.length).split('/').some(part=>!part||part==='.'||part==='..')));
}

/** The Runner's finding for a prototype candidate that would put code on the target. */
export function prototypeFindings(changed:readonly string[]):string[]{
  const code=prototypeCodePaths(changed);
  if(!code.length)return [];
  const listed=code.slice(0,8).join(', ')+(code.length>8?`, and ${code.length-8} more`:'');
  return [`Throwaway prototype code is in the candidate: ${listed}. Keep the prototype in the assignment's artifactDirectory and remove these files from the candidate; it may change only decision notes at ${prototypeNoteDirectory}<name>.md.`];
}
