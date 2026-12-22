import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validateIntakeReply,validDocuments} from '../src/work/planning.ts';
import {GitDelivery} from '../src/project/git.ts';
import {seedAgreedDocuments} from '../src/temporal/root-assignment.ts';

const architecture = '# Architecture\n\n## Invariants\n\n1. Money is integer cents.\n2. A rate converts reference to currency: amount_currency = amount_reference * rate.\n';

test('agreed documents need distinct relative repository paths and their complete text',()=>{
  assert.deepEqual(validDocuments([{path:'ARCHITECTURE.md',content:architecture}]),[{path:'ARCHITECTURE.md',content:architecture}]);
  assert.equal(validDocuments(undefined),undefined);
  for (const bad of [[],[{path:'../x.md',content:'x'}],[{path:'C:/x.md',content:'x'}],[{path:'.git/config',content:'x'}],
    [{path:'a.md',content:' '}],[{path:'a.md',content:'x'},{path:'A.md',content:'y'}],[{path:'a.md',content:'x',extra:1}]]) {
    assert.throws(()=>validDocuments(bad),/documents needs/,JSON.stringify(bad));
  }
  const reply = validateIntakeReply({message:'Settled.',notes:'n',ready:true,
    brief:{outcome:'o',acceptance:['a'],dependencies:[],documents:[{path:'ARCHITECTURE.md',content:architecture}]}},false);
  assert.equal(reply.brief?.documents?.[0]?.content,architecture,'the settled brief keeps the agreed text verbatim');
});

test('the factory commits the agreed documents verbatim as the first candidate commit, once',async()=>{
  const repo = mkdtempSync(join(tmpdir(),'hf-agreed-'));
  try {
    const git = (...args:string[]) => execFileSync('git',['-C',repo,...args],{encoding:'utf8'}).trim();
    git('init','--quiet','-b','main');
    writeFileSync(join(repo,'README.md'),'x\n');
    git('add','.');git('-c','user.name=t','-c','user.email=t@t','commit','--quiet','-m','base');
    const base = git('rev-parse','HEAD');
    const delivery = new GitDelivery();
    const documents = [{path:'ARCHITECTURE.md',content:architecture},{path:'docs/adr/0002-rates.md',content:'# 2. Rates\n\nReference to currency.'}];
    const seeded = await seedAgreedDocuments(delivery,repo,base,documents);
    assert.deepEqual(seeded?.paths,['ARCHITECTURE.md','docs/adr/0002-rates.md']);
    assert.equal(git('rev-parse',seeded!.commit+'^'),base);
    assert.equal(git('log','-1','--format=%s'),'Record the architecture agreed at intake');
    assert.equal(readFileSync(join(repo,'ARCHITECTURE.md'),'utf8'),architecture);
    assert.equal(git('show',seeded!.commit+':docs/adr/0002-rates.md'),'# 2. Rates\n\nReference to currency.');
    assert.deepEqual(await seedAgreedDocuments(delivery,repo,base,documents),seeded,'repeating preparation finds the same commit');
    assert.equal(await seedAgreedDocuments(delivery,repo,seeded!.commit,undefined),undefined);
    writeFileSync(join(repo,'other.txt'),'y');
    git('add','.');git('-c','user.name=t','-c','user.email=t@t','commit','--quiet','-m','someone else');
    await assert.rejects(seedAgreedDocuments(delivery,repo,base,documents),/no longer matches its reserved draft/);
  } finally {rmSync(repo,{recursive:true,force:true});}
});
