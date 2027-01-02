import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {ticketLink,timedEvents} from '../src/dashboard/dashboard-data.ts';
import {dashboardView,goalView,type DashboardView,type GoalFacts,type TimedEvent} from '../src/dashboard/dashboard-model.ts';
import {deliveredDetailFacts,longRequestTitle,narrowingReply} from './dashboard-fixtures.ts';
import {base,browser,detail,directory,fixture,held,nextDashboardPoll,now,offersInChat,open,openNeed,overflow,shot,signIn,skip,states,tab,use} from './dashboard-browser-fixture.ts';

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
    // The Developer's step names its cloud, and links the session once the address is known (#1251).
    const developer = body.getByLabel('Pipeline',{exact:true}).locator('.desk-step').filter({hasText:'Developer'});
    const cloud = (url?:string):TimedEvent => ({stage:'Working',directory:'a/cloud',at:at(41),hosted:{runner:'Claude cloud',...(url?{url}:{})}});
    await update([cloud()]);
    assert.match(await developer.innerText(),/Claude cloud(?! session)/);
    await update([cloud('https://192.0.2.1/session')]);
    assert.equal(await developer.getByRole('link',{name:'Claude cloud session'}).getAttribute('href'),'https://192.0.2.1/session');
    await shot(page,`hosted-developer-${width}`);
    await update([observed()]);
    assert.match(await step.innerText(),/starting/i);
    assert.equal(await step.getByRole('link',{name:'CI run'}).count(),0);
    await shot(page,`preparing-ci-${width}`);
    const start=progress('queued',30);
    await update([start]);
    assert.match(await step.innerText(),/Queued on GitHub/);
    assert.match(await body.locator('.desk-next').innerText(),/^No build machine has taken it yet\. It starts by itself when one is free\./);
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
    assert.match(await step.innerText(),/cancelled/i);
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
    assert.match(await step.innerText(),/passed/i);
  } finally {await page.close();}
});

