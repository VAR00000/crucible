import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {ticketLink,timedEvents} from '../src/dashboard-data.ts';
import {dashboardView,goalView,type DashboardView,type GoalFacts,type TimedEvent} from '../src/dashboard-model.ts';
import {deliveredDetailFacts,longRequestTitle,narrowingReply} from './dashboard-fixtures.ts';
import {base,browser,detail,directory,fixture,fromMore,held,nextDashboardPoll,now,open,overflow,recorded,recordedAction,shot,signIn,skip,states,tab,use} from './dashboard-browser-fixture.ts';

for (const width of [390,1440]) test(`planning and CI receipts stay scoped on refresh at ${width}px`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const at = (seconds:number) => new Date(now-seconds*1000).toISOString();
  const ticket = {label:'#14',title:'Export monthly reports',url:'https://github.com/example/project/issues/14'};
  const second = {label:'#16',title:'Check totals',url:'https://github.com/example/project/issues/16'};
  const ci = {name:'Windows build',url:'https://github.com/example/project/actions/runs/42'};
  const secondCi = {name:'Public build',url:'https://github.com/example/project/actions/runs/43'};
  const capture = {ciChecks:[ci.name,secondCi.name]};
  const idle = states.idle!;
  const facts:GoalFacts = {...capture,id:'ci-goal',project:'fixture-toolkit',projectName:'Toolkit',title:'Prepare monthly exports',
    target:'main',pending:true,noWork:false,turns:[{at:at(60)}],tickets:[],admitted:false,outcomes:[]};
  const make = (facts:GoalFacts) => dashboardView([goalView(facts,now)],{...idle,health:{temporal:'up',worker:'up'}});
  const page = await open('idle',{width,mobile:width===390,snapshot:make(facts)});
  const refresh = async (facts:GoalFacts) => {
    writeFileSync(fixture,JSON.stringify(make(facts)));
    await nextDashboardPoll(page);
  };
  try {
    const row = page.locator('.desk-ticket');
    assert.match(await row.innerText(),/Prepare monthly exports/);
    await refresh({...facts,tickets:[ticket,second]});
    assert.match(await row.innerText(),/#14 #16[\s\S]*Export monthly reports · Check totals/);
    const body = await detail(page,ticket.title);
    for (const bound of [ticket,second])
      assert.equal(await body.getByRole('link',{name:`${bound.label} ${bound.title}`}).getAttribute('href'),bound.url);
    const step = body.getByLabel('Pipeline',{exact:true}).locator('.desk-step').filter({hasText:ci.name});
    assert.equal(await step.count(),1);
    assert.match(await step.innerText(),/Not started/);
    await shot(page,`planning-ci-${width}`);
    await refresh({...facts,pending:false,ready:true,starting:true,tickets:[ticket,second]});
    assert.equal(await step.count(),1);
    assert.match(await step.innerText(),/Not started/);
    await shot(page,`starting-ci-${width}`);
    const exportDirectory=mkdtempSync(join(directory,'ci-export-'));
    const launch={sequence:1,revision:0,stage:'Waiting for CI',invocation:'public-export',directory:exportDirectory,
      candidate:'a'.repeat(40),base:'b'.repeat(40),at:at(40),ci:{name:ci.name},
      detail:'Waiting for the public CI export and matching push run.'};
    const observed=()=>timedEvents(directory,[launch])[0]!;
    const progress=(status:string,seconds:number,conclusion?:string)=>{
      writeFileSync(join(exportDirectory,'ci-progress.json'),JSON.stringify({identity:launch.invocation,
        candidate:launch.candidate,base:launch.base,name:ci.name,url:ci.url,github:{status,conclusion},at:at(seconds)}));
      return observed();
    };
    const update = (events:TimedEvent[],delivered=false) => refresh({...facts,pending:false,admitted:true,tickets:[ticket],
      status:delivered?'COMPLETED':'RUNNING',closedAt:delivered?at(0):undefined,outcomes:[{key:'export',title:ticket.title,ticket,
        dependencies:[],events,repairs:[],acceptance:[],...(delivered?{receipt:{status:'Delivered'}}:{})}]});
    await update([observed()]);
    assert.match(await step.innerText(),/starting/);
    assert.equal(await step.getByRole('link',{name:'CI run'}).count(),0);
    await shot(page,`preparing-ci-${width}`);
    const start=progress('queued',30);
    await update([start]);
    assert.match(await step.innerText(),/Queued on GitHub/);
    await shot(page,`ci-queued-${width}`);
    const running=progress('in_progress',20);
    await update([running]);
    assert.equal(await step.count(),1);
    assert.equal(await step.getAttribute('data-marker'),'running');
    assert.match(await step.innerText(),/CI running/);
    assert.equal(await step.getByRole('link',{name:'CI run'}).getAttribute('href'),ci.url);
    assert.match(await step.locator('.desk-step-time').innerText(),/\d+ s/);
    assert.equal(await overflow(page),0);
    await shot(page,`ci-running-${width}`);
    await update([progress('completed',18,'cancelled')]);
    assert.equal(await step.count(),1);
    assert.equal(await step.getAttribute('data-marker'),'neutral');
    assert.match(await step.innerText(),/cancelled/);
    assert.equal(await step.getByRole('link',{name:'CI run'}).getAttribute('href'),ci.url);
    await step.evaluate(row=>row.scrollIntoView({block:'center'}));
    await shot(page,`ci-cancelled-${width}`);
    const passed:TimedEvent={...running,stage:'CI passed',at:at(16),detail:undefined,github:{status:'completed',conclusion:'success'},ci:{...ci,conclusion:'success'}};
    const failed:TimedEvent={stage:'CI failed',directory:'a/second-ci',at:at(14),ci:{...secondCi,conclusion:'failure'}};
    const secondStep=body.getByLabel('Pipeline',{exact:true}).locator('.desk-step').filter({hasText:secondCi.name});
    const prior=[start,running,passed,failed];
    await update(prior);
    assert.equal(await secondStep.getByRole('link',{name:'CI run'}).getAttribute('href'),secondCi.url);
    const newRunUrl='https://github.com/example/project/actions/runs/44';
    const retry:TimedEvent[]=[...prior,{stage:'NeedsOwner',directory:'a/developer',at:at(12)},
      {stage:'Submitted',directory:'a/developer',at:at(9)},
      {...running,directory:'a/recheck-ci',at:at(6),ci:{...ci,url:newRunUrl}}];
    await update(retry);
    assert.equal(await step.getAttribute('data-marker'),'running');
    assert.equal(await secondStep.count(),1);
    assert.match(await secondStep.innerText(),/Not started/);
    assert.equal(await secondStep.getByRole('link',{name:'CI run'}).count(),0);
    assert.equal(await step.getByRole('link',{name:'CI run',exact:true}).getAttribute('href'),newRunUrl);
    await step.getByText('Earlier CI attempts').click();
    assert.equal(await step.getByRole('link',{name:'passed',exact:true}).getAttribute('href'),ci.url);
    await shot(page,`ci-recheck-${width}`);
    await update([...retry,{...passed,directory:'a/recheck-ci',at:at(4),ci:{...passed.ci!,url:newRunUrl}},
      {...failed,stage:'CI passed',directory:'a/recheck-second-ci',at:at(2),ci:{...secondCi,conclusion:'success'}},
      {stage:'Delivered',directory:'a/developer',at:at(0)}],true);
    assert.equal(await step.count(),1);
    assert.equal(await step.getAttribute('data-marker'),'passed');
    assert.match(await step.innerText(),/passed/);
  } finally {await page.close();}
});

