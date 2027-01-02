import './require-harness.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {open,skip,states,shot} from './dashboard-browser-fixture.ts';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import type {Locator} from 'playwright-core';
import {join} from 'node:path';
import {knowledge,type Graph} from '../src/checks/knowledge.ts';

function committedExample(t:import('node:test').TestContext,...more:object[]){
  const repo=mkdtempSync(join(tmpdir(),'storefront-'));
  t.after(()=>rmSync(repo,{recursive:true,force:true}));
  const git=(...args:string[])=>execFileSync('git',args,{cwd:repo});
  git('init','-q','-b','main');
  mkdirSync(join(repo,'docs/invariants'),{recursive:true});
  mkdirSync(join(repo,'docs/adr'));
  writeFileSync(join(repo,'README.md'),'# Storefront');
  writeFileSync(join(repo,'ARCHITECTURE.md'),[
    '## Areas','### Payments','[PAY-003](docs/invariants/payments.md#pay-003)','#### Refund engine',
    '### Orders','#### Checkout','Depends on: [Refund engine](#refund-engine)',
  ].join('\n\n'));
  writeFileSync(join(repo,'docs/invariants/payments.md'),[
    '# Payments','## PAY-003','**The sum of refunds must never exceed the captured amount.**',
    'Constrains: [Refund engine](../../ARCHITECTURE.md#refund-engine)',
  ].join('\n\n'));
  writeFileSync(join(repo,'docs/adr/0012-refunds.md'),'# Delayed capture\n\nArea: [Payments](../../ARCHITECTURE.md#payments)\n\nMotivates: [PAY-003](../invariants/payments.md#pay-003)');
  writeFileSync(join(repo,'docs/journeys.md'),'## Return order\n\nArea: [Orders](../ARCHITECTURE.md#orders)\n\nExercises: [Checkout](../ARCHITECTURE.md#checkout)');
  writeFileSync(join(repo,'crucible.json'),JSON.stringify({checks:[{name:'PAY-003 Refund test',executable:'test'},
    {name:'PAY-003 RefundBound',kind:'lean',proof:'RefundBound.lean'},...more]}));
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','Storefront');
  const graph=knowledge(repo);
  assert.deepEqual(graph.findings,[]);
  return graph;
}

/** A style of something on the map. The map is drawn anew after a change of size, and an element that it just replaced has no style at all. */
async function styleOf(target:Locator,name:string):Promise<string>{
  for(let tries=0;;tries++){
    const value=await target.evaluate((element,property)=>getComputedStyle(element).getPropertyValue(property),name);
    if(value||tries===100)return value;
    await new Promise(resolve=>setTimeout(resolve,20));
  }
}

