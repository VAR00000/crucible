import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {Page} from 'playwright-core';
import type {DashboardView} from '../src/dashboard-model.ts';
import {readProjectTrackerQueue} from '../src/dashboard-tracker.ts';
import {ticketLink} from '../src/dashboard-data.ts';
import {FactoryStore} from '../src/store.ts';
import {fakeTrackerTools} from './fake-tracker.ts';
import {base,browser,detail,directory,fromMore,nextDashboardPoll,open,overflow,recorded,recordedAction,resizeDashboard,shot,signIn,skip,states,tab,use} from './dashboard-browser-fixture.ts';

test('the project graph shows the read-only tracker queue, reconciles retained states and survives a failed read',async t=>{
  if(skip())return t.skip(skip() as string);
  const fixture=states['split-graph']!;
  const goal=fixture.running.find(item=>item.id==='g7')!;
  const project={id:goal.project,repo:directory,target:'main',checks:[],tracker:{type:'github' as const,repo:'acme/widgets'}};
  const store=new FactoryStore(join(directory,'factory.sqlite'));
  try{store.registerProject(project);}finally{store.close();}
  const url=(id:string)=>'https://github.com/acme/widgets/issues/'+id;
  const current={...goal,outcomes:goal.outcomes.filter(item=>['base','registry','feed'].includes(item.key)).map(outcome=>{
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
      const graph=page.getByRole('region',{name:'Project dependency graph'});
      const queued=graph.locator('.project-node.tracker-queued');
      await queued.first().waitFor();
      assert.deepEqual(await queued.evaluateAll(nodes=>nodes.map(node=>(node as HTMLElement).dataset.node)),['#81','#89','#70']);
      assert.equal(await graph.locator('.project-node[data-node="#41"].repairing').count(),1);
      assert.equal(await graph.locator('.project-node[data-node="#42"].open').count(),1);
      for(const [from,to] of [['#41','#42'],['#42','#41'],['#41','#89'],['#89','#81']]){
        assert.equal(await graph.locator(`path.project-edge[data-from="${from}"][data-to="${to}"]`).count(),1);
        assert.equal(await graph.locator(`path.project-head[data-from="${from}"][data-to="${to}"]`).count(),1);
      }
      assert.equal(await graph.locator('path.project-edge[data-from="#999"]').count(),0);
      const positions=await graph.locator('.project-node').evaluateAll(nodes=>nodes.map(node=>({
        queued:node.classList.contains('tracker-queued'),top:node.getBoundingClientRect().top,bottom:node.getBoundingClientRect().bottom,
      })));
      const queuePositions=positions.filter(node=>node.queued).map(node=>node.top);
      assert.ok(Math.max(...positions.filter(node=>!node.queued).map(node=>node.bottom))<queuePositions[0]!);
      assert.deepEqual(queuePositions,[...queuePositions].sort((a,b)=>a-b));
      await graph.getByRole('button',{name:'Fit to width'}).click();
      assert.equal(await overflow(page),0);
      assert.deepEqual(await hiddenArrows(graph.locator('.graph-viewport'),'.project-node','path.project-edge'),[]);
      await shot(page,'project-tracker-queue-'+width);
      const link=graph.getByRole('link',{name:/#81.*Update the data model.*Queued/});
      assert.equal(await link.getAttribute('href'),url('81'));
      const [issue]=await Promise.all([page.waitForEvent('popup'),link.click()]);
      assert.equal(issue.url(),url('81'));
      await issue.close();
      assert.equal(await page.locator('#sheet').isVisible(),false);
      fail=true;
      await page.clock.fastForward(32_000);
      await graph.getByText('Could not read the tracker queue. Showing retained work.').waitFor();
      assert.equal(await queued.count(),0);
      assert.equal(await graph.locator('.project-node[data-node="#41"].repairing').count(),1);
      assert.equal(await graph.locator('.project-node[data-node="#42"].delivered').count(),1);
      assert.deepEqual(recorded(),[]);
    }finally{await page.close();}
  }
  assert.ok(fake.calls().length>=4);
  assert.ok(fake.calls().every(({args,stdin})=>args[0]==='api'&&args.includes('GET')&&!stdin));
});

const hiddenArrows = (graph:ReturnType<Page['locator']>, nodeSelector='.graph-node', edgeSelector='path.graph-edge') => graph.evaluate((root,[nodeSelector,edgeSelector])=>{
  const nodes = [...root.querySelectorAll(nodeSelector!)].map(node=>({key:(node as HTMLElement).dataset.node,box:node.getBoundingClientRect()}));
  return [...root.querySelectorAll(edgeSelector!)].flatMap(item=>{
    const path = item as SVGPathElement, [from,to] = path.dataset.edge ? path.dataset.edge.split('>') : [path.dataset.from,path.dataset.to];
    const length = path.getTotalLength(), matrix = path.getScreenCTM()!;
    return Array.from({length:60},(_,index)=>path.getPointAtLength(length*index/59)).map(point=>new DOMPoint(point.x,point.y).matrixTransform(matrix)).flatMap(point=>nodes
      .filter(node=>node.key!==from&&node.key!==to&&point.x>node.box.left+2&&point.x<node.box.right-2&&point.y>node.box.top+2&&point.y<node.box.bottom-2)
      .map(node=>from+'>'+to+' behind '+node.key));
  });
},[nodeSelector,edgeSelector]);

/** Opens the split request of the graph fixtures in the sheet and returns its card. */
async function stage2(page:Page) {
  const body = await detail(page,'Registry adapter');
  await body.getByRole('button',{name:'Open the whole request'}).click();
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
  for (const word of ['Delivered','Running','Repairing','Blocked, needs you','Not started, waits for a ticket','Not started','Waits outside the Factory','↻ Attempts of the ticket','B waits for A']) assert.ok(legend.includes(word),word);
  assert.equal(await card.locator('.graph-legend').count(),1,'one legend');
  // #684: tapping the badge says how the earlier attempts ended instead of opening the ticket.
  await node('registry').locator('.graph-runs').click();
  const attempts = card.locator('.graph-attempts');
  assert.match(await attempts.innerText(),/Earlier attempts of #41[\s\S]*1st: Blocked · The Verifier rejected the adapter[\s\S]*2nd: Stopped/);
  assert.equal(await card.locator('.graph').count(),1,'the badge does not open the ticket');
  await attempts.getByRole('button',{name:'Close'}).click();
  assert.equal(await card.locator('.graph-attempts').count(),0);
  await node('registry').click();
  assert.match(await card.locator('.desk-current').innerText(),/Developer repairing \(round 2\)/);
  assert.equal(await card.locator('.desk-lanes').count(),1,'the same pipeline as from the list');
  await shot(page,'graph-desktop-detail');
  await card.getByRole('button',{name:'Open the whole request'}).click();
  await nextDashboardPoll(page);
  assert.equal(await card.locator('.graph').count(),1,'the graph survives the live refresh');
  await shot(page,'graph-desktop');
  // The choice stays on this device.
  await page.reload();
  await page.locator('.desk-heading').waitFor();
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
    assert.ok(Math.min(...sizes)>=15,`text at ${width} px is at least 15 px: ${Math.min(...sizes)}`);
    const targets = await card.locator('.graph-node, .view-switch button').evaluateAll(items=>items.map(item=>{const box = item.getBoundingClientRect();return Math.min(box.width,box.height);}));
    assert.ok(Math.min(...targets)>=44,`tap targets at ${width} px: ${Math.min(...targets)}`);
    await card.locator('.desk-request-tickets').scrollIntoViewIfNeeded();
    await shot(page,'graph-phone-'+width);
    await card.locator('.graph-node[data-node="registry"]').click();
    assert.match(await card.locator('.desk-current').innerText(),/Developer repairing \(round 2\)/);
    if (width===390) {await card.locator('.desk-current').scrollIntoViewIfNeeded();await shot(page,'graph-phone-390-detail');}
    assert.equal(await overflow(page),0,`the graph at ${width} px overflows`);
    await page.close();
  }
});

test('on a phone a ticket pipeline connects only reached steps within a round and opens the rejection evidence',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [360,390,430]) {
    const page = await open('split-partly',{width});
    const ticket = (await detail(page,'Registry adapter')).locator('#desk-detail');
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
    for (const step of steps.slice(0,3)) assert.match(step.meta,/^\d+ min \d\d s$/);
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


test('the Projects page draws every ticket of the selected project as one graph; a tap opens the ticket and lights its arrows',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph',{path:'/'});
  try {
    await tab(page,'Projects');
    await page.waitForURL(/\/projects/);
    await page.locator('.project-node').first().waitFor();
    assert.equal(await page.getByRole('combobox',{name:'Project',exact:true}).inputValue(),'fixture-toolkit');
    const graph = page.locator('.graph-viewport');
    // Every ticket once, with the run it was delivered or last ran in.
    const nodes = await graph.locator('.project-node').evaluateAll(items=>items.map(item=>(item as HTMLElement).dataset.node));
    assert.deepEqual([...nodes].sort(),['#14','#15','#16','#40','#41','#42','#43','#44','#45','#46','#47','#9'],'the request\'s tickets and the project\'s finished ones');
    assert.match(await graph.locator('.project-node[data-node="#41"]').innerText(),/◐\s*#41\s*✕2\s*↻ 3rd attempt[\s\S]*Registry adapter[\s\S]*Repairing\s*· round 2/);
    assert.equal(await graph.locator('.project-node:has(.graph-now)').count(),2,'NOW marks the running tickets');
    const borders = await Promise.all(['#40','#47','#43','#45','#44'].map(key=>graph.locator(`.project-node[data-node="${key}"]`).evaluate(item=>getComputedStyle(item).borderTopStyle+' '+getComputedStyle(item).borderTopWidth)));
    assert.equal(new Set(borders).size,5,'states read without colour: '+borders.join(', '));
    assert.deepEqual([...new Set(await hiddenArrows(graph,'.project-node','path.project-edge'))],[],'no arrow passes a ticket');
    const sizes = await graph.locator('.project-node').evaluateAll(items=>items.map(item=>(item as HTMLElement).style.width+'x'+(item as HTMLElement).style.height));
    assert.equal(new Set(sizes).size,1,'one node size');
    // Hover lights a ticket's arrows and dims the rest.
    await graph.locator('.project-node[data-node="#45"]').hover();
    assert.equal(await graph.locator('.project-edges path.project-edge.on').count(),3,'#45 waits for #41 and #42, and #46 waits for it');
    assert.ok(await graph.evaluate(node=>node.classList.contains('lit')));
    await graph.locator('.project-node[data-node="#41"]').click();
    await page.locator('#sheet:not([hidden])').waitFor();
    assert.equal(await page.locator('#sheet-title').innerText(),'fixture-toolkit · #41');
    assert.match(await page.locator('#sheet-body .desk-current').innerText(),/Developer repairing \(round 2\)/);
    assert.equal(await page.locator('#sheet-body .desk-lanes').count(),1,'the ticket\'s existing detail');
    await page.keyboard.press('Escape');
    // Drag pans the canvas only.
    const canvas = page.locator('.graph-canvas'), before = await canvas.evaluate(node=>node.style.transform);
    const box = (await graph.boundingBox())!;
    await page.mouse.move(box.x+box.width-60,box.y+box.height-40);await page.mouse.down();
    await page.mouse.move(box.x+box.width-360,box.y+box.height-140,{steps:8});await page.mouse.up();
    assert.notEqual(await canvas.evaluate(node=>node.style.transform),before);
    assert.equal(await page.evaluate(()=>scrollX),0);
    assert.equal(await page.locator('#sheet').isVisible(),false,'a drag is not a tap');
    assert.equal(await overflow(page),0);
    await shot(page,'projects-desktop');
  } finally {await page.close();}
});

function projectNodeTextOutside(nodes:ReturnType<Page['locator']>) {
  return nodes.evaluateAll(items=>items.flatMap(node=>{
    const box = node.getBoundingClientRect(), tolerance = 0.5;
    const walker = document.createTreeWalker(node,NodeFilter.SHOW_TEXT), range = document.createRange();
    const outside:string[] = [];
    for (let text=walker.nextNode();text;text=walker.nextNode()) {
      if (!text.textContent?.trim()) continue;
      const element = text.parentElement!, content = element.getBoundingClientRect(), style = getComputedStyle(element);
      const clamped = style.overflowY==='hidden'&&style.webkitLineClamp!=='none';
      const ellipsis = style.overflowX==='hidden'&&style.textOverflow==='ellipsis';
      range.selectNodeContents(text);
      // Measure every line that reaches the visible area, including partially clipped lines.
      const lines = [...range.getClientRects()].filter(line=>!clamped||line.top<content.bottom);
      for (const line of lines) {
        const left = ellipsis ? Math.max(content.left,line.left) : line.left;
        const right = ellipsis ? Math.min(content.right,line.right) : line.right;
        const clipped = [element,element.parentElement!].find(parent=>{
          const clip = parent.getBoundingClientRect();
          return getComputedStyle(parent).overflowY==='hidden'&&(line.top<clip.top-tolerance||line.bottom>clip.bottom+tolerance);
        });
        if (clipped||left<box.left-tolerance||right>box.right+tolerance||line.top<box.top-tolerance||line.bottom>box.bottom+tolerance) {
          const vertical = (rect:DOMRect) => [rect.top-box.top,rect.bottom-box.top].map(value=>Number(value.toFixed(2)));
          outside.push(JSON.stringify({text:text.textContent.trim(),line:vertical(line),width:[left-box.left,right-box.left,box.width],
            clip:clipped?.className,clipBounds:clipped&&vertical(clipped.getBoundingClientRect()),node:vertical(box),lineHeight:style.lineHeight}));
          break;
        }
      }
    }
    return outside;
  }));
}

for (const width of [390,1440]) {
  test(`Projects graph shows each title once and explains the visible graph at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const sample = states['split-graph']!, request = sample.running.find(goal=>goal.id==='g7')!;
    const done = request.outcomes.find(outcome=>outcome.key==='feed')!;
    const longTitle = 'Preserve separators when sorting imported catalog item names (case-insensitive-and-Unicode)';
    const label = 'T-1001: Sort accounts', title = label+' accounts to the right report';
    const ticket = {...done.ticket!,label,title};
    const snapshot = {...states.idle!,projects:sample.projects,history:[{...request,id:'delivered-graph',title:'Update catalog reports',
      active:false,state:'delivered' as const,tickets:[ticket],outcomes:[
        {...done,key:'unicode',title:longTitle,ticket:undefined,dependsOn:[]},
        {...done,key:'catalog',title,ticket,dependsOn:[]},
      ]}]};
    const openGraph = (snapshot:DashboardView) => open('idle',{snapshot,width,mobile:width===390,path:'/projects?project=fixture-toolkit'});
    const legend = (page:Page) => page.locator('.graph-legend > li').evaluateAll(items=>items.map(item=>[...item.childNodes]
      .filter(node=>node.nodeType===Node.TEXT_NODE).map(node=>node.textContent).join('').trim()));
    const ungroup = async (page:Page) => {
      const group = page.getByRole('button',{name:'Group by request'});
      if (await group.getAttribute('aria-pressed')==='true') await group.click();
      assert.equal(await page.locator('.request-caption').count(),0);
      return group;
    };

    const page = await openGraph(snapshot);
    try {
      const group = await ungroup(page), nodes = page.locator('.project-node');
      assert.equal(await nodes.count(),2);
      await t.test('every visible text line stays inside its node',async()=>{
        assert.deepEqual(await projectNodeTextOutside(nodes),[]);
        assert.deepEqual(await nodes.locator('.graph-state').allTextContents(),['Delivered','Delivered']);
      });
      await t.test('the title and its prefix appear once per node',async()=>{
        for (const prefix of [longTitle,label]) {
          const node = nodes.filter({hasText:prefix});
          assert.equal((await node.innerText()).split(prefix).length,2,prefix);
          assert.equal((await node.getAttribute('aria-label'))!.split(prefix).length,2,prefix);
        }
      });
      await t.test('independent delivered tickets explain only their status',async()=>{
        assert.equal(await page.locator('path.project-edge').count(),0);
        assert.deepEqual(await legend(page),['Delivered']);
        await group.click();
        assert.equal(await page.locator('.request-caption').count(),1);
        assert.deepEqual(await legend(page),['Delivered','A caption above a ticket: the request it came from']);
      });
    } finally {await page.close();}

    const counted = await openGraph({...snapshot,running:[{...request,outcomes:request.outcomes.filter(outcome=>['base','registry'].includes(outcome.key))}],
      history:sample.history.filter(goal=>['g7-old1','g7-old2'].includes(goal.id)).map(goal=>({...goal,outcomes:goal.outcomes.filter(outcome=>outcome.key==='registry')}))});
    try {
      await ungroup(counted);
      await t.test('the arrow and counters have exactly the corresponding entries',async()=>{
        assert.equal(await counted.locator('path.project-edge').count(),1);
        const registry = counted.locator('.project-node[data-node="#41"]');
        assert.equal(await registry.locator('.node-rejected').innerText(),'✕2');
        assert.equal(await registry.locator('.graph-runs').innerText(),'↻ 3rd attempt');
        assert.deepEqual(await legend(counted),['Delivered','Repairing','A → B: B waits for A','✕ Verifier rejections','↻ Attempts of the ticket; tap one for how the earlier ones ended']);
      });
      await t.test('the live badge and counters stay inside their nodes',async()=>{
        assert.deepEqual(await projectNodeTextOutside(counted.locator('.project-node')),[]);
      });
      await t.test('a tap on the attempt badge lists how each earlier attempt ended',async()=>{
        await counted.locator('.project-node[data-node="#41"] .graph-runs').click();
        const attempts = counted.locator('.graph-attempts');
        assert.deepEqual((await attempts.locator('li').allInnerTexts()).map(text=>text.replace(/ · Deliver the Stage 2[^]*$/,'')),
          ['1st: Blocked · The Verifier rejected the adapter; the run stopped for re-planning.','2nd: Stopped · The run was cancelled.']);
        const box = (await attempts.boundingBox())!;
        assert.ok(box.x>=0&&box.x+box.width<=width,'the list fits the width: '+JSON.stringify(box));
        assert.equal(await counted.locator('#sheet[open], .desk-detail').count(),0,'the badge does not open the ticket');
      });
    } finally {await counted.close();}
  });
}

test('the project graph fits a phone held upright with a rotate hint, and fills a phone on its side; the page never scrolls sideways',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const [width,height] of [[360,780],[390,844],[430,932],[844,390]] as const) {
    const page = await open('split-graph',{width,height,mobile:true,path:'/projects'});
    try {
      await page.locator('.project-node').first().waitFor();
      const hint = height>width?'⟲ Rotate for the wide view':'Drag to pan · pinch or Ctrl+wheel to zoom';
      const graphHint = page.locator('.graph-hint');
      await graphHint.filter({hasText:hint}).waitFor();
      assert.equal(await graphHint.innerText(),hint);
      const [fitted,scale] = await page.evaluate(()=>{const node = document.querySelector<HTMLElement>('.graph-canvas')!, canvas = node.getBoundingClientRect(), view = document.querySelector('.graph-viewport')!.getBoundingClientRect();
        return [canvas.width<=view.width+1,Number(/scale\(([\d.]+)\)/.exec(node.style.transform)?.[1])];});
      // On its side the first view fits the width; upright it opens with readable node text and pans (#677).
      if (height>width) assert.ok(fitted||scale>=0.75,`${width}x${height} opens at scale ${scale}`);
      else assert.equal(fitted,true,'the first view fits the whole graph on its side');
      assert.equal(await overflow(page),0,`${width}x${height} overflows`);
      for (const box of await page.locator('.zoom-tools button').evaluateAll(items=>items.map(item=>item.getBoundingClientRect().height))) assert.ok(box>=44);
      assert.equal(await page.locator('#graph-full').isVisible(),true,'Full page is offered, also upright');
      await shot(page,'projects-'+width+'x'+height);
    } finally {await page.close();}
  }
});

test('Full page shows the graph alone with Exit in reach; a ticket opens over it; Esc, Exit and Back leave it',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const [width,height] of [[844,390],[1016,900]] as const) {
    const page = await open('split-graph',{width,height,mobile:width<1000,path:'/projects'});
    try {
      await page.locator('#graph-full').click();
      await page.waitForFunction(()=>document.documentElement.classList.contains('graph-full'));
      const exit = page.locator('#graph-exit');
      await exit.waitFor();
      const box = (await exit.boundingBox())!;
      assert.ok(box.height>=44 && box.y<80 && box.x+box.width>width-80,'Exit sits in the top corner');
      assert.equal(await page.locator('header.top').isVisible(),false,'no chrome');
      const panel = (await page.locator('.graph-panel').boundingBox())!;
      assert.ok(panel.width>=width-1 && panel.height>=height-1,'the whole viewport');
      assert.equal(await overflow(page),0);
      if (width<1000) await shot(page,'projects-full-landscape');
      await page.locator('.project-node').first().click();
      await page.locator('#sheet:not([hidden])').waitFor();
      assert.ok(await page.locator('#sheet').isVisible(),'the ticket opens over the full-page graph');
      await page.keyboard.press('Escape');
      await page.locator('#sheet').waitFor({state:'hidden'});
      assert.ok(await page.evaluate(()=>document.documentElement.classList.contains('graph-full')),'Esc closes the sheet first');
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

test('a ticket amended and resumed shows its repairs and holds in order',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [390,1016]) {
    const page = await open('resumed',{width});
    try {
      assert.match(await page.locator('#now-running .now-step-chip').first().textContent()??'',/^Developer repairing \(round 5\)/);
      const card = (await detail(page,'Feed publication')).locator('article');
      const all = await card.locator('.desk-step-line strong').allInnerTexts();
      assert.equal(all.filter(text=>/^Waited for you/.test(text)).length,2);
      assert.equal(all.filter(text=>text==='Repair').length,5);
      assert.ok(all.indexOf('Developer')<all.indexOf('Repair'));
      const rounds=await card.locator('.desk-lane h3').allInnerTexts();
      assert.deepEqual(rounds.filter(text=>/^Round /.test(text)),['Round 1 · initial attempt',
        ...[2,3,4,5,6].map(round=>'Round '+round+' · repair '+(round-1))]);
      assert.match(await card.locator('.desk-step',{hasText:'Waited for you'}).first().innerText(),/decided: re-planning/);
      assert.equal(await overflow(page),0);
      if (width===390) await shot(page,'resumed-phone');
    } finally {await page.close();}
  }
});

test('Start work keeps the chosen project and the draft when the page redraws, as on a phone turned sideways',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:390,height:844});
  try {
    // The graph preference makes a width change redraw open details.
    await page.evaluate(()=>localStorage.setItem('hf-request-view','graph'));
    await page.reload();
    await page.locator('.desk-heading').waitFor();
    await tab(page,'Now');
    await page.getByRole('button',{name:'Start work',exact:true}).click();
    await page.locator('#start-text').waitFor();
    assert.equal(await page.locator('#start-project').inputValue(),'fixture-toolkit');
    await page.locator('#start-project').selectOption('rust-workbench');
    await page.locator('#start-text').fill('Port the ledger to Rust');
    await resizeDashboard(page,844,390);
    await resizeDashboard(page,390,844);
    assert.equal(await page.locator('#start-project').inputValue(),'rust-workbench','the chosen project survives the redraw');
    assert.equal(await page.locator('#start-text').inputValue(),'Port the ledger to Rust');
    await page.getByRole('button',{name:'Send to the Orchestrator'}).click();
    await recordedAction('new');
    assert.deepEqual(recorded().at(-1),{kind:'new',project:'rust-workbench',text:'Port the ledger to Rust'});
  } finally {await page.close();}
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

test('Run again sends the ticket that stopped',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('blocked');
  try {
    await tab(page,'Needs you');
    const item = page.locator('.desk-case').first();
    assert.equal(await item.locator('.action-why').first().innerText(),'Starts a new request for #18.');
    page.once('dialog',dialog=>void dialog.accept());
    await item.getByRole('button',{name:'Run again',exact:true}).click();
    await recordedAction('retry');
    assert.equal(recorded().at(-1).outcome,'outcome','the blocked ticket\'s own outcome key');
  } finally {await page.close();}
});

test('Run again and Dismiss ask first, naming the ticket; a dismissal can be undone before it is sent',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('blocked');
  try {
    await tab(page,'Needs you');
    const item = page.locator('.desk-case').first();
    const runAgain = page.waitForEvent('dialog').then(async dialog=>{await dialog.dismiss();return dialog.message();});
    await item.getByRole('button',{name:'Run again',exact:true}).click();
    assert.match(await runAgain,/^Run #18 again\?/);
    assert.equal(recorded().length,0,'a declined confirmation runs nothing');
    let asked = '';
    page.on('dialog',dialog=>{asked=dialog.message();void dialog.accept();});
    await fromMore(item,'Dismiss');
    await page.locator('#toast button',{hasText:'Undo'}).waitFor();
    assert.match(asked,/^Dismiss #18 from Needs you\?/);
    await page.locator('#toast button',{hasText:'Undo'}).click();
    assert.match(await page.locator('#toast').innerText(),/^Kept #18 under Needs you\./);
    await page.clock.runFor(10_000);
    await nextDashboardPoll(page);
    assert.equal(recorded().length,0,'an undone dismissal is never sent');
    await fromMore(item,'Dismiss');
    await page.locator('#toast button',{hasText:'Undo'}).waitFor();
    await page.clock.fastForward(10_000);
    await recordedAction('dismiss');
    assert.deepEqual(recorded().map(entry=>entry.kind),['dismiss']);
  } finally {await page.close();}
});


test('a ticket opened over the full-page graph closes with Close, Back, Esc and a pull after the phone turns, and the graph stays full page',async t=>{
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
      await page.locator('.project-node').first().waitFor();
      await page.locator('#graph-full').click();
      await page.waitForFunction(()=>document.documentElement.classList.contains('graph-full'));
      for (const how of ['Close','Back','Esc','pull'] as const) {
        await rotate(first);
        await page.waitForTimeout(300);
        await page.locator('.project-node').first().click();
        await page.locator('#sheet:not([hidden])').waitFor();
        const title = await page.locator('#sheet-title').innerText();
        await rotate(second);
        await page.waitForTimeout(400);
        assert.equal(await page.locator('#sheet-title').innerText(),title,'the same ticket after turning');
        if (how==='Close') await page.locator('#sheet-close').click();
        else if (how==='Back') await page.goBack();
        else if (how==='pull') {
          // Pulling the handle down past a quarter of the sheet closes it, also after turning and over the full page.
          const bar = (await page.locator('.sheet-bar').boundingBox())!, panel = (await page.locator('.sheet-panel').boundingBox())!;
          await page.mouse.move(bar.x+bar.width/2,bar.y+8);await page.mouse.down();
          for (let step = 1; step<=8; step++) {await page.mouse.move(bar.x+bar.width/2,bar.y+8+panel.height*.4*step/8);await page.waitForTimeout(30);}
          await page.mouse.up();
        }
        else await page.keyboard.press('Escape');
        await page.locator('#sheet').waitFor({state:'hidden',timeout:3000});
        assert.ok(await page.evaluate(()=>document.documentElement.classList.contains('graph-full')),`${how} (${first} to ${second}, fallback ${fallback}): still full page`);
      }
      await page.locator('#graph-exit').click();
      await page.waitForFunction(()=>!document.documentElement.classList.contains('graph-full'));
    } finally {await context.close();}
  }
});

test('on the project graph a wait reads without a tap, nodes carry no request number nor a cut status, and Fit shows every node',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const [width,height] of [[390,844],[844,390],[1016,900]] as const) {
    const page = await open('split-graph',{width,height,mobile:width<1000,path:'/projects'});
    try {
      const graph = page.locator('.graph-viewport');
      await graph.locator('.project-node').first().waitFor();
      // A waiting chain: #45 waits for #41, which is running and says what it holds up; the arrow between them stands out.
      assert.equal(await graph.locator('.project-node[data-node="#45"] .node-reason').innerText(),'waits for #41 →');
      assert.match(await graph.locator('.project-node[data-node="#41"] .node-reason').innerText(),/^holds up #45/);
      assert.equal(await graph.locator('path.project-edge.blocking[data-from="#41"][data-to="#45"]').count(),1);
      assert.match(await page.locator('.graph-legend').innerText(),/Amber dashed arrow: what a waiting ticket still waits for/);
      // No bare request number; counters instead of a cut "rejected by V…"; the status word whole.
      const texts = await graph.locator('.project-node').allInnerTexts();
      assert.ok(texts.every(text=>!/\bR\d+\b/.test(text)),'no R-number on a node');
      assert.match(await graph.locator('.project-node[data-node="#41"]').innerText(),/✕2[\s\S]*↻ 3rd attempt/);
      assert.ok(await graph.locator('.graph-state').evaluateAll(items=>items.every(item=>item.scrollWidth<=item.clientWidth+1)),'no status cut mid-word');
      // Fit: every node wholly inside the view.
      await page.locator('.zoom-tools button',{hasText:'Fit'}).click();
      const outside = await page.evaluate(()=>{const view = document.querySelector('.graph-viewport')!.getBoundingClientRect();
        return [...document.querySelectorAll('.project-node')].filter(node=>{const box = node.getBoundingClientRect();
          return box.left<view.left-0.5||box.right>view.right+0.5||box.top<view.top-0.5||box.bottom>view.bottom+0.5;}).map(node=>(node as HTMLElement).dataset.node);});
      assert.deepEqual(outside,[],`${width}x${height}: nodes cut off after Fit`);
      if (width===390) assert.ok(await graph.locator('path.project-edge').evaluateAll(items=>items.every(item=>{const path = item as SVGPathElement, l = path.getTotalLength();
        return path.getPointAtLength(l).y>=path.getPointAtLength(0).y;})),'upright, the graph runs top to bottom');
      // The wait's blocker comes into view on a tap of its name.
      await page.locator('.zoom-tools button',{hasText:'+'}).click();
      await graph.locator('.project-node[data-node="#45"] .node-reason').click({force:true});
      await page.waitForFunction(()=>(document.activeElement as HTMLElement|null)?.dataset.node==='#41');
      assert.equal(await page.locator('#sheet').isVisible(),false,'the name pans; it does not open the sheet');
      await shot(page,'projects-waits-'+width+'x'+height);
    } finally {await page.close();}
  }
});
