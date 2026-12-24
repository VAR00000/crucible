import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {codeScanFindings,codeScanOfRun,main} from '../scripts/code-scan-findings.mjs';

const finding={ruleId:'js/clear-text-logging',message:{text:'This logs sensitive data returned by [process environment](1) as clear text.\nMore.'},
 locations:[{physicalLocation:{artifactLocation:{uri:'src/install/installer.ts'},region:{startLine:126}}}]};
const lines=(run:()=>number)=>{const said:string[]=[],{log,error}=console;console.log=console.error=line=>{said.push(String(line));};
 try{return {code:run(),said};}finally{Object.assign(console,{log,error});}};

test('a CodeQL finding fails the scan and names its place; an empty result passes',()=>{
 assert.deepEqual(codeScanFindings({runs:[{results:[finding]},{}]}),
  [{rule:'js/clear-text-logging',file:'src/install/installer.ts',line:126,text:'This logs sensitive data returned by process environment as clear text.'}]);
 const folder=mkdtempSync(join(tmpdir(),'crucible-sarif-'));
 try{
  assert.equal(lines(()=>main([folder])).code,1,'no result file is not a clean scan');
  writeFileSync(join(folder,'javascript.sarif'),JSON.stringify({runs:[{results:[]}]}));
  assert.equal(lines(()=>main([folder])).code,0);
  writeFileSync(join(folder,'javascript.sarif'),JSON.stringify({runs:[{results:[finding]}]}));
  const {code,said}=lines(()=>main([folder]));
  assert.equal(code,1);
  assert.match(said[0]!,/installer\.ts(?::|,line=)126/);
 }finally{rmSync(folder,{recursive:true,force:true});}
});

test('only a failed code scan of the exported commit takes a passed CI back',()=>{
 const asked:string[]=[],scan=(runs:object[])=>codeScanOfRun((_method,path)=>{asked.push(path);return path.startsWith('actions/runs/')?{head_sha:'abc'}:{workflow_runs:runs};},7);
 assert.deepEqual(scan([{id:1,conclusion:'success'},{id:2,conclusion:'failure',html_url:'b'}]),{failed:true,note:'The code scan failed: b'});
 assert.equal(asked[0],'actions/runs/7');assert.match(asked[1]!,/^actions\/workflows\/security\.yml\/runs\?head_sha=abc&/);
 assert.deepEqual(scan([{id:2,conclusion:'success'},{id:1,conclusion:'failure'}]),{failed:false});
 assert.deepEqual(scan([{id:3,conclusion:null,status:'in_progress',html_url:'c'}]),{failed:false,note:'The code scan has no result (in_progress): c'});
 assert.deepEqual(scan([{id:3,conclusion:'timed_out',html_url:'c'}]),{failed:false,note:'The code scan has no result (timed_out): c'});
 assert.equal(scan([]).failed,false);
 assert.deepEqual(codeScanOfRun(()=>{throw Error('gh: not signed in\nmore');},7),{failed:false,note:'The code scan could not be read: gh: not signed in'});
});
