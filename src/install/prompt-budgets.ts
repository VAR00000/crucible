// Character caps on the role prompts a model reads in full on every turn (#940).
// A cap is a forcing function: a new rule shortens other wording first.
// Shorten wording that repeats another line, never a sentence that carries a rule: that made big plans ask for more (faults 514 and 516). Re-audit the prompts when the default worker model changes.
import {readFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const promptBudgets={
  verifier:{label:'prompts/roles/verifier.md',characters:11_200},
  planning:{label:'prompts/roles/planning.md',characters:11_400},
} as const;
export type PromptBudgetName=keyof typeof promptBudgets;
export interface PromptBudgetMeasure {name:PromptBudgetName;label:string;characters:number;cap:number;room:number}

const root=resolve(fileURLToPath(new URL('../..',import.meta.url)));

/** Measure every capped prompt from the working tree. */
export function measurePromptBudgets():PromptBudgetMeasure[]{
  return (Object.keys(promptBudgets) as PromptBudgetName[]).map(name=>{
    const {label,characters:cap}=promptBudgets[name],characters=readFileSync(join(root,label),'utf8').length;
    return {name,label,characters,cap,room:cap-characters};
  });
}
