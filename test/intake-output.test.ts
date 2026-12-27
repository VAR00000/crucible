import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {failedTurn,intakeReplyText,startNotice,turnReply,writeIntakeReply} from '../src/work/intake-output.ts';

test('the file-based intake reply reads as text for a human, with the full JSON kept in a file',()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-intake-output-'));
 try{
  const document={id:'goal-1',revision:3,ready:false,messages:[{role:'user',content:'Build it'},{role:'assistant',content:'Which database?\n1. SQLite\n2. Postgres'}],
   next:'crucible intake <project.json> <reply.txt> goal-1'};
  const file=writeIntakeReply(root,document);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),document);
  const text=intakeReplyText(document,file);
  assert.match(text,/^Which database\?\n1\. SQLite\n2\. Postgres\n/);
  assert.doesNotMatch(text,/[{}]|"messages"/);
  assert.ok(text.includes(`Full reply: ${file}`));
  assert.match(text,/Reply with: crucible intake <project\.json> <reply\.txt> goal-1$/);
  const started=intakeReplyText({...document,ready:true,messages:[...document.messages,{role:'assistant',content:'Starting.'}],
   started:{tickets:[{outcome:'api',url:'https://github.com/o/r/issues/7'},{outcome:'ui'}]},next:'crucible status --intake goal-1'},file);
  assert.match(started,/^Starting\.\n/);
  assert.match(started,/Ticket for api: https:\/\/github\.com\/o\/r\/issues\/7/);
  const notice=startNotice({selfStarted:true,started:{status:'started'}},'Build it');
  assert.equal(notice.startNotice,'Started by itself: the request says what to build, and no question was open. To stop it, say in the superagent chat: cancel "Build it".');
  assert.ok(intakeReplyText({...document,ready:true,...notice,started:{tickets:[]}},file).includes(notice.startNotice));
  assert.deepEqual([startNotice({started:{}},'Build it'),startNotice({selfStarted:true,started:{status:'waiting'}},'Build it')],[{},{}]);
  assert.match(started,/Follow it with: crucible status --intake goal-1$/);
  assert.match(intakeReplyText({...document,ready:true,next:'crucible delegate goal-1 3'},file),/Start delivery with: crucible delegate goal-1 3$/);
 }finally{rmSync(root,{recursive:true,force:true});}
});

test('a failed planning turn reports its error, never the previous turn\'s question',()=>{
  const document={id:'i',revision:4,ready:false,next:'crucible intake <project.json> <reply.txt> i',lastError:'Planning worker exited before replying',
    messages:[{role:'user',content:'Build it'},{role:'assistant',content:'Q1: which format?'},{role:'user',content:'CSV'}]};
  assert.equal(failedTurn(document),'Planning worker exited before replying');
  assert.equal(turnReply(document),undefined,'turn one\'s question is not this turn\'s reply');
  const text=intakeReplyText(document,'C:/state/intake-replies/i-r4.json');
  assert.match(text,/^The planning turn failed: Planning worker exited before replying\nFull record: /);
  assert.doesNotMatch(text,/Q1: which format/);
  // A turn that answered despite an earlier recorded error shows its answer.
  const answered={...document,messages:[...document.messages,{role:'assistant',content:'CSV it is.'}]};
  assert.equal(failedTurn(answered),undefined);assert.match(intakeReplyText(answered,'f'),/^CSV it is\./);
});

test('the intake reply says whether the request is linked to a tracker item (public #47)',()=>{
 const document={id:'goal-1',revision:1,ready:false,messages:[{role:'assistant',content:'Which route?'}],next:'crucible intake <project.json> <reply.txt> goal-1',
  trackerNotice:'The request is not linked. Set "tracker" in crucible.json or name the item with --issue <https URL>.'};
 assert.match(intakeReplyText(document,'reply.json'),/Which route\?\n\nThe request is not linked\. Set "tracker" in crucible\.json or name the item with --issue/);
 assert.doesNotMatch(intakeReplyText({...document,trackerNotice:undefined},'reply.json'),/not linked/);
});