for (const width of [390,1440]) {
  test(`History search and filters at ${width}px`,async t=>{
    const unavailable = skip();
    if (unavailable) return t.skip(unavailable);
    const phone = width===390;
    const page = await open('idle',{width,mobile:phone,path:'/#history'});
    const queue = page.getByRole('region',{name:'Ticket queue'});
    const search = queue.getByLabel('Search tickets',{exact:true});
    const project = queue.getByLabel('Filter by project');
    const status = queue.getByLabel('Filter by status');
    const sort = queue.getByLabel('Sort tickets');
    const days = queue.getByRole('rowheader');
    try {
      const [searchBox,projectBox,statusBox] = await Promise.all([search,project,status].map(async control=>(await control.boundingBox())!));
      if (phone) {
        // The search and the order share the first row, the project and the state the second (#1234).
        const sortBox = (await sort.boundingBox())!;
        assert.ok(Math.abs(sortBox.y-searchBox!.y)<8&&sortBox.x>searchBox!.x);
        assert.ok(projectBox!.y>=searchBox!.y+searchBox!.height&&Math.abs(projectBox!.y-statusBox!.y)<2&&projectBox!.x<statusBox!.x);
      } else {
        assert.equal(await sort.isVisible(),false);
        assert.ok(await queue.getByRole('columnheader',{name:'Updated'}).getByRole('button').isVisible());
        assert.ok([projectBox,statusBox].every(box=>Math.abs(box!.y-searchBox!.y)<8),'desktop filters share one row');
        assert.ok(searchBox!.x<projectBox!.x&&projectBox!.x<statusBox!.x);
      }
      assert.deepEqual(await days.allTextContents(),['Today · 3','Yesterday · 1']);
      assert.ok((await queue.locator('.desk-filters').boundingBox())!.y<(await days.first().boundingBox())!.y);
      assert.equal(await overflow(page),0);
      await shot(page,'queue-filters-'+width);
      await search.fill('Median');
      await project.selectOption('fixture-toolkit');
      await status.selectOption('Delivered');
      assert.deepEqual(await queue.locator('.desk-ticket strong').allInnerTexts(),['Add Median expense line to text report summary']);
      assert.deepEqual(await days.allTextContents(),['Today · 1']);
      await search.fill('');
      if (phone) {
        await sort.selectOption('ticket:false');
        assert.deepEqual(await days.allTextContents(),['All · 4'],'another order has no days');
      }
      await page.locator('h1:visible').click();
      await page.keyboard.press('/');
      assert.ok(await search.evaluate(node=>document.activeElement===node));
      assert.equal(await overflow(page),0);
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
      projects:[{id:active.project,name:active.projectName},{id:other.project,name:other.projectName}]};
    const page = await open('idle',{snapshot,width,mobile:width===390,path:'/#running'});
    try {
      const tiles = page.locator('.desk-metric');
      const sections = page.locator('[data-now-section]');
      const rows = (index:number)=>sections.nth(index).locator('[data-desk-row]');
      assert.equal(await tiles.count(),4);
      assert.equal(await overflow(page),0);
      await shot(page,`ticket-tiles-${width}`);
      const titles = [['Fix the crash on a CSV with a header but no data rows'],
        // Work in progress has one row per running goal (#979), named by the goal (#974).
        ['Mixed ticket goal','Validate invoices','Planning placeholder'],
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
      assert.deepEqual(await tiles.locator('strong').allInnerTexts(),['1','3','1','2']);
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
    projects:[{id:'tile-fixture',name:'Tile fixture'},{id:'other',name:'Other project'}]};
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
    const header = running.getByRole('columnheader',{name:'Goal'});
    const before = (await header.boundingBox())!.width;
    const handle = header.getByRole('separator',{name:'Resize Goal or ticket column'});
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
    assert.ok(Math.abs((await running.getByRole('columnheader',{name:'Goal'}).boundingBox())!.width-narrowed)<4,'the dragged width survives a refresh');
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
    projects:[{id:'tile-fixture',name:'Tile fixture'}]});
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
    const header = page.locator('#now-running').getByRole('columnheader',{name:'Goal'});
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

/** Two projects with one running ticket each, and one finished request; `ticket` is the reason line a paused request shows under Needs you. */
function twoProjects() {
  const startedAt = new Date(now-60_000).toISOString();
  const goal = (id:string,project:string,projectName:string,title:string):DashboardView['running'][number] => ({
    id,project,projectName,title:id,tickets:[],state:'running',step:'Working',rounds:0,pipeline:[],active:true,needsYou:false,actions:[],startedAt,
    outcomes:[{key:id+'-t',title,state:'running',phase:'in-progress',step:'Check 1 of 2',rounds:0,pipeline:[],repairs:[],
      ticket:{label:'#7',url:'https://github.com/example/'+project+'/issues/7',title}}],
  });
  const first = goal('First goal','tile-fixture','Tile fixture','Reconcile the ledger'), second = goal('Second goal','other','Other project','Validate invoices');
  const ended = (at:number):DashboardView['history'][number] => ({...goal('Ended goal','tile-fixture','Tile fixture','Archive receipts'),state:'delivered',step:'Delivered',
    active:false,outcomes:[],endedAt:new Date(at).toISOString()});
  const asked:DashboardView['running'][number] = {...goal('Asked goal','other','Other project','Choose a format'),state:'blocked',step:'Blocked',needsYou:true,outcomes:[],since:startedAt,
    needs:[{kind:'blocked',summary:'Secrets in imported files stop the run.',attention:true,suggestions:[{label:'Open',action:'open',primary:true}]}],actions:['open']};
  return {...states.idle!,running:[first,second],needsYou:[asked],history:[ended(now-60_000)],drafts:[],
    projects:[{id:'tile-fixture',name:'Tile fixture'},{id:'other',name:'Other project'}]} satisfies DashboardView;
}

test('a project named in the address is chosen in Now\'s project box, another choice works at once, and search finds the reason line',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle',{snapshot:twoProjects(),width:1440,path:'/?project=tile-fixture'});
  try {
    const project = page.locator('.now-filters').getByLabel('Filter by project');
    const titles = async () => (await page.locator('#now-running [data-desk-row] .desk-ticket strong').allInnerTexts()).sort();
    assert.equal(await project.inputValue(),'tile-fixture');
    assert.deepEqual(await titles(),['Reconcile the ledger']);
    await project.selectOption('other');
    assert.deepEqual(await titles(),['Validate invoices']);
    assert.equal(new URL(page.url()).search,'','the address no longer names the other project');
    await project.selectOption('');
    assert.deepEqual(await titles(),['Reconcile the ledger','Validate invoices']);
    const search = page.getByRole('searchbox',{name:'Search tickets'});
    await search.fill('Secrets in imported');
    assert.equal(await page.locator('#now-needs [data-desk-row]').count(),1,'the words under a ticket that needs you are searched');
    await search.fill('');
    await page.goto(base+'/?project=other');
    await page.locator('#now-running').waitFor();
    assert.equal(await project.inputValue(),'other');
    await tab(page,'Needs you');
    assert.equal(await page.locator('.desk-request').count(),1);
  } finally {await page.close();}
});

test('text selected on Needs you or a project page stays selected when a minute passes',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:1440,path:'/#needs'});
  try {
    const body = await page.evaluate(async()=>(await fetch('/api/dashboard',{headers:{'X-HF-Owner-Origin':localStorage.getItem('hf-owner-origin')!}})).json());
    let read = 0, passed = 0;
    // The same data, read again: what a running server answers, whose time moves on with any goal.
    await page.route('**/api/dashboard',route=>route.fulfill({json:{...body,refreshedAt:new Date(now+passed+(++read)*1000).toISOString(),snapshot:{...body.snapshot,at:new Date(now+passed+read*1000).toISOString()}}}));
    // Answered here at once: the time that jumps would end a read of the server that is still under way, and another answer is new text.
    const setup = {problem:'Project setup is unavailable.'};
    await page.route('**/api/project?*',route=>route.fulfill({json:setup}));
    for (const [address,selector] of [['/#needs','.desk-request .need-summary'],['/project?project='+states.busy!.projects[0]!.id,'.desk-content h2']] as const) {
      await page.goto(base+address);
      const text = page.locator(selector).first();
      await text.waitFor();
      if (address.startsWith('/project')) await page.getByText(setup.problem).waitFor();
      await nextDashboardPoll(page);
      await text.evaluate(node=>getSelection()!.selectAllChildren(node));
      const selected = await page.evaluate(()=>String(getSelection()));
      assert.ok(selected);
      // An open page reads all the while: a jump of half a minute would show old data, and with it the card that says so.
      for (let step=0;step<8;step++) {
        passed += 8_000;
        await page.clock.fastForward(8_000);
        await nextDashboardPoll(page);
      }
      assert.equal(await page.evaluate(()=>String(getSelection())),selected,address);
    }
  } finally {await page.close();}
});