function example():Graph {
  const graph:Graph={commit:'a'.repeat(40),edges:[],findings:[],nodes:[]};
  const add=(id:string,type:Graph['nodes'][number]['type'],name:string,owner:string,text='',path='ARCHITECTURE.md')=>
    graph.nodes.push({id,type,name,owner,text,path});
  add('project','Project','Storefront','');
  add('payments','Area','Payments','project');
  add('orders','Area','Orders','project');
  add('PAY-003','Invariant','PAY-003','payments','The sum of refunds must never exceed the captured amount.','docs/invariants/payments.md');
  add('decision','Decision','Delayed capture','payments');
  add('engine','Component','Refund engine','payments');
  add('test','Check','Refund test','payments');
  add('lean','Proof','RefundBound','payments');
  add('checkout','Component','Checkout','orders');
  add('return','Journey','Return order','orders');
  graph.edges=[
    {from:'decision',to:'PAY-003',kind:'motivates'},{from:'PAY-003',to:'engine',kind:'constrains'},
    {from:'test',to:'PAY-003',kind:'tests'},{from:'lean',to:'PAY-003',kind:'formalizes'},
    {from:'return',to:'checkout',kind:'exercises'},{from:'checkout',to:'engine',kind:'depends-on'},
  ];
  return graph;
}
test('knowledge graph links a decision to an invariant, exposes every lens and scales to a phone',async t=>{
  const reason=skip();if(reason)return t.skip(String(reason));
  const graph=committedExample(t),id='fixture-toolkit',errors:string[]=[];
  const snapshot={...states['phone-run']!,knowledge:{[id]:{...graph,target:'main',evidence:{'PAY-003':[
    {name:'PAY-003 Refund test',result:'passed',on:'#42'},{name:'PAY-003 RefundBound',result:'passed',on:'#42'},
  ]}}}};
  const page=await open('phone-run',{snapshot,width:1440,errors,path:'/projects?project='+id});
  t.after(()=>page.close());
  const knowledgeLink=page.getByRole('link',{name:'Knowledge',exact:true});
  await knowledgeLink.click();
  await page.getByRole('button',{name:'PAY-003',exact:true}).first().waitFor();
  await page.getByRole('link',{name:'Projects',exact:true}).click();
  await page.getByRole('link',{name:'Project details',exact:true}).click();
  await knowledgeLink.click();
  assert.equal(new URL(page.url()).searchParams.get('project'),id);
  await page.getByRole('button',{name:'PAY-003',exact:true}).first().click();
  assert.match(await page.locator('aside').innerText(),/captured amount/);
  await shot(page,'knowledge');
  assert.doesNotMatch(await page.locator('aside').innerText(),/Constrains: /);
  assert.match(await page.locator('aside').innerText(),/Test and Lean check passed/);
  assert.equal(await page.locator('#map .passed').count(),2);
  assert.equal(await page.locator('#map button.area').count(),2);
  assert.equal(await page.locator('#map svg .link').count(),6);
  assert.equal(await page.locator('#map .edge-label').count(),4);
  assert.match(await page.locator('aside').innerText(),/← motivates Delayed capture/);
  assert.match(await page.locator('aside').innerText(),/← formalizes RefundBound/);
  const frames=await page.locator('#map svg rect.region').evaluateAll(rects=>rects.map(r=>r.getBoundingClientRect()));
  assert.ok(frames[0]!.height>frames[1]!.height);
  assert.ok(frames[0]!.width>2*frames[1]!.width);
  await page.setViewportSize({width:1240,height:680});
  await page.evaluate(()=>document.fonts.ready.then(()=>true));
  await shot(page,'knowledge-reference');
  // The approved picture names all four relationships of the selected rule at this size too.
  assert.equal(await page.locator('#map .edge-label').count(),4);
  const proof=page.locator('#map button[aria-label$="RefundBound"] i');
  const blue='rgb(98, 167, 255)';
  assert.equal(await styleOf(proof,'color'),blue);
  assert.match(await proof.locator('xpath=../..').innerText(),/RefundBound\s+Lean proof/);
  await page.setViewportSize({width:1440,height:900});
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('aside').isVisible(),false);
  assert.equal(await page.locator(':focus').getAttribute('aria-label'),'PAY-003');
  await page.keyboard.press('Enter');
  await page.locator('aside').waitFor();
  await page.locator('aside').getByText('Delayed capture',{exact:true}).click();
  assert.match(await page.locator('aside').innerText(),/Decision/);
  // The selected item keeps the colour of its kind and gets a white ring, a colour that no kind has.
  const chosen=page.locator('#map button[aria-pressed=true]:not(.area)');
  assert.equal(await chosen.getAttribute('aria-label'),'Delayed capture');
  assert.deepEqual(await chosen.evaluate(el=>{
    const ring=getComputedStyle(el.querySelector('b')!);
    return [ring.borderTopColor,getComputedStyle(el.querySelector('i')!).color,ring.boxShadow.includes('rgb(255, 255, 255) 0px 0px 0px 6px')];
  }),['rgb(185, 166, 225)','rgb(185, 166, 225)',true]);
  await proof.click();
  assert.match(await page.locator('aside').innerText(),/^Close\s+Lean proof\s+PAY-003 RefundBound/);
  for(const name of ['Decisions','Assurance','Impact','Health','Structure'])
    await page.getByRole('button',{name,exact:true}).click();
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('searchbox').fill('no such words');
  await page.getByText('No matching items.').waitFor();
  await page.getByRole('searchbox').fill('PAY-003');
  assert.equal(await page.locator('#map button',{hasText:'engine'}).count(),0);
  await page.getByRole('button',{name:'PAY-003',exact:true}).first().click();
  await shot(page,'knowledge-phone');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
});

