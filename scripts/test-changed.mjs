// Chooses the test command a change needs from `git diff --name-only main...HEAD` plus uncommitted edits, and says which rule it applied.
import {execFileSync,spawnSync} from 'node:child_process';
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).split(/\r?\n/).filter(Boolean);
const changed=[...new Set([...git('diff','--name-only','main...HEAD'),...git('diff','--name-only','HEAD')])];
// Workflow and runtime paths need the complete suite; dashboard, prompts and docs do not.
const light=path=>/^(docs\/|roles\/|tools\/dashboard\/|vendor\/|assets\/)|\.md$|^src\/dashboard[^/]*\.ts$|^test\/dashboard[^/]*\.ts$/.test(path);
const runtime=changed.filter(path=>!light(path));
const full=runtime.some(path=>/^(experiments\/temporal\/|deploy\/temporal\/|src\/|scripts\/|package(-lock)?\.json$)/.test(path));
console.log(full
  ?`Rule: workflow/runtime change (${runtime.filter(path=>/^(experiments|deploy|src|scripts)\//.test(path)).slice(0,5).join(', ')}${runtime.length>5?', ...':''}) needs the complete npm test.`
  :`Rule: ${changed.length?'docs, prompt, dashboard or test-only change':'no change against main'}: npm run test:fast (add the focused browser test for dashboard changes).`);
process.exit(spawnSync(process.execPath,['test/run-tests.ts',...(full?[]:['--fast'])],{stdio:'inherit'}).status??1);