for (const width of [390,1440]) {
  test(`History search and filters at ${width}px`,async t=>{
    const unavailable = skip();
    if (unavailable) return t.skip(unavailable);
    const phone = width===390;
    const page = await open('idle',{width,mobile:phone,path:'/#history'});
    const queue = page.getByRole('region',{name:'Ticket queue'});
    const toggle = queue.getByRole('button',{name:'Search and filter tickets'});
    const search = queue.getByLabel('Search tickets',{exact:true});
    const project = queue.getByLabel('Filter by project');
    const status = queue.getByLabel('Filter by status');
    const sort = queue.getByLabel('Sort tickets');
    const toolbar = queue.locator('.desk-filters');
    const group = queue.getByRole('rowheader');
    const graph = group.getByRole('button',{name:'Project graph'});
    const chips = queue.locator('.desk-filter-chip');
    const checkGroupLayout = async () => {
      const controls = await toolbar.boundingBox();
      const header = await group.boundingBox();
      const link = await graph.boundingBox();
      assert.ok(controls&&header&&link);
      assert.ok(controls.y+controls.height<=header.y+1,'toolbar ends before the group header');
      assert.ok(link.y>=header.y&&link.y+link.height<=header.y+header.height);
      assert.ok(link.x>=header.x&&link.x+link.width<=header.x+header.width);
      for (const label of await group.locator('strong,.muted').all()) {
        const box = await label.boundingBox();
        assert.ok(box&&(box.x+box.width<=link.x||box.y+box.height<=link.y),'group text clears the graph link');
      }
      assert.equal(await overflow(page),0);
    };
    try {
      if (phone) {
        assert.equal(await search.isVisible(),false,'phone search starts collapsed');
        assert.equal(await toggle.count(),1);
        assert.equal(await toggle.getAttribute('aria-expanded'),'false');
        for (const control of [project,status,sort]) assert.equal(await control.isVisible(),false);
        await checkGroupLayout();
        await toggle.tap();
        assert.equal(await toggle.getAttribute('aria-expanded'),'true');
        for (const control of [search,project,status,sort]) assert.ok(await control.isVisible());
        await checkGroupLayout();
        await shot(page,'queue-filters-open-390');
        await search.fill('Median');
        await project.selectOption('fixture-toolkit');
        await status.selectOption('Delivered');
        await sort.selectOption('ticket:false');
        await toggle.tap();
        assert.equal(await toggle.getAttribute('aria-expanded'),'false');
        for (const control of [search,project,status,sort]) assert.equal(await control.isVisible(),false);
        assert.deepEqual(await chips.allInnerTexts(),['Search: Median','Project: fixture-toolkit','Status: Delivered']);
        assert.deepEqual(await queue.locator('.desk-ticket strong').allInnerTexts(),['Add Median expense line to text report summary']);
        await checkGroupLayout();
        await shot(page,'queue-filters-collapsed-390');
        await toggle.press('Enter');
        assert.deepEqual(await Promise.all([search,project,status,sort].map(control=>control.inputValue())),
          ['Median','fixture-toolkit','Delivered','ticket:false']);
        await search.fill('');
        await project.selectOption('');
        await status.selectOption('');
        await toggle.press('Enter');
        assert.equal(await chips.count(),0);
        await page.keyboard.press('/');
        assert.equal(await toggle.getAttribute('aria-expanded'),'true');
        assert.ok(await search.evaluate(node=>document.activeElement===node));
      } else {
        assert.equal(await toggle.count(),0);
        assert.equal(await sort.isVisible(),false);
        assert.ok(await queue.getByRole('columnheader',{name:'Updated'}).getByRole('button').isVisible());
        const fields = await Promise.all([search,project,status].map(control=>control.boundingBox()));
        assert.ok(fields.every(field=>field&&Math.abs(field.y-fields[0]!.y)<8),'desktop filters share one row');
        assert.ok(fields[0]!.x<fields[1]!.x&&fields[1]!.x<fields[2]!.x);
        await checkGroupLayout();
        await shot(page,'queue-filters-desktop-1440');
      }
      await graph.click();
      await page.getByRole('heading',{name:'Projects',exact:true,level:1}).waitFor();
    } finally {await page.close();}
  });
}

