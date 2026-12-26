import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {assertTemporalIssueSources,captureDispatchedIssue,captureIssue,issueBudget,issueReviewSource,nextIssue,readDispatchedIssue} from '../src/project/issues.ts';
import {workItemText} from '../src/project/work-item-text.ts';
import type {Intake} from '../src/store.ts';

const url='https://dev.azure.com/acme/Shop%20Web/_workitems/edit/12';

/** An `az` that answers as a real organization did (#933): HTML and Markdown fields, comments newest first and in pages. */
function fixture(t:{after(run:()=>void):void},item:Record<string,unknown>={}){
  const root=mkdtempSync(join(tmpdir(),'hf-az-capture-')),tools=join(root,'tools'),repo=join(root,'repo'),log=join(root,'calls.jsonl'),script=join(root,'tools','az.mjs');
  mkdirSync(tools);mkdirSync(repo);
  const answer={id:12,url:'https://dev.azure.com/acme/_apis/wit/workItems/12',multilineFieldsFormat:{},fields:{'System.Title':'Totals are wrong','System.TeamProject':'Shop Web',
    'System.State':'Active','System.ChangedDate':'2026-12-25T10:00:00Z','System.Description':'<div>See &lt;totals&gt; &amp; 100%</div>',
    'Microsoft.VSTS.TCM.ReproSteps':'<div>1. open</div><div>2. add</div>','Microsoft.VSTS.Common.AcceptanceCriteria':'<ul><li>☑ Sum shown </li><li>☐ Tax shown </li> </ul>'},...item};
  writeFileSync(script,`import {appendFileSync} from 'node:fs';
const args=process.argv.slice(2);
// On Windows az drops what its code page cannot write, unless the answer is asked for as one JSON string in ASCII.
const write=process.stdout.write.bind(process.stdout),plain=/[^\\x00-\\x7f]/g;
process.stdout.write=text=>write(args[args.indexOf('--query')+1]==='to_string(@)'
  ?JSON.stringify(text.replace(plain,char=>'\\\\u'+char.charCodeAt(0).toString(16).padStart(4,'0'))):text.replace(plain,''));
appendFileSync(${JSON.stringify(log)},JSON.stringify({args,cwd:process.cwd(),secret:process.env.CRUCIBLE_ISSUE_TEST_SECRET??''})+'\\n');
if(args[1]==='work-item')process.stdout.write(${JSON.stringify(JSON.stringify(answer))});
else process.stdout.write(JSON.stringify(args.includes('continuationToken=next')
  ?{comments:[{createdDate:'2026-12-24T09:00:00Z',createdBy:{displayName:'Ana'},format:'markdown',text:'**First** &amp; oldest'}]}
  :{comments:[{createdDate:'2026-12-24T10:00:00Z',createdBy:{displayName:'Bo'},format:'html',text:'<div>Second</div>'}],continuationToken:'next'}));
`);
  const path=join(tools,process.platform==='win32'?'az.cmd':'az');
  writeFileSync(path,process.platform==='win32'?`@"${process.execPath}" "${script}" %*\r\n`:`#!/bin/sh\nexec '${process.execPath}' '${script}' "$@"\n`,{mode:0o755});
  const previous=process.env.AZ_EXECUTABLE;
  process.env.AZ_EXECUTABLE=path;process.env.CRUCIBLE_ISSUE_TEST_SECRET='sentinel';
  t.after(()=>{previous===undefined?delete process.env.AZ_EXECUTABLE:process.env.AZ_EXECUTABLE=previous;delete process.env.CRUCIBLE_ISSUE_TEST_SECRET;rmSync(root,{recursive:true,force:true});});
  return {root,repo,tools,calls:()=>readFileSync(log,'utf8').trim().split('\n').map(line=>JSON.parse(line) as {args:string[];cwd:string;secret:string})};
}

test('#933: an Azure DevOps work item is captured with its comments in the shape of a GitHub issue',async t=>{
  const {root,repo,calls}=fixture(t);
  const source=await captureIssue(url,'item',join(root,'item'),repo);
  assert.equal(source.status,'read',source.error);
  assert.equal(source.title,'Totals are wrong');
  const {body,comments,number,state,url:address}=JSON.parse(readFileSync(source.file!,'utf8'));
  assert.deepEqual([number,state,address],[12,'Active',url]);
  assert.equal(body,'See <totals> & 100%\n\n## Repro steps\n\n1. open\n2. add\n\n## Acceptance criteria\n\n- [x] Sum shown\n- [ ] Tax shown');
  assert.deepEqual(comments.map((comment:{author:{login:string};body:string})=>[comment.author.login,comment.body]),[['Ana','**First** & oldest'],['Bo','Second']]);
  for(const {cwd,secret,args} of calls()){
    assert.notEqual(cwd,repo);assert.equal(secret,'','the CLI gets only the variables it needs');
    assert.equal(args[args.indexOf('--org')+1],'https://dev.azure.com/acme');
  }
  assertTemporalIssueSources([source],'fixture');
  const directory=join(root,'dispatch');
  assert.equal((await captureDispatchedIssue(url,'dispatch',directory,[repo],issueBudget())).status,'read');
  assert.equal(readDispatchedIssue(url,'dispatch',directory,issueBudget()).status,'read','the reviewer gets the text of the dispatch');
});

test('#933: a wrong answer, a CLI inside the project and another host are no work item',async t=>{
  const {root,repo}=fixture(t,{id:13});
  const wrong=await captureIssue(url,'wrong',join(root,'wrong'),repo);
  assert.deepEqual([wrong.status,wrong.error],['unavailable','Azure DevOps work item could not be read.']);
  assert.equal((issueReviewSource(wrong) as {error?:string}).error,'Azure DevOps work item could not be read.');
  assert.equal((await captureIssue(url,'inside',join(root,'inside'),[repo,root])).status,'unavailable');
  assert.equal((await captureIssue('https://evil.example/acme/Shop/_workitems/edit/12','host',join(root,'host'),repo)).status,'unavailable');
});

test('#933: a request names work items by URL for reading, on Azure DevOps Services only',()=>{
  const next=(content:string)=>nextIssue({messages:[{role:'user',content}]} as unknown as Intake)?.url;
  assert.equal(next(`Do ${url}?view=1.`),url);
  assert.equal(next('See https://acme.visualstudio.com/Shop/_workitems/edit/7/'),'https://acme.visualstudio.com/Shop/_workitems/edit/7');
  assert.equal(next('https://evil.example/acme/Shop/_workitems/edit/12'),undefined,'az would send its sign-in there');
  assert.equal(next('https://dev.azure.com/acme/Shop/_workitems/edit/0'),undefined);
  assert.equal(next('https://github.com/acme/widgets/issues/3'),'https://github.com/acme/widgets/issues/3');
});

test('#933: Markdown keeps its text and HTML becomes text',()=>{
  assert.equal(workItemText('# Head\n\n- a &amp; b'),'# Head\n\n- a & b');
  assert.equal(workItemText('x <b>bold</b>','markdown'),'x <b>bold</b>');
  assert.equal(workItemText('<p>one</p><ul><li>two </li></ul>'),'one\n\n- two');
});

test('a code block of a work item keeps its lines',()=>{
  assert.equal(workItemText('<div>Trace:</div>\n<pre><code>at a()\n  at b()</code></pre><div>End</div>'),'Trace:\n\n```\nat a()\n  at b()\n```\nEnd');
});
