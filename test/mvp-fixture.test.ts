import './require-harness.ts';
import {testModel} from '../src/install/test-model.ts';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fixtureMvpCommand} from './mvp-fixture.ts';
import type {Job} from '../src/store.ts';

const run=promisify(execFile);
const job=()=>({candidate:'candidate',workspace:{base:'base'},briefRevision:2,verificationPolicy:'policy'} as Job);
const verdict={candidate:'candidate',pass:true,findings:[],evidence:['Read fixture source']};
async function output(script:string,current=job()){
 const command=fixtureMvpCommand('verifier',current,{executable:process.execPath,args:['-e',script]});
 return (await run(command.executable,command.args,{windowsHide:true})).stdout.trim();
}

test('scripted verifier bindings are captured before later job changes; original objects remain unchanged',async()=>{
 const current=job(),command=fixtureMvpCommand('verifier',current,{executable:process.execPath,
  args:['-e',`const result=${JSON.stringify(verdict)};console.log(JSON.stringify(result));console.log('mvpReview' in result);`]});
 current.verificationPolicy='new-policy';current.briefRevision=3;
 const [line,mutated]=(await run(command.executable,command.args,{windowsHide:true})).stdout.trim().split(/\r?\n/);
 const result=JSON.parse(line!);
 assert.deepEqual(result.mvpReview.binding,{candidate:'candidate',base:'base',briefRevision:2,policyHash:'policy'});
 assert.equal(mutated,'false');
 for(const key of Object.keys(verdict))assert.deepEqual(result[key],verdict[key as keyof typeof verdict]);
});

test('simulated negative findings retain actual fixture observations and rejection fields',async()=>{
 const negative={...verdict,pass:false,findings:['README omits the required example'],evidence:['Read the candidate README; example is absent']};
 const result=JSON.parse(await output(`console.log(JSON.stringify(${JSON.stringify(negative)}))`));
 assert.equal(result.pass,false);assert.deepEqual(result.findings,negative.findings);
 assert.deepEqual(result.mvpReview.findings[0].evidence,negative.evidence);
 assert.equal(result.mvpReview.findings[0].classification,'BLOCKER');
 await assert.rejects(output(`console.log(JSON.stringify({...${JSON.stringify(verdict)},pass:false}))`),/explicit findings and observation evidence/);
});

test('explicit malformed or stale MVP reviews and wrong candidates are never repaired',async()=>{
 for(const review of ['undefined','null',JSON.stringify({version:1,binding:{candidate:'old'},findings:[]})]){
  const result=JSON.parse(await output(`console.log(JSON.stringify({...${JSON.stringify(verdict)},mvpReview:${review}}))`));
  if(review==='undefined')assert.equal('mvpReview' in result,false);
  else assert.deepEqual(result.mvpReview,JSON.parse(review));
 }
 const wrong=JSON.parse(await output(`console.log(JSON.stringify({...${JSON.stringify(verdict)},candidate:'wrong'}))`));
 assert.equal(wrong.candidate,'wrong');assert.equal('mvpReview' in wrong,false);
});

test('assistant envelopes keep deliberate prose faults, missing aggregate evidence and other result fields',async()=>{
 const result=JSON.parse(await output(`console.log(JSON.stringify({type:'assistant.message',data:{content:'Deliberate prose. '+JSON.stringify(${JSON.stringify(verdict)})}}))`));
 assert.ok(result.data.content.startsWith('Deliberate prose. '));
 const inner=JSON.parse(result.data.content.slice('Deliberate prose. '.length));
 assert.equal(inner.mvpReview.version,1);assert.equal('goalEvidence' in inner,false);
});

test('decoration stays out of child Node processes and developer/native commands',async()=>{
 const script=`console.log(require('node:child_process').execFileSync(process.execPath,['-e',${JSON.stringify('console.log(JSON.stringify('+JSON.stringify(verdict)+'))')}],{encoding:'utf8'}).trim())`;
 assert.equal('mvpReview' in JSON.parse(await output(script)),false);
 const command={executable:process.execPath,args:['-e','throw Error("must not execute")']};
 assert.equal(fixtureMvpCommand('developer',job(),command),command);
 assert.throws(()=>fixtureMvpCommand('verifier',job(),{...command,nativeCopilot:true}),/model-free Node verifier/);
 assert.throws(()=>fixtureMvpCommand('verifier',job(),{...command,backend:{cli:'codex',model:testModel.modelId,reasoning:'low'}}),/model-free Node verifier/);
});

test('forked verifier tools do not inherit the private preload or its binding',async()=>{
 const root=mkdtempSync(join(tmpdir(),'hf-fixture-fork-')),child=join(root,'child.cjs'),parent=join(root,'parent.cjs');
 writeFileSync(child,`process.send(JSON.stringify(${JSON.stringify(verdict)}));`);
 writeFileSync(parent,`require('node:child_process').fork(${JSON.stringify(child)}).on('message',text=>console.log(text));`);
 const command=fixtureMvpCommand('verifier',job(),{executable:process.execPath,args:[parent]});
 const result=JSON.parse((await run(command.executable,command.args,{windowsHide:true})).stdout.trim());
 assert.deepEqual(result,verdict);
});

test('result-only assignments retain their intentionally absent source-check policy',async()=>{
 const current=job();current.effect='result';delete current.verificationPolicy;
 const result=JSON.parse(await output(`console.log(JSON.stringify(${JSON.stringify(verdict)}))`,current));
 assert.equal(result.mvpReview.binding.policyHash,'');
});