test('search locates a node in 24 areas and 288 components',async t=>{
  const reason=skip();if(reason)return t.skip(String(reason));
  const graph=example(),id='fixture-toolkit';
  graph.findings.push({id:'Module 23-11',level:'review',message:'Repeated rule from docs/invariants/global.md at docs/sample.md:2',
    comparison:{rule:'Reject negative amounts.',passage:'Reject negative values. <img src=x>'}});
  for(let i=0;i<24;i++){
    const area='area-'+i;
    graph.nodes.push({id:area,type:'Area',owner:'project',name:area,path:'ARCHITECTURE.md',text:''});
    for(let j=0;j<12;j++){
      const name='Module '+i+'-'+j;
      graph.nodes.push({id:name,type:'Component',owner:area,name,path:'ARCHITECTURE.md',text:'<img src=x>'});
      if(j)graph.edges.push({from:name,to:'Module '+i+'-'+(j-1),kind:'depends-on'});
    }
  }
  const snapshot={...states['phone-run']!,knowledge:{[id]:graph}};
  const page=await open('phone-run',{snapshot,width:1440});
  t.after(()=>page.close());
  await page.goto(new URL('/knowledge?project='+id,page.url()).href);
  await page.getByRole('button',{name:'Module 23-11'}).waitFor();
  await page.getByRole('searchbox').fill('Module 23-11');
  await page.getByRole('button',{name:'Module 23-10'}).waitFor({state:'detached'});
  await page.getByRole('button',{name:'Module 23-11'}).click();
  await page.getByText('Compare passages',{exact:true}).click();
  assert.match(await page.locator('aside').innerText(),/Reject negative amounts\./);
  assert.match(await page.locator('aside').innerText(),/Reject negative values\. <img src=x>/);
  assert.equal(await page.locator('aside img').count(),0);
  assert.match(await page.locator('aside').innerText(),/Module 23-10/);
});

test('rearrange an area with drag or keyboard, persist locally and reset',async t=>{
  const reason=skip();if(reason)return t.skip(String(reason));
  const id='fixture-toolkit',snapshot={...states['phone-run']!,knowledge:{[id]:example()}};
  const page=await open('phone-run',{snapshot,width:1440});
  t.after(()=>page.close());
  await page.goto(new URL('/knowledge?project='+id,page.url()).href);
  const a=page.getByRole('button',{name:'Checkout',exact:true});
  const b=page.getByRole('button',{name:'Return order',exact:true});
  const top=await a.evaluate(el=>el.style.top),bottom=await b.evaluate(el=>el.style.top);
  assert.notEqual(top,bottom);
  await a.dragTo(b);
  assert.equal(await a.evaluate(el=>el.style.top),bottom);
  await page.reload();
  assert.equal(await a.evaluate(el=>el.style.top),bottom);
  await a.press('Shift+ArrowUp');
  assert.equal(await a.evaluate(el=>el.style.top),top);
  await a.press('Shift+ArrowDown');
  await page.getByRole('button',{name:'Reset layout'}).click();
  assert.equal(await a.evaluate(el=>el.style.top),top);
});

test('ticket Evidence opens Impact with its original key and requires owner access',async t=>{
  const reason=skip();if(reason)return t.skip(String(reason));
  const graph=example(),id='fixture-toolkit';
  graph.plannedPaths=['orders.ts'];
  graph.nodes.find(n=>n.id==='PAY-003')!.planned=true;
  const snapshot={...structuredClone(states['phone-run']!),knowledge:{[id]:graph}};
  const goal=snapshot.running.find(g=>g.id==='phone-run')!;
  goal.outcomes=goal.outcomes.slice(0,1);
  goal.outcomes[0]!.knowledge={paths:graph.plannedPaths};
  const page=await open('phone-run',{snapshot,width:1440});
  t.after(()=>page.close());
  await page.locator('[data-desk-row="phone-run"] button').first().click();
  const body=page.locator('#sheet-body');
  await body.getByRole('tab',{name:'Evidence'}).click();
  await body.getByRole('link',{name:'Knowledge impact'}).click();
  await page.getByRole('button',{name:'PAY-003',exact:true}).click();
  assert.equal(new URL(page.url()).searchParams.get('ticket'),'#101');
  assert.equal(await page.locator('#map .passed').count(),0);
  assert.match(await page.locator('aside').innerText(),/Inferred from planned paths/);
  assert.match(await page.locator('#revision').innerText(),/Diff unavailable/);
  const response=await page.evaluate(async()=>{
    const result=await fetch('/api/knowledge?project=fixture-toolkit',{credentials:'omit'});
    return {status:result.status,body:await result.text()};
  });
  assert.equal(response.status,401);
  assert.doesNotMatch(response.body,/PAY-003/);
});

