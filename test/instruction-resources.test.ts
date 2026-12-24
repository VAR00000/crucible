import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs,{mkdtempSync,readFileSync,writeFileSync,cpSync,rmSync,symlinkSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {join,dirname,relative,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {captureInstructions,readInstructionResource} from '../src/contracts/engineering-skills.ts';

function fixture(){
 const state=mkdtempSync(join(tmpdir(),'hf-instruction-resource-')),snapshot=captureInstructions(state);
 return {state,snapshot,path:join(snapshot.directory,'skills/code-review/SKILL.md'),close(){rmSync(state,{recursive:true,force:true});}};
}

test('an instruction read returns the exact captured content and its identity',()=>{
 const f=fixture();try{
  const resource=readInstructionResource(f.snapshot,f.path),content=readFileSync(f.path,'utf8').replaceAll('\r\n','\n');
  assert.deepEqual(resource,{path:f.path,content,revision:f.snapshot.revision,sha256:createHash('sha256').update(content).digest('hex')});
 }finally{f.close();}
});

test('instruction resources include supporting files but exclude private paths and modified captures',()=>{
 const f=fixture();try{
  assert.match(readInstructionResource(f.snapshot,'roles/verifier.md').content,/# Independent verifier/);
  const privateFile=join(f.state,'private.txt');writeFileSync(privateFile,'not-captured-secret');
  for(const path of [privateFile,'../private.txt','instructions.json'])
   assert.throws(()=>readInstructionResource(f.snapshot,path),/^Error: Resource is outside the captured instruction manifest$/);
  writeFileSync(f.path,readFileSync(f.path,'utf8')+'\nchanged capture');
  assert.throws(()=>readInstructionResource(f.snapshot,f.path),/differs from its assigned revision/);
 }finally{f.close();}
});

test('even a matching source hash cannot redirect resource reads outside the captured directory',()=>{
 const f=fixture();try{
  const directory=dirname(f.path),external=join(f.state,'outside-capture');cpSync(directory,external,{recursive:true});
  const part=relative(f.snapshot.directory,directory);assert.ok(part&&!part.startsWith('..'+sep)&&!part.includes(':'));
  rmSync(directory,{recursive:true});symlinkSync(external,directory,'junction');
  assert.throws(()=>readInstructionResource(f.snapshot,f.path),/escapes its directory/);
 }finally{f.close();}
});

test('a manifest replacement between validation and selection cannot add an unassigned resource',t=>{
 const f=fixture();
 const manifestFile=join(f.snapshot.directory,'instructions.json'),original=fs.readFileSync;let reads=0;
 const manifest=JSON.parse(readFileSync(manifestFile,'utf8')),content='unassigned-private-resource';
 const hook=t.mock.method(fs,'readFileSync',function(...args:any[]){
  if(args[0]===manifestFile&&++reads===2){
   writeFileSync(join(f.snapshot.directory,'unassigned.txt'),content);
   writeFileSync(manifestFile,JSON.stringify({files:[...manifest.files,{path:'unassigned.txt',sha256:createHash('sha256').update(content).digest('hex')}]}));
  }
  return Reflect.apply(original,fs,args);
 });
 try{
  syncBuiltinESMExports();
  assert.throws(()=>readInstructionResource(f.snapshot,'unassigned.txt'));assert.equal(reads,2);
 }finally{hook.mock.restore();syncBuiltinESMExports();f.close();}
});
