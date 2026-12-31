import {existsSync} from 'node:fs';
import {join} from 'node:path';
import type {CheckCommand} from '../contracts/project-types.ts';

const planner='The request names mutation testing. A ticket that sets it up adds the tool and its script; the `mutation` setting in the project file is saved by the owner after delivery, so no criterion may ask the ticket for it.';
const roleTexts={
  developer:{asked:'This work is about mutation testing. Read the mutation-testing skill before you choose a tool or write a script, because Crucible reads its result in one fixed form and the skill holds the ready script: ',
    configured:'This project has a mutation check: it plants small bugs in the lines you change and sends the ticket back when no test notices one. When it reports one, read the mutation-testing skill first: '},
  verifier:{asked:'This work is about mutation testing. Read the mutation-testing skill first and judge the setup by it: ',
    configured:'This project has a mutation check. When the candidate adds an ignore comment for it, or changes its script or settings, read the mutation-testing skill first: '},
};
const named=/\bmutation[- ]?test(?:s|ing)?\b/i;

/** Mutation-testing instructions for a role, only for work that names it or a project that has the check. */
export function mutationTestGuidance(role:'planner'|keyof typeof roleTexts,checks:readonly Pick<CheckCommand,'mutation'>[],work:readonly string[],skills:string){
  const asked=work.some(text=>named.test(text)),skill=join(skills,'mutation-testing','SKILL.md');
  // Work captured before this skill keeps its original input.
  if(!asked&&(role==='planner'||!checks.some(check=>check.mutation))||!existsSync(skill))return '';
  return role==='planner'?planner:roleTexts[role][asked?'asked':'configured']+skill.replaceAll('\\','/')+'.';
}
