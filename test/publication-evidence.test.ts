import './require-harness.ts';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,renameSync,unlinkSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {FactoryStore} from '../src/store.ts';
import {GitDelivery} from '../src/project/git.ts';
import {openNativeFactory} from '../src/frontend/native-tools.ts';
import {processIdentity} from '../src/platform/process-identity.ts';

async function fixture(){
 const root=mkdtempSync(join(tmpdir(),'hf-publication-')),repo=join(root,'repo'),state=join(root,'state');mkdirSync(repo);mkdirSync(state);const git=new GitDelivery();
 await git.command(repo,'init','-b','main');await git.command(repo,'config','user.name','Fixture');await git.command(repo,'config','user.email','fixture@example.invalid');
 writeFileSync(join(repo,'vat.py'),'VAT = 0\n');await git.command(repo,'add','.');await git.command(repo,'commit','-m','base');const base=await git.command(repo,'rev-parse','HEAD');
 await git.command(repo,'switch','-c','feature');
 for(const [path,content,subject] of [['vat.py','VAT = 20\n','Map VAT'],['workbook.ps1','Write-Output "Stage workbook"\n','Stage workbook'],['README.md','VAT and workbook workflows\n','Document both workflows']]){
  writeFileSync(join(repo,path!),content!);await git.command(repo,'add','.');await git.command(repo,'commit','-m',subject!);
 }
 const source=await git.command(repo,'rev-parse','HEAD'),store=new FactoryStore(join(state,'factory.sqlite'));store.registerProject({id:'p',repo,target:'feature',checks:[]});
 const owner={pid:process.pid,identity:processIdentity(process.pid)!,token:crypto.randomUUID()},session=crypto.randomUUID(),intake=store.createNativeIntake('p',{session,owner});
 const binding=join(root,'binding.json');writeFileSync(binding,JSON.stringify({state,project:'p',intake:intake.id,session,...owner,bootstrap:'Bootstrap'}));
 const factory=openNativeFactory(binding),tool=factory.tools.find(tool=>tool.name==='factory-context')!;
 const context=async(groups?:unknown,selectedSource=source)=>{const reply=await tool.handler({publication:{source:selectedSource,base,...(groups?{groups}:{})}});assert.equal(reply.resultType,'success',reply.textResultForLlm);return JSON.parse(reply.textResultForLlm);};
 return {root,repo,git,source,base,store,factory,tool,context};
}
const groups=[{behavior:'VAT mapping',paths:['vat.py'],validation:['VAT cases pass'],risks:['Tax inputs require valid mapping']},
 {behavior:'Workbook staging',paths:['workbook.ps1'],validation:['Isolated staging probe passes'],risks:['Requires an available workbook']},
 {behavior:'Workflow documentation',paths:['README.md'],validation:['Reviewed commands against both entry points'],risks:['No additional runtime risk observed']}];

test('foreground publication context exposes exact full branch inventory and retained complete diff',async()=>{
 const f=await fixture();try{
  const {publication}=await f.context();assert.ok(publication,'Publication needs full source/base evidence');
  assert.equal(publication.source,f.source);assert.equal(publication.base,f.base);assert.equal(publication.common,f.base);
  assert.deepEqual(publication.changes.map((file:any)=>file.path),['README.md','vat.py','workbook.ps1']);assert.equal(publication.commits.length,3);
  const diff=readFileSync(publication.diff.path);assert.equal(createHash('sha256').update(diff).digest('hex'),publication.diff.sha256);
  for(const text of ['VAT = 20','Stage workbook','VAT and workbook workflows'])assert.ok(diff.includes(text));
  assert.equal(publication.summary.complete,false);assert.equal(await f.git.command(f.repo,'status','--porcelain'),'');
 }finally{f.factory.close();f.store.close();}
});
test('VAT-only grouping exposes omitted behavior; complete groups retain actual validation and risks',async()=>{
 const f=await fixture();try{
  const partial=(await f.context(groups.slice(0,1))).publication;assert.ok(partial);assert.equal(partial.summary.complete,false);assert.deepEqual(partial.summary.missing,['README.md','workbook.ps1']);
  const full=(await f.context(groups)).publication;assert.equal(full.summary.complete,true);assert.deepEqual(full.summary.groups,groups);
  const unknown=(await f.context([...groups,{...groups[0],paths:['imagined.py']}])).publication;assert.equal(unknown.summary.complete,false);assert.deepEqual(unknown.summary.unknown,['imagined.py']);
 }finally{f.factory.close();f.store.close();}
});
test('publication inventory remains tied to selected commits after branch movement',async()=>{
 const f=await fixture();try{
  writeFileSync(join(f.repo,'unrelated.md'),'Later unrelated work\n');await f.git.command(f.repo,'add','.');await f.git.command(f.repo,'commit','-m','later work');
  const {publication}=await f.context(groups);assert.ok(publication);assert.equal(publication.source,f.source);assert.equal(publication.summary.complete,true);assert.ok(!publication.changes.some((file:any)=>file.path==='unrelated.md'));
  const invalid=await f.tool.handler({publication:{source:'feature',base:f.base}});assert.equal(invalid.resultType,'failure','Resolve refs before claiming exact publication evidence');
 }finally{f.factory.close();f.store.close();}
});

test('complete branch inventory retains rename origins and deletions without replacing altered evidence',async()=>{
 const f=await fixture();try{
  renameSync(join(f.repo,'workbook.ps1'),join(f.repo,'stage.ps1'));unlinkSync(join(f.repo,'vat.py'));await f.git.command(f.repo,'add','.');await f.git.command(f.repo,'commit','-m','move staging and remove VAT');
  // Compare the later branch to its previous commit so both operations are visible.
  const source=await f.git.command(f.repo,'rev-parse','HEAD');
  let reply=await f.tool.handler({publication:{source,base:f.source}});assert.equal(reply.resultType,'success',reply.textResultForLlm);
  const publication=JSON.parse(reply.textResultForLlm).publication;assert.ok(publication.changes.some((file:any)=>file.path==='vat.py'&&file.status==='D'));
  assert.ok(publication.changes.some((file:any)=>file.path==='stage.ps1'&&file.previousPath==='workbook.ps1'));
  writeFileSync(publication.diff.path,'Altered retained evidence');reply=await f.tool.handler({publication:{source,base:f.source}});
  assert.equal(reply.resultType,'failure');assert.equal(readFileSync(publication.diff.path,'utf8'),'Altered retained evidence');assert.equal(await f.git.command(f.repo,'status','--porcelain'),'');
 }finally{f.factory.close();f.store.close();}
});