test('a search or an order on History stays there: Drafts has its own (#1321)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:1440,height:900,path:'/#drafts'});
  try {
    const rows = page.locator('.desk-table-wrap [data-desk-row]'), search = page.getByRole('searchbox',{name:/^Search (tickets|drafts)$/}), order = page.getByLabel('Sort tickets');
    await rows.first().waitFor();
    const drafts = await rows.count(), usual = await order.inputValue();
    await tab(page,'History');
    await search.fill('nothing has this name');
    await order.selectOption('ticket:false',{force:true});
    await tab(page,'Drafts');
    assert.deepEqual([await rows.count(),await search.inputValue(),await order.inputValue()],[drafts,'',usual]);
    await search.fill('neither');
    await tab(page,'History');
    assert.deepEqual([await search.inputValue(),await order.inputValue()],['nothing has this name','ticket:false']);
  } finally {await page.close();}
});

test('a second tab keeps the column widths the first one stored',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('busy');
  const context = await browser!.newContext({viewport:{width:1440,height:900}});
  try {
    const first = await context.newPage(), second = await context.newPage();
    await signIn(first);
    for (const page of [first,second]) await page.goto(base+'/#history');
    for (const page of [first,second]) await page.locator('.desk-resize').first().waitFor();
    const stored = () => first.evaluate(()=>JSON.parse(localStorage.getItem('crucible-dashboard-grid')!));
    await first.locator('.desk-resize').first().press('ArrowRight');
    const widths = (await stored()).widths;
    assert.equal(Object.keys(widths).length,1);
    await second.getByRole('searchbox',{name:'Search tickets'}).fill('x');
    assert.deepEqual([(await stored()).widths,(await stored()).search],[widths,'x']);
    await first.locator('.desk-resize').first().dblclick();
    await second.getByRole('searchbox',{name:'Search tickets'}).fill('y');
    assert.deepEqual((await stored()).widths,{},'a width taken back stays taken back');
  } finally {await context.close();}
});

test('ages and day captions move on while no data changes, without disturbing what is being typed',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle',{snapshot:twoProjects(),width:1440,height:500,path:'/#running'});
  // The server answers the same from here on: only the clock moves.
  const unchanged = await page.evaluate(async()=>(await fetch('/api/dashboard',{headers:{'X-HF-Owner-Origin':localStorage.getItem('hf-owner-origin')!}})).text());
  await page.route('**/api/dashboard',route=>route.fulfill({contentType:'application/json',body:unchanged}));
  try {
    const search = page.getByRole('searchbox',{name:'Search tickets'});
    await search.waitFor();
    await tab(page,'Needs you');
    const asked = page.locator('.desk-request time');
    // The page's clock also runs while a slow computer draws it.
    assert.match(await asked.innerText(),/^waits 1 min \d\d s$/);
    await page.locator('.desk-request-open').focus();
    await page.clock.fastForward(5*60_000);
    await page.getByText(/^waits 6 min \d\d s$/).waitFor();
    assert.equal(await page.evaluate(()=>document.activeElement?.className),'desk-request-open','the focus stays');
    await tab(page,'History');
    const age = page.locator('.desk-cell-updated time'), caption = page.locator('.desk-group th');
    const typed = page.getByRole('searchbox',{name:'Search tickets'});
    await typed.fill('ended');
    await typed.evaluate(node=>(node as HTMLInputElement).setSelectionRange(2,4));
    assert.equal(await age.innerText(),'6 min ago');
    await page.clock.fastForward(5*60_000);
    await page.getByText('11 min ago').waitFor();
    assert.deepEqual(await typed.evaluate(node=>[node===document.activeElement,(node as HTMLInputElement).value,(node as HTMLInputElement).selectionStart,(node as HTMLInputElement).selectionEnd]),
      [true,'ended',2,4]);
    assert.match(await caption.innerText(),/^today/i);
    await page.clock.fastForward(13*3600_000);
    await page.getByText(/^yesterday · 1$/i).waitFor();
    await tab(page,'Now');
    const inStage = page.locator('#now-needs .desk-cell-updated time');
    const before = await inStage.innerText();
    await page.clock.fastForward(24*3600_000);
    await page.waitForFunction(before=>document.querySelector('#now-needs .desk-cell-updated time')?.textContent!==before,before);
  } finally {await page.close();}
});

test('a widened column scrolls inside its grid, and every resize handle says how wide its column is',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle',{snapshot:twoProjects(),width:1200,path:'/#running'});
  const wrong = () => page.locator('.desk-table thead th[data-column]').evaluateAll(headings=>headings.flatMap(heading=>{
    const width = Math.round(heading.getBoundingClientRect().width), handle = heading.querySelector('[role=separator]')!;
    if (!width) return [];
    const [now,min,max] = ['aria-valuenow','aria-valuemin','aria-valuemax'].map(name=>Number(handle.getAttribute(name)??NaN));
    return now===width&&min!<=width&&max!>=width ? [] : [`${heading.getAttribute('data-column')} is ${width}, says ${now} of ${min} to ${max}`];
  }));
  const settled = async (what:string) => {
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await page.clock.runFor(50);
    assert.deepEqual(await wrong(),[],what);
  };
  try {
    await settled('at first');
    const header = page.locator('#now-running').getByRole('columnheader',{name:'Goal'});
    const handle = header.getByRole('separator');
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.down();
    await page.mouse.move(box.x+box.width/2+900,box.y+box.height/2,{steps:4});
    await page.mouse.up();
    assert.equal(await overflow(page),0,'the page does not scroll sideways');
    assert.ok(await page.locator('#now-running .now-table-wrap').evaluate(node=>node.scrollWidth>node.clientWidth),'the grid does');
    await settled('after a drag');
    await handle.focus();
    await page.keyboard.press('ArrowRight');
    await settled('after an arrow key');
    await handle.dblclick();
    await settled('after a reset');
    await tab(page,'History');
    await settled('in History');
  } finally {await page.close();}
});

