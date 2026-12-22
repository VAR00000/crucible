// Character caps on the role prompts a model reads in full on every turn (#940).
// A cap is a forcing function: a new rule shortens other wording first. Re-audit the prompts when the default worker model changes.
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {captureInstructions,nativeAgentPrompt} from '../contracts/engineering-skills.ts';

export const promptBudgets={
  verifier:{label:'prompts/roles/verifier.md',characters:11_200},
  planning:{label:'prompts/roles/planning.md',characters:11_200},
  nativeOrchestrator:{label:'native Orchestrator prompt (assembled)',characters:32_000},
} as const;
export type PromptBudgetName=keyof typeof promptBudgets;
export interface PromptBudgetMeasure {name:PromptBudgetName;label:string;characters:number;cap:number;room:number}

const root=resolve(fileURLToPath(new URL('../..',import.meta.url)));

/** The assembled native Orchestrator prompt, with the capture directory replaced so the size does not depend on the temp path. */
export function nativeOrchestratorPromptSize(snapshot:{directory:string;revision:string}):number{
  return nativeAgentPrompt(snapshot).replaceAll(snapshot.directory.replaceAll('\\','/'),'<capture>').length;
}

/** Measure every capped prompt from the working tree. */
export function measurePromptBudgets():PromptBudgetMeasure[]{
  const state=mkdtempSync(join(tmpdir(),'crucible-prompt-budget-'));
  try{
    const sizes:Record<PromptBudgetName,number>={
      verifier:readFileSync(join(root,promptBudgets.verifier.label),'utf8').length,
      planning:readFileSync(join(root,promptBudgets.planning.label),'utf8').length,
      nativeOrchestrator:nativeOrchestratorPromptSize(captureInstructions(state)),
    };
    return (Object.keys(promptBudgets) as PromptBudgetName[]).map(name=>{
      const cap=promptBudgets[name].characters;
      return {name,label:promptBudgets[name].label,characters:sizes[name],cap,room:cap-sizes[name]};
    });
  }finally{rmSync(state,{recursive:true,force:true});}
}