for (const width of [390,1440]) {
  test(`ticket tiles and their drill-downs at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const idle = states.idle!;
    const startedAt = new Date(now-60_000).toISOString();
    const goal = (id:string):DashboardView['running'][number] => ({
      id,project:'tile-fixture',projectName:'Tile fixture',title:id,tickets:[],state:'running',step:'Working',
      rounds:0,pipeline:[],outcomes:[],active:true,needsYou:false,actions:[],startedAt,
    });
    const active = goal('Mixed ticket goal');
    active.outcomes = ([
      {key:'checks',title:'Validate exports',state:'running',phase:'in-progress',step:'Check 1 of 2'},
      {key:'repair',title:'Repair rounding',state:'running',phase:'repairing',step:'Developer repairing'},
      {key:'ci',title:'Verify imports remotely',state:'waiting',phase:'external-wait',step:'Waiting for CI'},
      {key:'queued',title:'Queue scheduling',state:'queued',phase:'not-started',step:'Waiting to start'},
      {key:'blocked',title:'Choose a format',state:'blocked',phase:'blocked',step:'Blocked'},
      {key:'delivered',title:'Deliver totals',state:'delivered',phase:'delivered',step:'Delivered',since:startedAt},
    ] as const).map((outcome,index)=>({...outcome,rounds:0,pipeline:[],repairs:[],
      ticket:{label:'#'+(index+1),url:'https://github.com/example/tile-fixture/issues/'+(index+1),title:outcome.title}}));
    active.outcomes[0]!.team = [{name:'Check helper'}];
    const repair = active.outcomes[1]!;
    const repairLink = (id:string,url:string) => ticketLink({intake:active.id,outcome:repair.key,title:repair.title,
      ticket:{tracker:'github',id,url}})!;
    repair.ticket = repairLink('002','https://api.github.com/repos/EXAMPLE/tile-fixture/issues/002');
    const planning = {...goal('Planning placeholder'),state:'planning' as const};
    const historical = {...goal('Previously delivered'),state:'delivered' as const,active:false,
      outcomes:[
        {...active.outcomes[0]!,state:'delivered' as const,phase:'delivered' as const,team:undefined},
        {...repair,state:'delivered' as const,phase:'delivered' as const,
          ticket:repairLink('2','https://github.com/example/tile-fixture/issues/2')},
      ]};
    historical.startedAt = new Date(now-120_000).toISOString();
    const other = {...goal('Other goal'),project:'other',projectName:'Other project',
      outcomes:[{...active.outcomes[0]!,title:'Validate invoices',team:undefined}]};
    const snapshot = {...idle,running:[active,planning,other],needsYou:[active],history:[historical],
      projects:[{id:active.project,name:active.projectName,canStart:true},{id:other.project,name:other.projectName,canStart:true}]};
    const page = await open('idle',{snapshot,width,mobile:width===390,path:'/#running'});
    try {
      const tiles = page.locator('.desk-metric');
      const sections = page.locator('[data-now-section]');
      const rows = (index:number)=>sections.nth(index).locator('[data-desk-row]');
      assert.equal(await tiles.count(),4);
      assert.equal(await overflow(page),0);
      await shot(page,`ticket-tiles-${width}`);
      const titles = [['Fix the crash on a CSV with a header but no data rows'],
        ['Validate exports','Repair rounding','Verify imports remotely','Validate invoices','Planning placeholder'],
        ['Queue scheduling'],['Deliver totals']];
      for (const [index,expected] of titles.entries()) {
        await tiles.nth(index).click();
        assert.equal(await sections.nth(index).evaluate(node=>node===document.activeElement),true);
        assert.equal(await rows(index).count(),Number(await tiles.nth(index).locator('strong').innerText()));
        assert.deepEqual((await rows(index).locator('.desk-ticket strong').allInnerTexts()).sort(),expected.sort());
      }
      Object.assign(active.outcomes[2]!,{state:'delivered',phase:'delivered',step:'Delivered',since:startedAt});
      writeFileSync(fixture,JSON.stringify(snapshot));
      await nextDashboardPoll(page);
      assert.deepEqual(await tiles.locator('strong').allInnerTexts(),['1','4','1','2']);
      assert.deepEqual((await rows(3).locator('.desk-ticket strong').allInnerTexts()).sort(),['Deliver totals','Verify imports remotely']);
    } finally {await page.close();}
  });
}

test('Now grids show the project, filter by project and text, resize columns and keep the view across a refresh',async t=>{
  if (skip()) return t.skip(skip() as string);
  const idle = states.idle!;
  const startedAt = new Date(now-60_000).toISOString();
  const longTitle = 'Reconcile the monthly ledger exports with the archived invoice batches before the audit window closes';
  const goal = (id:string,project:string,projectName:string,title:string):DashboardView['running'][number] => ({
    id,project,projectName,title:id,tickets:[],state:'running',step:'Working',rounds:0,pipeline:[],active:true,needsYou:false,actions:[],startedAt,
    outcomes:[{key:id+'-t',title,state:'running',phase:'in-progress',step:'Check 1 of 2',rounds:0,pipeline:[],repairs:[],
      ticket:{label:'#7',url:'https://github.com/example/'+project+'/issues/7',title}}],
  });
  const first = goal('First goal','tile-fixture','Tile fixture',longTitle), second = goal('Second goal','other','Other project','Validate invoices');
  const snapshot = {...idle,running:[first,second],needsYou:[],history:[],
    projects:[{id:'tile-fixture',name:'Tile fixture',canStart:true},{id:'other',name:'Other project',canStart:true}]};
  const page = await open('idle',{snapshot,width:1440,path:'/#running'});
  try {
    const running = page.locator('#now-running');
    const rows = running.locator('[data-desk-row]');
    const project = page.getByLabel('Filter by project');
    const search = page.getByRole('searchbox',{name:'Search tickets'});
    assert.equal(await running.getByRole('columnheader',{name:'Project'}).count(),1);
    assert.deepEqual((await running.locator('.desk-cell-project .desk-cell-value').allInnerTexts()).sort(),['Other project','Tile fixture']);
    assert.deepEqual(await running.locator('.desk-ticket-number').allInnerTexts(),['#7','#7']);
    assert.equal(await running.locator('.desk-ticket',{hasText:'Reconcile'}).getAttribute('title'),longTitle,'a truncated title keeps its full text');
    await project.selectOption('other');
    assert.deepEqual(await rows.locator('.desk-ticket strong').allInnerTexts(),['Validate invoices']);
    await project.selectOption('');
    await search.fill('ledger');
    assert.deepEqual(await rows.locator('.desk-ticket strong').allInnerTexts(),[longTitle]);
    await search.fill('');
    await project.selectOption('tile-fixture');
    const header = running.getByRole('columnheader',{name:'Ticket'});
    const before = (await header.boundingBox())!.width;
    const handle = header.getByRole('separator',{name:'Resize Ticket column'});
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width/2-120,box.y+box.height/2,{steps:4});
    await page.mouse.up();
    const narrowed = (await header.boundingBox())!.width;
    assert.ok(Math.abs(narrowed-(before-120))<4,`dragging narrows the column by the distance moved (${before} to ${narrowed})`);
    await page.reload();
    await page.locator('#now-running').waitFor();
    assert.equal(await project.inputValue(),'tile-fixture');
    assert.deepEqual(await rows.locator('.desk-ticket strong').allInnerTexts(),[longTitle]);
    assert.ok(Math.abs((await running.getByRole('columnheader',{name:'Ticket'}).boundingBox())!.width-narrowed)<4,'the dragged width survives a refresh');
  } finally {await page.close();}
});

test('Now filters by status, keeps filtering fresh snapshots, and its resize handles stay inside the grid',async t=>{
  if (skip()) return t.skip(skip() as string);
  const idle = states.idle!;
  const startedAt = new Date(now-60_000).toISOString();
  const goal = (id:string,title:string,state:'running'|'queued'):DashboardView['running'][number] => ({
    id,project:'tile-fixture',projectName:'Tile fixture',title:id,tickets:[],state:'running',step:'Working',rounds:0,pipeline:[],active:true,needsYou:false,actions:[],startedAt,
    outcomes:[{key:id+'-t',title,state,phase:state==='running'?'in-progress':'not-started',step:state==='running'?'Check 1 of 2':'Queued',rounds:0,pipeline:[],repairs:[],
      ticket:{label:'#'+id.length,url:'https://github.com/example/tile-fixture/issues/'+id.length,title}}],
  });
  const snapshot = (goals:DashboardView['running']) => ({...idle,running:goals,needsYou:[],history:[],
    projects:[{id:'tile-fixture',name:'Tile fixture',canStart:true}]});
  const first = goal('First','Validate invoices','running'), second = goal('Second goal','Archive receipts','queued');
  const page = await open('idle',{snapshot:snapshot([first,second]),width:1440,path:'/#running'});
  try {
    const titles = () => page.locator('.now-board [data-desk-row] .desk-ticket strong').allInnerTexts();
    const status = page.locator('.now-filters').getByLabel('Filter by status');
    const options = await status.locator('option').allInnerTexts();
    assert.ok(['All statuses','In progress','Queued'].every(label=>options.includes(label)),options.join());
    await status.selectOption('Queued');
    assert.ok((await titles()).includes('Archive receipts'));
    assert.ok(!(await titles()).includes('Validate invoices'),'a status filter hides rows with another status');
    assert.deepEqual([...new Set(await page.locator('.now-board [data-desk-row] .desk-cell-status').allInnerTexts())],['Queued']);
    await status.selectOption('');
    for (const wrap of await page.locator('.now-table-wrap').all())
      assert.ok(await wrap.evaluate(node=>node.scrollWidth<=node.clientWidth),'the last resize handle never makes the grid scroll sideways');
    const header = page.locator('#now-running').getByRole('columnheader',{name:'Ticket'});
    const before = (await header.boundingBox())!.width;
    const box = (await header.getByRole('separator').boundingBox())!;
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.down({button:'right'});
    await page.mouse.move(box.x+box.width/2-120,box.y+box.height/2,{steps:4});
    await page.mouse.up({button:'right'});
    await page.keyboard.press('Escape');
    assert.ok(Math.abs((await header.boundingBox())!.width-before)<2,'a right-click never resizes a column');
    const search = page.getByRole('searchbox',{name:'Search tickets'});
    await search.fill('ledger');
    assert.deepEqual(await titles(),[]);
    writeFileSync(fixture,JSON.stringify(snapshot([first,second,goal('Third goal x','Reconcile the ledger','running')])));
    await nextDashboardPoll(page);
    assert.deepEqual(await titles(),['Reconcile the ledger']);
    await search.fill('ledger ');
    assert.deepEqual(await titles(),['Reconcile the ledger'],'typing after a snapshot update filters the new snapshot');
    await search.fill('');
    await status.selectOption('Queued');
    await page.reload();
    await page.locator('#now-running').waitFor();
    assert.equal(await status.inputValue(),'Queued','the status filter survives a refresh');
    assert.ok(!(await titles()).includes('Validate invoices'));
  } finally {await page.close();}
});

test('History grid sorts by project and keeps its filters and sort across a refresh',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle',{width:1440,path:'/#history'});
  try {
    const queue = page.getByRole('region',{name:'Ticket queue'});
    const grid = queue.getByRole('table',{name:'Tickets'});
    const headers = await grid.getByRole('columnheader').allInnerTexts();
    assert.ok(headers.some(text=>text.startsWith('Project')),'the grid has a Project column');
    const sort = grid.getByRole('columnheader',{name:'Project',exact:true});
    await sort.getByRole('button').click();
    assert.equal(await sort.getAttribute('aria-sort'),'ascending');
    const groups = () => grid.getByRole('rowheader').locator('strong').allInnerTexts();
    const ascending = await groups();
    assert.deepEqual(ascending,[...ascending].sort((a,b)=>a.localeCompare(b)));
    await sort.getByRole('button').click();
    assert.equal(await sort.getAttribute('aria-sort'),'descending');
    assert.deepEqual(await groups(),[...ascending].reverse());
    await queue.getByLabel('Filter by project').selectOption('fixture-toolkit');
    await queue.getByLabel('Search tickets',{exact:true}).fill('Median');
    await page.reload();
    await tab(page,'History');
    await queue.waitFor();
    assert.equal(await queue.getByLabel('Filter by project').inputValue(),'fixture-toolkit');
    assert.equal(await queue.getByLabel('Search tickets',{exact:true}).inputValue(),'Median');
    assert.equal(await queue.getByRole('columnheader',{name:'Project',exact:true}).getAttribute('aria-sort'),'descending');
    assert.deepEqual(await queue.locator('.desk-ticket strong').allInnerTexts(),['Add Median expense line to text report summary']);
  } finally {await page.close();}
});

for(const width of [390,1440]) {
  test(`machine leases share a readable row at ${width}px`,async t=>{
    const unavailable=skip();
    if(unavailable)return t.skip(unavailable);
    const since=new Date(now-60_000).toISOString(),requestedAt=new Date(now-20_000).toISOString();
    const snapshot:DashboardView={...states.idle!,machineLeases:{
      held:[{kind:'suite',exclusive:true,pid:4100,requestedAt:since,acquiredAt:since}],
      waiting:[{kind:'agent',exclusive:false,pid:8200,requestedAt,work:'agent',waitReason:'exclusive suite lease held'}],
      expired:[{kind:'browser',exclusive:false,pid:6100,requestedAt:since,expiredAt:requestedAt,expiryReason:'heartbeat missed'}],
    }};
    const page=await open('idle',{snapshot,width,mobile:width===390});
    try {
      assert.equal(await page.getByRole('region',{name:'Machine leases'}).count(),0);
      await tab(page,'Projects');
      const row=page.getByRole('region',{name:'Machine leases'});
      assert.match(await row.innerText(),/Held · suite \(exclusive\) · PID 4100/);
      assert.match(await row.innerText(),/Waiting · agent · Crucible PID 8200 · exclusive suite lease held/);
      assert.match(await row.innerText(),/Expired · browser · PID 6100 · heartbeat missed/);
      assert.equal(await row.locator('time').nth(0).getAttribute('datetime'),since);
      assert.equal(await row.locator('time').nth(1).getAttribute('datetime'),requestedAt);
      assert.equal(await row.locator('time').nth(2).getAttribute('datetime'),requestedAt);
      const bounds=await row.boundingBox();
      assert.ok(bounds&&bounds.x>=0&&bounds.x+bounds.width<=width);
      assert.ok(await overflow(page)<=1);
    } finally {await page.close();}
  });
}

for (const width of [390,1440]) {
  test(`a 200-character planning title wraps in the request panel at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const desktop = width===1440;
    const planning = states.busy!.running.find(request=>request.state==='planning')!;
    const title = longRequestTitle;
    const snapshot = dashboardView([{...planning,title}],{...states.idle!,health:{worker:'up',temporal:'up'}});
    const page = await open('idle',{snapshot,width,mobile:!desktop});
    try {
      const row = page.getByRole('button',{name:new RegExp(title)});
      const rowTitle = row.locator('strong');
      assert.equal(await row.getAttribute('title'),title);
      if(desktop)assert.ok(await rowTitle.evaluate(node=>node.scrollWidth>node.clientWidth));
      else assert.ok(await rowTitle.evaluate(node=>node.scrollWidth<=node.clientWidth+1&&
        node.clientHeight>=2*parseFloat(getComputedStyle(node).lineHeight)&&node.scrollHeight<=node.clientHeight+1),
        'the phone row wraps a long title without clipping it');
      assert.equal(await overflow(page),0);
      await row.click();
      const body = page.locator('#sheet-body');
      const heading = body.getByRole('heading',{name:title,exact:true});
      await heading.waitFor();
      assert.equal(await heading.innerText(),title);
      const layout = await heading.evaluate(node=>({width:node.clientWidth,height:node.clientHeight,
        scrollWidth:node.scrollWidth,lineHeight:parseFloat(getComputedStyle(node).lineHeight),overflowY:getComputedStyle(node).overflowY}));
      assert.ok(layout.height>=2*layout.lineHeight-1,'heading wraps onto multiple lines: '+JSON.stringify(layout));
      assert.equal(layout.overflowY,'visible','the heading does not clip the title');
      assert.ok(layout.scrollWidth<=layout.width+1,'the title fits horizontally: '+JSON.stringify(layout));
      assert.ok(await body.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
      assert.equal(await overflow(page),0);
      assert.equal(await page.locator('#sheet-title').getAttribute('title'),title);
      assert.ok(await page.getByRole('dialog',{name:title,exact:true}).isVisible());
      const step = body.locator('[aria-label=Pipeline] [aria-current=step]');
      assert.match(await step.locator('.desk-step-line > strong').innerText(),/^Planning\b/);
      assert.equal(await step.locator('.desk-step-current,.step-current').count(),0);
    } finally {await page.close();}
  });
}