test('each view arranges the same items for its own question, also when an area is crowded',async t=>{
  const reason=skip();if(reason)return t.skip(String(reason));
  const graph=example(),id='fixture-toolkit';
  const add=(id:string,type:Graph['nodes'][number]['type'],name:string,extra:object={})=>graph.nodes.push({id,type,name,owner:'payments',path:'ARCHITECTURE.md',text:'**'+id+'** Text.',...extra});
  add('ADR-0001','Decision','First way',{historical:true});
  add('ADR-0002','Decision','Second way');
  graph.edges.push({from:'ADR-0002',to:'ADR-0001',kind:'supersedes'},{from:'ADR-0002',to:'engine',kind:'references'});
  graph.nodes.find(n=>n.id==='PAY-003')!.verification='named';
  add('PAY-010','Invariant','PAY-010',{verification:'named'});
  add('PAY-011','Invariant','PAY-011',{verification:'review'});
  add('PAY-012','Invariant','PAY-012');
  for(let i=20;i<60;i++)add('PAY-0'+i,'Invariant','PAY-0'+i,{verification:'named'});
  graph.findings.push({id:'PAY-012',level:'warn',message:'No check linked.'},{id:'engine',level:'block',message:'Broken link'});
  const evidence={'PAY-003':[{name:'Refund test',result:'passed',on:'#42'},{name:'RefundBound',result:'failed',on:'#42'}]};
  const snapshot={...states['phone-run']!,knowledge:{[id]:{...graph,evidence}}};
  const page=await open('phone-run',{snapshot,width:1440});
  t.after(()=>page.close());
  await page.goto(new URL('/knowledge?project='+id,page.url()).href);
  await page.locator('#map button').first().waitFor();
  const view=(name:string)=>page.getByRole('button',{name,exact:true}).click();
  const at=(node:string)=>page.locator(`#map button[data-id="${node}"]`).evaluate(el=>({x:parseFloat(el.style.left),y:parseFloat(el.style.top)}));
  const titles=()=>page.locator('#map strong.area').allInnerTexts();

  // Crowded: sorted, and no two items share a place.
  const places=await page.locator('#map button:not(.area)').evaluateAll(all=>all.map(el=>(el as HTMLElement).style.left+(el as HTMLElement).style.top));
  assert.equal(new Set(places).size,places.length);
  const [a,b]=[await at('PAY-020'),await at('PAY-021')];
  assert.ok(b.y>a.y||b.x>a.x);
  // A plain reference shows only once one of its ends has the focus.
  const reference=()=>page.locator('#map svg .link').evaluateAll(all=>all.filter(el=>(el as SVGElement).style.opacity==='0').length);
  assert.equal(await reference(),1);
  await page.locator('#map button[data-id="ADR-0002"]').hover();
  assert.equal(await reference(),0);

  await view('Decisions');
  const [current,replaced,shaped]=[await at('ADR-0002'),await at('ADR-0001'),await at('engine')];
  assert.ok(replaced.y>current.y&&replaced.x===current.x&&shaped.x>current.x);
  assert.equal(await page.locator('#map button[data-id="PAY-020"]').count(),0);

  await view('Assurance');
  assert.deepEqual(await titles(),['Check failed','Nothing linked','Check named in the rule','Left to review']);
  assert.ok((await at('test')).x>(await at('PAY-003')).x);
  // The panel never says that a check is missing beside one that failed.
  const says=async(id:string)=>{await page.locator(`#map button[data-id="${id}"]`).click();return page.locator('aside').innerText();};
  assert.doesNotMatch(await says('PAY-003'),/No configured check|leaves this to the reviewer/);
  assert.match(await says('PAY-010'),/No configured check is linked/);
  assert.match(await says('PAY-011'),/leaves this to the reviewer/);
  await page.keyboard.press('Escape');

  await view('Health');
  assert.deepEqual(await page.locator('#map button:not(.area) small').allInnerTexts(),['To fix','Gap']);

  // Impact follows a chain without leaving the view, and the selection survives a change of view.
  await view('Structure');
  await page.locator('#map button[data-id="PAY-003"]').click();
  await view('Impact');
  assert.deepEqual(await titles(),['Around PAY-003']);
  const [cause,center,effect]=[await at('decision'),await at('PAY-003'),await at('engine')];
  assert.ok(cause.x<center.x&&center.x<effect.x);
  await page.locator('aside .relation',{hasText:'Refund engine'}).click();
  assert.deepEqual(await titles(),['Around Refund engine']);
  await page.locator('#map button[data-id="checkout"]').waitFor();

  // Commits are compared from the controls, without a browser prompt.
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Compare commits'}).click();
  await page.getByLabel('Compared with').fill('abc1234');
  await page.getByRole('button',{name:'Compare',exact:true}).click();
  await page.waitForURL(/base=abc1234/);
});