test('a reused Work in progress row opens the ticket its goal moved to',async t=>{
  if (skip()) return t.skip(skip() as string);
  const idle = states.idle!;
  const startedAt = new Date(now-60_000).toISOString();
  const goal = (key:string,label:string):DashboardView['running'][number] => ({
    id:'moving',project:'tile-fixture',projectName:'Tile fixture',title:'moving',tickets:[],state:'running',step:'Working',rounds:0,pipeline:[],active:true,needsYou:false,actions:[],startedAt,
    outcomes:[{key,title:'Ticket '+label,state:'running',phase:'in-progress',step:'Check 1 of 2',rounds:0,pipeline:[],repairs:[],
      ticket:{label,url:'https://github.com/example/tile-fixture/issues/'+label.slice(1),title:'Ticket '+label}}],
  });
  const snapshot = (moving:DashboardView['running'][number]) => ({...idle,running:[moving],needsYou:[],history:[],projects:[{id:'tile-fixture',name:'Tile fixture'}]});
  const page = await open('idle',{snapshot:snapshot(goal('first-t','#7')),width:1440,path:'/#running'});
  try {
    const row = page.locator('#now-running [data-desk-row="moving"] .desk-ticket');
    const marker = await row.evaluate(node=>{(node as HTMLElement & {marker?:number}).marker=1;return 1;});
    writeFileSync(fixture,JSON.stringify(snapshot(goal('second-t','#8'))));
    await nextDashboardPoll(page);
    assert.match(await row.innerText(),/#8/);
    assert.equal(await row.evaluate(node=>(node as HTMLElement & {marker?:number}).marker),marker,'the row node is reused');
    await row.click();
    await page.waitForFunction(()=>location.hash.includes('detail='));
    const params = new URLSearchParams(new URL(page.url()).hash.slice(1));
    assert.equal(params.get('ticket'),'second-t','the reused row opens the ticket it shows now');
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
      assert.ok(await page.getByRole('region',{name:title,exact:true}).isVisible());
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
        assert.match(await checks.innerText(),/4 checks passed/);
        assert.deepEqual(await page.locator('.desk-context .check-results li').filter({hasText:'passed'}).allInnerTexts(),[
          'npm run check (candidate) · passed in 30 s','npm test (clean checkout) · passed in 16 s',
          'npm run check (integration) · passed in 2 s','npm test (integration, clean checkout) · passed in 3 s']);
      });
      assert.equal(await overflow(page),0);
      for (const step of [checks,triage]) {
        await step.evaluate(node=>node.scrollIntoView({block:'center'}));
        const box = await step.boundingBox();
        assert.ok(box && box.y>=0 && box.y+box.height<=page.viewportSize()!.height,'the full step fits in the screenshot');
      }
      await shot(page,'ticket-timeline-triage-checks-'+width);
    } finally {await page.close();}
  });
}