for (const width of [390,1440]) {
  test(`ticket timeline with recorded triage and checks at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const state = mkdtempSync(join(directory,'triage-'));
    const request = goalView(await deliveredDetailFacts(state,now,{recordTriageAndIntegration:true,triageReply:narrowingReply}),now);
    const snapshot = dashboardView([request],{...states.idle!,state,health:{worker:'up',temporal:'up'}});
    const page = await open('idle',{snapshot,width,mobile:width===390,path:'/#detail='+request.id});
    try {
      const steps = page.locator('#desk-detail .desk-step');
      const triage = steps.filter({has:page.getByText('Orchestrator triage',{exact:true})});
      const checks = steps.filter({has:page.getByText('Checks',{exact:true})});
      await t.test('triage expands to show the completed decision, reason and direction',async()=>{
        assert.equal(await triage.count(),1);
        const decision = triage.locator('details');
        assert.equal(await decision.count(),1,'the triage row has an expandable decision');
        assert.equal(await decision.getAttribute('open'),null);
        await decision.locator('summary').click();
        assert.match(await decision.locator('summary').innerText(),/Completed.*Proposed narrowing the ticket/);
        assert.ok(await decision.getByText('Import rounding can ship separately.',{exact:true}).isVisible());
        assert.ok(await decision.getByText('New rounding rules are deferred.',{exact:false}).isVisible());
        assert.ok(await decision.getByText('Follow-up work · Add import rounding',{exact:false}).isVisible());
        assert.deepEqual(await decision.getByRole('list',{name:'Acceptance to keep'}).getByRole('listitem').allInnerTexts(),[
          'Keep totals in integer cents.','Keep the current export format.','Leave the new rounding switch off by default.',
        ]);
      });
      await t.test('checks list both runs of each check with separate durations',async()=>{
        assert.deepEqual(await checks.getByRole('list',{name:'Candidate'}).getByRole('listitem').allInnerTexts(),
          ['npm run check · passed in 30 s','npm test · passed in 16 s']);
        assert.deepEqual(await checks.getByRole('list',{name:'Integration'}).getByRole('listitem').allInnerTexts(),
          ['npm run check · passed in 2 s','npm test · passed in 3 s']);
      });
      assert.equal(await overflow(page),0);
      await triage.evaluate(node=>node.scrollIntoView({block:'start'}));
      for (const step of [triage,checks]) {
        const box = await step.boundingBox();
        assert.ok(box && box.y>=0 && box.y+box.height<=page.viewportSize()!.height,'the full step fits in the screenshot');
      }
      await shot(page,'ticket-timeline-triage-checks-'+width);
    } finally {await page.close();}
  });
}

for (const width of [1440,390]) {
  test(`What's new uses the shared release footer and sends the current activation at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const releaseId = '2026.01.15';
    const snapshot:DashboardView = {...states.idle!,releaseChannel:'canary',updateAvailable:'1.3.0-canary.20260116',
      whatsNew:{releaseId,version:'1.3.0-canary.20260115',since:'1.2.1',sections:[
        {version:'1.3.0',changes:['Fixture release.'],actions:[{text:'Run `crucible whatsnew`.'}]},
      ]}};
    const page = await open('idle',{snapshot,width,mobile:width<1024});
    try {
      assert.match(await page.locator('#state').innerText(),/canary channel.*Update available 1\.3\.0-canary\.20260116/);
      await page.getByRole('link',{name:"What's new"}).click();
      await page.getByRole('heading',{name:"What's new"}).waitFor();
      await page.getByRole('heading',{name:'What to do after updating'}).waitFor();
      assert.equal(await page.locator('#whats-new-page code').innerText(),'crucible whatsnew');
      assert.ok(await overflow(page)<=1);
      await page.getByRole('button',{name:'Dismiss'}).click();
      await recordedAction('dismiss-whats-new');
      assert.deepEqual(recorded().at(-1),{kind:'dismiss-whats-new',releaseId});
      await page.waitForURL(new URL('/',base).href);
    } finally {await page.close();}
  });
}