test('no line runs through an item it does not belong to in a small area',async t=>{
  const reason=skip();if(reason)return t.skip(String(reason));
  const id='fixture-toolkit',graph:Graph={commit:'a'.repeat(40),edges:[],findings:[],nodes:[]};
  const add=(id:string,type:Graph['nodes'][number]['type'],owner='ledger')=>graph.nodes.push({id,type,name:id,owner,path:'ARCHITECTURE.md',text:''});
  add('project','Project','');add('ledger','Area','project');
  for(const [id,type] of [['d1','Decision'],['c1','Component'],['c2','Component'],['c3','Component'],['r1','Invariant'],['r2','Invariant'],['r3','Invariant']] as const)add(id,type);
  graph.edges=[['d1','r1'],['d1','c2'],['c1','c3'],['r2','r3'],['c1','r3'],['r1','c1']].map(([from,to])=>({from:from!,to:to!,kind:'depends-on'}));
  const snapshot={...states['phone-run']!,knowledge:{[id]:graph}};
  const page=await open('phone-run',{snapshot,width:1440});
  t.after(()=>page.close());
  await page.goto(new URL('/knowledge?project='+id,page.url()).href);
  await page.locator('#map button').first().waitFor();
  const crossed=await page.evaluate(()=>{
    const rings=[...document.querySelectorAll('#map button:not(.area) b')].map(b=>{const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,r:r.width/2};});
    return [...document.querySelectorAll('#map svg .link')].flatMap(el=>{
      const line=el as SVGPathElement,m=line.getScreenCTM()!,length=line.getTotalLength();
      const on=Array.from({length:101},(_,i)=>line.getPointAtLength(length*i/100).matrixTransform(m));
      return rings.filter(o=>on.some(p=>Math.hypot(p.x-o.x,p.y-o.y)<o.r-1));
    }).length;
  });
  assert.equal(crossed,0);
});

