import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Locator,Page} from 'playwright-core';
import {readProjectTrackerQueue} from '../src/dashboard/dashboard-tracker.ts';
import {ticketLink} from '../src/dashboard/dashboard-data.ts';
import type {DashboardView} from '../src/dashboard/dashboard-model.ts';
import {FactoryStore} from '../src/store.ts';
import {fakeTrackerTools} from './fake-tracker.ts';
import {base,browser,detail,directory,fixture,nextDashboardPoll,offersInChat,open,openNeed,overflow,shot,signIn,skip,states,tab,use} from './dashboard-browser-fixture.ts';
import {dot,graphIn,phoneView,rested} from './dashboard-graph-fixture.ts';

test('the project graph shows the read-only tracker queue, reconciles retained states and survives a failed read',async t=>{
  if(skip())return t.skip(skip() as string);
  const fixture=states['split-graph']!;
  const goal=fixture.running.find(item=>item.id==='g7')!;
  const project={id:goal.project,repo:directory,target:'main',checks:[],tracker:{type:'github' as const,repo:'acme/widgets'}};
  const store=new FactoryStore(join(directory,'factory.sqlite'));
  try{store.registerProject(project);}finally{store.close();}
  const url=(id:string)=>'https://github.com/acme/widgets/issues/'+id;
  // #43 asks the owner in this state; it is left out here, and so is its question.
  const current={...goal,needsYou:false,need:undefined,needs:undefined,outcomes:goal.outcomes.filter(item=>['base','registry','feed'].includes(item.key)).map(outcome=>{
    const id=outcome.ticket!.label.slice(1);
    return {...outcome,ticket:{...outcome.ticket!,...ticketLink({title:outcome.title,intake:goal.id,outcome:outcome.key,
      ticket:{tracker:'github',id,url:url(id)}})!}};
  })};
  const repair=current.outcomes.find(item=>item.key==='registry')!;
  const previous={...current,id:'old-repair',active:false,startedAt:'2026-01-01T10:00:00Z',outcomes:[
    {...repair,state:'delivered' as const,phase:'delivered' as const,ticket:{...repair.ticket,closed:true}},
  ]};
  const snapshot={...fixture,running:[current],history:[previous],recent:[],needsYou:[],drafts:[],
    projects:fixture.projects.filter(item=>item.id===project.id)};
  const fake=fakeTrackerTools(directory),rows=join(directory,'project-issues.json');
  const row=(id:string,title:string,body='',labels:string[]=[])=>({html_url:url(id),title,body,labels});
  writeFileSync(rows,JSON.stringify([
    row('41','Registry adapter','Depends on #42'),row('42','Feed rates reopened','Depends on #41'),
    row('70','Publish the release notes'),row('89','Prepare deployment','Queue position 1\nDepends on #41'),
    row('81','Update the data model','Depends on #89\nDepends on #999',['P1']),
  ]));
  for(const [width,height] of [[1440,1000],[390,844]] as const){
    let fail=false;
    const page=await open('split-graph',{snapshot,width,height,trackerQueue:id=>
      readProjectTrackerQueue(directory,id,{...fake.env,FAKE_GH_OPEN_ISSUES_FILE:rows,
        ...(fail?{FAKE_TRACKER_FAIL:'fixture unavailable'}:{})})});
    const pageError=new Promise<never>((_,reject)=>page.on('pageerror',reject));
    try{
      await page.context().route('https://github.com/acme/widgets/issues/*',route=>route.fulfill({body:'Fake tracker issue'}));
      await Promise.race([tab(page,'Projects'),pageError]);
      const graph=graphIn(page), line=graph.getByRole('button',{name:'4 tickets queued in the tracker'});
      await line.waitFor();
      assert.deepEqual(await counted(graph),['1 Repairing','4 Queued','1 Delivered'],'#42 is open again in the tracker');
      assert.match(await dot(graph,'#41').getAttribute('aria-label')??'',/^#41 Registry adapter.*, Repairing, .*from the goal Deliver the Stage 2/);
      await line.click();
      const card=graph.getByRole('region',{name:/queued in the tracker$/}), items=card.locator('.map-item');
      assert.deepEqual(await items.evaluateAll(nodes=>nodes.map(node=>(node as HTMLElement).dataset.item)),['#81','#89','#42','#70'],'the tracker\'s order: priority, position, number');
      assert.match(await items.first().innerText(),/#81 Update the data model · after #89$/m,'an unknown ticket is no wait');
      assert.match(await items.nth(2).innerText(),/#42 Feed rates.* · Open again, after #41$/m);
      assert.equal(await overflow(page),0);
      await shot(page,'project-tracker-queue-'+width);
      const link=card.getByRole('link',{name:/^#81 Update the data model/});
      assert.equal(await link.getAttribute('href'),url('81'));
      const [issue]=await Promise.all([page.waitForEvent('popup'),link.click()]);
      assert.equal(issue.url(),url('81'));
      await issue.close();
      assert.equal(await page.locator('#sheet').isVisible(),false);
      fail=true;
      await page.clock.fastForward(32_000);
      await graph.getByText('Could not read the tracker queue. Showing retained work.').waitFor();
      assert.equal(await line.count(),0);
      assert.equal(await card.count(),0,'the list of a queue that is gone closes');
      assert.deepEqual(await counted(graph),['1 Repairing','2 Delivered']);
    }finally{await page.close();}
  }
  assert.ok(fake.calls().length>=4);
  assert.ok(fake.calls().every(({args,stdin})=>args[0]==='api'&&args.includes('GET')&&!stdin));
});

test('the tracker queue\'s list shows each item\'s description and that somebody else already works on it',async t=>{
  if(skip())return t.skip(skip() as string);
  const item=(id:string,title:string,more={})=>({identity:'github:acme/widgets#'+id,label:'#'+id,title,url:'https://github.com/acme/widgets/issues/'+id,dependencies:[],...more});
  const trackerQueue={issues:[item('81','Update the data model',{summary:'Orders need a currency beside each amount.',inProgressElsewhere:true}),
    item('70','Publish the release notes')]};
  for(const width of [390,1440]){
    const page=await open('split-graph',{width,mobile:width===390,path:'/projects?project=fixture-toolkit',trackerQueue});
    try{
      const graph=graphIn(page);
      await graph.getByRole('button',{name:'2 tickets queued in the tracker'}).click();
      const items=graph.locator('.map-item');
      const [first,second]=[await items.nth(0).innerText(),await items.nth(1).innerText()];
      assert.match(first,/#81 Update the data model · In progress elsewhere\s*\n\s*Orders need a currency beside each amount\./);
      assert.doesNotMatch(second,/elsewhere|\n/);
      assert.equal(await overflow(page),0);
    }finally{await page.close();}
  }
});

test('the row of project tabs shows the chosen project after a load and a turn, and stays where the reader scrolled it',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=structuredClone(states.idle!);
  snapshot.projects=Array.from({length:12},(_,index)=>({...states['split-graph']!.projects[0]!,id:'team-'+(index+1),name:'Team project '+(index+1)}));
  const page=await open('idle',{snapshot,width:390,height:844,mobile:true,path:'/projects?project=team-12'});
  try{
    const row=page.getByRole('navigation',{name:'Projects',exact:true}), current=row.locator('[aria-current]');
    const inSight=()=>current.evaluate(tab=>{const box=tab.getBoundingClientRect(),row=tab.parentElement!.getBoundingClientRect();return box.left>=row.left-1&&box.right<=row.right+1;});
    await current.waitFor();
    assert.equal(await inSight(),true,'after the load');
    await row.evaluate(element=>{element.scrollLeft=0;});
    // An update that draws the head again leaves the row alone.
    snapshot.projects[0]!.name='Renamed project';
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    await row.getByRole('button',{name:'Renamed project'}).waitFor();
    assert.equal(await row.evaluate(element=>element.scrollLeft),0);
    await page.setViewportSize({width:320,height:640});
    await page.waitForFunction(()=>document.querySelector('.desk-project-tabs')!.scrollLeft>0);
    assert.equal(await inSight(),true,'after a turn');
  }finally{await page.close();}
});

test('on a phone on its side a ticket\'s name ends where something stands beside it, not at the next column',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open('split-graph',{width:844,height:390,mobile:true,path:'/projects?project=fixture-toolkit'});
  try{
    const graph=graphIn(page);
    await dot(graph,'#43').waitFor();
    await rested(graph);
    const nodes=await graph.locator('.map-ticket').evaluateAll(items=>items.filter(item=>item.querySelector('.map-name')).map(item=>{
      const {left,right,top}=item.getBoundingClientRect();
      return {key:(item as HTMLElement).dataset.node!,left,right,top,zoom:(right-left)/(item as HTMLElement).offsetWidth};
    }));
    const of=(key:string)=>nodes.find(node=>node.key===key)!;
    // Nothing stands on the row of #43 in the next column, where #45 is one row below: its name runs on past that column.
    assert.ok(of('#43').right>of('#45').left,JSON.stringify([of('#43'),of('#45')]));
    // A name never reaches the dot of a ticket on its row; the dot stands left of that ticket's own name.
    for(const name of nodes)for(const other of nodes)
      if(other.left>name.left+1&&Math.abs(other.top-name.top)<14*name.zoom)assert.ok(name.right<=other.left-15*name.zoom,name.key+' reaches '+other.key);
  }finally{await page.close();}
});

/** The project graph on the Projects page, one of its tickets, and the counts over it. */
const counted = (graph:Locator) => graph.locator('.map-counts button').evaluateAll(items=>items.map(item=>(item as HTMLElement).innerText.replace(/\s+/g,' ').trim()));
/** Several open requests of eight tickets each: more than a phone can name at once. Request n has the tickets 40+100(n-1) and up; only the listed ones need the owner. */
function crowded(count:number,urgent?:number[]) {
  const snapshot = structuredClone(states['split-graph']!), request = snapshot.running.find(goal=>goal.id==='g7')!;
  snapshot.running = Array.from({length:count},(_,index)=>{
    const copy = structuredClone(request);
    Object.assign(copy,{id:'crowd'+index,title:'Request number '+(index+1)});
    for (const outcome of copy.outcomes) {
      if (urgent && !urgent.includes(index+1) && ['blocked','needs-owner'].includes(outcome.phase!)) Object.assign(outcome,{state:'running',phase:'running',step:'Developer working',need:undefined});
      if (outcome.ticket) {const label = '#'+(Number(outcome.ticket.label.slice(1))+index*100);Object.assign(outcome.ticket,{label,url:'https://example.test/'+label.slice(1)});}
    }
    return urgent && !urgent.includes(index+1) ? {...copy,need:undefined,needs:undefined,needsYou:false} : copy;
  });
  if (urgent) snapshot.needsYou = [];
  return snapshot;
}
const hiddenArrows = (graph:Locator) => graph.evaluate(root=>{
  const nodes = [...root.querySelectorAll('.graph-node')].map(node=>({key:(node as HTMLElement).dataset.node,box:node.getBoundingClientRect()}));
  return [...root.querySelectorAll('path.graph-edge')].flatMap(item=>{
    const path = item as SVGPathElement, [from,to] = path.dataset.edge!.split('>');
    const length = path.getTotalLength(), matrix = path.getScreenCTM()!;
    return Array.from({length:60},(_,index)=>path.getPointAtLength(length*index/59)).map(point=>new DOMPoint(point.x,point.y).matrixTransform(matrix)).flatMap(point=>nodes
      .filter(node=>node.key!==from&&node.key!==to&&point.x>node.box.left+2&&point.x<node.box.right-2&&point.y>node.box.top+2&&point.y<node.box.bottom-2)
      .map(node=>from+'>'+to+' behind '+node.key));
  });
});

/** Opens the split request of the graph fixtures in the sheet and returns its card. */
async function stage2(page:Page) {
  // Two tickets of the goal run, so its one work-in-progress row opens the whole goal (#979).
  await tab(page,'Now');
  await page.locator('#now-running [data-desk-row="g7"] .desk-ticket').click();
  const body = page.locator('#sheet-body');
  const card = body.locator('article',{hasText:'Deliver the Stage 2 data path'});
  await card.waitFor();
  return card;
}

test('a split request shows its tickets as a list or a graph, the choice stays on this device, and the graph reads without colour',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph');
  let card = await stage2(page);
  const toggle = (name:string) => card.locator('.view-switch').getByRole('button',{name,exact:true});
  assert.equal(await toggle('List').getAttribute('aria-pressed'),'true','List is the default');
  const items = async () => (await card.locator('.desk-request-tickets li').allInnerTexts()).map(text=>text.replace(/\d+ (h|min|s)\b/g,''));
  const listed = await items();
  assert.equal(listed.length,8);
  assert.equal(await card.locator('.graph').count(),0);
  await toggle('Graph').click();
  const graph = card.locator('.graph');
  assert.match(await graph.getAttribute('class') ?? '',/\b(across|down)\b/);
  const layers = await graph.locator('.graph-layer').evaluateAll(items=>items.map(item=>[...item.querySelectorAll('.graph-node')].map(node=>(node as HTMLElement).dataset.node)));
  assert.deepEqual(layers.flat().sort(),['base','capture','coverage','docs','feed','fx','registry','report']);
  const node = (key:string) => graph.locator(`.graph-node[data-node="${key}"]`);
  assert.deepEqual(await graph.locator('.graph-node:has(.graph-now)').evaluateAll(items=>items.map(item=>(item as HTMLElement).dataset.node).sort()),['docs','registry'],'NOW marks the running tickets');
  assert.match(await node('registry').innerText(),/◐\s*#41\s*↻ 3rd attempt[\s\S]*Registry adapter[\s\S]*Repairing\s*Repair round 2/);
  assert.match(await node('base').innerText(),/✓\s*#40\s*↻ 2nd attempt[\s\S]*Delivered\s*rejected by Verifier 1/);
  assert.match(await node('fx').innerText(),/✕\s*#43[\s\S]*Needs you\s*rejected by Verifier 6/,'the repairs per cause count the reviews that rejected');
  assert.match(await node('coverage').innerText(),/○\s*#45[\s\S]*Not started\s*waits for #41$/);
  assert.match(await node('report').innerText(),/◌\s*#46[\s\S]*Not started\s*waits for #45, #43$/);
  assert.match(await node('capture').innerText(),/⏸︎?\s*#44[\s\S]*External wait/);
  assert.match(await node('registry').getAttribute('aria-label') ?? '',/^#41 Registry adapter.*, Repairing, Repair round 2, 3rd attempt \(earlier: Blocked: .+; Stopped: .+\), running now$/);
  const border = (key:string) => node(key).evaluate(item=>getComputedStyle(item).borderTopStyle+' '+getComputedStyle(item).borderTopWidth);
  const borders = await Promise.all(['base','docs','fx','coverage','capture'].map(border));
  assert.equal(new Set(borders).size,5,'border styles: '+borders.join(', '));
  const edges = await graph.locator('path.graph-edge').evaluateAll(items=>items.map(item=>({edge:(item as SVGPathElement).dataset.edge,
    met:item.classList.contains('met'),length:(item as SVGPathElement).getTotalLength()})));
  assert.deepEqual(edges.map(edge=>edge.edge).sort(),['base>docs','base>feed','base>fx','base>registry','coverage>report','feed>coverage','fx>report','registry>coverage']);
  assert.deepEqual(edges.filter(edge=>edge.met).map(edge=>edge.edge).sort(),['base>docs','base>feed','base>fx','base>registry','feed>coverage']);
  assert.ok(edges.every(edge=>edge.length>20),'every arrow is drawn between its nodes');
  assert.deepEqual([...new Set(await hiddenArrows(graph))],[],'an arrow that skips a column runs between tickets, not behind one');
  const legend = await card.locator('.graph-legend').innerText();
  for (const word of ['Delivered','Running','Repairing','Blocked, needs you','Not started, waits for a ticket','Not started','Waits outside Crucible','↻ Attempts of the ticket','B waits for A']) assert.ok(legend.includes(word),word);
  assert.equal(await card.locator('.graph-legend').count(),1,'one legend');
  // #684: tapping the badge says how the earlier attempts ended instead of opening the ticket.
  await node('registry').locator('.graph-runs').click();
  const attempts = card.locator('.graph-attempts');
  assert.match(await attempts.innerText(),/Earlier attempts of #41[\s\S]*1st: Blocked · The Verifier rejected the adapter[\s\S]*2nd: Stopped/);
  assert.equal(await card.locator('.graph').count(),1,'the badge does not open the ticket');
  await attempts.getByRole('button',{name:'Close'}).click();
  assert.equal(await card.locator('.graph-attempts').count(),0);
  await node('registry').click();
  assert.match(await card.locator('.desk-current').innerText(),/Developer repairing \(repair 2\)/);
  assert.equal(await card.locator('.desk-lanes').count(),1,'the same pipeline as from the list');
  await shot(page,'graph-desktop-detail');
  await card.getByRole('button',{name:'Open the whole goal'}).click();
  await nextDashboardPoll(page);
  assert.equal(await card.locator('.graph').count(),1,'the graph survives the live refresh');
  await shot(page,'graph-desktop');
  // The choice stays on this device.
  await page.reload();
  await page.locator('#sheet:not([hidden])').waitFor();
  await page.keyboard.press('Escape');
  card = await stage2(page);
  assert.equal(await card.locator('.view-switch').getByRole('button',{name:'Graph',exact:true}).getAttribute('aria-pressed'),'true');
  await card.locator('.view-switch').getByRole('button',{name:'List',exact:true}).click();
  assert.deepEqual(await items(),listed,'List is the existing view, unchanged');
  await page.close();
});

test('at phone widths the graph runs top to bottom, three tickets a row at most, with readable text and full-size tap targets',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [360,390,430]) {
    const page = await open('split-graph',{width,dark:width===390});
    await page.evaluate(()=>localStorage.setItem('hf-request-view','graph'));
    await page.reload();
    await page.locator('.desk-heading').waitFor();
    const card = await stage2(page);
    await card.locator('.graph').waitFor();
    assert.match(await card.locator('.graph').getAttribute('class') ?? '',/\bdown\b/);
    const rows = await card.locator('.graph-layer').evaluateAll(items=>items.map(item=>item.querySelectorAll('.graph-node').length));
    assert.deepEqual(rows,[2,2,2,1,1],'four tickets in one layer wrap as two rows of two');
    for (const row of await card.locator('.graph-layer').all()) {
      const tops = await row.locator('.graph-node').evaluateAll(items=>items.map(item=>Math.round(item.getBoundingClientRect().top)));
      assert.equal(new Set(tops).size,1,`a row at ${width} px is one line of nodes: ${tops.join(', ')}`);
    }
    const flows = await card.locator('path.graph-edge').evaluateAll(items=>items.map(item=>{const path = item as SVGPathElement, length = path.getTotalLength();
      return path.getPointAtLength(length).y-path.getPointAtLength(0).y;}));
    assert.ok(flows.length===8 && flows.every(dy=>dy>0),'arrows run top to bottom: '+flows.join(', '));
    assert.deepEqual([...new Set(await hiddenArrows(card.locator('.graph')))],[],`at ${width} px an arrow that skips a row runs between tickets, not behind one`);
    const sizes = await card.locator('.graph-view, .view-switch').evaluateAll(roots=>roots.flatMap(root=>[...root.querySelectorAll('*')]
      .filter(item=>[...item.childNodes].some(child=>child.nodeType===3&&child.textContent!.trim()))
      .map(item=>parseFloat(getComputedStyle(item).fontSize))));
    assert.ok(Math.min(...sizes)>=13,`text at ${width} px is at least 13 px: ${Math.min(...sizes)}`);
    const targets = await card.locator('.graph-node, .view-switch button').evaluateAll(items=>items.map(item=>{const box = item.getBoundingClientRect();return Math.min(box.width,box.height);}));
    assert.ok(Math.min(...targets)>=44,`tap targets at ${width} px: ${Math.min(...targets)}`);
    await card.locator('.desk-request-tickets').scrollIntoViewIfNeeded();
    await shot(page,'graph-phone-'+width);
    await card.locator('.graph-node[data-node="registry"]').click();
    assert.match(await card.locator('.desk-current').innerText(),/Developer repairing \(repair 2\)/);
    if (width===390) {await card.locator('.desk-current').scrollIntoViewIfNeeded();await shot(page,'graph-phone-390-detail');}
    assert.equal(await overflow(page),0,`the graph at ${width} px overflows`);
    await page.close();
  }
});

test('on a phone a ticket pipeline connects only reached steps within a round and opens the rejection evidence',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [360,390,430]) {
    const page = await open('split-partly',{width});
    // The Registry adapter is its goal's one live ticket; the row names the goal (#974).
    const ticket = (await detail(page,'Deliver the Stage 2 data path')).locator('#desk-detail');
    const strip = ticket.locator('.desk-lanes');
    const groups = strip.locator('.desk-lane').filter({has:page.getByRole('heading',{name:/^Round/})});
    assert.deepEqual(await groups.getByRole('heading').allTextContents(),['Round 1 · initial attempt','Round 2 · repair 1']);
    const steps = await groups.locator('.desk-step').evaluateAll(items=>items.map(item=>{
      const dot = item.querySelector('.desk-marker')!.getBoundingClientRect();
      return {name:item.querySelector('.desk-step-line strong')!.textContent,marker:item.getAttribute('data-marker'),
        meta:(item.querySelector('.desk-step-time') as HTMLElement|null)?.innerText??'',
        dot:dot.left+dot.width/2,connected:item.classList.contains('connected'),
        outgoing:getComputedStyle(item,'::before').content!=='none'};
    }));
    assert.deepEqual(steps.map(step=>step.name),['Developer','Verifier','Repair','Verifier','Checks','Merged']);
    assert.deepEqual(steps.map(step=>step.marker),['passed','failed','running','unreached','unreached','unreached']);
    assert.equal(new Set(steps.map(step=>Math.round(step.dot))).size,1,'markers align');
    assert.deepEqual(steps.map(step=>[step.connected,step.outgoing]),[[false,true],[true,false],[false,false],[false,false],[false,false],[false,false]]);
    for (const step of steps.slice(0,3)) assert.match(step.meta,/^\d+ min( \d\d s)?$/);
    const reason = groups.locator('.desk-rejection > summary').first();
    assert.match(await reason.innerText(),/replay can backdate a returned value/);
    assert.ok((await reason.boundingBox())!.height>=44);
    assert.equal(await overflow(page),0);
    if (width===390) {await strip.scrollIntoViewIfNeeded();await shot(page,'stepper-phone-after');}
    await reason.click();
    assert.ok(await groups.locator('.desk-rejection[open]').count());
    await ticket.getByRole('tab',{name:'Evidence'}).click();
    const review = ticket.locator('.story-item.failed').first();
    await review.locator('summary').click();
    assert.equal(await review.getAttribute('open'),'');
    await page.close();
  }
});


test('the Projects page draws the project as one graph: open requests with their tickets, what is over as one line; a tap opens a card, the card the ticket',async t=>{
  if (skip()) return t.skip(skip() as string);
  const errors:string[] = [], page = await open('split-graph',{path:'/',errors});
  try {
    await tab(page,'Projects');
    await page.waitForURL(/\/projects/);
    const graph = graphIn(page);
    await dot(graph,'#41').waitFor();
    assert.match(await page.getByRole('navigation',{name:'Projects'}).locator('[aria-current=page]').getAttribute('title')??'',/^1 goal · 2 tickets in progress/);
    assert.deepEqual(await counted(graph),['1 Needs you','1 Repairing','1 Running','1 External wait','2 Not started','6 Delivered'],'every ticket once, by its latest state');
    assert.deepEqual(await graph.locator('.map-ticket').evaluateAll(items=>items.map(item=>(item as HTMLElement).dataset.node).sort()),['#41','#43','#44','#45','#46','#47'],'only open tickets are drawn');
    const texts = Object.fromEntries(await graph.locator('.map-ticket').evaluateAll(items=>items.map(item=>[(item as HTMLElement).dataset.node,(item as HTMLElement).innerText])));
    assert.match(texts['#41']!,/^#41 Registry adapter[^]*\nRepairing$/,'its number, title and status, and nothing else');
    assert.match(texts['#45']!,/^#45 Validated dataset and coverage report$/,'a ticket that only waits needs no word for it');
    assert.match(await dot(graph,'#45').getAttribute('aria-label')??'',/, Not started, waits for #41, holds up #46, from the goal /);
    assert.equal(await graph.getByRole('button',{name:/^Deliver the Stage 2.*, 2 of 8 tickets delivered$/}).count(),1);
    const [bare,drawn] = await graph.locator('canvas').evaluate(node=>{const canvas = node as HTMLCanvasElement, blank = document.createElement('canvas');
      blank.width = canvas.width;blank.height = canvas.height;return [blank.toDataURL().length,canvas.toDataURL().length];});
    assert.ok(drawn!>bare!*4,'threads and dots are painted');
    // The dot is part of its ticket: a tap on it opens the card.
    await rested(graph);
    const box = (await dot(graph,'#41').boundingBox())!;
    await page.mouse.click(box.x+box.width/2,box.y-16);
    const card = graph.getByRole('region',{name:/^#41 Registry adapter/});
    await card.waitFor();
    assert.equal(await dot(graph,'#41').getAttribute('aria-pressed'),'true');
    assert.equal(await card.locator('[aria-current=step]').innerText(),'Developer');
    assert.match(await card.innerText(),/Developer repairing \(repair 2\)[^]*Repairs: rejected by Verifier 2\./);
    // What it holds up is one tap away.
    await card.getByRole('button',{name:'#45 Validated dataset and coverage report'}).click();
    const next = graph.getByRole('region',{name:/^#45/});
    assert.match(await next.innerText(),/Not started[^]*Waits for\s+#41 Registry adapter[^]*Holds up\s+#46/);
    await next.getByRole('button',{name:/^#41/}).click();
    await card.getByRole('button',{name:'Open full ticket'}).click();
    await page.locator('#sheet:not([hidden])').waitFor();
    assert.equal(await page.locator('#sheet-title').innerText(),'fixture-toolkit · #41');
    assert.match(await page.locator('#sheet-body .desk-current').innerText(),/Developer repairing \(repair 2\)/);
    assert.equal(await page.locator('#sheet-body .desk-lanes').count(),1,'the ticket\'s existing detail');
    await page.keyboard.press('Escape');
    await page.locator('#sheet').waitFor({state:'hidden'});
    assert.equal(await card.isVisible(),true,'Esc closes the sheet first');
    await page.keyboard.press('Escape');
    assert.equal(await card.count(),0,'then the card');
    // Delivered tickets of the request wait behind its green start, finished requests behind their line.
    await graph.getByRole('button',{name:/^2 delivered of Deliver the Stage 2/}).click();
    assert.deepEqual(await graph.locator('.map-item').evaluateAll(items=>items.map(item=>(item as HTMLElement).dataset.item)),['#40','#42']);
    await graph.getByRole('button',{name:'4 goals delivered'}).click();
    await graph.locator('.map-item[data-item="#16"]').click();
    await page.locator('#sheet:not([hidden])').waitFor();
    assert.match(await page.locator('#sheet-title').innerText(),/· #16$/);
    await page.keyboard.press('Escape');
    await page.locator('#sheet').waitFor({state:'hidden'});
    await page.keyboard.press('Escape');
    // A count shows where its tickets are.
    const filter = graph.getByRole('button',{name:'2 Not started'});
    await filter.click();
    assert.equal(await filter.getAttribute('aria-pressed'),'true');
    await page.waitForFunction(()=>Number(document.querySelector<HTMLElement>('.map-ticket[data-node="#43"]')!.style.opacity)<.3);
    assert.equal(await dot(graph,'#46').evaluate(node=>node.style.opacity),'1');
    await filter.click();
    assert.equal(await overflow(page),0);
    await shot(page,'projects-desktop');
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
});

test('Esc closes the help before the card that the project graph has open under it',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open('split-graph',{width:1440});
  try{
    await tab(page,'Projects');
    const graph=graphIn(page),card=graph.locator('.map-card');
    await dot(graph,'#41').click();
    await card.waitFor();
    await page.locator('#help summary').focus();
    await page.keyboard.press('Enter');
    await page.locator('#help .help-panel').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('#help .help-panel').waitFor({state:'hidden'});
    assert.equal(await card.isVisible(),true);
    await page.keyboard.press('Escape');
    await card.waitFor({state:'hidden'});
  }finally{await page.close();}
});

test('dragging, zooming and the keyboard move the project graph; a drag is no tap, and an update keeps the place, the card and the focus',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph',{path:'/projects'});
  try {
    const graph = graphIn(page), stage = graph.locator('.map-stage');
    await dot(graph,'#41').waitFor();
    const start = await rested(graph), box = (await stage.boundingBox())!;
    await graph.getByRole('button',{name:'Zoom in'}).click();
    const zoomed = await rested(graph);
    assert.ok(zoomed[2]!>start[2]!*1.2,'closer: '+start+' to '+zoomed);
    // The drag starts on a ticket and ends outside the graph; it opens nothing.
    const ticket = (await dot(graph,'#41').boundingBox())!;
    await page.mouse.move(ticket.x+ticket.width/2,ticket.y+8);await page.mouse.down();
    await page.mouse.move(ticket.x-60,ticket.y-60,{steps:6});await page.mouse.up();
    const moved = await rested(graph);
    assert.ok(moved[0]!<zoomed[0]!-50 || moved[1]!<zoomed[1]!-50,'moved: '+zoomed+' to '+moved);
    assert.equal(await graph.locator('.map-card').isVisible(),false,'a drag is not a tap');
    // Ctrl+wheel zooms, the wheel moves what does not fit.
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.keyboard.down('Control');await page.mouse.wheel(0,-200);await page.keyboard.up('Control');
    const wheeled = await rested(graph);
    assert.ok(wheeled[2]!>moved[2]!,'Ctrl+wheel zooms in');
    await page.mouse.wheel(0,-400);await page.mouse.wheel(0,120);
    assert.notDeepEqual(await rested(graph),wheeled);
    // Whole project brings everything back into view.
    await graph.getByRole('button',{name:'Whole project'}).click();
    await rested(graph);
    const outside = await graph.evaluate(root=>{const view = root.querySelector('.map-stage')!.getBoundingClientRect();
      return [...root.querySelectorAll<HTMLElement>('.map-stage button')].filter(node=>{const box = node.getBoundingClientRect();
        return box.left<view.left-1||box.right>view.right+1||box.top<view.top-1||box.bottom>view.bottom+1;}).map(node=>node.innerText);});
    assert.deepEqual(outside,[],'nothing is cut off');
    // By keyboard: Tab reaches a ticket and brings it into view, Enter opens its card with the focus in it, Esc gives the focus back.
    await graph.getByRole('button',{name:'Zoom in'}).click();await graph.getByRole('button',{name:'Zoom in'}).click();
    await graph.getByRole('button',{name:/^Deliver the Stage 2/}).focus();
    for (let steps = 0; steps<8 && await page.evaluate(()=>(document.activeElement as HTMLElement).dataset.node)!=='#46'; steps++) await page.keyboard.press('Tab');
    await rested(graph);
    const reached = (await dot(graph,'#46').boundingBox())!;
    assert.ok(reached.x>=box.x && reached.x+reached.width<=box.x+box.width+1 && reached.y>=box.y && reached.y+reached.height<=box.y+box.height,'#46 is in view: '+JSON.stringify(reached));
    await page.keyboard.press('Enter');
    const card = graph.getByRole('region',{name:/^#46/});
    await card.waitFor();
    assert.equal(await card.evaluate(node=>node===document.activeElement),true);
    await page.keyboard.press('Tab');await page.keyboard.press('Tab');
    assert.match(await page.evaluate(()=>document.activeElement!.textContent??''),/^#45|^#43/);
    // An update of another ticket leaves all of it alone.
    const before = await rested(graph), root = await graph.elementHandle(), focused = await page.evaluateHandle(()=>document.activeElement);
    const changed = structuredClone(states['split-graph']!), docs = changed.running.find(goal=>goal.id==='g7')!.outcomes.find(outcome=>outcome.key==='docs')!;
    Object.assign(docs,{state:'delivered',phase:'delivered',step:'Delivered'});
    writeFileSync(join(directory,'state.json'),JSON.stringify(changed));
    await nextDashboardPoll(page);
    await dot(graph,'#47').waitFor({state:'detached'});
    assert.ok((await counted(graph)).includes('7 Delivered'));
    assert.equal(await root!.evaluate(node=>node.isConnected),true,'the graph stays in the page');
    assert.equal(await focused.evaluate(node=>node===document.activeElement),true,'the card keeps the focus');
    assert.ok(Math.abs((await rested(graph))[2]!-before[2]!)<1,'the zoom stays');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(()=>(document.activeElement as HTMLElement).dataset.node),'#46','the focus goes back to the ticket');
  } finally {await page.close();}
});

test('at every zoom the project graph shows ticket names in full or not at all',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph',{snapshot:crowded(4),width:1440,path:'/projects?project=fixture-toolkit'});
  try {
    const graph = graphIn(page), stage = (await graph.locator('.map-stage').boundingBox())!;
    // The first picture already has them.
    const first = await graph.locator('.map-ticket').first().evaluate(item=>getComputedStyle(item).opacity);
    assert.ok(['0','1'].includes(first),'half a name in the first picture: '+first);
    await rested(graph);
    await page.mouse.move(stage.x+stage.width/2,stage.y+stage.height/2);
    const seen = new Set<string>();
    await page.keyboard.down('Control');
    for (const [steps,delta] of [[12,-60],[24,60]] as const) for (let step = 0; step<steps; step++) {
      await page.mouse.wheel(0,delta);
      const zoom = (await rested(graph))[2];
      const strengths = await graph.locator('.map-ticket').evaluateAll(items=>[...new Set(items.map(item=>getComputedStyle(item).opacity))]);
      assert.equal(strengths.length,1,'at '+zoom+'%: '+strengths);
      assert.ok(['0','1'].includes(strengths[0]!),'half a name at '+zoom+'%: '+strengths);
      seen.add(strengths[0]!);
    }
    await page.keyboard.up('Control');
    assert.deepEqual([...seen].sort(),['0','1'],'both states were seen');
  } finally {await page.close();}
});

for (const width of [390,1440]) {
  test(`the project graph shows each title once and keeps every name inside its request at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const sample = states['split-graph']!, request = sample.running.find(goal=>goal.id==='g7')!;
    const done = request.outcomes.find(outcome=>outcome.key==='feed')!;
    const longTitle = 'Preserve separators when sorting imported catalog item names (case-insensitive-and-Unicode)';
    const label = 'T-1001: Sort accounts', title = label+' accounts to the right report';
    const ticket = {...done.ticket!,label,title};
    const live = {state:'running' as const,phase:'running' as const,step:'Developer working'};
    const snapshot = {...states.idle!,projects:sample.projects,running:[
      {...request,id:'reports',title:'Update catalog reports',tickets:[ticket],outcomes:[
        {...done,...live,key:'unicode',title:longTitle,ticket:undefined,dependsOn:[]},{...done,...live,key:'catalog',title,ticket,dependsOn:[]}]},
      {...request,outcomes:request.outcomes.filter(outcome=>['base','registry'].includes(outcome.key))}],
      history:sample.history.filter(goal=>['g7-old1','g7-old2'].includes(goal.id)).map(goal=>({...goal,outcomes:goal.outcomes.filter(outcome=>outcome.key==='registry')}))};
    const page = await open('idle',{snapshot,width,mobile:width===390,path:'/projects?project=fixture-toolkit'});
    try {
      const graph = graphIn(page);
      await graph.locator('.map-ticket').first().waitFor();
      await rested(graph);
      for (const prefix of [longTitle,label]) {
        const node = graph.locator('.map-ticket').filter({hasText:prefix});
        assert.equal((await node.textContent())!.split(prefix).length,2,prefix);
        assert.equal((await node.getAttribute('aria-label'))!.split(prefix).length,2,prefix);
      }
      const outside = await graph.evaluate(root=>{
        const frames = [...root.querySelectorAll('.map-request')].map(node=>node.getBoundingClientRect());
        return [...root.querySelectorAll<HTMLElement>('.map-ticket')].filter(node=>{const box = node.getBoundingClientRect();
          return !frames.some(frame=>box.left>=frame.left-1&&box.right<=frame.right+1&&box.top>=frame.top&&box.bottom<=frame.bottom+1)||node.scrollWidth>node.clientWidth+1;}).map(node=>node.innerText);
      });
      assert.deepEqual(outside,[]);
      // #684: the card says how the earlier attempts ended.
      await dot(graph,'#41').click();
      const card = graph.getByRole('region',{name:/^#41/});
      await page.waitForTimeout(450); // sooner, a click at the same place is the second one of a double click
      await card.getByText('3rd attempt').click();
      assert.deepEqual((await card.locator('.map-attempts li').allInnerTexts()).map(text=>text.replace(/ · Deliver the Stage 2[^]*$/,'')),
        ['1st: Blocked · The Verifier rejected the adapter; the run stopped for re-planning.','2nd: Stopped · The run was cancelled.']);
      const box = (await card.boundingBox())!;
      assert.ok(box.x>=0&&box.x+box.width<=width,'the card fits the width: '+JSON.stringify(box));
      await nextDashboardPoll(page);
      assert.equal(await card.locator('.map-attempts').getAttribute('open'),'','an update leaves it unfolded');
      assert.equal(await overflow(page),0);
    } finally {await page.close();}
  });
}

test('an update or a turn keeps what the owner looks at: requests may change places, a filter ends with its last ticket, the focus never breaks the view',async t=>{
  if (skip()) return t.skip(skip() as string);
  const errors:string[] = [];
  const page = await open('split-graph',{snapshot:crowded(9,[]),path:'/projects',width:1440,height:900,errors});
  const publish = async (snapshot:ReturnType<typeof crowded>) => {
    writeFileSync(join(directory,'state.json'),JSON.stringify(snapshot));
    // The first update may have been on its way already, with the state before this one.
    await nextDashboardPoll(page);await nextDashboardPoll(page);
    await rested(graph);
  };
  const graph = graphIn(page), four = graph.locator('.map-request[data-request="crowd3"]');
  // The graph never leaves the stage, so what moved to its edge cannot stand in the middle, but it stays in full view.
  const seen = async (item:Locator,what:string) => {
    const [box,view] = [(await item.boundingBox())!,(await graph.locator('.map-stage').boundingBox())!];
    assert.ok(box.x>=view.x-1 && box.y>=view.y-1 && box.x+box.width<=view.x+view.width+1 && box.y+box.height<=view.y+view.height+1,what+': '+JSON.stringify([box,view]));
    return box.width;
  };
  try {
    writeFileSync(join(directory,'state.json'),JSON.stringify(crowded(9,[])));
    await four.waitFor();
    await rested(graph);
    await four.focus();await page.keyboard.press('Enter');
    await rested(graph);
    const flown = await seen(four,'it flew in');
    await publish(crowded(9,[8]));
    assert.equal(await graph.locator('.map-request').first().getAttribute('data-request'),'crowd7','what needs the owner comes first');
    assert.ok(Math.abs(await seen(four,'the request stays though every request moved')-flown)<2);
    // The same with a ticket's card open.
    await dot(graph,'#341').click();
    await rested(graph);
    await publish(crowded(9,[8,9]));
    await seen(dot(graph,'#341'),'the chosen ticket stays');
    await page.keyboard.press('Escape');
    // A new layout while a ticket has the focus from the keyboard, seen from afar.
    await dot(graph,'#341').focus();
    await graph.locator('.map-stage').hover();
    await page.keyboard.down('Control');for (let turns = 0; turns<20 && (await rested(graph))[2]!>80; turns++) await page.mouse.wheel(0,20);await page.keyboard.up('Control');
    const away = await rested(graph);
    await publish(crowded(9,[]));
    assert.equal(await page.evaluate(()=>(document.activeElement as HTMLElement).dataset.node),'#341','the focus stays');
    assert.ok(Math.abs((await rested(graph))[2]!-away[2]!)<1,'the zoom stays');
    await graph.getByRole('button',{name:'Zoom in'}).click();
    assert.ok((await rested(graph))[2]!>away[2]!*1.1,'and the camera still answers');
    // The last ticket of a filtered status moves on.
    const repaired = crowded(9,[]);
    for (const goal of repaired.running) for (const outcome of goal.outcomes) if (outcome.phase==='repairing') Object.assign(outcome,{phase:'running',step:'Developer working',rounds:0});
    await graph.locator('.map-counts [data-kind=repairing]').click();
    const lines = () => graph.locator('.map-line > span').evaluateAll(items=>items.map(item=>Number((item as HTMLElement).style.opacity)));
    await page.waitForTimeout(700);
    assert.ok((await lines()).every(value=>value<.6),'the filter dims the rest');
    await publish(repaired);
    await page.waitForTimeout(700);
    assert.deepEqual(await lines(),[1,1],'nothing stays dimmed for a status that is gone');
    // A phone that turns while a request fills it.
    for (const index of [0,4,8]) {
      await page.setViewportSize({width:390,height:844});
      await rested(graph);
      if (await graph.getByRole('button',{name:'Whole project'}).isVisible()) await graph.getByRole('button',{name:'Whole project'}).click();
      await rested(graph);
      const request = graph.locator(`.map-request[data-request="crowd${index}"]`);
      await request.click();
      await rested(graph);
      await page.setViewportSize({width:844,height:390});
      await page.waitForTimeout(200);
      await rested(graph);
      const [box,view] = [(await request.boundingBox())!,(await graph.locator('.map-stage').boundingBox())!];
      // The first and the last column stand at the graph's edge.
      const y = view.y+view.height/2;
      assert.ok(box.x>=view.x && box.x+box.width<=view.x+view.width && box.y<y && box.y+box.height>y,'request '+(index+1)+' is still there: '+JSON.stringify([box,view]));
    }
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
});

test('the graph stays when the request in its middle is delivered while a ticket of another one has the focus',async t=>{
  if (skip()) return t.skip(skip() as string);
  const errors:string[] = [], snapshot = crowded(9,[]);
  const page = await open('split-graph',{snapshot,path:'/projects',width:1280,height:800,errors});
  try {
    const graph = graphIn(page), stage = graph.locator('.map-stage');
    /** The request in the middle of the stage, and how large the graph is drawn. */
    const looked = () => stage.evaluate(root=>{
      const view = root.getBoundingClientRect(), [x,y] = [view.x+view.width/2,view.y+view.height/2], ticket = root.querySelector<HTMLElement>('.map-ticket')!;
      const away = (node:Element) => {const box = node.getBoundingClientRect();return Math.max(box.x-x,0,x-box.right)+Math.max(box.y-y,0,y-box.bottom);};
      const [middle] = [...root.querySelectorAll<HTMLElement>('.map-request')].sort((a,b)=>away(a)-away(b));
      return {request:middle!.dataset.request!,away:away(middle!),scale:ticket.getBoundingClientRect().width/ticket.offsetWidth};
    });
    await rested(graph);
    await graph.locator('.map-request').first().click({position:{x:40,y:12}});
    await rested(graph);
    await dot(graph,'#41').click();
    await page.keyboard.press('Escape');
    await stage.hover();
    await page.keyboard.down('Control');
    for (let turns = 0; turns<40 && (await looked()).scale>.82; turns++) {await page.mouse.wheel(0,20);await rested(graph);}
    await page.keyboard.up('Control');
    for (let turns = 0; turns<20 && (await looked()).request==='crowd0'; turns++) {await page.mouse.wheel(0,60);await rested(graph);}
    const before = await looked();
    assert.ok(before.request!=='crowd0' && before.scale>.5 && before.scale<.84,JSON.stringify(before));
    assert.equal(await page.evaluate(()=>(document.activeElement as HTMLElement).dataset.node),'#41');
    const index = snapshot.running.findIndex(goal=>goal.id===before.request), [ended] = snapshot.running.splice(index,1);
    snapshot.history.unshift({...ended!,state:'delivered',active:false,endedAt:new Date().toISOString(),
      outcomes:ended!.outcomes.map(outcome=>({...outcome,state:'delivered',phase:'delivered',step:'Delivered'}))});
    writeFileSync(join(directory,'state.json'),JSON.stringify(snapshot));
    await graph.locator(`.map-request[data-request="${before.request}"]`).waitFor({state:'detached'});
    await rested(graph);
    const after = await looked();
    assert.ok(Math.abs(after.scale-before.scale)<.02 && after.away<60,'the graph is still there: '+JSON.stringify([before,after]));
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
});

test('a chosen ticket stays on the stage beside its card, and a delivered ticket may get its tracker link later',async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot = structuredClone(states['split-graph']!), goal = snapshot.running.find(item=>item.id==='g7')!, work = goal.outcomes.find(item=>item.phase==='running')!;
  // No ticket waits for another one, so every name has the whole width of its request beside its dot.
  goal.outcomes = [...goal.outcomes.filter(item=>item.key==='base'),...Array.from({length:8},(_,index)=>({...structuredClone(work),key:'wide'+index,
    title:'Bank '+(index+1),dependsOn:undefined,ticket:{...work.ticket!,label:'#'+(301+index),url:work.ticket!.url+index}}))];
  Object.assign(goal,{need:undefined,needs:undefined,needsYou:false});
  Object.assign(snapshot,{running:[goal],needsYou:[],history:[],recent:[]});
  const {ticket,...unlinked} = goal.outcomes[0]!, errors:string[] = [];
  const page = await open('split-graph',{snapshot:{...snapshot,running:[{...goal,outcomes:[unlinked,...goal.outcomes.slice(1)]}]},path:'/projects',width:1100,height:800,errors});
  try {
    const graph = graphIn(page);
    await rested(graph);
    for (const label of ['#307','#308']) {
      await dot(graph,label).focus();
      await page.keyboard.press('Enter');
      await rested(graph);
      const [box,view,card] = [(await dot(graph,label).boundingBox())!,(await graph.locator('.map-stage').boundingBox())!,(await graph.locator('.map-card').boundingBox())!];
      assert.ok(box.x-view.x>=30,label+' keeps its dot on the stage: '+JSON.stringify([box,view]));
      assert.ok(box.x+60<card.x,'and its name clear of the card: '+JSON.stringify([box,card]));
      await page.keyboard.press('Escape');
    }
    await dot(graph,'#308').click();
    await graph.getByRole('button',{name:'Open full ticket'}).focus();
    Object.assign(goal.outcomes.at(-1)!,{step:'Verifier working'});
    writeFileSync(join(directory,'state.json'),JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    await graph.locator('.map-card').getByText('Verifier working').waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'Open full ticket','the focus stays on the button of a card that says something new');
    await page.keyboard.press('Escape');
    await graph.locator('.map-start').click();
    await graph.locator('.map-card').getByText(ticket!.label).waitFor();
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
});

test('signing out clears the project graph, and a project without tickets says so',async t=>{
  if (skip()) return t.skip(skip() as string);
  const errors:string[] = [], page = await open('split-graph',{path:'/projects',errors});
  try {
    const graph = graphIn(page);
    await dot(graph,'#41').click();
    await graph.getByRole('region',{name:/^#41/}).waitFor();
    await page.getByRole('navigation',{name:'Projects'}).getByRole('button',{name:/rust-workbench/}).click();
    await graph.getByText('This project has no tickets yet.').waitFor();
    assert.equal(await graph.locator('.map-card, .map-tools, .map-key').filter({visible:true}).count(),0);
    await page.getByRole('navigation',{name:'Projects'}).getByRole('button',{name:/fixture-toolkit/}).click();
    await dot(graph,'#41').click();
    await page.route('**/api/dashboard',route=>route.fulfill({status:401,json:{signedOut:true}}));
    await page.clock.fastForward(2500);
    await page.getByRole('heading',{name:'You are signed out'}).waitFor();
    await page.waitForTimeout(200);
    assert.equal(await page.locator('.map-card:not([hidden]), .map-stage button').count(),0);
    assert.deepEqual(errors.filter(error=>!/401/.test(error)),[]);
  } finally {await page.close();}
});

test('on a phone the project graph fills the screen, a request seen from afar flies in, two fingers zoom, and everything is large enough to tap',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const [width,height] of [[360,780],[390,844],[430,932],[844,390]] as const) {
    const page = await open('split-graph',{width,height,mobile:true,path:'/projects'});
    try {
      const graph = graphIn(page);
      await dot(graph,'#41').waitFor();
      await rested(graph);
      assert.equal(await overflow(page),0,`${width}x${height} overflows`);
      const box = (await graph.boundingBox())!, rail = (await page.locator('.desk-rail').boundingBox())!;
      // Upright the navigation is a bar at the bottom, on its side a rail at the left.
      const [left,floor] = height>width ? [0,rail.y] : [rail.x+rail.width,height];
      assert.ok(box.x<=left+1 && box.x+box.width>=width-1,'edge to edge: '+JSON.stringify([box,rail]));
      assert.ok(Math.abs(box.y+box.height-floor)<2,'down to the navigation: '+JSON.stringify([box,rail]));
      const small = await graph.locator('.map-bar button:visible, .map-tools button:visible').evaluateAll(items=>items.map(item=>item.getBoundingClientRect())
        .filter(({width,height})=>width<34||height<34).length);
      assert.equal(small,0,'no tiny controls');
      if (height>width) assert.ok((await graph.locator('.map-counts button').evaluateAll(items=>items.map(item=>item.getBoundingClientRect().height))).every(value=>value>=44));
      assert.equal(await page.locator('#graph-full').isVisible(),true,'Full screen is offered, also upright');
      await shot(page,'projects-'+width+'x'+height);
    } finally {await page.close();}
  }
  const page = await open('split-graph',{snapshot:crowded(10),width:390,height:844,mobile:true,path:'/projects'});
  try {
    const graph = graphIn(page), stage = (await graph.locator('.map-stage').boundingBox())!;
    await graph.locator('.map-request').nth(9).waitFor();
    await rested(graph);
    assert.equal(await graph.locator('.map-stage').evaluate(node=>node.classList.contains('near')),true,'it opens at reading size');
    const opened = (await graph.locator('.map-request').first().boundingBox())!;
    assert.ok(opened.width>=390*.9 && opened.x>=0 && opened.x+opened.width<=390,'the first request fills the width: '+JSON.stringify(opened));
    await shot(page,'projects-crowded-390');
    await phoneView(graph,'fit');
    assert.equal(await graph.locator('.map-stage').evaluate(node=>node.classList.contains('near')),false,'from afar only the requests have names');
    const frames = await graph.locator('.map-request').evaluateAll(items=>items.map(item=>item.getBoundingClientRect().toJSON() as DOMRect));
    assert.ok(frames.every(frame=>frame.left>=0&&frame.right<=390&&frame.top>=stage.y&&frame.bottom<=stage.y+stage.height),'Fit shows every request: '+JSON.stringify(frames));
    await graph.locator('.map-request').nth(4).tap();
    await page.waitForFunction(()=>document.querySelector('.map-stage')!.classList.contains('near'));
    await rested(graph);
    const flown = (await graph.locator('.map-request').nth(4).boundingBox())!;
    assert.ok(flown.width>330 && flown.x>=0 && flown.x+flown.width<=391,'the request fills the width: '+JSON.stringify(flown));
    await dot(graph,'#441').tap();
    const card = graph.getByRole('region',{name:/^#441/}), sheet = (await card.boundingBox())!;
    await rested(graph);
    const seen = (await dot(graph,'#441').boundingBox())!;
    assert.ok(seen.y>=stage.y && seen.y+seen.height<=sheet.y+1,'the ticket stays visible over its card: '+JSON.stringify([seen,sheet]));
    assert.ok((await card.getByRole('button',{name:'Open full ticket'}).boundingBox())!.height>=44);
    await card.getByRole('button',{name:'Close'}).tap();
    await phoneView(graph,'fit');
    const far = await rested(graph);
    // Two fingers.
    const touch = await page.context().newCDPSession(page), [x,y] = [195,stage.y+stage.height/2];
    const fingers = (type:'touchStart'|'touchMove'|'touchEnd',gap?:number) => touch.send('Input.dispatchTouchEvent',{type,touchPoints:gap===undefined?[]:[{x:x-gap,y,id:1},{x:x+gap,y,id:2}]});
    await fingers('touchStart',30);
    for (const gap of [50,70,90,110]) await fingers('touchMove',gap);
    await fingers('touchEnd');
    const pinched = await rested(graph);
    assert.ok(pinched[2]!>far[2]!*2,'the pinch zooms: '+far+' to '+pinched);
    assert.equal(await graph.locator('.map-card').isVisible(),false,'and taps nothing');
    assert.equal(await page.evaluate(()=>visualViewport!.scale),1,'the page itself does not zoom');
  } finally {await page.close();}
});

/** Open requests of one ticket each, of `kinds` in turn. */
function singles(count:number,kinds:NonNullable<DashboardView['running'][number]['outcomes'][number]['phase']>[]=['running']) {
  const snapshot = crowded(count,[]);
  snapshot.running.forEach((goal,index)=>{
    const phase = kinds[index%kinds.length]!, [first] = goal.outcomes;
    goal.outcomes = [{...first!,dependsOn:[],phase,state:phase==='not-started'?'held':'running',step:'Developer working',rounds:0,repairs:[],need:undefined}];
  });
  return snapshot;
}
const zoomed = (graph:Locator) => graph.locator('.map-stage').evaluate(node=>node.classList.contains('near'));

test('a tap anywhere on a request seen from afar flies in to the whole of it (#1095)',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [320,390]) {
    const errors:string[] = [], page = await open('split-graph',{snapshot:crowded(10),width,height:844,mobile:true,path:'/projects',errors});
    try {
      const graph = graphIn(page);
      await graph.locator('.map-request').nth(9).waitFor();
      await rested(graph);
      await phoneView(graph,'fit');
      for (const index of [0,1]) for (const [x,y] of [[.06,.05],[.5,.3],[.94,.95],[.12,.5],[.4,.62]] as const) {
        const box = (await graph.locator('.map-request').nth(index).boundingBox())!, spot = `request ${index+1} at ${x}, ${y} on ${width} px`;
        await page.touchscreen.tap(box.x+box.width*x,box.y+box.height*y);
        await graph.locator('.map-stage.near').waitFor();
        await rested(graph);
        assert.equal(await graph.locator('.map-card').isVisible(),false,spot+' opens no card');
        const flown = (await graph.locator('.map-request').nth(index).boundingBox())!;
        assert.ok(flown.x>=0 && flown.x+flown.width<=width+1,spot+' shows both sides: '+JSON.stringify(flown));
        await phoneView(graph,'fit');
      }
      // The start of a request that is near opens its delivered tickets, as before.
      await graph.locator('.map-request').first().tap();
      await rested(graph);
      await graph.locator('.map-start').first().tap();
      await graph.locator('.map-card').waitFor();
      assert.deepEqual(errors,[]);
    } finally {await page.close();}
  }
});

test('a request of one ticket opens its card in the same tap, and closing the card goes back; a status brings its first ticket into view (#1095)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const errors:string[] = [], snapshot = singles(24);
  Object.assign(snapshot.running[23]!.outcomes[0]!,{phase:'paused',state:'paused',step:'Paused'});
  const page = await open('split-graph',{snapshot,width:390,height:844,mobile:true,path:'/projects',errors});
  try {
    const graph = graphIn(page), stage = (await graph.locator('.map-stage').boundingBox())!, card = graph.locator('.map-card');
    const inside = (box:{y:number;height:number}|null) => !!box && box.y>=stage.y-1 && box.y+box.height<=stage.y+stage.height;
    await graph.locator('.map-request').nth(23).waitFor();
    await rested(graph);
    const last = graph.locator('.map-request').nth(23);
    assert.equal(inside(await last.boundingBox()),false,'the last request is below the fold');
    // Its status brings it into view.
    await graph.locator('.map-counts [data-kind=paused]').tap();
    const far = await rested(graph);
    assert.equal(inside(await last.boundingBox()),true);
    assert.equal(await zoomed(graph),true,'at reading size');
    const back = async (what:string) => {
      const now = await rested(graph);
      now[1]! -= (await graph.locator('.map-stage').boundingBox())!.y-stage.y; // a tap may have scrolled the page a little
      assert.ok(now.every((value,index)=>Math.abs(value!-far[index]!)<2),what+': '+JSON.stringify([far,now]));
    };
    await last.tap({position:{x:40,y:16}});
    await card.waitFor();
    await rested(graph);
    assert.equal(await zoomed(graph),true);
    const box = (await last.boundingBox())!;
    assert.ok(box.x>=0 && box.x+box.width<=391 && box.y+box.height<=(await card.boundingBox())!.y+1,'the whole request stands over its card: '+JSON.stringify(box));
    await card.getByRole('button',{name:'Open full ticket'}).tap();
    await page.locator('#sheet:not([hidden])').waitFor();
    await page.locator('#sheet').getByRole('tab',{name:'Pipeline'}).waitFor();
    await page.locator('#sheet-close').tap();
    await page.locator('#sheet').waitFor({state:'hidden'});
    assert.equal(await card.isVisible(),true,'the full ticket closes to the same card');
    await card.getByRole('button',{name:'Close'}).tap();
    await back('and the card to the same place in the overview');
    // Another ticket's step and a stage of another height give the map a new layout: that is not the owner moving it.
    await last.tap({position:{x:40,y:16}});
    await rested(graph);
    const open = (await last.boundingBox())!;
    Object.assign(snapshot.running[3]!.outcomes[0]!,{phase:'repairing',rounds:1});
    writeFileSync(join(directory,'state.json'),JSON.stringify(snapshot));
    await graph.locator('.map-counts [data-kind=repairing]').waitFor();
    await rested(graph);
    assert.ok(Math.abs((await last.boundingBox())!.x-open.x)<1,'the request stands still beside its card');
    await page.setViewportSize({width:390,height:790});
    await rested(graph);
    await page.setViewportSize({width:390,height:844});
    await rested(graph);
    await card.getByRole('button',{name:'Close'}).tap();
    await back('closing still goes back');
    // From the keyboard the way back is the same.
    await last.focus();
    await page.keyboard.press('Enter');
    await rested(graph);
    assert.equal(await zoomed(graph),true);
    await page.keyboard.press('Escape');
    await back('Esc goes back too');
    assert.equal(await page.evaluate(()=>(document.activeElement as HTMLElement).dataset.node),'#2340','with the focus on the ticket');
    // One card after the other: the last one closes to where the first was opened.
    await last.tap({position:{x:40,y:16}});
    await rested(graph);
    const above = (await graph.locator('.map-request').nth(21).boundingBox())!, first = await card.getAttribute('aria-label');
    await page.waitForTimeout(450);
    await page.touchscreen.tap(above.x+above.width/2,above.y+above.height-12);
    await rested(graph);
    assert.equal(await card.isVisible() && await card.getAttribute('aria-label')!==first,true);
    await card.getByRole('button',{name:'Close'}).tap();
    await back('after the second card');
    // Who moved the map meanwhile stays where they are.
    await last.tap({position:{x:40,y:16}});
    await rested(graph);
    await page.mouse.move(195,stage.y+60);
    await page.mouse.down();
    await page.mouse.move(195,stage.y+160,{steps:5});
    await page.mouse.up();
    await rested(graph);
    await card.getByRole('button',{name:'Close'}).tap();
    await rested(graph);
    assert.equal(await zoomed(graph),true);
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
});

test('Tab brings every button of the project graph into view, also across a graph seen from close by (#1095)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const errors:string[] = [], page = await open('split-graph',{snapshot:crowded(4),width:390,height:844,path:'/projects',errors});
  try {
    const graph = graphIn(page), stage = graph.locator('.map-stage');
    await graph.locator('.map-request').nth(3).waitFor();
    await stage.focus();
    for (let presses = 0; presses<6; presses++) await page.keyboard.press('+');
    await rested(graph);
    const count = await stage.locator('button').count(), away:string[] = [];
    for (let index = 0; index<count; index++) {
      await page.keyboard.press('Tab');
      await rested(graph);
      const lost = await stage.evaluate(root=>{
        const view = root.getBoundingClientRect(), node = document.activeElement as HTMLElement, box = node.getBoundingClientRect();
        // A ticket's dot stands on top of its name, a request's name at its upper left.
        const [x,y] = node.matches('.map-ticket') ? [box.x+box.width/2,box.y] : [box.x+20,box.y+20];
        const seen = root.contains(node) && x>=view.x && x<=view.right && y>=view.y && y<=view.bottom && !root.scrollLeft && !root.scrollTop;
        return seen ? '' : `${node.dataset.deskFocus} at ${Math.round(x)}, ${Math.round(y)}`;
      });
      if (lost) away.push(lost);
    }
    assert.deepEqual(away,[]);
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
});

test('a click beside the tickets of a request that is near keeps the zoom (#1095)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph',{path:'/projects',width:1280,height:800});
  try {
    const graph = graphIn(page), first = graph.locator('.map-request').first();
    await first.waitFor();
    const before = await rested(graph);
    assert.equal(await zoomed(graph),true,'a small project opens at reading size');
    await first.click({position:{x:40,y:12}});
    assert.deepEqual(await rested(graph),before);
    await dot(graph,'#41').click();
    await graph.locator('.map-card').waitFor();
    await page.waitForTimeout(450); // sooner, it would be the second click of a double click
    await first.click({position:{x:40,y:12}});
    await graph.locator('.map-card').waitFor({state:'hidden'});
  } finally {await page.close();}
});

test('names, tap targets and picture stay together under a dragging finger and a pinch, and after them (#1099)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const errors:string[] = [], page = await open('split-graph',{snapshot:crowded(10),width:390,height:844,mobile:true,path:'/projects',errors});
  try {
    const graph = graphIn(page), stage = (await graph.locator('.map-stage').boundingBox())!, middle = stage.y+stage.height/2;
    const touch = await page.context().newCDPSession(page);
    const fingers = (type:'touchStart'|'touchMove'|'touchEnd',...points:[number,number][]) =>
      touch.send('Input.dispatchTouchEvent',{type,touchPoints:points.map(([x,y],id)=>({x,y,id}))});
    const first = graph.locator('.map-request').first();
    await first.waitFor();
    /** Where the first request's button stands, once it is seen to lie over what the canvas shows: its green start. */
    const together = async (when:string) => {
      await page.waitForTimeout(150);
      const {box,green} = await graph.evaluate(root=>{
        const canvas = root.querySelector('canvas')!, view = canvas.getBoundingClientRect(), ratio = canvas.width/view.width;
        const start = root.querySelector('.map-start')!.getBoundingClientRect(), [x,y] = [start.x+start.width/2-view.x,start.y+start.height/2-view.y];
        const {data} = canvas.getContext('2d')!.getImageData(Math.round((x-6)*ratio),Math.round((y-6)*ratio),Math.round(12*ratio),Math.round(12*ratio));
        let seen = 0;
        for (let at = 0; at<data.length; at += 4) if (data[at+3]!>200&&data[at+1]!>170&&data[at]!<150) seen++;
        return {box:root.querySelector('.map-request')!.getBoundingClientRect().toJSON() as DOMRect,green:seen/(data.length/4)};
      });
      assert.ok(green>.3,when+': the start is drawn where its button is: '+green.toFixed(2));
      return box;
    };
    for (const close of [false,true]) {
      const where = close ? 'close' : 'from afar';
      if (close) {await first.tap();await graph.locator('.map-stage.near').waitFor();}
      await rested(graph);
      const before = await together(where);
      // Up and slowly, so that no swing follows.
      await fingers('touchStart',[200,middle]);
      for (const step of [10,20,30,40,50,60]) await fingers('touchMove',[200,middle-step]);
      const held = await together(where+', dragging');
      assert.ok(Math.abs(before.y-held.y-60)<2,where+': the name follows the finger: '+(before.y-held.y));
      await fingers('touchEnd');
      await rested(graph);
      assert.ok(Math.abs((await together(where+', after the drag')).y-held.y)<2);
      await fingers('touchStart',[40,middle],[100,middle]);
      for (const step of [3,6,9,12]) await fingers('touchMove',[40-step,middle],[100+step,middle]);
      const wide = await together(where+', pinching');
      assert.ok(Math.abs(wide.width/held.width-84/60)<.08,where+': the request grows with the fingers: '+wide.width/held.width);
      await fingers('touchEnd');
      await rested(graph);
      await together(where+', after the pinch');
      await graph.getByRole('button',{name:'Whole project'}).tap();
      await rested(graph);
    }
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
});

test('a double tap on the project graph ends where a single tap does, also when the card appears under the finger (#1095)',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const [what,snapshot] of [['one ticket each',singles(12)],['split requests',crowded(4)]] as const) {
    const errors:string[] = [], page = await open('split-graph',{snapshot,width:390,height:844,mobile:true,path:'/projects',errors});
    try {
      const graph = graphIn(page), card = graph.locator('.map-card'), view = (await graph.locator('.map-stage').boundingBox())!;
      await graph.locator('.map-request').nth(3).waitFor();
      const far = await rested(graph);
      await page.evaluate(()=>{const taps:number[] = [];Object.assign(window,{taps});document.addEventListener('click',event=>taps.push(event.timeStamp),true);});
      /** Taps once, or twice with a pause; says how far apart the page saw the last two. */
      const tap = async (x:number,y:number,pause?:number) => {
        await page.touchscreen.tap(x,y);
        if (pause!==undefined) {await page.waitForTimeout(pause);await page.touchscreen.tap(x,y);}
        await page.waitForTimeout(500);
        const apart = await page.evaluate(()=>{const {taps} = window as unknown as {taps:number[]};return taps.at(-1)!-taps.at(-2)!;});
        return {apart,at:await rested(graph),card:await card.isVisible(),sheet:await page.locator('#sheet:not([hidden])').count()};
      };
      // Where the card of the last two opens, their own card stands under the finger.
      for (const index of snapshot.running.length>4 ? [1,8,9] : [0,1]) {
        const box = (await graph.locator('.map-request').nth(index).boundingBox())!, [x,y] = [box.x+box.width/2,box.y+box.height/2];
        if (y>view.y+view.height-20) continue;
        const reset = async () => {
          if (await card.isVisible()) await page.keyboard.press('Escape');
          await rested(graph);
          await phoneView(graph,'width');
          assert.ok((await rested(graph)).every((value,axis)=>Math.abs(value!-far[axis]!)<2));
          await page.waitForTimeout(450);
        };
        await tap(5,view.y+5); // beside everything, so that two taps lie before every count
        const once = await tap(x,y);
        await reset();
        const twice = await tap(x,y,90);
        await reset();
        if (twice.apart>350) continue; // a busy machine made two single taps of it
        assert.ok(twice.at.every((value,axis)=>Math.abs(value!-once.at[axis]!)<2) && twice.card===once.card && !twice.sheet,
          `${what}, request ${index+1}: ${JSON.stringify([once,twice])}`);
      }
      assert.deepEqual(errors,[]);
    } finally {await page.close();}
  }
});

test('every count over the project graph is in sight on a small phone, also with six kinds of status (#1095)',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const [width,kinds] of [[320,['running','repairing','not-started']],[360,['running','repairing','external-wait','not-started']]] as const) {
    const page = await open('split-graph',{snapshot:singles(6,[...kinds]),width,height:740,mobile:true,path:'/projects'});
    try {
      const graph = graphIn(page), counts = graph.locator('.map-counts button');
      await counts.nth(kinds.length+1).waitFor();
      const cut = await counts.evaluateAll((items,right)=>items.filter(item=>{
        const box = item.getBoundingClientRect();
        return box.left<0||box.right>right||item.scrollWidth>item.clientWidth+1;
      }).map(item=>(item as HTMLElement).innerText),width);
      assert.deepEqual(cut,[],width+' px');
      assert.ok((await counts.evaluateAll(items=>items.map(item=>item.getBoundingClientRect().height))).every(height=>height>=44));
    } finally {await page.close();}
  }
});

test('when the browser scrolls the project graph to a button out of sight, the picture and the next tap follow (#1095)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const errors:string[] = [], page = await open('split-graph',{snapshot:singles(24),width:390,height:844,mobile:true,path:'/projects',errors});
  try {
    const graph = graphIn(page), stage = graph.locator('.map-stage'), last = graph.locator('.map-request').nth(23);
    await last.waitFor();
    await rested(graph);
    const seen = async () => {
      const [box,view] = [(await last.boundingBox())!,(await stage.boundingBox())!];
      assert.ok(box.y>=view.y-1 && box.y+box.height<=view.y+view.height+1,'in view: '+JSON.stringify([box,view]));
      assert.deepEqual(await stage.evaluate(node=>[node.scrollLeft,node.scrollTop]),[0,0],'the stage itself stands still');
    };
    await last.evaluate(node=>node.scrollIntoView({block:'center'}));
    await rested(graph);
    await seen();
    // A click in the same moment, as assistive software sends it.
    await page.locator('.map-counts button').first().click();
    await page.locator('.map-counts button').first().click();
    await graph.locator('.map-request').first().evaluate(node=>node.scrollIntoView({block:'center'}));
    await rested(graph);
    await last.evaluate(node=>{node.scrollIntoView({block:'center'});(node as HTMLElement).click();});
    await graph.locator('.map-card').waitFor();
    await rested(graph);
    await seen();
    assert.deepEqual(errors,[]);
  } finally {await page.close();}
});

test('setup notes take one line above the project graph and open Project details; a missing folder still says so there (#1086)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const warnings = ['No architecture invariants recorded: the Verifier checks none. Use a root ARCHITECTURE.md.',
    'No readable decision records in docs/adr. The Verifier has no recorded decisions to check.','No issue tracker is configured. Crucible keeps tickets local.'];
  const fixture = states['split-graph']!, noted = (extra:Partial<DashboardView['projects'][number]>) =>
    ({...fixture,projects:fixture.projects.map((project,index)=>index?project:{...project,...extra})});
  for (const [width,height] of [[1440,900],[390,844]] as const) {
    const page = await open('split-graph',{snapshot:noted({warnings}),width,height,mobile:width<600,path:'/projects'});
    try {
      const graph = graphIn(page), link = page.getByRole('link',{name:'3 setup notes'});
      await dot(graph,'#41').waitFor();
      assert.equal(await page.getByText('No issue tracker is configured').count(),0,'the notes themselves are in Project details');
      const head = (await page.locator('.desk-projects-head').boundingBox())!;
      const tabs = (await page.getByRole('navigation',{name:'Projects'}).boundingBox())!;
      assert.ok(head.y+head.height-tabs.y-tabs.height<100,'the notes leave the screen to the map: '+JSON.stringify([head,tabs]));
      assert.equal(await overflow(page),0);
      await shot(page,'projects-setup-notes-'+width);
      await link.click();
      await page.getByRole('heading',{name:'Readiness'}).waitFor();
    } finally {await page.close();}
  }
  const page = await open('split-graph',{snapshot:noted({warnings:['The project folder /work/toolkit is missing.'],missing:true}),path:'/projects'});
  try {await page.getByRole('status').filter({hasText:'The project folder /work/toolkit is missing.'}).waitFor();}
  finally {await page.close();}
});

test('with reduced motion the project graph is a still picture',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph',{path:'/projects'});
  try {
    const graph = graphIn(page), canvas = graph.locator('canvas'), picture = () => canvas.evaluate(node=>(node as HTMLCanvasElement).toDataURL());
    await dot(graph,'#41').waitFor();
    await rested(graph);
    const moving = await picture();
    await page.waitForTimeout(300);
    assert.notEqual(await picture(),moving,'otherwise its threads breathe');
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.waitForTimeout(800);
    const still = await picture();
    await page.waitForTimeout(300);
    assert.equal(await picture(),still);
    const before = await rested(graph);
    await graph.getByRole('button',{name:'Zoom in'}).click();
    await page.waitForTimeout(100);
    const near = await rested(graph);
    assert.ok(near[2]!>before[2]!,'it still zooms, at once');
  } finally {await page.close();}
});

test('Full screen shows the graph alone with Exit in reach; a ticket opens over it; Esc, Exit and Back leave it',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const [width,height] of [[390,844],[844,390],[1016,900]] as const) {
    const page = await open('split-graph',{width,height,mobile:width<1000,path:'/projects'});
    try {
      const graph = graphIn(page), full = () => page.evaluate(()=>document.documentElement.classList.contains('graph-full'));
      await page.locator('#graph-full').click();
      await page.waitForFunction(()=>document.documentElement.classList.contains('graph-full'));
      const exit = page.locator('#graph-exit');
      await exit.waitFor();
      const box = (await exit.boundingBox())!;
      assert.ok(box.height>=44 && box.y<80 && box.x+box.width>width-80,'Exit sits in the top corner');
      assert.equal(await page.locator('header.top').isVisible(),false,'no chrome');
      const panel = (await graph.boundingBox())!;
      assert.ok(panel.width>=width-1 && panel.height>=height-1,'the whole viewport');
      assert.equal(await overflow(page),0);
      if (width<1000) await shot(page,'projects-full-'+width);
      await openTicket(graph);
      assert.ok(await page.locator('#sheet').isVisible(),'the ticket opens over the full-page graph');
      await page.keyboard.press('Escape');
      await page.locator('#sheet').waitFor({state:'hidden'});
      assert.ok(await full(),'Esc closes the sheet first');
      await page.keyboard.press('Escape');
      assert.equal(await graph.locator('.map-card').isVisible(),false,'then the card');
      assert.ok(await full());
      await page.keyboard.press('Escape');
      await page.waitForFunction(()=>!document.documentElement.classList.contains('graph-full'));
      assert.equal(await page.locator('header.top').isVisible(),true);
      await page.locator('#graph-full').click();
      await page.waitForFunction(()=>document.documentElement.classList.contains('graph-full'));
      await page.goBack();
      await page.waitForFunction(()=>!document.documentElement.classList.contains('graph-full'));
      await page.locator('#graph-full').click();
      await page.locator('#graph-exit').click();
      await page.waitForFunction(()=>!document.documentElement.classList.contains('graph-full'));
      assert.match(page.url(),/\/projects$/);
    } finally {await page.close();}
  }
});
/** Opens the repairing ticket's sheet from the graph, also where its name is too small to read. */
async function openTicket(graph:Locator) {
  const card = graph.getByRole('region',{name:/^#41/});
  if (!await card.isVisible()) {
    await rested(graph);
    if (!await graph.locator('.map-stage').evaluate(node=>node.classList.contains('near'))) {
      await graph.locator('.map-request').first().click();
      await graph.locator('.map-stage.near').waitFor();
      await rested(graph);
    }
    await dot(graph,'#41').click();
  }
  await card.getByRole('button',{name:'Open full ticket'}).click();
  await graph.page().locator('#sheet:not([hidden])').waitFor();
}

test('a ticket amended and resumed shows its repairs and holds in order',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [390,1016]) {
    const page = await open('resumed',{width});
    try {
      assert.match(await page.locator('#now-running .now-step-chip').first().textContent()??'',/^Developer repairing \(repair 5\)/);
      const card = (await detail(page,'Feed publication')).locator('article');
      const all = await card.locator('.desk-step-line strong').allInnerTexts();
      assert.equal(all.filter(text=>/^Waited for you/.test(text)).length,2);
      assert.equal(all.filter(text=>text==='Repair').length,5);
      assert.ok(all.indexOf('Developer')<all.indexOf('Repair'));
      const rounds=await card.locator('.desk-lane h3').allTextContents();
      assert.deepEqual(rounds.filter(text=>/^Round /.test(text)),['Round 1 · initial attempt',
        ...[2,3,4,5,6].map(round=>'Round '+round+' · repair '+(round-1))]);
      assert.match(await card.locator('.desk-step',{hasText:'Waited for you'}).first().innerText(),/decided: re-planning/i);
      assert.equal(await overflow(page),0);
      if (width===390) await shot(page,'resumed-phone');
    } finally {await page.close();}
  }
});

test('signing out closes an open detail and its focus trap; old #running, #needs and #history links land on the right tab',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:390,height:844});
  try {
    await tab(page,'Now');
    await page.locator('.desk-ticket').first().click();
    await page.locator('#sheet:not([hidden])').waitFor();
    // The session ends while the detail is open.
    await page.route('**/api/dashboard',route=>route.fulfill({status:401,json:{signedOut:true,problem:'Open the dashboard with the link.',remote:true,tailscale:false,tailscaleLogin:false}}));
    await page.locator('#signedout').waitFor();
    assert.equal(await page.locator('#sheet').isVisible(),false,'the sheet does not cover the sign-in instructions');
    assert.equal(await page.locator('#sheet-body').innerHTML(),'');
    assert.equal(await page.evaluate(()=>document.documentElement.classList.contains('sheet-open')),false);
    await page.keyboard.press('Tab');await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(()=>!!document.getElementById('sheet')!.contains(document.activeElement)),false,'no focus trap left');
    await page.unroute('**/api/dashboard');
    for (const [fragment,name] of [['#needs','Needs you'],['#running','Now'],['#history','History']] as const) {
      await page.goto(base+'/'+fragment);
      await page.locator('.desk-heading').waitFor();
      const button = page.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button',{name:new RegExp('^'+name)});
      assert.equal(await button.getAttribute('aria-current'),'page',fragment);
    }
  } finally {await page.close();}
});

test('Run again and Dismiss are listed for the superagent chat, never sent from the page',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('blocked');
  try {
    await tab(page,'Needs you');
    const item = await openNeed(page);
    await offersInChat(item,'Run again');
    await offersInChat(item,'Dismiss');
  } finally {await page.close();}
});

test('a ticket opened over the full-page graph closes with its way back, Back and Esc after the phone turns, and the graph stays full page',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const fallback of [false,true]) for (const [first,second] of [[[844,390],[390,844]],[[390,844],[844,390]]] as const) {
    use('split-graph');
    const context = await browser!.newContext({viewport:{width:first[0],height:first[1]},isMobile:true,hasTouch:true});
    // An iPhone has no element full screen: the page falls back to its own full-viewport layer.
    if (fallback) await context.addInitScript(()=>{Object.defineProperty(Document.prototype,'fullscreenEnabled',{get:()=>false});});
    const page = await context.newPage();
    try {
      // Rotate the emulated phone without resizing a native fullscreen window.
      const session = await context.newCDPSession(page);
      const rotate = ([width,height]:readonly [number,number]) => session.send('Emulation.setDeviceMetricsOverride',{
        width,height,screenWidth:width,screenHeight:height,mobile:true,deviceScaleFactor:1,
        screenOrientation:width>height?{type:'landscapePrimary',angle:90}:{type:'portraitPrimary',angle:0}
      });
      await signIn(page);
      await page.goto(base+'/projects');
      const graph = graphIn(page);
      await dot(graph,'#41').waitFor();
      await page.locator('#graph-full').click();
      await page.waitForFunction(()=>document.documentElement.classList.contains('graph-full'));
      for (const how of ['Close','Back','Esc'] as const) {
        await rotate(first);
        await page.waitForTimeout(300);
        await openTicket(graph);
        const title = await page.locator('#sheet-title').innerText();
        await rotate(second);
        await page.waitForTimeout(400);
        assert.equal(await page.locator('#sheet-title').innerText(),title,'the same ticket after turning');
        if (how==='Close') await page.locator('#sheet-close').click();
        else if (how==='Back') await page.goBack();
        else await page.keyboard.press('Escape');
        await page.locator('#sheet').waitFor({state:'hidden',timeout:3000});
        assert.ok(await page.evaluate(()=>document.documentElement.classList.contains('graph-full')),`${how} (${first} to ${second}, fallback ${fallback}): still full page`);
      }
      await page.locator('#graph-exit').click();
      await page.waitForFunction(()=>!document.documentElement.classList.contains('graph-full'));
    } finally {await context.close();}
  }
});
