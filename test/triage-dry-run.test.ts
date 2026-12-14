import './require-harness.ts';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {appendFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {appendTriageDryRun,formatTriageDryRunReport,readTriageDryRun,triageDryRunPath,triageDryRunReport,type TriageDryRunEntry} from '../src/triage-dry-run.ts';

const entry=(id:string,wouldApply:boolean,answer:TriageDryRunEntry['answer'],proposal:TriageDryRunEntry['proposal']='rule'):TriageDryRunEntry=>
  ({id,at:'2026-12-12T00:00:00.000Z',intake:'goal',ticket:'feed',hold:'H1',proposal,wouldApply,
    reason:wouldApply?'The runtime and independent reviewer cleared the proposal.':'the reviewer was unsure',answer});

test('the dry-run report counts refusals of what would have applied as false clears, owner answers only',()=>{
  const report=triageDryRunReport([
    entry('a',true,{kind:'proposal',by:'owner',answer:'A1',label:'Use the proposed rule'}),
    entry('b',true,{kind:'other',by:'owner',answer:'A2',label:'Keep trying under the current wording'}),
    entry('c',true,{kind:'instruction',by:'owner'},'split'),
    entry('d',true,{kind:'expired'}),
    entry('e',true,{kind:'other',by:'superagent',answer:'A2'}),
    entry('f',false,{kind:'proposal',by:'owner',answer:'A1'}),
    entry('g',false,{kind:'other',by:'owner',answer:'A1'},'question'),
  ]);
  assert.deepEqual(report.wouldApply,{total:4,ownerAccepted:1,ownerRefused:2,unanswered:1});
  assert.deepEqual(report.wouldAsk,{total:1,ownerAccepted:1,ownerRefused:0,unanswered:0});
  assert.equal(report.falseClearRate,2/3);
  assert.deepEqual(report.falseClears.map(item=>item.id),['b','c']);
  assert.equal(report.superagentAnswered,1);
  const text=formatTriageDryRunReport(report);
  assert.match(text,/False-clear rate: 66\.7%/);
  assert.match(text,/feed H1: rule cleared, owner answered "Keep trying under the current wording"/);
  assert.match(text,/split cleared, owner answered with their own instruction/);
  assert.equal(triageDryRunReport([]).falseClearRate,null);
  assert.match(formatTriageDryRunReport(triageDryRunReport([])),/No triage proposal/);
});

test('crucible triage report reads the state records, keeping the last record per hold and skipping a torn line',t=>{
  const state=mkdtempSync(join(tmpdir(),'crucible-triage-dry-run-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const file=join(state,'factory.sqlite');
  appendTriageDryRun(file,entry('w/r/H1',true,{kind:'other',by:'owner',answer:'A2',label:'Keep'}));
  appendTriageDryRun(file,entry('w/r/H1',true,{kind:'other',by:'owner',answer:'A2',label:'Keep'}));
  appendTriageDryRun(file,entry('w/r/H2',true,{kind:'proposal',by:'owner',answer:'A1'}));
  appendFileSync(triageDryRunPath(file),'{"id":"torn');
  assert.equal(readTriageDryRun(file).length,2);
  const env={...process.env};
  delete env.CLAUDECODE;delete env.CLAUDE_CODE_SESSION_ID;
  const run=(...args:string[])=>spawnSync(process.execPath,[fileURLToPath(new URL('../src/cli.ts',import.meta.url)),'triage','report',...args,'--state',state],
    {encoding:'utf8',env,cwd:state});
  const json=run('--json');
  assert.equal(json.status,0,json.stderr);
  const report=JSON.parse(json.stdout);
  assert.equal(report.holds,2);
  assert.equal(report.falseClearRate,0.5);
  const text=run();
  assert.equal(text.status,0,text.stderr);
  assert.match(text.stdout,/False-clear rate: 50\.0%/);
});
