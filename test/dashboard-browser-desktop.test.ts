import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync} from 'node:fs';
import {join} from 'node:path';
import {dashboardView,goalView,type DashboardView} from '../src/dashboard-model.ts';
import {deliveredDetailFacts,longRequestTitle} from './dashboard-fixtures.ts';
import {base,browser,directory,fromMore,held,now,open,overflow,recorded,recordedAction,signIn,skip,states,tab,use} from './dashboard-browser-fixture.ts';

for(const width of [390,1440]) {
  test(`machine leases share a readable row at ${width}px`,async t=>{
    const unavailable=skip();
    if(unavailable)return t.skip(unavailable);
    const since=new Date(now-60_000).toISOString(),requestedAt=new Date(now-20_000).toISOString();
    const snapshot:DashboardView={...states.idle!,machineLeases:{
      usage:{localHeavy:{used:0,limit:2},agentTurns:{used:0,limit:4}},
      held:[{kind:'suite',exclusive:true,pid:4100,requestedAt:since,acquiredAt:since}],
      waiting:[{kind:'agent',exclusive:false,pid:8200,requestedAt,work:'agent',waitReason:'exclusive suite lease held'}],
      expired:[{kind:'browser',exclusive:false,pid:6100,requestedAt:since,expiredAt:requestedAt,expiryReason:'heartbeat missed'}],
    }};
    const page=await open('idle',{snapshot,width,mobile:width===390});
    try {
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
      assert.ok(await rowTitle.evaluate((node,wide)=>wide?node.scrollWidth>node.clientWidth:node.scrollWidth<=node.clientWidth,desktop));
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
          'npm run check (candidate) · passed in 30 s','npm test (clean checkout) · passed in 16 s',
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
        const banners = page.locator('#banners .banner');
        assert.deepEqual(await banners.allTextContents(),snapshot.banners.map(message=>'⚠ '+message));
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
    const desk = page.locator('#desktop'), grid = desk.getByRole('table',{name:'Tickets'});
    try {
      await tab(page,'Now');
      assert.equal(await grid.locator('tbody').count(),2);
      assert.equal(await page.locator('#updated').innerText(),'Online');
      assert.equal(await overflow(page),0);
      await grid.getByRole('button',{name:'Ticket',exact:true}).click();
      assert.equal(await grid.getByRole('columnheader',{name:'Ticket',exact:true}).getAttribute('aria-sort'),'ascending');
      assert.equal((await grid.locator('tbody').first().locator('[data-desk-row]').first().innerText()).includes('#8'),true);
      await grid.getByRole('button',{name:'Ticket',exact:true}).click();
      assert.equal(await grid.getByRole('columnheader',{name:'Ticket',exact:true}).getAttribute('aria-sort'),'descending');
      await desk.getByLabel('Filter by project').selectOption('rust-workbench');
      assert.deepEqual(await grid.locator('tbody').evaluateAll(groups=>groups.map(group=>group.getAttribute('aria-label'))),['rust-workbench']);
      await desk.getByLabel('Filter by project').selectOption('');
      await desk.getByLabel('Filter by status').selectOption('@running');
      await page.keyboard.press('Escape');
      await desk.getByRole('heading',{name:'Now',exact:true}).click();
      await page.keyboard.press('/');
      const search = desk.getByRole('searchbox',{name:'Search tickets'});
      assert.equal(await search.evaluate(node=>document.activeElement===node),true);
      await search.fill('version');
      assert.equal(await grid.locator('[data-desk-row]').count(),1);
      await search.blur();
      await page.keyboard.press('j');
      assert.match(await page.evaluate(()=>document.activeElement?.textContent??''),/Add --version/);
      await page.keyboard.press('k');
      await page.keyboard.press('Enter');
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
      assert.equal(await search.inputValue(),'version');
      assert.equal(await overflow(page),0);
      await page.keyboard.press('Escape');
      await detail.waitFor({state:'hidden'});
      assert.equal(await search.inputValue(),'version');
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
      assert.deepEqual(await pipeline.getByRole('heading').allInnerTexts(),['Round 1 · initial attempt','Round 2 · repair','Round 3 · repair','Ruling']);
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
    const queued = await desk.locator('[data-desk-row^="m1/"]').evaluateAll(items=>items.map(item=>item.getAttribute('data-desk-row')));
    assert.equal(queued.filter(id=>id==='m1/').length,1,'one request row before any of its tickets start');
    assert.equal(queued.length,4,'each of its three queued tickets has a row');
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