test('every line names its relationship without covering a name, and the phone shows the map with the reader',async t=>{
  const reason=skip();if(reason)return t.skip(String(reason));
  const id='fixture-toolkit',snapshot={...states['phone-run']!,knowledge:{[id]:example()}};
  const page=await open('phone-run',{snapshot,width:390,height:844});
  t.after(()=>page.close());
  await page.goto(new URL('/knowledge?project='+id,page.url()).href);
  await page.locator('#map button').first().waitFor();
  const said=()=>page.locator('#map .edge-label').allTextContents().then(all=>all.sort());
  assert.deepEqual(await said(),['constrains','depends-on','exercises','formalizes','motivates','tests']);
  const covered=()=>page.evaluate(()=>{
    const boxes=(all:string)=>[...document.querySelectorAll(all)].map(el=>el.getBoundingClientRect());
    const names=boxes('#map button:not(.area) em'),labels=boxes('#map .edge-label rect');
    const over=(a:DOMRect,b:DOMRect)=>a.left<b.right-2&&a.right>b.left+2&&a.top<b.bottom-2&&a.bottom>b.top+2;
    return labels.filter((a,i)=>names.some(b=>over(a,b))||labels.some((b,j)=>j>i&&over(a,b))).length;
  });
  assert.equal(await covered(),0);
  await page.locator('#map button[data-id="PAY-003"]').click();
  assert.deepEqual(await said(),['constrains','formalizes','motivates','tests']);
  assert.equal(await covered(),0);
  const [map,reader]=[await page.locator('#panel').boundingBox(),await page.locator('aside').boundingBox()];
  assert.ok(map!.height>250&&reader!.y>=map!.y+map!.height);
  assert.ok(await page.locator('#map button[data-id="PAY-003"]').evaluate(el=>{const at=el.getBoundingClientRect(),box=document.querySelector('#scroll')!.getBoundingClientRect();return at.top>=box.top&&at.bottom<=box.bottom;}));
});

test('the map zooms from the whole project to one item with fingers, wheel and buttons',async t=>{
  const reason=skip();if(reason)return t.skip(String(reason));
  const id='fixture-toolkit',graph=example();
  for(let i=0;i<8;i++){
    graph.nodes.push({id:'area-'+i,type:'Area',owner:'project',name:'Area '+i,path:'ARCHITECTURE.md',text:''});
    for(let j=0;j<5;j++)graph.nodes.push({id:`m-${i}-${j}`,type:'Component',owner:'area-'+i,name:`Module ${i}-${j}`,path:'ARCHITECTURE.md',text:''});
  }
  const snapshot={...states['phone-run']!,knowledge:{[id]:graph}};
  const page=await open('phone-run',{snapshot,width:390,height:844});
  t.after(()=>page.close());
  await page.goto(new URL('/knowledge?project='+id,page.url()).href);
  await page.locator('#map button').first().waitFor();
  const scale=()=>page.locator('#map').evaluate(el=>new DOMMatrix(getComputedStyle(el).transform).a);
  const until=(low:number,high:number)=>page.waitForFunction(([low,high])=>{const s=new DOMMatrix(getComputedStyle(document.querySelector('#map')!).transform).a;return s>low!&&s<high!;},[low,high]);
  const inside=(selector:string)=>page.locator(selector).evaluateAll(all=>{const box=document.querySelector('#scroll')!.getBoundingClientRect();return all.every(el=>{const at=el.getBoundingClientRect();return at.left>=box.left&&at.right<=box.right&&at.top>=box.top&&at.bottom<=box.bottom;});});
  // It opens at the size of the page's own text. Fit shows the whole project, where every item keeps its mark and a name one can read.
  const reading=await scale();
  assert.ok(reading>=.8);
  await page.getByRole('button',{name:'Fit',exact:true}).click();
  await until(.1,.5);
  await page.waitForTimeout(500);
  const first=await scale();
  assert.ok(await inside('#map button.area'));
  const item=page.locator('#map button[data-id="m-3-1"]');
  assert.equal(await styleOf(item.locator('span'),'opacity'),'1');
  assert.ok(await item.locator('em').evaluate(el=>el.getBoundingClientRect().height)>=7);
  assert.equal(await styleOf(item.locator('b'),'background-color'),'rgb(23, 25, 34)');
  assert.equal(await item.locator('i').isVisible(),true);
  // Two fingers zoom in on the spot between them.
  const pinch=(from:number,to:number)=>page.evaluate(([from,to])=>{
    const stage=document.querySelector('#scroll')!,box=stage.getBoundingClientRect(),x=box.x+box.width/2,y=box.y+box.height/2;
    const send=(type:string,id:number,at:number)=>stage.dispatchEvent(new PointerEvent(type,{pointerId:id,pointerType:'touch',clientX:x+at,clientY:y,bubbles:true}));
    send('pointerdown',1,-from!);send('pointerdown',2,from!);
    for(let i=1;i<=8;i++){const at=from!+(to!-from!)*i/8;send('pointermove',1,-at);send('pointermove',2,at);}
    send('pointerup',1,-to!);send('pointerup',2,to!);
  },[from,to]);
  await pinch(30,120);
  await until(first*3.4,first*4.6);
  await pinch(120,30);
  await until(first*.8,first*1.2);
  // A tap on an area flies in until its items can be read, and Fit goes back.
  await page.locator('#map button[data-id="area-3"]').click();
  await until(.75,1.6);
  assert.equal(await page.locator('aside').isVisible(),false);
  await page.waitForTimeout(400);
  assert.equal(await styleOf(page.locator('#map button[data-id="m-3-1"] span'),'opacity'),'1');
  // A drag moves the map and selects nothing.
  const before=await page.locator('#map button[data-id="m-3-1"]').boundingBox();
  await page.mouse.move(200,420);await page.mouse.down();await page.mouse.move(200,380,{steps:4});await page.mouse.move(200,360);await page.waitForTimeout(120);await page.mouse.up();
  assert.equal(await page.locator('aside').isVisible(),false);
  assert.ok((await page.locator('#map button[data-id="m-3-1"]').boundingBox())!.y<before!.y-20);
  await page.getByRole('button',{name:'Fit',exact:true}).click();
  await until(first*.95,first*1.05);
  await page.getByRole('button',{name:'Zoom in'}).click();
  await until(first*1.2,first*1.5);
});