for (const width of [1440,390]) {
  test(`delivered single-ticket detail at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const state = mkdtempSync(join(directory,'delivered-'));
    const request = goalView(await deliveredDetailFacts(state,now),now);
    const timing = request.outcomes[0]!.checkTime!;
    // The first delivery is also the only data point in the project's timing trend.
    timing.trend = [{fast:timing.fast}];
    const snapshot = dashboardView([request],{...states.idle!,state,health:{worker:'up',temporal:'up'}});
    const desktop = width===1440;
    const page = await open('idle',{snapshot,width,mobile:!desktop,path:'/#detail='+request.id});
    try {
      const panel = page.locator('#desk-detail');
      await panel.waitFor();
      const steps = panel.locator('[aria-label=Pipeline] [data-marker]');
      await t.test('each completed delivery step shows the green tick',async()=>{
        for (const name of ['Developer','Verifier','Checks','Merged']) {
          const step = steps.filter({has:page.locator('.desk-step-line > strong',{hasText:new RegExp('^'+name+'(?: \\(|$)')})});
          assert.equal(await step.getAttribute('data-marker'),'passed',name);
          assert.equal(await step.locator('.desk-marker').innerText(),'✓');
        }
      });
      await t.test('the headline reflects delivery',async()=>{
        const headline = await panel.locator('.desk-current').innerText();
        assert.match(headline,/Delivered to main\./);
        assert.doesNotMatch(headline,/still pending/i);
      });
      await t.test('check results have one row per run followed by the total',async()=>{
        const results = panel.locator('.check-results');
        assert.deepEqual(await results.locator('li').allInnerTexts(),[
          'npm run check (candidate) · passed in 30 s','npm test (clean checkout) · passed in 16 s','mutation: not configured','coverage: not configured',
        ]);
        assert.match(await results.innerText(),/Total check time: 47 s$/);
      });
      await t.test('the finished worker output and review follow-up are visible',async()=>{
        assert.deepEqual(await panel.locator('.finished-worker-output li').allInnerTexts(),[
          'Developer · Kept report totals in integer cents.', 'Verifier · Reviewed the rounding path and its tests.',
        ]);
        assert.ok(await panel.locator('.ticket-findings').getByText('Consider covering a very large ledger.',{exact:true}).isVisible());
      });
      await t.test('the merge has no zero duration and the detail fits',async()=>{
        assert.doesNotMatch(await panel.innerText(),/(?<!\d)0 s\b/);
        assert.equal(await overflow(page),0);
      });
    } finally {await page.close();}
  });
}

for (const width of [390,1440]) {
  test(`worker banners follow the activity rule and fit at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const state = 'C:\\work\\'+'W'.repeat(62);
    const intake = '420f8fa4-b4b2-45c1-8c4d-d10336724987';
    const exit = 'Last Factory worker exit at 12:00: process disappeared';
    const base = states.running!;
    const health = {worker:'down' as const,temporal:'up' as const,lastWorkerExit:exit};
    const idle = dashboardView([],{...base,state,health});
    const snapshot = dashboardView([{...base.running[0]!,id:intake}],{...base,state,
      health:{...health,longPathWarning:'State path: '+state}});
    assert.equal(state.length,70);
    assert.equal(snapshot.banners.length,2);
    assert.ok(snapshot.banners[1]!.includes(`crucible run --intake ${intake} --state "${state}"`));
    assert.ok(snapshot.banners[1]!.endsWith(exit));
    const options = {width,mobile:width===390};
    const idlePage = await open('idle',{...options,snapshot:idle});
    try {assert.deepEqual(await idlePage.locator('#banners .banner').allInnerTexts(),[]);}
    finally {await idlePage.close();}
    for (const path of ['/', '/projects']) {
      const page = await open('running',{...options,path,snapshot});
      try {
        // A stopped worker shows once it has lasted a minute (#958).
        await page.clock.runFor(61_000);
        const fold = page.locator('#banners .banner-fold');
        const summary = fold.locator('summary');
        await page.waitForFunction(()=>document.querySelector('#banners .banner-fold summary')?.textContent==='2 warnings');
        const banners = fold.locator('.banner');
        assert.equal(await banners.first().isVisible(),false);
        await summary.click();
        assert.deepEqual(await banners.locator('.warning-message').allTextContents(),snapshot.banners);
        assert.deepEqual(await page.evaluate(()=>({
          width:window.innerWidth,fits:document.documentElement.scrollWidth<=window.innerWidth
        })),{width,fits:true},path);
        for (const banner of await banners.all()) {
          assert.ok(await banner.isVisible());
          assert.ok(await banner.evaluate(node=>{
            const range = document.createRange();
            range.selectNodeContents(node);
            const box = node.getBoundingClientRect();
            const text = [...range.getClientRects()];
            return text.length>0&&text.every(rect=>rect.left>=box.left&&rect.right<=Math.min(box.right,innerWidth)
              &&rect.top>=box.top&&rect.bottom<=Math.min(box.bottom,innerHeight));
          }),await banner.innerText());
        }
      } finally {await page.close();}
    }
  });
}

