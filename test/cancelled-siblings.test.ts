// A ticket that checks the whole request must not build what the owner cancelled (#1366).
import './require-harness.ts';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {readInvocationInput} from '../src/contracts/invocation-input.ts';
import {FactoryStore} from '../src/store.ts';
import {cancelledSiblings,cancelledWorkRepair} from '../src/temporal/cancelled-work.ts';
// @ts-expect-error The activity is plain JavaScript.
import {prepareSourceVerification} from '../src/temporal/contribution-input.mjs';

test('the Verifier of a running ticket hears which sibling was cancelled, and a failed read is not taken for none (#1366)',async t=>{
  const repo=mkdtempSync(join(tmpdir(),'hf-cancelled-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',['-c','user.name=T','-c','user.email=t@example.invalid',...args],{cwd:repo,encoding:'utf8'}).trim();
  git('init','-q','-b','main');git('commit','-q','--allow-empty','-m','base');
  const base=git('rev-parse','HEAD');
  writeFileSync(join(repo,'range.mjs'),'export const range=1;\n');
  git('add','range.mjs');git('commit','-q','-m','range');
  const candidate=git('rev-parse','HEAD');
  const plan=['sum','product','range'].map(key=>({key,outcome:`Add ${key}.mjs`}));
  t.mock.method(FactoryStore.prototype,'intake',()=>({plan}) as never);
  const siblings={state:join(repo,'state'),intake:'i',key:'range',goal:'goal/i'};
  new FactoryStore(siblings.state).close();
  const invocation={id:'v',directory:repo,cwd:repo,executable:'node',args:[],stdin:'Verify the brief.'};
  const prepare=async(receipts:object[])=>readInvocationInput(await prepareSourceVerification(invocation,
    {candidate,base,author:'/author',contributions:[],siblings},undefined,undefined,async(goal:string)=>{assert.equal(goal,'goal/i');return receipts;}))!;

  for(const gone of [{key:'product',status:'Cancelled'},{key:'product',status:'Blocked',cancelled:true}]){
    const input=await prepare([{key:'sum',status:'Delivered'},gone]);
    assert.match(input,/The owner cancelled this other work of the same request:\n- Add product\.mjs\n/);
    assert.doesNotMatch(input,/- Add (?:sum|range)/);
    assert.equal(JSON.parse(input.split('Verification candidate:\n').at(-1)!).siblings,undefined);
  }
  assert.doesNotMatch(await prepare([{key:'sum',status:'Delivered'},{key:'product',status:'Blocked'}]),/cancelled/);
  await assert.rejects(prepareSourceVerification(invocation,{candidate,base,author:'/author',contributions:[],siblings},undefined,undefined,
    async()=>{throw Error('no worker answers');}),/no worker answers/);
  assert.match(cancelledWorkRepair(await cancelledSiblings(siblings,async()=>[{key:'product',status:'Cancelled'}]))!,/- Add product\.mjs\nDo not build it/);
});