for (const width of [1440,390]) {
  test(`What's new uses the shared release footer and hides the current activation in this browser at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const releaseId = '2026.01.15';
    // The real notes of a release, as they are written.
    const released = readFileSync(new URL('../CHANGELOG.md',import.meta.url),'utf8').split(/^## /m).find(part=>part.startsWith('1.5.3'))!
      .split(/\r?\n/).filter(line=>line.startsWith('- ')).map(line=>line.slice(2));
    const snapshot:DashboardView = {...states.idle!,releaseChannel:'canary',updateAvailable:'1.3.0-canary.20260116',
      whatsNew:{releaseId,version:'1.3.0-canary.20260115',since:'1.2.1',sections:[
        {version:'1.3.0',changes:['Fixture release.','**In short:** a new **Usage** page, [the guide](https://example.com/guide), [a file](docs/INSTALL.md) and <b>no HTML</b>.',
          ...released],actions:[{text:'Run `crucible whatsnew`.'}]},
      ]}};
    const page = await open('idle',{snapshot,width,mobile:width<1024});
    try {
      assert.match(await page.locator('#state').innerText(),/canary channel.*Update available 1\.3\.0-canary\.20260116/);
      await page.getByRole('link',{name:"What's new"}).click();
      await page.getByRole('heading',{name:"What's new"}).waitFor();
      await page.getByRole('heading',{name:'What to do after updating'}).waitFor();
      assert.equal(await page.locator('#whats-new-page code',{hasText:'crucible whatsnew'}).count(),1);
      const notes = page.locator('#whats-new-page'), text = await notes.innerText();
      assert.doesNotMatch(text,/\*\*|\]\(|`/,'no raw Markdown');
      assert.ok(text.includes('a new Usage page, the guide, a file and <b>no HTML</b>.'),text.slice(0,300));
      assert.equal(await notes.locator('strong',{hasText:'In short:'}).count()>0,true);
      assert.deepEqual(await notes.locator('a').evaluateAll(links=>links.map(link=>link.getAttribute('href'))),['https://example.com/guide']);
      assert.ok(await overflow(page)<=1);
      await page.getByRole('button',{name:'Dismiss'}).click();
      await page.waitForURL(new URL('/',base).href);
      assert.equal(await page.evaluate(()=>localStorage.getItem('hf-whats-new-dismissed')),releaseId);
      assert.equal(await page.getByRole('link',{name:"What's new"}).count(),0);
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
          'npm run check (candidate) · passed in 30 s','npm test (clean checkout) · passed in 16 s','Mutation tests: not set up for this project','Coverage: not set up for this project','Property tests: not set up for this project',
        ]);
        assert.match(await results.innerText(),/Total check time: 47 s$/);
      });
      await t.test('the finished worker output and review follow-up are visible',async()=>{
        await panel.locator('summary',{hasText:'Worker output'}).click();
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
  test(`worker warnings follow the activity rule and fit at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const state = 'C:\\work\\'+'W'.repeat(62);
    const intake = '420f8fa4-b4b2-45c1-8c4d-d10336724987';
    const exit = 'Last Crucible worker exit at 12:00: process disappeared';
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
    try {assert.deepEqual(await idlePage.locator('#warnings li').allTextContents(),[]);}
    finally {await idlePage.close();}
    for (const path of ['/', '/projects']) {
      const page = await open('running',{...options,path,snapshot});
      try {
        // A stopped worker shows once it has lasted a minute (#958).
        await page.clock.runFor(61_000);
        await page.waitForFunction(()=>document.getElementById('bell-count')?.textContent==='2');
        assert.equal(await page.locator('#updated').innerText(),width<=600?'Stopped':'Work is stopped');
        const rows = page.locator('#warnings li');
        assert.equal(await rows.first().isVisible(),false);
        await page.locator('#bell').click();
        // The stopped worker comes first.
        assert.deepEqual(await rows.locator('.warning-message').allTextContents(),[...snapshot.banners].reverse());
        assert.deepEqual(await page.evaluate(()=>({
          width:window.innerWidth,fits:document.documentElement.scrollWidth<=window.innerWidth
        })),{width,fits:true},path);
        for (const row of await rows.all()) {
          assert.ok(await row.isVisible());
          assert.ok(await row.evaluate(node=>{
            const range = document.createRange();
            range.selectNodeContents(node);
            const box = node.getBoundingClientRect();
            const text = [...range.getClientRects()];
            return text.length>0&&text.every(rect=>rect.left>=box.left&&rect.right<=Math.min(box.right,innerWidth)
              &&rect.top>=box.top&&rect.bottom<=Math.min(box.bottom,innerHeight));
          }),await row.innerText());
        }
      } finally {await page.close();}
    }
  });
}

for (const width of [390,1440]) test(`Temporal down stops every claim of work, and the page goes back by itself, at ${width}px`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const busy = {...structuredClone(states.running!),needsYou:[]};
  const down = {...busy,temporalDown:true as const,banners:['Temporal is not reachable at 127.0.0.1:7233; progress shown is the last confirmed state.']};
  const page = await open('running',{width,mobile:width===390,snapshot:down});
  try {
    const card = page.locator('#now-needs .stop-card'), row = page.locator('#now-running [data-desk-row]').first();
    const stage = row.locator('.desk-cell-status'), empty = page.locator('#now-needs .now-empty');
    const usual = [await stage.innerText(),await empty.innerText()];
    assert.equal(usual[1],'Nothing needs your attention.');
    assert.equal(await card.count(),0,'a short restart raises no alarm');
    assert.equal(await page.locator('#updated').textContent(),'Checking…');
    assert.equal(await page.locator('#updated button').count(),0);
    await page.clock.runFor(62_000);
    await card.getByText('Temporal, the service that keeps the progress of all work, does not answer. Noticed at',{exact:false}).waitFor();
    const pill = page.locator('#updated button');
    assert.equal(await pill.innerText(),width===390?'Stopped':'Work is stopped');
    // The header stays on one line, on the smallest phone too.
    for (const narrow of width===390?[320,390]:[]) {
      await page.setViewportSize({width:narrow,height:844});
      assert.ok(await page.locator('.top').evaluate(node=>node.getBoundingClientRect().height)<60,'one line at '+narrow);
      assert.equal(await overflow(page),0);
    }
    // It is one more thing that needs the owner, in every count.
    assert.equal(await page.locator('[data-desk-focus="metric:Needs you"] strong').innerText(),'1');
    // The word leads to the card from every page, by keyboard too.
    for (const path of ['/superagent','/usage','/projects']) {
      await page.goto(base+path);
      await pill.waitFor();
      await pill.press('Enter');
      await page.waitForFunction(()=>document.activeElement?.className==='stop-card');
      assert.ok(await card.isVisible());
    }
    await row.locator('.desk-ticket').click();
    await page.locator('#sheet:not([hidden])').waitFor();
    // The open ticket says what its row says: nobody works, and no clock counts.
    const detail = page.locator('#desk-detail'), clocks = ()=>detail.locator('.desk-detail-meta, .desk-step-time').allInnerTexts();
    assert.match(await detail.locator('.desk-current').innerText(),/^Last known: /);
    assert.equal(await page.locator('#sheet-state .desk-chip.waiting').count(),1);
    // How long ago the worker last said something stays true, so that line keeps its age.
    assert.equal(await detail.locator('[data-marker="running"], [data-since]:not(.activity *)').count(),0);
    const stopped = await clocks();
    await page.clock.runFor(120_000);
    assert.deepEqual(await clocks(),stopped);
    // A server that goes silent meanwhile does not set the work going again.
    await page.route('**/api/dashboard',route=>route.abort());
    await page.clock.runFor(60_000);
    assert.equal(await pill.locator('.status-short').textContent(),'Offline');
    assert.deepEqual(await clocks(),stopped);
    await page.unroute('**/api/dashboard');
    await page.clock.runFor(4_000);
    await page.waitForFunction(()=>/topped$/.test(document.getElementById('updated')!.textContent!));
    await shot(page,'temporal-down-ticket-'+width);
    await pill.click();
    await page.waitForFunction(()=>document.activeElement?.className==='stop-card'&&(document.getElementById('sheet') as HTMLElement).hidden);
    assert.match(await row.locator('.desk-row-stages').innerText(),/^Last known: /);
    assert.ok(await row.locator('.desk-chip.waiting').isVisible());
    assert.equal(await row.locator('.desk-cell-role').textContent(),'Nobody: work stands still');
    assert.equal(await empty.isVisible(),false);
    assert.equal(await overflow(page),0);
    await shot(page,'temporal-down-'+width);
    await tab(page,'Needs you');
    await page.locator('.desk-content .stop-card').getByText('Work is stopped',{exact:true}).waitFor();
    assert.equal(await page.locator('.desk-rail .needs-nav .desk-count').innerText(),'1');
    assert.equal(await page.getByText('Nothing needs you right now.').count(),0);
    writeFileSync(fixture,JSON.stringify({...busy,at:new Date(now+65_000).toISOString()}));
    await page.clock.runFor(4_000);
    await page.getByText('Nothing needs you right now.',{exact:true}).waitFor();
    await tab(page,'Now');
    assert.deepEqual([await stage.innerText(),await empty.innerText()],usual);
  } finally {await page.close();}
});

test('a rejected whole-goal review shows the goal and its finding at 390px',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('final-review-rejected',{width:390,mobile:true});
  const title = 'Make reports consistent';
  const summary = 'All 5 tickets were delivered. The final review of the whole goal did not pass: The reports use different totals.';
  try {
    await tab(page,'Needs you');
    const card = page.locator('.desk-case');
    assert.match(await card.innerText(),/Goal[\s\S]*Make reports consistent[\s\S]*Needs you/);
    assert.equal(await card.locator('.need-summary').innerText(),summary);
    assert.doesNotMatch(await card.innerText(),/#[4-8]\b/);
    await openNeed(page);
    const sheet = page.locator('#sheet');
    assert.equal(await sheet.getByRole('heading',{level:2}).first().innerText(),title);
    assert.equal(await sheet.locator('.need-summary').innerText(),summary);
    assert.doesNotMatch(await sheet.innerText(),/#[4-8]\b/);
    await offersInChat(sheet,'Ask the Orchestrator');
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
      assert.equal(await detail.getByRole('button',{name:/^(Pause|Cancel goal)$/}).count(),0,'the page changes nothing');
      assert.match((await detail.getByRole('link',{name:/Technical log \(Temporal\)/}).getAttribute('href'))!,/^http:\/\/localhost:8233/);
      assert.equal(await detail.getByRole('link',{name:'Open ticket #8'}).isVisible(),true,'the ticket stands beside the technical log on every tab');
      assert.doesNotMatch(await detail.innerText(),/working rule for agents/);
      await detail.getByRole('tab',{name:'Evidence'}).click();
      assert.match(await detail.innerText(),/2 commands went against a working rule for agents\. .*there is nothing for you to do/);
      await detail.getByRole('tab',{name:'Event history'}).click();
      const times = await detail.locator('.desk-events time').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('datetime')!));
      assert.ok(new Set(times).size>1);
      assert.deepEqual(times,[...times].sort(),'oldest first, in the direction of the Pipeline');
      assert.equal(await detail.locator('.desk-events li').last().getAttribute('data-marker'),'running','the step at work is not shown as passed');
      assert.equal(await context.count(),0,'the context explains the steps, and stands beside them only');
      await detail.getByRole('tab',{name:'Pipeline'}).click();
      await page.setViewportSize({width:899,height});
      assert.equal((await page.locator('#sheet').boundingBox())!.width,899);
      assert.ok((await context.boundingBox())!.y > (await detail.locator('.desk-detail-main').boundingBox())!.y);
      assert.match(page.url(),/#detail=r1/);
      await page.setViewportSize({width:1024,height});
      await detail.waitFor();
      assert.equal(await detail.getByRole('tab',{name:'Pipeline'}).getAttribute('aria-selected'),'true');
      assert.equal(await overflow(page),0);
      await page.keyboard.press('Escape');
      await detail.waitFor({state:'hidden'});
      await tab(page,'History');
      assert.equal(await search.inputValue(),'Median');
      await page.locator('#help summary').click();
      assert.match(await page.locator('.help-panel').innerText(),/A line joins the reached steps/);
      assert.deepEqual(errors,[]);
    } finally {await page.close();}
  });

  test(`desktop ruling markers and project graph at ${width}×${height}`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const errors:string[] = [];
    const page = await open('desktop',{width,height,errors});
    const desk = page.locator('#desktop');
    const nav = desk.getByRole('navigation',{name:'Dashboard',exact:true});
    try {
      await nav.getByRole('button',{name:/^Needs you/}).click();
      await openNeed(page,desk.locator('.desk-request',{hasText:'Review proposed ruling'}));
      const ruling = desk.locator('.need-rule');
      assert.deepEqual(await ruling.locator('.need-summary').allInnerTexts(),[
        'Secrets in imported text kept getting through.','Check imported text for three supported forms.','Would refuse: files that contain a password.']);
      assert.deepEqual(await ruling.locator('.need-options li.primary strong').allInnerTexts(),['Use the proposed ruling']);
      assert.match(await ruling.innerText(),/last ticket/);
      await ruling.getByText('Show the full ruling',{exact:true}).click();
      const goal = states.desktop!.needsYou.find(goal=>goal.id==='t1')!;
      assert.equal(await ruling.locator('.full-rule > div').textContent(),goal.need?.ruleCard?.fullRule);
      const detail = page.locator('#desk-detail'), pipeline = detail.locator('.desk-lanes');
      assert.deepEqual(await pipeline.getByRole('heading').allTextContents(),['Round 1 · initial attempt','Round 2 · repair 1','Round 3 · repair 2']);
      const rejected = pipeline.locator('[data-marker=failed]');
      assert.equal(await rejected.count(),4);
      assert.ok((await rejected.locator('summary').allInnerTexts()).every(reason=>reason.trim().length>12));
      assert.match(await pipeline.locator('[data-marker=neutral]').innerText(),/Prepared a proposal/);
      const current = pipeline.locator('[aria-current=step]');
      assert.equal(await current.count(),1);
      assert.equal(await current.getAttribute('data-marker'),'owner');
      assert.equal(await current.locator('.desk-step-line > strong').innerText(),'Waiting for you');
      assert.equal(await current.locator('.desk-step-current').count(),0);
      assert.equal((await page.locator('#sheet-state').innerText()).trim(),'Needs you');
      assert.equal(await pipeline.locator('[data-marker=unreached]').filter({hasText:'Merged'}).evaluate(node=>node.classList.contains('connected')),false);
      // The ruling review ends in the moment the wait for the owner begins.
      await detail.getByRole('tab',{name:'Event history'}).click();
      assert.deepEqual((await detail.locator('.desk-events strong').allInnerTexts()).slice(-3),['Ruling review','Ruling review','Waiting for you']);
      await page.keyboard.press('Escape');
      await detail.waitFor({state:'hidden'});
      await nav.getByRole('button',{name:'Projects',exact:true}).click();
      const graph = desk.getByRole('region',{name:'Project graph',exact:true}), stage = graph.locator('.map-stage');
      const ticket = graph.locator('.map-ticket[data-node="#41"]');
      await ticket.waitFor();
      // The graph takes the rest of the window and wants no scrolling.
      const box = (await graph.boundingBox())!;
      assert.ok(box.height>height*.5 && box.y+box.height<=height,JSON.stringify(box));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollHeight-innerHeight)<=2);
      const place = async () => {await page.waitForTimeout(700);return stage.locator('.map-request').first().evaluate(node=>node.style.transform+node.style.width);};
      const before = await place();
      await graph.getByRole('button',{name:'Zoom in'}).click();
      const zoomed = await place();
      assert.notEqual(zoomed,before);
      await stage.hover();
      await page.mouse.down();
      await page.mouse.move(box.x+box.width/2-120,box.y+box.height/2-100,{steps:5});
      await page.mouse.up();
      assert.notEqual(await place(),zoomed);
      // A count brings its tickets into view, wherever they are.
      await graph.locator('.map-counts [data-kind=done]').click();
      await place();
      const line = (await graph.locator('.map-line').boundingBox())!;
      assert.ok(line.y>box.y && line.y+line.height<=box.y+box.height,JSON.stringify([line,box]));
      await graph.locator('.map-counts [data-kind=done]').click();
      await graph.getByRole('button',{name:'Full screen'}).click();
      await graph.getByRole('button',{name:'Exit'}).waitFor();
      await place();
      await ticket.click();
      await graph.getByRole('button',{name:'Open full ticket'}).click();
      await detail.waitFor();
      await detail.locator('.desk-context summary',{hasText:'Dependencies'}).click();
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

test('desktop and phone list the same ways out for the superagent chat',async t=>{
  if (skip()) return t.skip(skip() as string);
  const phone = await open('proposed-rule',{width:390,height:844});
  try {
    await tab(phone,'Needs you');
    await offersInChat(await openNeed(phone,phone.locator('.desk-case',{hasText:/proposed ruling/i}).first()),'Use the proposed ruling');
  } finally {await phone.close();}
  const page = await open('desktop',{width:1280,height:800});
  const desk = page.locator('#desktop'), nav = desk.getByRole('navigation',{name:'Dashboard',exact:true});
  try {
    await nav.getByRole('button',{name:/^Needs you/}).click();
    await offersInChat(await openNeed(page,desk.locator('.desk-case',{hasText:/proposed ruling/i}).first()),'Use the proposed ruling');
    await page.keyboard.press('Escape');
    await (await openNeed(page,desk.locator('.desk-case',{hasText:'Show entry count in --top'}))).locator('.answer-in-chat').first().waitFor();
    assert.equal(await page.getByRole('textbox',{name:'Your reply to the Orchestrator'}).count(),0);
    await nav.getByRole('button',{name:'History',exact:true}).click();
    assert.match(await desk.getByRole('table').innerText(),/Delivered/);
    await nav.getByRole('button',{name:'Drafts',exact:true}).click();
    assert.match(await desk.getByRole('table').innerText(),/Draft/);
    assert.equal(await desk.getByRole('button',{name:'Start work'}).count(),0);
    await nav.getByRole('button',{name:'Projects',exact:true}).click();
    await desk.getByRole('navigation',{name:'Projects'}).getByRole('button',{name:/^rust-workbench/}).click();
    await desk.locator('[aria-current=page]',{hasText:'rust-workbench'}).waitFor();
    assert.equal(await desk.getByRole('button',{name:/archive project/i}).count(),0);
  } finally {await page.close();}
});

test('desktop lists Re-check without run controls, and reconnects at startup',async t=>{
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
    assert.equal(await page.locator('#boot-status').innerText(),'Loading');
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
    await detail.waitFor();
    assert.equal(await detail.getByRole('button',{name:/^(Resume|Pause|Cancel goal)$/}).count(),0);
    await page.keyboard.press('Escape');
    await detail.waitFor({state:'hidden'});
    await nav.getByRole('button',{name:/^Needs you/}).click();
    await offersInChat(await openNeed(page,desk.locator('.desk-case',{hasText:/capture/i}).first()),'Re-check');
  } finally {await page.close();}
});

for (const width of [390,1440]) for (const [host,label,url] of [['GitHub','#507','https://github.com/example-owner/ledger-lab/issues/507'],
  ['Azure DevOps','#507','https://dev.azure.com/example-org/ledger-lab/_workitems/edit/507']] as const) test(`the ticket opens from beside the technical log on every tab, ${host}, ${width}px`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot = structuredClone(states.busy!), goal = snapshot.history[0]!, ticket = goal.outcomes[0]!;
  goal.outcomes = [{...ticket,ticket:{label,url,identity:url},commit:{sha:'0002a6a0002a6a0002a6a0002a6a0002a6a00000'}}] as typeof goal.outcomes;
  goal.temporal = 'http://localhost:8233/run';
  const page = await open('busy',{width,mobile:width===390,snapshot});
  try {
    await page.goto(base+'/#detail='+goal.id);
    const detail = page.locator('#desk-detail'), link = detail.getByRole('link',{name:'Open ticket #507'}), log = detail.getByRole('link',{name:/Technical log/});
    for (const tab of ['Pipeline','Event history','Evidence','Usage']) {
      await detail.getByRole('tab',{name:tab}).click();
      assert.equal(await link.getAttribute('href'),url);
      const [a,b] = [(await link.boundingBox())!,(await log.boundingBox())!];
      assert.ok(Math.abs(a.y-b.y)<1&&Math.abs(a.height-b.height)<1,'side by side: '+JSON.stringify([a,b]));
      assert.equal(await overflow(page),0);
      if (tab==='Evidence') {
        const line = await detail.locator('.desk-detail-links').evaluate(node=>[...node.children].map(child=>{
          const range = document.createRange();range.selectNodeContents(child);const box = range.getBoundingClientRect();return [box.top,box.bottom];}));
        assert.equal(line.length,2);
        assert.ok(Math.abs(line[0]![1]!-line[1]![1]!)<3,'the commit stands on the line of the link: '+JSON.stringify(line));
        await shot(page,`ticket-link-${host.replace(' ','')}-${width}`);
      }
    }
  } finally {await page.close();}
});

test('a whole goal opens the ticket it came from, and a ticket without one of its own says nothing',async t=>{
  if (skip()) return t.skip(skip() as string);
  const link = (n:number,extra={}) => ({label:'#'+n,url:'https://github.com/example-owner/ledger-lab/issues/'+n,title:'Ticket '+n,...extra});
  const snapshot = structuredClone(states.busy!), base0 = snapshot.history[0]!, {ticket:_,...bare} = base0.outcomes[0]!;
  const goals = {
    split:{tickets:[link(8),link(9),link(5,{requested:true})],outcomes:[{...bare,key:'a',ticket:link(8)},{...bare,key:'b'}]},
    several:{tickets:[link(8),link(9)],outcomes:[{...bare,key:'a',ticket:link(8)},{...bare,key:'b',ticket:link(9)}]},
    unbound:{tickets:[link(5,{requested:true})],outcomes:[{...bare,key:'a'}]},
  };
  snapshot.history = Object.entries(goals).map(([id,extra])=>({...base0,...extra,id})) as typeof snapshot.history;
  const page = await open('busy',{width:1440,snapshot});
  try {
    for (const [address,name] of [['split','Open ticket #5 ↗'],['split&ticket=a','Open ticket #8 ↗'],['split&ticket=b',undefined],['several',undefined],['unbound','Open ticket #5 ↗']] as const) {
      await page.goto('about:blank');
      await page.goto(base+'/#detail='+address);
      await page.locator('#desk-detail').waitFor();
      assert.deepEqual(await page.locator('.desk-run-controls a',{hasText:'Open ticket'}).allInnerTexts(),name?[name]:[],address);
    }
  } finally {await page.close();}
});

test('Now and the ticket say that the requested pull request is still to come, then link it and say how it stands (#1270)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot = structuredClone(states.busy!), [first,second] = snapshot.history, running = snapshot.running.find(goal=>goal.active&&goal.outcomes.length===1)!;
  const url = 'https://dev.azure.com/example/Shop/_git/shop/pullrequest/17';
  running.pullRequest = {state:'wanted',text:'You asked for a pull request. It comes after the delivery.'};
  snapshot.at = new Date(now).toISOString();
  first!.pullRequest = {state:'wanted',text:'The pull request you asked for is not open yet.'};
  second!.pullRequest = {state:'open',url,number:'17',name:'Pull request #17',text:'is open.'};
  for (const width of [390,1440]) {
    const page = await open('busy',{width,mobile:width===390,snapshot});
    try {
      const row = (id:string) => page.locator(`#now-delivered [data-desk-row^="${id}/"]`);
      assert.equal(await row(first!.id).locator('.desk-pull-request').innerText(),first!.pullRequest.text);
      assert.equal(await row(second!.id).locator('.desk-pull-request').innerText(),'Pull request #17 is open.');
      assert.equal(await row(second!.id).locator('.desk-pull-request a').getAttribute('href'),url);
      assert.equal(await page.locator('#now-running .desk-pull-request').count(),0,'before the delivery only the ticket says it');
      const since = await page.locator('#now-since').innerText();
      assert.ok(since.includes(first!.pullRequest.text),since);
      assert.equal(await overflow(page),0);
      await row(second!.id).scrollIntoViewIfNeeded();
      await shot(page,`pull-request-now-${width}`);
      for (const goal of [running,first!,second!]) {
        await page.goto('about:blank');
        await page.goto(base+'/#detail='+goal.id);
        assert.equal(await page.locator('#desk-detail .desk-pull-request').innerText(),[goal.pullRequest!.name,goal.pullRequest!.text].filter(Boolean).join(' '));
        await shot(page,`pull-request-ticket-${goal.pullRequest!.state}-${goal.id}-${width}`);
      }
      assert.equal(await page.locator('#desk-detail .desk-pull-request a').getAttribute('href'),url);
    } finally {await page.close();}
  }
});