test('a rejected whole-goal review shows the goal and its finding at 390px',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('final-review-rejected',{width:390,mobile:true});
  const title = 'Make reports consistent';
  const summary = 'All 5 tickets were delivered. The final review of the whole goal did not pass: The reports use different totals.';
  try {
    await tab(page,'Needs you');
    const card = page.locator('.desk-case');
    const row = card.locator('.desk-case-title button');
    assert.match(await card.innerText(),/Needs you[\s\S]*Make reports consistent/);
    assert.equal(await card.locator('.need-summary').innerText(),summary);
    assert.doesNotMatch(await card.innerText(),/#[4-8]\b/);
    await row.click();
    const sheet = page.locator('#sheet');
    assert.match(await sheet.locator('#sheet-title').innerText(),new RegExp(title));
    assert.equal(await sheet.locator('.need-summary').innerText(),summary);
    assert.doesNotMatch(await sheet.innerText(),/#[4-8]\b/);
    await sheet.getByRole('button',{name:'Ask the Orchestrator'}).click();
    assert.equal(await page.locator('#start-text').inputValue(),title+': '+summary);
    assert.equal(await overflow(page),0);
  } finally {await page.close();}
});

for (const [width,height] of [[1280,800],[1920,1080]] as const) {
  test(`desktop queue, ticket and viewport state at ${width}×${height}`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const errors:string[] = [];
    const page = await open('desktop',{width,height,errors});
    const desk = page.locator('#desktop');
    try {
      await tab(page,'History');
      const grid = desk.getByRole('table',{name:'Tickets'});
      assert.equal(await page.locator('#updated').innerText(),'Online');
      assert.equal(await overflow(page),0);
      const ticketSort=grid.getByRole('button',{name:'Ticket',exact:true});
      await ticketSort.click();
      assert.equal(await grid.getByRole('columnheader',{name:'Ticket',exact:true}).getAttribute('aria-sort'),'ascending');
      await ticketSort.click();
      assert.equal(await grid.getByRole('columnheader',{name:'Ticket',exact:true}).getAttribute('aria-sort'),'descending');
      await page.keyboard.press('/');
      const search = desk.getByRole('searchbox',{name:'Search tickets'});
      assert.equal(await search.evaluate(node=>document.activeElement===node),true);
      await search.fill('Median');
      assert.equal(await grid.locator('[data-desk-row]').count(),1);
      await search.blur();
      await page.keyboard.press('j');
      assert.match(await page.evaluate(()=>document.activeElement?.textContent??''),/Median/);
      await page.keyboard.press('Enter');
      await page.locator('#desk-detail').waitFor();
      await page.keyboard.press('Escape');
      await tab(page,'Now');
      await desk.getByRole('button',{name:/#8 Add --version/}).click();
      const detail = page.locator('#desk-detail'), context = detail.getByRole('complementary',{name:'Ticket context'});
      await detail.waitFor();
      assert.equal(await detail.getByRole('tab',{name:'Pipeline'}).getAttribute('aria-selected'),'true');
      assert.equal(await detail.locator('[aria-current=step][data-marker=running]').count(),1);
      assert.match(await context.innerText(),/Worker output[\s\S]*Editing[\s\S]*Findings[\s\S]*Check results[\s\S]*Decisions[\s\S]*Dependencies/i);
      assert.ok((await context.boundingBox())!.x > (await detail.locator('.desk-detail-main').boundingBox())!.x);
      assert.ok(await detail.getByRole('button',{name:'Pause',exact:true}).isVisible());
      assert.ok(await detail.getByRole('button',{name:'Cancel goal',exact:true}).isVisible());
      await detail.getByRole('button',{name:'Pause',exact:true}).click();
      await recordedAction('pause');
      assert.deepEqual(recorded().at(-1),{kind:'pause',intake:'r1'});
      assert.match((await detail.getByRole('link',{name:/Temporal workflow/}).getAttribute('href'))!,/^http:\/\/localhost:8233/);
      await detail.getByRole('tab',{name:'Event history'}).click();
      assert.ok(await detail.locator('.desk-events li').count());
      assert.ok(await context.isVisible());
      await detail.getByRole('tab',{name:'Evidence'}).click();
      assert.ok(await context.isVisible());
      await page.setViewportSize({width:1023,height});
      assert.equal((await page.getByRole('dialog').boundingBox())!.width,1023);
      assert.ok((await context.boundingBox())!.y > (await detail.locator('.desk-detail-main').boundingBox())!.y);
      assert.match(page.url(),/#detail=r1/);
      await page.setViewportSize({width:1024,height});
      await detail.waitFor();
      assert.equal(await detail.getByRole('tab',{name:'Evidence'}).getAttribute('aria-selected'),'true');
      assert.equal(await overflow(page),0);
      await page.keyboard.press('Escape');
      await detail.waitFor({state:'hidden'});
      await tab(page,'History');
      assert.equal(await search.inputValue(),'Median');
      await page.locator('#help summary').click();
      assert.match(await page.locator('.help-panel').innerText(),/Grey connectors join reached steps/);
      assert.deepEqual(errors,[]);
    } finally {await page.close();}
  });

  test(`desktop ruling markers and staged graph at ${width}×${height}`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const errors:string[] = [];
    const page = await open('desktop',{width,height,errors});
    const desk = page.locator('#desktop');
    const nav = desk.getByRole('navigation',{name:'Dashboard',exact:true});
    try {
      await nav.getByRole('button',{name:/^Needs you/}).click();
      const ruling = desk.locator('.need-rule');
      assert.deepEqual(await ruling.locator('.need-summary').allInnerTexts(),[
        'Secrets in imported text kept getting through.','Check imported text for three supported forms.','Would refuse: files that contain a password.']);
      assert.deepEqual(await ruling.locator('.primary').allInnerTexts(),['Use the proposed rule']);
      assert.match(await ruling.innerText(),/last ticket/);
      await ruling.getByText('Show the full rule',{exact:true}).click();
      const goal = states.desktop!.needsYou.find(goal=>goal.id==='t1')!;
      assert.equal(await ruling.locator('.full-rule > div').textContent(),goal.need?.ruleCard?.fullRule);
      const card = ruling.locator('xpath=..');
      await card.getByRole('button',{name:'View ticket'}).click();
      const detail = page.locator('#desk-detail'), pipeline = detail.locator('.desk-lanes');
      assert.deepEqual(await pipeline.getByRole('heading').allInnerTexts(),['Round 1 · initial attempt','Round 2 · repair 1','Round 3 · repair 2']);
      const rejected = pipeline.locator('[data-marker=failed]');
      assert.equal(await rejected.count(),4);
      assert.ok((await rejected.locator('summary').allInnerTexts()).every(reason=>reason.trim().length>12));
      assert.match(await pipeline.locator('[data-marker=neutral]').innerText(),/Prepared a proposal/);
      const current = pipeline.locator('[aria-current=step]');
      assert.equal(await current.count(),1);
      assert.equal(await current.getAttribute('data-marker'),'owner');
      assert.equal(await current.locator('.desk-step-line > strong').innerText(),'Waiting for you');
      assert.equal(await current.locator('.desk-step-current').count(),0);
      assert.equal(await detail.locator('.desk-detail-meta .desk-chip').innerText(),'Needs you');
      assert.equal(await pipeline.locator('[data-marker=unreached]').filter({hasText:'Merged'}).evaluate(node=>node.classList.contains('connected')),false);
      const connectors = await pipeline.locator('.desk-step:has(+ .connected)').evaluateAll(nodes=>[...new Set(nodes.map(node=>getComputedStyle(node,'::before').backgroundColor))]);
      assert.deepEqual(connectors,['rgb(104, 110, 124)']);
      await page.keyboard.press('Escape');
      await detail.waitFor({state:'hidden'});
      await nav.getByRole('button',{name:'Projects',exact:true}).click();
      const graph = desk.getByRole('region',{name:'Project dependency graph'}), canvas = graph.locator('.graph-canvas');
      assert.deepEqual(await graph.locator('.desk-stage').allInnerTexts(),['Stage 1','Stage 2','Stage 3','Stage 4']);
      assert.ok(await graph.locator('.project-edge').count());
      const before = await canvas.evaluate(node=>node.style.transform);
      await graph.getByRole('button',{name:'Zoom in'}).click();
      assert.notEqual(await canvas.evaluate(node=>node.style.transform),before);
      const viewport = (await graph.locator('.graph-viewport').boundingBox())!;
      const zoomed = await canvas.evaluate(node=>node.style.transform);
      await page.mouse.move(viewport.x+viewport.width-16,viewport.y+viewport.height-16);
      await page.mouse.down();
      await page.mouse.move(viewport.x+viewport.width-80,viewport.y+viewport.height-100,{steps:5});
      await page.mouse.up();
      assert.notEqual(await canvas.evaluate(node=>node.style.transform),zoomed);
      await graph.getByRole('button',{name:'Fit to width'}).click();
      const hidden = graph.getByLabel('Hide delivered');
      const count = await graph.locator('.project-node').count();
      await hidden.check();
      assert.ok(await graph.locator('.project-node').count()<count);
      await hidden.uncheck();
      await graph.getByRole('button',{name:'Full screen'}).click();
      await graph.getByRole('button',{name:'Exit'}).waitFor();
      await graph.locator('.project-node[data-node="#41"]').click();
      await detail.waitFor();
      assert.match(await detail.getByRole('complementary',{name:'Ticket context'}).innerText(),/Dependencies[\s\S]*#40/);
      await page.keyboard.press('Escape');
      await detail.waitFor({state:'hidden'});
      await graph.getByRole('button',{name:'Exit'}).click();
      await graph.getByRole('button',{name:'Full screen'}).waitFor();
      assert.equal(await overflow(page),0);
      assert.deepEqual(errors,[]);
    } finally {await page.close();}
  });
}

test('desktop owner and project actions share the phone payloads',async t=>{
  if (skip()) return t.skip(skip() as string);
  const phone = await open('proposed-rule',{width:390,height:844});
  let phoneAction;
  try {
    await tab(phone,'Needs you');
    await phone.getByRole('button',{name:'Use the proposed rule',exact:true}).click();
    await recordedAction('amend');
    phoneAction = recorded().at(-1);
    assert.equal(phoneAction?.kind,'amend');
  } finally {await phone.close();}
  const page = await open('desktop',{width:1280,height:800});
  const desk = page.locator('#desktop'), nav = desk.getByRole('navigation',{name:'Dashboard',exact:true});
  try {
    await nav.getByRole('button',{name:/^Needs you/}).click();
    await desk.getByRole('button',{name:'Use the proposed rule',exact:true}).click();
    await recordedAction('amend');
    assert.deepEqual(recorded().at(-1),phoneAction);
    await desk.getByRole('button',{name:'Override',exact:true}).click();
    await recordedAction('revoke');
    assert.deepEqual(recorded().at(-1),{kind:'revoke',intake:'t2',outcome:'coverage',decision:'D-5e1f2a9c'});
    const question = desk.locator('.desk-case',{hasText:'Show entry count in --top'});
    await question.getByRole('button',{name:'Answer',exact:true}).click();
    const sheet = page.locator('#sheet');
    await sheet.getByRole('textbox',{name:'Your reply to the Orchestrator'}).fill('Use the small change.');
    await sheet.getByRole('button',{name:'Send reply',exact:true}).click();
    await recordedAction('reply');
    assert.equal(recorded().at(-1)?.text,'Use the small change.');
    await page.keyboard.press('Escape');
    await sheet.waitFor({state:'hidden'});
    await nav.getByRole('button',{name:'History',exact:true}).click();
    assert.match(await desk.getByRole('table').innerText(),/Delivered/);
    await nav.getByRole('button',{name:'Drafts',exact:true}).click();
    assert.match(await desk.getByRole('table').innerText(),/Draft/);
    await desk.getByRole('button',{name:'Start work'}).click();
    await sheet.locator('#start-text').fill('Add the export.');
    await sheet.getByRole('button',{name:'Send to the Orchestrator'}).click();
    await recordedAction('new');
    assert.deepEqual(recorded().at(-1),{kind:'new',project:'fixture-toolkit',text:'Add the export.'});
    await sheet.waitFor({state:'hidden'});
    await nav.getByRole('button',{name:'Projects',exact:true}).click();
    const project = desk.locator('.desk-project-summary');
    await project.getByLabel('Project',{exact:true}).selectOption('rust-workbench');
    page.once('dialog',dialog=>void dialog.accept());
    await fromMore(project,'Archive project');
    await recordedAction('archive');
    assert.deepEqual(recorded().at(-1),{kind:'archive',project:'rust-workbench'});
    use('orchestrator');
    await desk.getByRole('button',{name:/Show archived/}).click();
    await desk.getByRole('navigation',{name:'Project list'}).getByRole('button',{name:/rust-workbench/}).click();
    await desk.getByRole('heading',{name:'Setup',exact:true}).waitFor();
    await desk.getByRole('link',{name:'Dependency graph',exact:true}).click();
    await fromMore(project,'Unarchive project');
    await recordedAction('unarchive');
    assert.deepEqual(recorded().at(-1),{kind:'unarchive',project:'rust-workbench'});
  } finally {await page.close();}
});

test('desktop run controls, Re-check and startup reconnect',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('desktop-controls');
  const page = await browser!.newPage({viewport:{width:1280,height:800}});
  await page.clock.install({time:now});
  const desk = page.locator('#desktop'), detail = page.locator('#desk-detail'), boot = page.locator('#boot');
  const nav = desk.getByRole('navigation',{name:'Dashboard',exact:true});
  try {
    const release = await held(page);
    await signIn(page);
    await boot.waitFor();
    assert.equal(await page.locator('#boot-status').innerText(),'Loading…');
    release();
    await boot.waitFor({state:'hidden'});
    await page.unroute('**/api/dashboard');
    const reconnect = await held(page);
    await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await boot.waitFor();
    reconnect();
    await boot.waitFor({state:'hidden'});
    assert.equal(await page.locator('#updated').innerText(),'Online');
    await tab(page,'Now');
    const queued = await desk.locator('#now-queued [data-desk-row^="m1/"]').evaluateAll(items=>items.map(item=>item.getAttribute('data-desk-row')));
    assert.deepEqual(queued,['m1/budgets','m1/report'],'each open queued ticket has one row');
    await desk.getByRole('button',{name:/#8 Add --version/}).click();
    await detail.getByRole('button',{name:'Resume',exact:true}).click();
    await recordedAction('resume');
    assert.deepEqual(recorded().at(-1),{kind:'resume',intake:'r1'});
    page.once('dialog',dialog=>void dialog.accept());
    await detail.getByRole('button',{name:'Cancel goal',exact:true}).click();
    await recordedAction('cancel');
    assert.deepEqual(recorded().at(-1),{kind:'cancel',intake:'r1'});
    await page.keyboard.press('Escape');
    await detail.waitFor({state:'hidden'});
    await nav.getByRole('button',{name:/^Needs you/}).click();
    await desk.getByRole('button',{name:'Re-check',exact:true}).click();
    await recordedAction('recheck');
    assert.deepEqual(recorded().at(-1),{kind:'recheck',intake:'t1',outcome:'capture',hold:'H2'});
  } finally {await page.close();}
});
