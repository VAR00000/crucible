// Prints each capped role prompt's size, cap and room (#940). Exits 1 when a prompt is over its cap.
// Part of the prompt audit in the development docs, "Role prompt budgets and audit".
import {measurePromptBudgets} from '../src/install/prompt-budgets.ts';

const rows=measurePromptBudgets();
if(process.argv.includes('--json'))console.log(JSON.stringify(rows,null,2));
else for(const row of rows)console.log(`${row.label.padEnd(42)} ${String(row.characters).padStart(6)} / ${String(row.cap).padStart(6)}  room ${row.room}`);
if(rows.some(row=>row.room<0))process.exitCode=1;
