import {existsSync} from 'node:fs';
import {join} from 'node:path';
import type {CheckCommand} from '../contracts/project-types.ts';

const roleTexts={
  planner:'An invariant that this request adds or changes, or could plausibly break, may cover many inputs or orders of events: amounts, permissions, states, retries. If examples alone could miss a break of it, have the acceptance criterion that already covers it ask for a "property test" of the claim in its own words, run as a check of its own. Add no ticket and no criterion for it, and leave it out for everything else, also where a property test of that claim exists or the text of the invariant says that the owner wants none.',
  developer:'The work asks for a property test, or the project has one that is a check. It is a check of its own in the project file, never hidden in the ordinary tests.',
  verifier:'The work asks for a property test, or the project has one that is a check. Judge whether it asserts the claim itself, whether its inputs could break it, and whether it is a check of its own in the project file.',
};
const named=/\bpropert(?:y|ies)[- ]?(?:based[- ]?)?test(?:s|ing)?\b/i;

/** Property-test instructions for a role, only where they can matter: a plan with invariants, or work and checks that name a property test. */
export function propertyTestGuidance(role:keyof typeof roleTexts,checks:readonly Pick<CheckCommand,'name'|'property'>[],work:readonly string[],skills:string,invariants=false){
  if(!invariants&&!checks.some(check=>check.property)&&![...work,...checks.map(check=>check.name)].some(text=>named.test(text)||role==='planner'&&/\binvariants?\b/i.test(text)))return '';
  const skill=join(skills,'property-testing','SKILL.md');
  // Work captured before this skill keeps its original input.
  return existsSync(skill)?roleTexts[role]+' Read the property-testing skill first: '+skill.replaceAll('\\','/')+'.':'';
}
