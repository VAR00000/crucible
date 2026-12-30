import './require-harness.ts';
import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {recordedArchitecture} from '../src/checks/architecture.ts';

test('new project guidance keeps invariant declarations out of architecture',async()=>{
  const {readFileSync}=await import('node:fs');
  assert.match(readFileSync('skills/worker/architecture/SKILL.md','utf8'),/links only/);
});

test('templates produce ordinary Markdown and one named assignment',async t=>{
  const {ontology,relationships,template}=await import('../src/checks/knowledge-ontology.ts');
  assert.equal(Object.keys(ontology).length,11);
  assert.equal(relationships.length,14);
  const repo=mkdtempSync(join(tmpdir(),'knowledge-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const rule=template('Invariant','PAY-003','Payments');
  assert.equal(rule.path,'docs/invariants/payments.md');
  mkdirSync(dirname(join(repo,rule.path)),{recursive:true});
  writeFileSync(join(repo,rule.path),rule.text);
  const area=template('Area','Payments');
  writeFileSync(join(repo,'ARCHITECTURE.md'),area.text+'\n[PAY-003](docs/invariants/payments.md#pay-003)\n');
  for(const role of ['developer','verifier'] as const){
    const rules=recordedArchitecture(repo,role)?.invariants;
    assert.deepEqual(rules?.map(rule=>rule.id),['PAY-003']);
  }
  assert.throws(()=>template('Invariant','bad'));
  assert.throws(()=>template('Check','example'));
});
test('project knowledge uses committed definitions and never changes the assignments',async t=>{
  const repo=mkdtempSync(join(tmpdir(),'knowledge-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim();
  const write=(path:string,text:string)=>{
    mkdirSync(dirname(join(repo,path)),{recursive:true});
    writeFileSync(join(repo,path),text);
  };
  git('init','-q','-b','main');
  const commit=()=>{git('add','.');git('-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','docs');return git('rev-parse','HEAD');};
  write('ARCHITECTURE.md','# Store\n\n## Areas\n\n### Payments\n\n[PAY-003](docs/invariants/payments.md#pay-003)');
  write('docs/invariants/payments.md','# Payments\n\n## PAY-003\n\n**A refund must never exceed the captured amount.**\nscope: src/');
  write('docs/adr/0012-refunds.md','# Refunds\n\nMotivates: [PAY-003](../invariants/payments.md#pay-003)');
  write('crucible.json',JSON.stringify({checks:[{name:'PAY-003 test',executable:'test'}],secret:'PRIVATE'}));
  const base=commit();
  const lookup=(...args:string[])=>execFileSync(process.execPath,['src/cli.ts','architecture','knowledge',repo,'--id','PAY-003',...args],{encoding:'utf8'});
  const focused=JSON.parse(lookup('--json'));
  assert.equal(focused.commit,base);
  assert.deepEqual(focused.nodes.map((n:{id:string})=>n.id),['PAY-003']);
  assert.ok(focused.edges.some((e:{from:string})=>e.from==='ADR-0012'));
  assert.doesNotMatch(JSON.stringify(focused),/PRIVATE|# Refunds/);
  assert.match(lookup(),/ADR-0012 motivates PAY-003/);
  const original=['developer','verifier'].map(role=>recordedArchitecture(repo,role as 'developer'|'verifier'));
  const {knowledge,ontology}=await import('../src/checks/knowledge.ts');
  assert.equal(Object.keys(ontology).length,11);
  const graph=knowledge(repo,'main');
  assert.equal(graph.commit,base);
  assert.deepEqual(graph.findings,[]);
  assert.equal(graph.nodes.find(n=>n.id==='PAY-003')?.owner,'area:payments');
  assert.ok(graph.edges.some(e=>e.from==='ADR-0012'&&e.to==='PAY-003'&&e.kind==='motivates'));
  assert.ok(graph.edges.some(e=>e.kind==='tests'&&e.to==='PAY-003'));
  assert.ok(!JSON.stringify(graph).includes('PRIVATE'));
  assert.deepEqual(['developer','verifier'].map(role=>recordedArchitecture(repo,role as 'developer'|'verifier')),original);
  write('ARCHITECTURE.md','# Store\n\n## Invariants\n\n1. **A refund must never exceed the captured amount.**');
  write('docs/guide.md','[missing](missing.md)\n\n```\n[example](ignore.md)\n```');
  assert.deepEqual(knowledge(repo,'main'),graph);
  commit();
  const next=knowledge(repo,'main');
  assert.ok(next.findings.some(f=>f.message.includes('links only')));
  assert.ok(next.findings.some(f=>f.message.includes('missing.md')));
  assert.ok(!next.findings.some(f=>f.message.includes('ignore.md')));
  assert.deepEqual(knowledge(repo,base),graph);
});

test('the repository-only CLI prints a fragment without writing files',()=>{
  const text=execFileSync(process.execPath,['src/cli.ts','architecture','template','Invariant','PAY-003','Payments'],{encoding:'utf8'});
  assert.equal(JSON.parse(text).path,'docs/invariants/payments.md');
});

test('supersession is directional, excludes old prose and detects a cycle',async t=>{
  const {knowledge,newFindings}=await import('../src/checks/knowledge.ts');
  const repo=mkdtempSync(join(tmpdir(),'knowledge-history-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8'});
  git('init','-q');
  const commit=()=>{git('add','.');git('-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','docs');return knowledge(repo);};
  mkdirSync(join(repo,'docs/adr'),{recursive:true});
  mkdirSync(join(repo,'docs/invariants'));
  const sentence='A refund must never exceed the captured amount.';
  writeFileSync(join(repo,'docs/invariants/global.md'),'## PAY-003\n**'+sentence+'**');
  const old=join(repo,'docs/adr/0001-old.md');
  writeFileSync(old,'# Old\n\n'+sentence);
  const a=commit();
  assert.ok(a.findings.some(f=>f.message.includes('Repeated rule')));
  writeFileSync(join(repo,'docs/adr/0002-new.md'),'# New\n\nSupersedes: [Old](0001-old.md)');
  const b=commit();
  assert.ok(!b.findings.some(f=>f.message.includes('Repeated rule')));
  writeFileSync(old,'# Old\n\nSupersedes: [New](0002-new.md)');
  const c=commit();
  assert.match(newFindings(c,b)[0]!.message,/Cycle/);
  assert.deepEqual(newFindings(c,c),[]);
});

test('dashboard worker reads the registered target and fails independently of assignments',async t=>{
  const {FactoryStore}=await import('../src/store.ts');
  const {dashboardKnowledge}=await import('../src/dashboard/dashboard-knowledge.ts');
  const state=mkdtempSync(join(tmpdir(),'knowledge-store-')),repo=join(state,'repo');
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  mkdirSync(repo);
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim();
  git('init','-q','-b','main');
  writeFileSync(join(repo,'README.md'),'# Example');
  mkdirSync(join(repo,'docs/invariants'),{recursive:true});
  writeFileSync(join(repo,'docs/invariants/global.md'),'## PAY-003\n**Limit each refund.**\nscope: README.md\n\n## PAY-004\n**Always verify orders.**\nscope: orders.ts');
  writeFileSync(join(repo,'orders.ts'),'');
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','docs');
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject({id:'demo',repo,target:'main',checks:[]});}finally{store.close();}
  const graph=await dashboardKnowledge(state,'demo',false);
  assert.equal(graph.commit,git('rev-parse','main'));
  assert.equal(graph.nodes[0]?.name,'Example');
  await assert.rejects(dashboardKnowledge(state,'other',false));
  writeFileSync(join(repo,'README.md'),'# Edited');
  writeFileSync(join(repo,'AGENTS.md'),'Review changes.');
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','docs changed');
  const diff=await dashboardKnowledge(state,'demo',false,undefined,{base:graph.commit});
  assert.equal(diff.nodes.find(n=>n.id==='project')?.change,'changed');
  assert.equal(diff.nodes.find(n=>n.path==='AGENTS.md')?.change,'added');
  assert.equal((await dashboardKnowledge(state,'demo',false,undefined,{revision:graph.commit})).nodes[0]?.name,'Example');
  await assert.rejects(dashboardKnowledge(state,'demo',false,undefined,{revision:'HEAD'}));
  const view={running:[{project:'demo',id:'g',outcomes:[{key:'a',knowledge:{paths:['orders.ts'],revision:diff.commit,base:graph.commit}}]}],history:[],needsYou:[],recent:[],drafts:[]} as unknown as import('../src/dashboard/dashboard-model.ts').DashboardView;
  const ticket={goal:'g',ticket:'a'};
  const impact=await dashboardKnowledge(state,'demo',false,view,ticket);
  assert.equal(impact.base,graph.commit);
  assert.deepEqual(impact.nodes.filter(n=>n.planned).map(n=>n.id),['PAY-004']);
  assert.deepEqual(impact.nodes.filter(n=>n.affected).map(n=>n.id),['PAY-003']);
  await assert.rejects(dashboardKnowledge(state,'demo',false,view,{...ticket,goal:'unknown'}));
  await assert.rejects(dashboardKnowledge(state,'demo',false,view,{...ticket,revision:graph.commit}));
  const assignment=recordedArchitecture(repo,'developer');
  git('branch','-m','gone');
  await assert.rejects(dashboardKnowledge(state,'demo',false));
  assert.deepEqual(recordedArchitecture(repo,'developer'),assignment);
});

test('pinned area anchors survive renames and short rules only block authored copies',async t=>{
  const {knowledge}=await import('../src/checks/knowledge.ts');
  const repo=mkdtempSync(join(tmpdir(),'knowledge-anchor-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8'});
  git('init','-q');
  mkdirSync(join(repo,'docs/invariants'),{recursive:true});
  writeFileSync(join(repo,'docs/invariants/global.md'),'## PAY-003\n**Never store card numbers.**');
  writeFileSync(join(repo,'README.md'),'[Area](ARCHITECTURE.md#billing)\n\n[Guide](docs/a%23b.md?plain=1#read-this)\n\n```\nNever store card numbers.\n```');
  writeFileSync(join(repo,'docs/a#b.md'),'# Read **this**\n\nNever store card numbers.');
  for(const name of ['Billing','Payments']){
    writeFileSync(join(repo,'ARCHITECTURE.md'),'## Areas\n\n<a id="billing"></a>\n\n### '+name+'\n\n[PAY-003](docs/invariants/global.md#pay-003)\n\n[PAY-003](docs/invariants/global.md#pay-003)');
    git('add','.');
    git('-c','user.name=Test','-c','user.email=test@example.com','commit','-qm',name);
    const graph=knowledge(repo);
    assert.deepEqual(graph.findings.filter(f=>f.level==='block').map(f=>f.message),['Repeated rule from docs/invariants/global.md at docs/a#b.md:3']);
    assert.equal(graph.nodes.find(n=>n.id==='area:billing')?.name,name);
    assert.equal(graph.edges.filter(e=>e.from==='area:billing'&&e.to==='PAY-003').length,1);
  }
});

test('knowledge shows both passages and blocks identical rules under different IDs',async t=>{
  const {knowledge}=await import('../src/checks/knowledge.ts');
  const repo=mkdtempSync(join(tmpdir(),'knowledge-copies-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo});
  git('init','-q');
  mkdirSync(join(repo,'docs/invariants'),{recursive:true});
  const short='Always reject negative amounts.';
  const original='The total amount of any refund must stay below the original captured amount.';
  const near=original.replace('captured','authorized');
  writeFileSync(join(repo,'docs/invariants/global.md'),[
    '## PAY-001','**'+short+'**','## PAY-002','**'+short+'**','## PAY-003','**'+original+'**',
  ].join('\n\n'));
  writeFileSync(join(repo,'docs/refunds.md'),near);
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','docs');
  const graph=knowledge(repo);
  const duplicate=graph.findings.find(f=>f.id==='PAY-001'&&f.level==='block');
  assert.match(duplicate?.message??'',/PAY-002/);
  const suggestion=graph.findings.find(f=>f.id==='PAY-003'&&f.level==='review');
  assert.match(suggestion?.message??'',/docs\/refunds.md:1/);
  assert.ok(suggestion?.comparison?.rule.includes(original));
  assert.equal(suggestion?.comparison?.passage,near);
});

test('health names real gaps only: rules that name their check are linked, changelogs are history and contexts keep their own terms',async t=>{
  const {knowledge}=await import('../src/checks/knowledge.ts');
  const repo=mkdtempSync(join(tmpdir(),'knowledge-health-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo});
  const write=(path:string,text:string)=>{mkdirSync(dirname(join(repo,path)),{recursive:true});writeFileSync(join(repo,path),text);};
  git('init','-q');
  const rule='The total amount of any refund must stay below the original captured amount.';
  write('docs/invariants/global.md',['## PAY-001','**'+rule+'**\ncheck: test/refund.test.ts "limits a refund"','## PAY-002','**Refunds are explained.**\nreview: wording needs a reader',
    '## PAY-003','**Refunds are quick.**\nreview: none (check-backed)','## PAY-004','**Refunds are final.**'].join('\n\n'));
  write('CHANGELOG.md','# Changelog\n\n- '+rule);
  write('GLOSSARY.md','# Terms\n\n**Customer**:\nSomeone who pays.');
  write('docs/support/GLOSSARY.md','# Support terms\n\n**Customer**:\nSomeone who asks for help.');
  write('docs/adr/0001-old.md','# Old way');
  write('docs/adr/0002-new.md','# New way\n\nSupersedes: [Old way](0001-old.md)');
  write('docs/adr/README.md','# Decisions\n\n[Old way](0001-old.md)');
  write('docs/guide.md','# Guide with `code`\n\nFollow the [old way](adr/0001-old.md) and the [terms](support/GLOSSARY.md).');
  write('docs/lost.md','# Lost\n\nSee [this section](#lost).');
  write('README.md','<h1>Shop</h1>\n\n[Guide](docs/guide.md)');
  write('AGENTS.md','word '.repeat(2001));
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','docs');
  const graph=knowledge(repo);
  const said=(level:string)=>graph.findings.filter(f=>f.level===level).map(f=>f.id+': '+f.message).sort();
  assert.deepEqual(said('block'),[]);
  assert.deepEqual(said('review'),['doc:docs/guide.md: Cites ADR-0001, which a later decision supersedes.']);
  assert.deepEqual(said('warn'),['PAY-003: No check linked.','PAY-004: No check linked.','doc:AGENTS.md: 2001 words of agent instructions. Every agent reads them on every ticket.',
    'doc:docs/lost.md: No other document links here.']);
  assert.deepEqual(graph.nodes.filter(n=>n.type==='Term').map(n=>n.id),['term:customer','term:support/customer']);
  assert.deepEqual(['PAY-001','PAY-002','PAY-003','PAY-004'].map(id=>graph.nodes.find(n=>n.id===id)?.verification),['named','review',undefined,undefined]);
  assert.equal(graph.nodes.find(n=>n.path==='docs/guide.md')?.name,'Guide with code');
  assert.equal(graph.nodes.find(n=>n.id==='project')?.name,'Project');
});

/** A committed repository of these files, removed after the test. */
function committed(t:import('node:test').TestContext,files:Record<string,string|Buffer>,before?:(repo:string,git:(...args:string[])=>string)=>void){
  const repo=mkdtempSync(join(tmpdir(),'knowledge-files-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8'}).trim();
  git('init','-q','-b','main');
  for(const [path,text] of Object.entries(files)){mkdirSync(dirname(join(repo,path)),{recursive:true});writeFileSync(join(repo,path),text);}
  git('add','.');
  before?.(repo,git);
  git('-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','docs');
  return repo;
}

test('anchors before any block, HTML headings and labels in a README are ordinary writing',async t=>{
  const {knowledge}=await import('../src/checks/knowledge.ts');
  const repo=committed(t,{
    'README.md':['<h1 align="center">My <em>Shop</em></h1>','[a](#note) [b](#my-shop) [c](docs/guide.md#one) [d](docs/guide.md#two) [e](docs/guide.md#orders--billing) [f](#readme) [g](docs/guide.md#list) [h](docs/guide.md#copyright--2024-café)',
      '<a id="note"></a>','A note.','- Tests: [Orders](ARCHITECTURE.md#orders)','Depends on: [Store](ARCHITECTURE.md#store)'].join('\n\n'),
    'AGENTS.md':'# Agents\n\n- Tests: [Orders](ARCHITECTURE.md#orders)',
    'ARCHITECTURE.md':'# Shop\n\n## Areas\n\n### Orders\n\n#### Store',
    'docs/guide.md':'# Guide\n\n<a id="one"></a>\n\n<a id="two"></a>\n\n## Orders &amp; billing\n\n## Copyright &copy; 2024 caf&eacute;\n\n<a name="list"></a>\n\n- an item',
    'docs/areas/logo.md':'# <img src="logo.png">',
  });
  const graph=knowledge(repo);
  assert.deepEqual(graph.findings.filter(f=>f.level==='block'),[]);
  assert.equal(graph.nodes.find(n=>n.path==='docs/areas/logo.md')?.name,'logo');
  assert.ok(graph.nodes.every(n=>n.name));
});

test('nothing in an HTML comment counts as a heading or an anchor, and a comment inside a heading is not read',async t=>{
  const {knowledge}=await import('../src/checks/knowledge.ts');
  const repo=committed(t,{
    'README.md':'# Shop\n\n[a](docs/guide.md#small--large) [b](docs/guide.md#real) [c](docs/guide.md#hidden) [d](docs/guide.md#secret) [e](docs/guide.md#open)',
    'docs/guide.md':['<!-- <a id="hidden"></a> <h2>Secret</h2> --><h2>Small<!-- not > this --> <b>&lt;</b> large</h2>','<a id="real"></a>','<!-- <a id="open"></a>'].join('\n\n'),
  });
  const text=JSON.stringify(knowledge(repo).findings);
  for(const [name,broken] of [['#small--large',false],['#real',false],['#hidden',true],['#secret',true],['#open',true]] as const)assert.equal(text.includes(name),broken,name+text);
});

test('links that work on the hosted page are never reported as broken',async t=>{
  const {knowledge}=await import('../src/checks/knowledge.ts');
  const repo=committed(t,{
    'README.md':['# Shop','[a](docs/guide.md#orders--billing) [b](docs/guide.md#read-the-link-now) [c](docs/guide.md#inline) [d](docs/guide.md#block)',
      '[e](#top) [f](docs/guide.md#L3) [g](docs/guide.md#L3-L9) [h](../../issues/12) [i](vendor/README.md) [j](latest) [k](docs/guide.md#quoted) [l](docs/guide.md#snake_case)',
      'A claim.[^1]','[^1]: see the paper'].join('\n\n'),
    // A file in an old encoding stands between two others.
    'docs/a.md':Buffer.from([0x23,0x20,0x63,0x61,0x66,0xe9,0x0a,0xff,0xfe]),
    'docs/guide.md':'\uFEFF# Orders & billing\n\n## Read [the *link*](a.md) `now`\n\n### snake_case\n\nText <a name="inline"></a> here.\n\n<div id="block">x</div>\n\n> ## Quoted\n',
    'docs/z.md':'# Last\n\n[really broken](guide.md#nowhere) [gone](gone.md)',
  },(repo,git)=>{
    const blob=execFileSync('git',['hash-object','-w','--stdin'],{cwd:repo,input:'docs/guide.md',encoding:'utf8'}).trim();
    git('update-index','--add','--cacheinfo','120000,'+blob+',latest');
    git('update-index','--add','--cacheinfo','160000,'+'1'.repeat(40)+',vendor');
  });
  const graph=knowledge(repo);
  assert.deepEqual(graph.findings.filter(f=>f.level==='block').map(f=>f.message),
    ['Broken link guide.md#nowhere in docs/z.md','Broken link gone.md in docs/z.md']);
  assert.equal(graph.nodes.find(n=>n.path==='docs/guide.md')?.name,'Orders & billing');
  assert.equal(graph.nodes.find(n=>n.path==='docs/z.md')?.name,'Last');
  // From a folder inside the repository the answer is the same.
  assert.deepEqual(knowledge(join(repo,'docs')),graph);
});

test('two areas can use one component name, and notes in a glossary are no terms',async t=>{
  const {knowledge}=await import('../src/checks/knowledge.ts');
  const graph=knowledge(committed(t,{
    'ARCHITECTURE.md':'# Shop\n\n## Areas\n\n### Orders\n\n#### Store\n\n### Billing\n\n#### Store\n\n[`PAY-001`](docs/invariants/billing.md#pay-001)\n\n## Components\n\n### Gateway\n\n#### Retries',
    'docs/invariants/billing.md':'# Billing\n\n## PAY-001\n\n**Never charge twice.**\nreview: by hand',
    'docs/eu/support/GLOSSARY.md':'**Case**:\nA request.\n\n**Example**: a refund.\n\n**Ticket**:\nA case in work.\n\n**Example**: a call.',
    'docs/us/support/GLOSSARY.md':'**Case**:\nA box.',
  }));
  assert.deepEqual(graph.findings,[]);
  assert.deepEqual(graph.nodes.filter(n=>['Component','Term'].includes(n.type)).map(n=>n.id).sort(),
    ['component:billing/store','component:gateway','component:orders/store','term:eu/support/case','term:eu/support/ticket','term:us/support/case']);
});

test('a relationship label counts for every link it introduces and only between classified items',async t=>{
  const {knowledge}=await import('../src/checks/knowledge.ts');
  const graph=knowledge(committed(t,{
    'docs/adr/0001-a.md':'# A','docs/adr/0002-b.md':'# B','docs/adr/0003-c.md':'# C','docs/adr/0004-d.md':'# D','docs/adr/0005-e.md':'# E',
    'docs/adr/0006-new.md':'# New\n\n**Supersedes:** [A](0001-a.md), [B](0002-b.md) and [C](0003-c.md), unlike [E](0005-e.md)\n\n- Supersedes: [D](0004-d.md)',
    'docs/adr/0007-list.md':'# List\n\nSupersedes:\n\n- [E](0005-e.md)',
    'docs/notes.md':'# Notes\n\nDepends on: [New](adr/0006-new.md)','docs/other.md':'# Other\n\n[Notes](notes.md)','README.md':'# Shop\n\n[Other](docs/other.md)',
  }));
  assert.deepEqual(graph.findings,[]);
  const from=(id:string,kind:string)=>graph.edges.filter(e=>e.from===id&&e.kind===kind).map(e=>e.to);
  assert.deepEqual(from('ADR-0006','supersedes'),['ADR-0001','ADR-0002','ADR-0003','ADR-0004']);
  assert.deepEqual(from('ADR-0006','references'),['ADR-0005']);
  assert.deepEqual(from('ADR-0007','supersedes'),['ADR-0005']);
  assert.deepEqual(from('doc:docs/notes.md','references'),['ADR-0006']);
});

test('ticket impact finds the rules behind a planned folder, however its path is written',async t=>{
  const {FactoryStore}=await import('../src/store.ts');
  const {dashboardKnowledge}=await import('../src/dashboard/dashboard-knowledge.ts');
  const repo=committed(t,{'src/billing/refund.ts':'','src/orders/cart.ts':'',
    'docs/invariants/global.md':'## PAY-001\n**One file.**\nscope: src/billing/refund.ts\n\n## PAY-002\n**The folder.**\nscope: src/billing/\n\n## ORD-001\n**Orders.**\nscope: src/orders/'});
  const state=mkdtempSync(join(tmpdir(),'knowledge-plan-'));
  t.after(()=>rmSync(state,{recursive:true,force:true}));
  const store=new FactoryStore(join(state,'factory.sqlite'));
  try{store.registerProject({id:'demo',repo,target:'main',checks:[]});}finally{store.close();}
  const planned=async(path:string)=>{
    const view={running:[{project:'demo',id:'g',outcomes:[{key:'a',knowledge:{paths:[path]}}]}],history:[],needsYou:[],recent:[],drafts:[]} as unknown as import('../src/dashboard/dashboard-model.ts').DashboardView;
    return (await dashboardKnowledge(state,'demo',false,view,{goal:'g',ticket:'a'})).nodes.filter(n=>n.planned&&n.type==='Invariant').map(n=>n.id);
  };
  for(const path of ['src/billing','src/billing/','./src/billing','src\\billing\\','src/billing/**'])assert.deepEqual(await planned(path),['PAY-001','PAY-002'],path);
  assert.deepEqual(await planned('./src/billing/refund.ts'),['PAY-001','PAY-002']);
  assert.deepEqual(await planned('src/billing/new.ts'),['PAY-002']);
  assert.deepEqual(await planned('.'),['PAY-001','PAY-002','ORD-001']);
});