test('selecting, searching and resizing keep the arrangement and the view, also when many items are linked',async t=>{
  const reason=skip();if(reason)return t.skip(String(reason));
  const id='fixture-toolkit',graph:Graph={commit:'a'.repeat(40),edges:[],findings:[],nodes:[]};
  graph.nodes.push({id:'project',type:'Project',owner:'',name:'Shop',path:'README.md',text:''});
  for(let i=0;i<20;i++){
    graph.nodes.push({id:'area-'+i,type:'Area',owner:'project',name:'Area '+i,path:'ARCHITECTURE.md',text:''});
    for(let j=0;j<12;j++){
      graph.nodes.push({id:`m-${i}-${j}`,type:'Component',owner:'area-'+i,name:`Module ${i}-${j}`,path:'ARCHITECTURE.md',text:''});
      for(const k of [1,2,3,5])graph.edges.push({from:`m-${i}-${j}`,to:`m-${i}-${(j+k)%12}`,kind:'depends-on'});
    }
  }
  const snapshot={...states['phone-run']!,knowledge:{[id]:graph}};
  const page=await open('phone-run',{snapshot,width:1440});
  t.after(()=>page.close());
  await page.goto(new URL('/knowledge?project='+id,page.url()).href);
  await page.locator('#map button').first().waitFor();
  const places=()=>page.locator('#map button:not(.area)').evaluateAll(all=>Object.fromEntries(all.map(el=>[(el as HTMLElement).dataset.id!,(el as HTMLElement).style.left+' '+(el as HTMLElement).style.top])));
  const before=await places();
  // The search for a readable arrangement is bounded, and a selection does not repeat it.
  const spent=await page.evaluate(()=>{const from=performance.now();document.querySelector<HTMLElement>('#map button[data-id="m-0-0"]')!.click();return performance.now()-from;});
  assert.ok(spent<1000,spent+' ms');
  assert.deepEqual(await places(),before);
  await page.keyboard.press('Escape');
  // A swap moves the two items and nothing else.
  await page.locator('#map button[data-id="m-0-0"]').press('Shift+ArrowRight');
  const after=await places();
  assert.equal(Object.keys(before).filter(key=>before[key]!==after[key]).length,2);
  // A phone's address bar changes the height of the page over and over.
  await page.getByRole('button',{name:'Zoom in'}).click();
  await page.waitForTimeout(700);
  const at=()=>page.locator('#map').evaluate(el=>getComputedStyle(el).transform.split(',')[0]);
  const zoomed=await at();
  await page.setViewportSize({width:1440,height:840});
  await page.waitForTimeout(300);
  assert.equal(await at(),zoomed);
  // The whole project stays whole.
  await page.getByRole('button',{name:'Fit',exact:true}).click();
  await page.waitForTimeout(700);
  await page.setViewportSize({width:1440,height:800});
  await page.waitForTimeout(300);
  assert.ok(await page.locator('#map svg rect.region').evaluateAll(all=>{const box=document.querySelector('#scroll')!.getBoundingClientRect();return all.every(el=>el.getBoundingClientRect().bottom<=box.bottom+1);}));
  // A view with nothing in it leaves no trace in the next one.
  await page.getByRole('button',{name:'Zoom in'}).click();
  await page.locator('#map button[data-id="m-0-0"]').press('Enter');
  await page.getByRole('button',{name:'Health',exact:true}).click();
  await page.getByText('No matching findings.').waitFor();
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Structure',exact:true}).click();
  await page.waitForTimeout(300);
  assert.ok(await page.locator('#map svg rect.region').first().evaluate(el=>{const at=el.getBoundingClientRect(),box=document.querySelector('#scroll')!.getBoundingClientRect();return at.left-box.left>=0&&at.left-box.left<200;}));
});

