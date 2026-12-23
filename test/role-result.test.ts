import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {finalReviewVerdict,roleReminder,roleResult,RoleFormatError} from '../src/checks/role-result.ts';

function reply(...contents:string[]){
 const directory=mkdtempSync(join(tmpdir(),'hf-role-result-'));
 writeFileSync(join(directory,'stdout.log'),contents.map(content=>
  JSON.stringify({type:'assistant.message',provider:'claude',data:{content,toolRequests:[]}})).join('\n')+'\n');
 return directory;
}

const verdict={candidate:'db0fe7a',pass:true,findings:[],evidence:['diff {checked} and "quoted"']};

test('a final reply that is only JSON is the role result',()=>{
 assert.deepEqual(roleResult(reply(JSON.stringify(verdict))),verdict);
});

test('a final reply with a prose preamble before its JSON verdict is the role result',()=>{
 const content='I found no blocking defects, so the verdict is a pass. Notes {a} below.\n\n'+JSON.stringify(verdict);
 assert.deepEqual(roleResult(reply(content)),verdict);
});

test('a final reply with prose around a fenced JSON verdict is the role result',()=>{
 const content='Summary first.\n\n```json\n'+JSON.stringify(verdict,null,1)+'\n```\n';
 assert.deepEqual(roleResult(reply(content)),verdict);
});

test('the last structured reply wins over an earlier one',()=>{
 assert.deepEqual(roleResult(reply(JSON.stringify({candidate:'old'}),'Final.\n'+JSON.stringify(verdict))),verdict);
});

test('prose without a JSON object is still not a structured result and keeps the reply',()=>{
 assert.throws(()=>roleResult(reply('All done, everything passes {mostly}.')),
  (error:unknown)=>error instanceof RoleFormatError&&error.message==='Role produced no structured result'&&
   error.reply==='All done, everything passes {mostly}.');
});

test('JSON followed by more prose is not a final result',()=>{
 assert.throws(()=>roleResult(reply('Draft:\n'+JSON.stringify(verdict)+'\nActually, one more check failed.')),RoleFormatError);
});

test('a draft verdict in a tool-requesting message does not replace a prose-only final reply',()=>{
 const directory=mkdtempSync(join(tmpdir(),'hf-role-result-'));
 writeFileSync(join(directory,'stdout.log'),[
  {type:'assistant.message',data:{content:'Checking:\n'+JSON.stringify(verdict),toolRequests:[{name:'Bash'}]}},
  {type:'assistant.message',data:{content:'I could not finish.',toolRequests:[]}},
 ].map(line=>JSON.stringify(line)).join('\n')+'\n');
 assert.throws(()=>roleResult(directory),RoleFormatError);
});

test('the final fenced verdict is read after an earlier code fence',()=>{
 const content='See:\n```ts\nconst x = 1;\n```\nVerdict:\r\n```json\r\n'+JSON.stringify(verdict)+'\r\n```';
 assert.deepEqual(roleResult(reply(content)),verdict);
});

test('bounded triage owns the single correction for a malformed role answer',()=>{
 const output='I would keep the existing rule.';
 assert.equal(roleReminder(output,'Decide how to proceed.',new Set(),'triage'),undefined);
 assert.match(roleReminder(output,'Return the role result.',new Set())!,/only that JSON object/);
});

test('an apostrophe escaped as in JavaScript does not lose the verdict',()=>{
 // Haiku passed a candidate in the live run with \' inside the strings of its verdict (#1024).
 const quoted=String.raw`{"candidate":"abc1234","pass":true,"summary":"REVIEW.md rule \'Block it.\' holds","note":"C:\\'s and \n stay"}`;
 assert.throws(()=>JSON.parse(quoted));
 assert.deepEqual(roleResult(reply(quoted)),{candidate:'abc1234',pass:true,summary:"REVIEW.md rule 'Block it.' holds",note:"C:\\'s and \n stay"});
 assert.equal(roleReminder(quoted,'Return the role result.',new Set()),undefined);
 assert.deepEqual(finalReviewVerdict(String.raw`{"verdict":"keep","why\'s":"it\'s fine"}`),{verdict:'keep',"why's":"it's fine"});
});

test('the reminder names what does not parse in a reply that looks like JSON',()=>{
 const broken='{"candidate":"abc1234","pass":true,"summary":"a "quoted" word"}';
 assert.match(roleReminder(broken,'Return the role result.',new Set())!,/only that JSON object, nothing else\. It was not valid JSON: .*position \d+/);
});