test('files show in a box of their own on request, and a Lean check never stands beside its own proof',async t=>{
  const reason=skip();if(reason)return t.skip(String(reason));
  const id='fixture-toolkit',snapshot={...states['phone-run']!,knowledge:{[id]:committedExample(t,{name:'PAY-003 Random refunds',kind:'property',executable:'test'})}};
  const page=await open('phone-run',{snapshot,width:390,height:844});
  t.after(()=>page.close());
  await page.goto(new URL('/knowledge?project='+id,page.url()).href);
  await page.locator('#map button').first().waitFor();
  const places=()=>page.locator('#map button:not(.area)').evaluateAll(all=>Object.fromEntries(all.map(el=>[(el as HTMLElement).getAttribute('aria-label')!,(el as HTMLElement).style.left+' '+(el as HTMLElement).style.top])));
  const before=await places();
  assert.equal(Object.keys(before).filter(name=>name==='PAY-003 RefundBound').length,1);
  await page.getByRole('button',{name:'Show files'}).click();
  assert.equal(await page.locator('#map strong.area').innerText(),'Files');
  const after=await places(),files=Object.keys(after).filter(name=>!before[name]);
  assert.deepEqual(files.sort(),['ARCHITECTURE','Payments','journeys']);
  assert.equal(await page.locator('#map button[data-id^="check:"]').count(),2);
  // A long name without spaces breaks between its words only.
  assert.equal(await page.locator('#map button[data-id="proof:PAY-003 RefundBound"] em').innerHTML(),'Refund<wbr>Bound');
  assert.match(await page.locator('#map button[data-id="check:PAY-003 Random refunds"]').innerText(),/Random refunds\s+Property test/);
  const marks=await page.locator('#map button[data-id^="check:"]').evaluateAll(all=>all.map(item=>[(item as HTMLElement).dataset.id,(item as HTMLElement).style.getPropertyValue('--node'),item.querySelector('b path')?.getAttribute('d')]));
  const random=marks.find(([id])=>id==='check:PAY-003 Random refunds')!,others=marks.filter(item=>item!==random);
  assert.ok(others.length&&others.every(item=>item[1]!==random[1]&&item[2]!==random[2]),'A property test has its own mark: '+JSON.stringify(marks));
  for(const name of Object.keys(before))assert.equal(after[name],before[name]);
  assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'Hide files');
  await page.getByRole('button',{name:'Hide files'}).click();
  assert.deepEqual(await places(),before);
  // Another view has no use for them.
  await page.getByRole('button',{name:'Decisions',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'Show files'}).isVisible(),false);
  await page.getByRole('button',{name:'Structure',exact:true}).click();
  // After a tap and Close every line reads as before.
  const dim=()=>page.locator('#map svg .link').evaluateAll(all=>all.map(el=>(el as SVGElement).style.opacity).join());
  const calm=await dim();
  await page.locator('#map button[data-id="PAY-003"]').click();
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.mouse.move(2,2);
  assert.equal(await dim(),calm);
});
