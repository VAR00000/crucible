import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFileSync} from 'node:fs';
import {base,browser,detail,fixture,fixtureLink,fromMore,nextDashboardPoll,now,open,overflow,recorded,recordedAction,shot,signIn,skip,states,tab,use} from './dashboard-browser-fixture.ts';
import type {Locator} from 'playwright-core';

for (const width of [390,360,1440]) test(`shared dashboard layout at ${width}px`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const phone = width<1024;
  const snapshot = {...states['desktop-review']!,whatsNew:{
    releaseId:'fixture-release',version:'1.4.0',since:'1.3.0',sections:[{
      version:'1.4.0',changes:['Fixture release notes.'],actions:[],
    }],
  }};
  // #619: recorded spend of the ticket and of each repair round shows in its detail.
  const spent = (tokens:number,usd:number,inFlight=0) => ({tokens,input:tokens,output:0,cached:0,cacheCreation:0,unknown:0,unreported:0,inFlight,usd,
    unknownCost:0,unpriced:0,unpricedModels:[],usageStatus:'complete' as const,costStatus:'complete' as const});
  const reviewed = [...snapshot.running,...snapshot.needsYou].flatMap(goal=>goal.outcomes).find(item=>item.ticket?.label==='#8')!;
  reviewed.spend = {spend:spent(52_000,0.31),repairs:[{round:1,spend:spent(12_000,0.07)},{round:2,spend:spent(0,0,1)}]};
  const page = await open('desktop-review',{width,height:phone?844:900,mobile:phone,snapshot});
  try {
    const header = page.getByRole('navigation',{name:'Pages'});
    assert.equal(await header.getByRole('link',{name:'Superagent'}).isVisible(),true);
    assert.equal(await header.getByRole('link',{name:"What's new"}).isVisible(),true);
    const nav = page.getByRole('navigation',{name:'Dashboard',exact:true});
    const sections = nav.getByRole('button');
    assert.deepEqual((await sections.allInnerTexts()).map(label=>label.replace(/\s+\d+$/,'')),['Now','Needs you','Projects','History','Drafts']);
    assert.equal(await sections.nth(1).innerText(),'Needs you');
    assert.equal(await sections.nth(0).getAttribute('aria-current'),'page');
    const tiles = page.locator('.desk-metric');
    assert.deepEqual((await tiles.allInnerTexts()).map(label=>label.replace(/\s+\d+$/,'')),['Needs you','Running','Up next','Delivered in the last 24 hours']);
    const start = page.getByRole('button',{name:'Start work',exact:true});
    const row = page.locator('[data-desk-row]',{has:page.getByRole('button',{name:/#8 Add --version/})});
    assert.equal(await row.locator('td').count(),6);
    const ticket = row.locator('.desk-ticket');
    if (phone) {
      assert.equal(await row.locator('.desk-field-label').count(),0);
      assert.equal((await tiles.nth(0).boundingBox())!.y,(await tiles.nth(1).boundingBox())!.y);
      assert.ok((await tiles.nth(2).boundingBox())!.y>(await tiles.nth(0).boundingBox())!.y);
      for (const control of [...await sections.all(),start,ticket,...await tiles.all()]) {
        const bounds = (await control.boundingBox())!;
        assert.ok(bounds.width>=44&&bounds.height>=44);
      }
    }
    assert.equal(await overflow(page),0);
    if (width!==360) await shot(page,`dashboard-${width}-start`);
    await ticket.click();
    const tabs = page.getByRole('tablist',{name:'Ticket detail'});
    assert.deepEqual(await tabs.getByRole('tab').allInnerTexts(),['Pipeline','Event history','Evidence']);
    assert.equal(await page.getByRole('link',{name:/Temporal workflow/}).isVisible(),true);
    assert.equal(await overflow(page),0);
    if (phone) {
      const dialog = (await page.getByRole('dialog').boundingBox())!;
      assert.deepEqual(dialog,{x:0,y:0,width,height:844});
      assert.equal(await page.locator('#sheet-body').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
      for (const control of [...await tabs.getByRole('tab').all(),page.getByRole('button',{name:'Close',exact:true})])
        assert.ok((await control.boundingBox())!.height>=44);
    }
    const spend = page.getByRole('list',{name:'Spend'});
    assert.deepEqual((await spend.getByRole('listitem').allInnerTexts()).map(line=>line.replace(/\s+/g,' ')),[
      'This ticket · 52,000 tokens / $0.31 (estimated)','Repair 1 · 12,000 tokens / $0.07 (estimated)','Repair 2 · 0 tokens / $0.00 (estimated) · 1 run in flight']);
    if (width!==360) await shot(page,`dashboard-${width}-detail`);
    await tabs.getByRole('tab',{name:'Event history'}).click();
    assert.equal(await page.getByRole('tabpanel',{name:'Event history'}).isVisible(),true);
    await tabs.getByRole('tab',{name:'Evidence'}).click();
    assert.equal(await page.getByRole('tabpanel',{name:'Evidence'}).isVisible(),true);
    const workerOutput = page.locator('.desk-context-section').filter({has:page.getByText('Worker output',{exact:true})});
    await workerOutput.locator('summary').click();
    assert.equal(await workerOutput.getAttribute('open'),null);
    await workerOutput.locator('summary').click();
    assert.equal(await workerOutput.getAttribute('open'),'');
    await page.keyboard.press('Escape');
    await sections.nth(1).click();
    await page.getByRole('heading',{name:'Needs you',exact:true}).waitFor();
    if (width===390) await shot(page,'dashboard-390-needs-you');
  } finally {await page.close();}
});

test('a phone shows current work and keeps project and worker details reachable',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('phone-run',{width:390,height:844,mobile:true,dark:true,fixedTime:true});
  try {
    const block = page.locator('#now-running');
    assert.equal(await block.locator('[data-desk-row]').count(),2);
    assert.equal(await page.locator('#now-queued [data-desk-row]').count(),3);
    const checking = block.locator('[data-desk-row="phone-run/#101"]');
    assert.match(await checking.locator('.now-step-chip').innerText(),/Check/i);
    assert.doesNotMatch(await block.innerText(),/Get-ChildItem|CPU 95%|11 of 16/);
    assert.equal(await overflow(page),0);
    await shot(page,'crucible-phone-current-work');
    await checking.locator('button').click();
    const sheet = page.locator('#sheet-body .activity');
    await sheet.waitFor();
    assert.match(await sheet.innerText(),/Get-ChildItem.*C:\\fixture/);
    await page.getByRole('button',{name:'Open the whole request'}).click();
    assert.match(await page.locator('.desk-request-progress').innerText(),/0 of 5 delivered · 2 running · 3 queued/);
    await page.keyboard.press('Escape');
    await tab(page,'Projects');
    const project = page.locator('.desk-project-summary');
    await project.waitFor();
    assert.match(await project.innerText(),/11 of 16 tickets delivered.*1 queued \(CPU 95%\)/);
    assert.equal(await overflow(page),0);
  } finally {await page.close();}
});

for (const width of [390,1440]) test(`running queue rows stay put across refreshes at ${width}px`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const phone = width===390;
  const snapshot = structuredClone(states['phone-run']!);
  const goal = snapshot.running[0]!;
  const [first,second] = goal.outcomes;
  const firstId = goal.id+'/'+first!.key, secondId = goal.id+'/'+second!.key;
  first!.tail!.at = new Date(now-1_000).toISOString();
  second!.tail!.at = new Date(now-2_000).toISOString();
  const page = await open('phone-run',{width,height:phone?844:900,mobile:phone,snapshot});
  const rows = page.locator('#now-running [data-desk-row]').filter({has:page.locator('.desk-ticket-number',{hasText:/^#10[12]$/})});
  const order = () => rows.evaluateAll(items=>items.map(row=>row.getAttribute('data-desk-row')));
  const ticket = page.locator('[data-desk-row]').filter({has:page.locator('.desk-ticket-number',{hasText:/^#101$/})}).locator('.desk-ticket');
  const refresh = async () => {
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
  };
  try {
    await tab(page,'Now');
    assert.deepEqual(await order(),[firstId,secondId]);
    await ticket.scrollIntoViewIfNeeded();
    const target = await ticket.boundingBox();
    assert.ok(target);

    second!.tail!.text = 'Said: Prepared the report pages';
    await refresh();
    assert.equal(await rows.getByText('Developer shared an update',{exact:true}).count(),1);
    assert.deepEqual(await order(),[firstId,secondId]);

    second!.since = new Date(now).toISOString();
    await refresh();
    const updated = rows.locator(`time[datetime="${second!.since}"]`);
    await updated.waitFor();
    assert.deepEqual(await order(),[firstId,secondId]);
    assert.deepEqual(await ticket.boundingBox(),target);
    await shot(page,`running-queue-${width}`);
    const click = phone ? page.touchscreen.tap.bind(page.touchscreen) : page.mouse.click.bind(page.mouse);
    await click(target.x+target.width/2,target.y+target.height/2);
    await page.locator('#desk-detail').waitFor();
    assert.equal(await page.locator('#desk-detail').getAttribute('aria-label'),first!.title);
    await page.keyboard.press('Escape');

    first!.state = 'waiting';
    first!.phase = 'needs-owner';
    first!.step = 'Waiting for your decision';
    await refresh();
    assert.deepEqual(await order(),[secondId]);
    first!.state = 'running';
    first!.phase = 'running';
    first!.step = 'Developer working';
    first!.tail!.at = new Date(now+1_000).toISOString();
    await refresh();
    assert.deepEqual(await order(),[firstId,secondId]);
  } finally {await page.close();}
});

for (const width of [390,1440]) test(`a changed step keeps the running ticket and its request reachable at ${width}px`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const phone = width===390;
  const snapshot = structuredClone(states['phone-run']!);
  const goal = snapshot.running[0]!;
  const [first,waiting] = goal.outcomes;
  const firstId = goal.id+'/'+first!.key, waitingId = goal.id+'/'+waiting!.key;
  waiting!.state = 'waiting';
  waiting!.phase = 'external-wait';
  waiting!.step = 'Waiting for CI';
  waiting!.tail!.at = new Date(now-2_000).toISOString();
  goal.since = new Date(now-1_000).toISOString();
  const page = await open('phone-run',{width,height:phone?844:900,mobile:phone,snapshot});
  const firstRow = page.locator(`[data-desk-row="${firstId}"]`);
  const waitingRow = page.locator(`[data-desk-row="${waitingId}"]`);
  const order = () => firstRow.or(waitingRow).evaluateAll(rows=>rows.map(row=>row.getAttribute('data-desk-row')));
  const targetButton = firstRow.locator('.desk-ticket');
  const refresh = async () => {
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
  };
  try {
    await tab(page,'Now');
    assert.deepEqual(await order(),[firstId,waitingId]);
    await targetButton.scrollIntoViewIfNeeded();
    const target = await targetButton.boundingBox();
    assert.ok(target);

    waiting!.since = new Date(now).toISOString();
    waiting!.tail!.text = 'Said: The check is still queued';
    await refresh();
    await waitingRow.locator(`time[datetime="${waiting!.since}"]`).waitFor();
    assert.deepEqual(await order(),[firstId,waitingId]);
    assert.deepEqual(await targetButton.boundingBox(),target);
    await shot(page,`running-goal-summary-${width}`);
    const click = phone ? page.touchscreen.tap.bind(page.touchscreen) : page.mouse.click.bind(page.mouse);
    await click(target.x+target.width/2,target.y+target.height/2);
    await page.locator('#desk-detail').waitFor();
    await page.getByRole('button',{name:'Open the whole request'}).click();
    assert.equal(await page.locator('#desk-detail').getAttribute('aria-label'),goal.title);
    await page.keyboard.press('Escape');

    first!.state = goal.state = 'waiting';
    first!.phase = 'external-wait';
    first!.step = goal.step = 'Waiting for CI';
    await refresh();
    assert.equal(await firstRow.locator('.now-step-chip').textContent(),'Waiting for CI');
    assert.deepEqual(await order(),[firstId,waitingId]);
  } finally {await page.close();}
});

test('a phone shows the raw contributor command in a single ticket detail without lead activity',async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot = structuredClone(states.running!);
  const goal = snapshot.running[0]!, outcome = goal.outcomes[0]!;
  const command = 'Running node --test test/report.test.js';
  delete goal.tail;
  delete outcome.tail;
  outcome.team = [{name:'developer-report',tail:{role:'Developer',text:command}}];
  const page = await open('running',{width:390,mobile:true,snapshot});
  try {
    assert.doesNotMatch(await page.locator('.now-board').innerText(),/node --test/);
    const body = await detail(page,outcome.title);
    assert.deepEqual(await body.locator('.activity-list li').allInnerTexts(),['developer-report · '+command]);
  } finally {await page.close();}
});

for (const width of [390,1440]) {
  test(`Now shows open warnings without worker guard statistics at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const guardInfo = 'Worker guard, 1.4.0 (2026.12.06.4): 2 refused · 41 observed';
    const warning = 'Machine leases unavailable. Run crucible doctor on the Factory machine.';
    const snapshot = {...states.idle!,guardInfo,banners:[warning]};
    const page = await open('idle',{width,mobile:width===390,snapshot});
    try {
      await tab(page,'Now');
      const banners = page.locator('#banners');
      const alert = banners.getByText(warning,{exact:false});
      assert.ok(await alert.isVisible());
      assert.deepEqual(await banners.locator('.warning-message').allInnerTexts(),[warning]);
      assert.equal(await banners.getAttribute('role'),'alert');
      assert.equal(await page.getByText(guardInfo,{exact:true}).count(),0);
      assert.equal(await overflow(page),0);
      await shot(page,`worker-guard-statistics-${width}`);
      use('idle');
      await nextDashboardPoll(page);
      assert.equal(await banners.locator('.banner').count(),0);
    } finally {await page.close();}
  });
}

test('parallel review highlights both running steps on phone and desktop',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [390,1440]) {
    const phone = width===390;
    const page = await open('parallel-review',{width,height:900,mobile:phone,fixedTime:true});
    try {
      const body = await detail(page,'Keep the export header stable');
      assert.match(await body.locator('.desk-current').innerText(),/Fast check \(clean checkout\) running/i);
      const pipeline = body.getByLabel('Pipeline',{exact:true});
      const running = pipeline.locator('.desk-step[data-marker=running]');
      assert.deepEqual(await running.locator('.desk-step-line > strong').allInnerTexts(),['Verifier','Checks']);
      const verifier = running.nth(0), checks = running.nth(1);
      assert.deepEqual(await running.locator('.desk-step-content').evaluateAll(rows=>rows.map(row=>getComputedStyle(row).backgroundColor)),
        ['rgb(36, 34, 56)','rgb(36, 34, 56)']);
      assert.deepEqual(await running.locator('.desk-marker').evaluateAll(markers=>markers.map(marker=>getComputedStyle(marker,'::after').animationName)),
        ['desk-pulse','desk-pulse']);
      assert.deepEqual(await running.locator('.desk-step-current').allInnerTexts(),['Reviewing','Running']);
      assert.deepEqual(await running.locator('.desk-step-time .elapsed').allInnerTexts(),['3 min 00 s','1 min 00 s']);
      assert.deepEqual(await pipeline.locator('[aria-current=step] .desk-step-line > strong').allInnerTexts(),['Verifier','Checks']);
      assert.equal(await verifier.getByText('1 of 2 passed',{exact:true}).isVisible(),true);
      assert.equal(await overflow(page),0);
      await verifier.evaluate(node=>node.scrollIntoView({block:'center'}));
      for (const step of [verifier,checks]) {
        const box = await step.boundingBox();
        assert.ok(box && box.y>=0 && box.y+box.height<=page.viewportSize()!.height,'the full step fits in the screenshot');
      }
      await shot(page,`ticket-timeline-parallel-review-${width}`);
    } finally {await page.close();}
  }
});

test('desktop screenshots and live ruling review',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop-review',{width:1440,height:900});
  try {
    const desk = page.locator('#desktop'), nav = desk.getByRole('navigation',{name:'Dashboard',exact:true});
    await tab(page,'Now');
    await shot(page,'crucible-desktop-now');
    await desk.getByRole('button',{name:/#24 Enforce provider-wide/}).click();
    const detail = page.locator('#desk-detail');
    assert.match(await detail.locator('.desk-current').innerText(),/A proposed rule is being checked/);
    const current = detail.locator('[aria-current=step]');
    assert.equal(await current.getAttribute('data-marker'),'running');
    assert.match(await current.innerText(),/Ruling review/);
    await shot(page,'crucible-desktop-ticket');
    await page.keyboard.press('Escape');
    await detail.waitFor({state:'hidden'});
    use('desktop-owner');
    await nav.getByRole('button',{name:/^Needs you/}).click();
    await desk.locator('.need-rule').waitFor();
    await shot(page,'crucible-desktop-needs-you');
    use('desktop');
    await nav.getByRole('button',{name:'Projects',exact:true}).click();
    await desk.locator('.project-node[data-node="#41"]').waitFor();
    await shot(page,'crucible-desktop-projects');
  } finally {await page.close();}

  const phone = await open('desktop-owner',{width:390,height:844,mobile:true});
  try {
    await tab(phone,'Needs you');
    await phone.locator('.desk-case .need-rule').waitFor();
    await shot(phone,'crucible-phone-needs-you');
  } finally {await phone.close();}
});

test('a long proposed rule stays readable at phone width',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open('proposed-rule',{width:360,height:800,mobile:true});
  try{
    await tab(page,'Needs you');
    const card=page.locator('.desk-case .need-rule');
    assert.deepEqual(await card.locator('.need-summary').allInnerTexts(),[
      'Secrets in imported text kept getting through.','Check imported text for three supported forms.','Would refuse: files that contain a password.']);
    assert.deepEqual(await card.locator('button.primary').allInnerTexts(),['Use the proposed rule']);
    assert.match(await card.innerText(),/concrete rule[\s\S]*last ticket/);
    assert.doesNotMatch(await card.innerText(),/acceptance|finding class|boundary:|hold H1|End of rule/);
    const disclosure=card.getByText('Show the full rule',{exact:true});
    await disclosure.click();
    assert.match(await card.locator('.full-rule').innerText(),/End of rule/);
    const textWidth=(await card.locator('.need-summary').first().boundingBox())!.width;
    assert.ok((await card.locator('.full-rule').boundingBox())!.width>=textWidth-2);
    assert.equal(await overflow(page),0);
    await card.getByRole('button',{name:'Use the proposed rule'}).click();
    await recordedAction('amend');
    assert.equal(recorded().at(-1)?.answer,'A1');
  }finally{await page.close();}
});

test('dashboard connection stays steady across successful polls and recovers after failures',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle',{width:360});
  try {
    const indicator = page.locator('#updated');
    assert.equal(await indicator.innerText(),'Online');
    assert.equal(await indicator.getAttribute('role'),'status');
    assert.equal(await indicator.getAttribute('aria-live'),'polite');
    const initial = await indicator.evaluateHandle(element=>{
      const start = {node:element.firstChild,width:element.getBoundingClientRect().width,changes:0};
      new MutationObserver(records=>{start.changes += records.length;}).observe(element,{childList:true,characterData:true,subtree:true});
      return start;
    });
    let lastUpdate = await indicator.getAttribute('title');
    for (let poll=0; poll<3; poll++) {
      await page.waitForFunction(previous=>document.getElementById('updated')!.title!==previous,lastUpdate);
      lastUpdate = await indicator.getAttribute('title');
      assert.match(lastUpdate ?? '',/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
      assert.ok(await indicator.evaluate((element,start)=>element.firstChild===start.node &&
        element.getBoundingClientRect().width===start.width && start.changes===0,initial));
      assert.equal(await indicator.innerText(),'Online');
    }
    let failing = true;
    await page.route('**/api/dashboard',route=>failing
      ? route.fulfill({status:503,json:{problem:'Temporarily unavailable'}}) : route.continue());
    await page.locator('#boot').waitFor({timeout:6000});
    assert.equal(await indicator.getAttribute('title'),lastUpdate);
    await page.clock.fastForward(31_000);
    await page.waitForFunction(()=>document.getElementById('updated')!.textContent!.startsWith('Offline:'));
    const offline = await indicator.innerText();
    assert.match(offline,/^Offline: last update \d\d:\d\d$/);
    assert.equal(await indicator.evaluate(element=>getComputedStyle(element).whiteSpace),'nowrap');
    assert.ok(await indicator.evaluate(element=>element.getBoundingClientRect().right<=innerWidth));
    await page.clock.fastForward(60_000);
    assert.equal(await indicator.innerText(),offline);
    failing = false;
    await page.waitForFunction(()=>document.getElementById('updated')!.textContent==='Online');
    assert.notEqual(await indicator.getAttribute('title'),lastUpdate);
  } finally {await page.close();}
});

test('Now shows live work in Running and Needs you shows its empty state',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running');
  try {
    assert.equal(await page.locator('h1').innerText(),'Now');
    const nav = page.getByRole('navigation',{name:'Dashboard',exact:true});
    const needs = nav.getByRole('button',{name:/^Needs you/});
    assert.equal(await needs.innerText(),'Needs you');
    assert.equal(await nav.getByRole('button',{name:'Now',exact:true}).getAttribute('aria-current'),'page');
    const group = page.locator('#now-running');
    const row = group.locator('[data-desk-row]').first();
    assert.equal(await row.locator('.now-step-chip').innerText(),'Developer working');
    assert.equal(await row.locator('.desk-ticket-number').innerText(),'#8');
    assert.equal(await row.locator('.desk-cell-role').isVisible(),false);
    assert.match(await row.locator('time').innerText(),/\d+ min/);
    assert.equal(await row.locator('.desk-activity-cell').isVisible(),false);
    assert.doesNotMatch(await row.innerText(),/src\/report\.js|Add --quiet option/);
    await nav.getByRole('button',{name:'Now',exact:true}).focus();
    await page.keyboard.press('Tab');
    assert.equal(await needs.evaluate(node=>document.activeElement===node),true);
    await page.keyboard.press('Enter');
    assert.equal(await needs.getAttribute('aria-current'),'page');
    assert.equal(await needs.evaluate(node=>document.activeElement===node),true);
    assert.equal(await page.getByText('Nothing needs you right now.',{exact:true}).isVisible(),true);
    assert.equal(await page.getByRole('table',{name:'Tickets'}).count(),0);
    await shot(page,'main-calm');
  } finally {await page.close();}
});

test('a running line keeps its height while its time ticks and its worker activity changes',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running',{width:390});
  try {
    const row = page.locator('#now-running [data-desk-row]').first();
    const measure = () => row.evaluate(node=>({row:node.getBoundingClientRect().height,tail:node.querySelector('.desk-activity-cell')!.getBoundingClientRect().height,
      top:node.getBoundingClientRect().top}));
    const before = await measure();
    const elapsed = await row.locator('time').innerText();
    await page.clock.fastForward(60_000);
    assert.notEqual(await row.locator('time').innerText(),elapsed);
    assert.deepEqual(await measure(),before,'a tick moves nothing');
    // A long command has the same compact layout as the previous activity.
    const changed = JSON.parse(JSON.stringify(states.running));
    changed.running[0].outcomes[0].tail = changed.running[0].tail = {role:'Developer',text:'Running rg -n -i "quota|reset|usage|threshold|window|limit" src/ledger_lab tests/integration --glob "!*.snap" '.repeat(3),at:new Date(now).toISOString()};
    writeFileSync(fixture,JSON.stringify(changed));
    await nextDashboardPoll(page);
    assert.match(await row.locator('.desk-activity-cell').textContent()??'',/working on the ticket/);
    assert.deepEqual(await measure(),before,'new activity moves nothing');
    assert.doesNotMatch(await row.innerText(),/rg -n/);
    assert.equal(await overflow(page),0);
    await shot(page,'main-live-phone');
  } finally {await page.close();}
});

test('a detail opens in a sheet with the existing content, keeps focus inside, and closes with Close, Esc or Back',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [390,1440]) {
    const page = await open('running',{width});
    try {
      const row = page.locator('[data-desk-row]').first();
      await row.locator('.desk-ticket').click();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      assert.equal(await dialog.getAttribute('aria-modal'),'true');
      assert.match(await dialog.getAttribute('aria-labelledby') ?? '',/sheet-title/);
      assert.equal(await page.locator('#sheet-title').innerText(),'fixture-toolkit · #8');
      assert.equal(await page.evaluate(()=>document.activeElement?.id),'sheet-close');
      assert.equal(await page.locator('#sheet-body .desk-lanes').count(),1,'the existing detail: its pipeline');
      const box = await page.locator('.sheet-panel').boundingBox();
      if (width<1000) assert.ok(box!.width===width && box!.y===0,'a full-screen detail on a phone');
      else assert.ok(box!.x>0 && box!.height>=880,'a side drawer on a desktop');
      for (let index=0; index<30; index++) await page.keyboard.press('Tab');
      assert.ok(await page.evaluate(()=>document.getElementById('sheet')!.contains(document.activeElement)),'focus stays in the sheet');
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      assert.equal(await page.evaluate(()=>document.activeElement?.classList.contains('desk-ticket')),true,'focus returns to the line');
      await row.locator('.desk-ticket').click();await dialog.waitFor();
      assert.match(page.url(),/#detail=r1&ticket=outcome$/);
      await page.goBack();
      await dialog.waitFor({state:'hidden'});
      await row.locator('.desk-ticket').click();await dialog.waitFor();
      await page.locator('#sheet-close').click();
      await dialog.waitFor({state:'hidden'});
      if (width<1000) {await row.locator('.desk-ticket').click();await dialog.waitFor();await shot(page,'sheet-phone');}
    } finally {await page.close();}
  }
});

test('History and Drafts show recent work with its pipeline, review evidence and links',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle',{width:390});
  try {
    await tab(page,'Projects');
    assert.match(await page.locator('.desk-project-summary').innerText(),/fixture-toolkit[\s\S]*idle/);
    await tab(page,'History');
    const rows = page.locator('.desk-ticket');
    assert.equal(await rows.count(),4);
    assert.match((await rows.allInnerTexts()).join(' '),/café, naïve, 日本語…/);
    const delivered = page.locator('[data-desk-row]',{hasText:'Add --quiet option'});
    assert.match(await delivered.locator('.desk-chip').innerText(),/Delivered/);
    await rows.nth(1).click();
    const card = page.locator('#desk-detail');
    assert.deepEqual(await card.locator('.desk-step-line > strong').allInnerTexts(),['Planning','Ticket filed','Developer','Verifier','Repair','Verifier','Checks','Merged']);
    assert.match(await card.locator('[data-marker=failed]').innerText(),/README sample (?:output )?duplicates/i);
    const verdictLink = card.getByRole('link',{name:'Verifier',exact:true}).last();
    const anchor = (await verdictLink.getAttribute('href'))!.slice(1);
    await verdictLink.click();
    const passed = card.locator('.story-item.passed').and(card.locator(`[id="${anchor}"]`));
    assert.equal(await passed.getAttribute('open'),'');
    assert.equal(await passed.locator(':scope > summary').evaluate(node=>node===document.activeElement),true);
    const rejection = card.locator('.story-item.failed');
    await rejection.locator(':scope > summary').click();
    assert.match(await rejection.innerText(),/What the Developer received for the repair:[\s\S]*README sample output duplicates/);
    assert.match(await passed.locator(':scope > summary').innerText(),/Passed: all three acceptance criteria hold/);
    assert.match(await passed.innerText(),/Follow-ups \(not blocking\)/i);
    assert.equal(await passed.locator('details.method').evaluate(element=>(element as HTMLDetailsElement).open),false);
    assert.equal(await card.locator('.acceptance li.met').count(),3);
    await page.locator('#sheet-close').click();
    await delivered.locator('.desk-ticket').click();
    await card.getByRole('tab',{name:'Evidence'}).click();
    const tracker = card.locator('a[href$="/issues/16"]');
    assert.equal(await tracker.getAttribute('href'),'https://github.com/example-owner/fixture-toolkit/issues/16');
    assert.match(await tracker.innerText(),/Open .*#16/);
    const {width,height} = (await tracker.boundingBox())!;
    assert.ok(width>=44&&height>=44,'the tracker link has a 44 px touch target');
    await page.locator('#sheet-close').click();
    await tab(page,'Drafts');
    assert.equal(await page.locator('.desk-ticket').count(),1);
    assert.match(await page.getByRole('button',{name:/^Needs you/}).innerText(),/Needs you\s+1/);
    await page.setViewportSize({width:1016,height:900});
    await shot(page,'idle-wide');
  } finally {await page.close();}
});

test('Needs you navigation reaches the owner cases from Now',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{path:'/#running'});
  try {
    const nav = page.getByRole('navigation',{name:'Dashboard',exact:true});
    const needs = nav.getByRole('button',{name:/^Needs you/});
    assert.equal(await nav.getByRole('button',{name:'Now',exact:true}).getAttribute('aria-current'),'page');
    assert.equal(await needs.locator('.desk-count').count(),0);
    await needs.click();
    const count = Number(await needs.locator('.desk-count').innerText());
    assert.ok(count>0);
    assert.equal(await page.getByRole('region',{name:'Action required'}).locator('.desk-case').count(),count);
    await tab(page,'Now');
    assert.equal(await page.locator('#now-needs').isVisible(),true);
  } finally {await page.close();}
});

test('a different owner card can change while a reply keeps its text, focus and selection',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('question');
  try {
    await tab(page,'Needs you');
    const box = page.locator('.desk-case',{hasText:'Export the report as CSV'}).getByRole('textbox');
    await box.fill('Keep this reply');
    await box.evaluate(node=>(node as HTMLTextAreaElement).setSelectionRange(5,9));
    const snapshot = states.question!;
    writeFileSync(fixture,JSON.stringify({...snapshot,needsYou:snapshot.needsYou.filter(goal=>goal.id!=='q1')}));
    await nextDashboardPoll(page);
    assert.equal(await page.locator('.desk-case',{hasText:'Show entry count'}).count(),0);
    assert.equal(await box.inputValue(),'Keep this reply');
    assert.deepEqual(await box.evaluate(node=>{
      const field = node as HTMLTextAreaElement;
      return [field===document.activeElement,field.selectionStart,field.selectionEnd];
    }),[true,5,9]);
  } finally {await page.close();}
});

test('a route question is answered with one tap from Needs you and a typed answer survives the live refresh',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('question');
  await tab(page,'Needs you');
  const route = page.locator('.desk-case',{hasText:'Show entry count'});
  assert.match(await route.locator('.need-summary').innerText(),/^The Orchestrator asks: Suggested route/);
  await route.getByRole('button',{name:'Proceed'}).click();
  await recordedAction('reply');
  assert.deepEqual(recorded().map(item=>[item.kind,item.intake,item.text]),[['reply','q1','proceed']]);
  const grilling = page.locator('.desk-case',{hasText:'Export the report as CSV'});
  assert.equal(await grilling.getByRole('button',{name:'Accept all'}).count(),1);
  await grilling.getByRole('button',{name:'Answer',exact:true}).click();
  const box = page.locator('#sheet-body').getByRole('textbox',{name:'Your reply to the Orchestrator'});
  await page.waitForFunction(()=>document.activeElement?.tagName==='TEXTAREA');
  await box.pressSequentially('Q1 yes, Q2 yes, Q3: always write to --out');
  await nextDashboardPoll(page);
  assert.equal(await box.inputValue(),'Q1 yes, Q2 yes, Q3: always write to --out','typing survives a poll');
  assert.equal(await box.evaluate(element=>element===document.activeElement),true,'focus survives a poll');
  await box.press('Control+Enter');
  for (let attempt=0; attempt<100 && recorded().at(-1)?.intake!=='q2'; attempt++) await new Promise(resolve=>setTimeout(resolve,50));
  assert.deepEqual(recorded().at(-1),{kind:'reply',intake:'q2',text:'Q1 yes, Q2 yes, Q3: always write to --out'});
  await page.keyboard.press('Escape');
  const settled = page.locator('.desk-case',{hasText:'Category totals'});
  await settled.getByRole('button',{name:'Start delivery'}).click();
  await recordedAction('start');
  assert.deepEqual(recorded().at(-1),{kind:'start',intake:'q3',revision:7});
  page.once('dialog',dialog=>void dialog.accept());
  await detail(page,/./,'History');
  await page.locator('#sheet-close').click();
  await tab(page,'Drafts');
  await page.locator('.desk-ticket').first().click();
  await fromMore(page.locator('#sheet-body .need'),'Discard');
  await recordedAction('discard');
  assert.equal(recorded().at(-1).kind,'discard');
  await shot(page,'question-wide');
  await page.close();
});

test('a running goal shows its live step and worker, ticks without reload, and can be paused or cancelled',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running');
  const card = (await detail(page,'Add --version')).locator('article');
  assert.match(await card.innerText(),/Developer working/);
  assert.match(await card.locator('.activity').innerText(),/Developer\s*editing src\/report\.js/i);
  assert.equal(await card.locator('.desk-step[aria-current=step] strong').innerText().then(text=>text.split('\n')[0]),'Developer');
  const elapsed = card.locator('.desk-detail-meta .elapsed');
  const first = await elapsed.innerText();
  await page.waitForFunction(previous=>{
    const current=document.querySelector('#sheet-body .desk-detail-meta .elapsed')?.textContent;
    return !!current&&current!==previous;
  },first,{timeout:5000});
  assert.notEqual(await elapsed.innerText(),first,'durations tick');
  await card.getByRole('button',{name:'Pause'}).click();
  await recordedAction('pause');
  await Promise.all([
    page.waitForEvent('dialog').then(dialog=>dialog.dismiss()),
    card.getByRole('button',{name:'Cancel goal'}).click(),
  ]);
  assert.deepEqual(recorded().map(item=>item.kind),['pause'],'a dismissed confirmation cancels nothing');
  page.once('dialog',dialog=>void dialog.accept());
  await card.getByRole('button',{name:'Cancel goal'}).click();
  await recordedAction('cancel');
  assert.deepEqual(recorded().map(item=>item.kind),['pause','cancel']);
  await shot(page,'running-wide');
  await page.close();
});

test('a multi-ticket goal shows a line per live ticket and, opened, each ticket with its own step and what it waits for',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('multi');
  const liveTicket = page.locator('[data-desk-row]',{has:page.locator('.desk-ticket-number',{hasText:'#21'})});
  assert.match(await liveTicket.innerText(),/#21[\s\S]*check 2 of 3 running/i);
  await page.locator('.desk-ticket',{hasText:'#21'}).click();
  assert.match(await page.locator('#sheet-body .in-request').innerText(),/In request:/);
  await page.locator('#sheet-body').getByRole('button',{name:'Open the whole request'}).click();
  const card = page.locator('#desk-detail');
  assert.match(await card.locator('.desk-request-progress').innerText(),/1 of 3 delivered · 1 running · 1 queued/);
  assert.match(await card.locator('.desk-request-tickets li').nth(1).locator('p').innerText(),/^Check 2 of 3 running/);
  const outcomes = card.locator('.desk-request-tickets li');
  assert.equal(await outcomes.count(),3);
  assert.match(await outcomes.nth(2).innerText(),/#22[\s\S]*Queued[\s\S]*Waiting for #21 Budgets file parser/i);
  await shot(page,'multi-wide');
  await page.close();
});

/** #684: the latest shell command reads as plain words first; the command as run is behind a Command toggle. */
async function activityCommand(body:Locator) {
  const activity = body.locator('.activity').first();
  assert.match(await activity.locator('.activity-latest').innerText(),/^Developer\s+running\s+tests\b/);
  const command = activity.locator('details.activity-command');
  assert.equal(await command.locator('code').isVisible(),false,'the raw command waits behind the toggle');
  await command.locator('summary').click();
  assert.equal(await command.locator('code').innerText(),'npm test -- test/summary.test.js');
}

test('on a phone the latest shell command reads as plain words with the command behind a toggle',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('repair',{width:390,height:844,mobile:true});
  try {
    await activityCommand(await detail(page,'Summary statistics'));
    assert.equal(await overflow(page),0);
  } finally {await page.close();}
});

test('repair, blocked and provider-limit states say what happened and what comes next',async t=>{
  if (skip()) return t.skip(skip() as string);
  let page = await open('repair');
  let body = await detail(page,'Summary statistics');
  assert.match(await body.locator('article').innerText(),/Developer repairing \(round 1\)[\s\S]*Verifier[\s\S]*Repair/);
  await activityCommand(body);
  await body.getByRole('tab',{name:'Evidence'}).click();
  assert.match(await body.locator('.story-item.failed').innerText(),/Rejected by the Factory: architecture invariant 1 violated/);
  await shot(page,'repair-wide');
  await page.close();
  page = await open('blocked');
  await tab(page,'Needs you');
  const item = page.locator('.desk-case').first();
  assert.match(await item.locator('.need-summary').innerText(),/^The last review rejected it/);
  page.once('dialog',dialog=>void dialog.accept());
  await fromMore(item,'Dismiss');
  await page.locator('#toast button',{hasText:'Undo'}).waitFor();
  await page.clock.fastForward(10_000);
  await recordedAction('dismiss');
  assert.equal(recorded().at(-1).kind,'dismiss');
  body = await detail(page,'format json','Needs you');
  await body.getByRole('tab',{name:'Evidence'}).click();
  assert.match(await body.innerText(),/Blocked after \d+ repair rounds?: the last review rejected it[\s\S]*Next:/i);
  await shot(page,'blocked-wide');
  await page.close();
  page = await open('limit',{dark:true});
  const row = page.locator('#now-running [data-desk-row]').first();
  assert.match(await row.locator('.now-step-chip').innerText(),/^Waiting for provider limit, resumes ~\d\d:\d\d/);
  body = await detail(page,'Rates file accepts comments');
  assert.match(await body.innerText(),/Waiting for provider limit, resumes ~\d\d:\d\d[\s\S]*Nothing to do: it resumes by itself\.[\s\S]*Provider usage limit/);
  const pipeline = body.getByLabel('Pipeline',{exact:true});
  const current = pipeline.locator('[aria-current=step]');
  assert.equal(await current.count(),1);
  assert.equal(await current.getAttribute('data-marker'),'neutral');
  assert.match(await current.locator('strong').innerText(),/^Waiting for provider limit, resumes ~\d\d:\d\d/);
  assert.match(await current.getAttribute('title')??'',/resumes this ticket automatically/);
  assert.equal(await pipeline.locator('[data-marker=owner]').count(),0);
  assert.equal(await body.locator('.need .action-bar').count(),0,'nothing to press for a wait outside the Factory');
  await shot(page,'limit-wide-dark');
  await page.close();
});

test('a blocked ticket names the finding and the contribution it concerns, not a generic aggregate sentence',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('contribution');
  const body = await detail(page,/./,'Needs you');
  await body.getByRole('tab',{name:'Evidence'}).click();
  const text = await body.innerText();
  assert.match(text,/Blocked: Required contribution did not complete successfully: …\/team\/f5058004\/developer: Candidate capture is unresolved/);
  assert.doesNotMatch(text,/Aggregate review requires successful receipts/);
  await shot(page,'contribution-blocked');
  await page.close();
});

test('mixed permissions and the complete worker approval are visible in the dashboard',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page=await open('mixed-approval');
  try {
    const body = await detail(page,/./,'Needs you');
    assert.match(await body.locator('.mode.mixed').innerText(),/mixed/i);
    const text=await body.locator('.approval').innerText();
    for (const field of ['powershell.exe','Invoke-WebRequest','C:/work/owned','additionalPermissions','C:/outside','networkApprovalContext','example.invalid'])
      assert.ok(text.includes(field),field);
  } finally {await page.close();}
});

test('the browser drops the bootstrap and keeps the owner cookie off ordinary loopback hosts',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('approval');
  const first=await browser!.newPage(), second=await browser!.newPage(), link=fixtureLink();
  try {
    await signIn(first,link);
    assert.equal(first.url(),base+'/');
    const cookies=await first.context().cookies(base);
    assert.equal(cookies.length,1);
    assert.equal(cookies[0]?.httpOnly,true);
    assert.equal(cookies[0]?.sameSite,'Strict');
    assert.deepEqual(await first.context().cookies('http://127.0.0.1:9999'),[]);
    assert.deepEqual(await first.context().cookies('http://localhost:9999'),[]);
    await second.goto(link);
    assert.deepEqual(await second.context().cookies(base),[]);
  } finally {await first.close();await second.close();}
});

test('a worker waiting for approval says what it asks under Needs you and answers through the dashboard',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('approval');
  await tab(page,'Needs you');
  const item = page.locator('.desk-case').first();
  assert.equal(await item.locator('.need-summary').innerText(),'Developer on #24 asks to run a command.');
  assert.equal(await item.getByRole('button',{name:'Approve'}).count(),0,'the line never approves blind');
  await item.getByRole('button',{name:'Review',exact:true}).click();
  const body = page.locator('#sheet-body');
  const command = body.locator('.approval .command').first();
  await command.waitFor();
  // The exact command, whole: monospace, wrapped, not clipped; then Approve.
  assert.equal(await command.innerText(),`python -c "import urllib.request,json; urllib.request.urlopen('https://pypi.org/pypi/uv/0.10.12/json')"`);
  assert.ok(await command.evaluate(node=>getComputedStyle(node).fontFamily.toLowerCase().includes('mono') && node.scrollHeight<=node.clientHeight+1 && node.scrollWidth<=node.clientWidth+1));
  const approve = body.getByRole('button',{name:'Approve',exact:true});
  assert.ok(await command.evaluate((node,button)=>!!(node.compareDocumentPosition(button!)&Node.DOCUMENT_POSITION_FOLLOWING),await approve.elementHandle()),'Approve comes after the command');
  const text = await body.innerText();
  assert.match(text,/Developer on #24 asks for approval[\s\S]*urlopen\('https:\/\/pypi\.org\/pypi\/uv\/0\.10\.12\/json'\)[\s\S]*Reason: May I retrieve the official PyPI artifact metadata/);
  assert.match(text,/Declined automatically at \d\d:\d\d if nobody answers/);
  await page.keyboard.press('Escape');
  await tab(page,'Now');
  const approvalRow=page.locator('#now-needs [data-desk-row="a1/outcome"]');
  assert.equal(await approvalRow.locator('.desk-chip').innerText(),'Needs you');
  await approvalRow.locator('.desk-ticket').click();
  assert.equal(await body.locator('.mode.sandboxed').innerText(),'sandboxed');
  await approve.click();
  await recordedAction('approve');
  assert.deepEqual(recorded().at(-1),{kind:'approve',intake:'a1',invocation:'inv-1',thread:'thread-1',request:0});
  await body.locator('.approval').getByRole('button',{name:'Decline'}).click();
  await recordedAction('decline');
  assert.equal(recorded().at(-1).kind,'decline');
  assert.equal(await body.getByRole('button',{name:'Approve'}).count(),1,'each action once in the sheet');
  await shot(page,'approval');
  await page.close();
  const running = await open('running');
  assert.equal(await (await detail(running,'Add --version')).locator('.mode.yolo').innerText(),'full access');
  await running.close();
});

test('coming back from the background reconnects quietly: no offline or stale line for the polls that failed while away (#960)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running');
  try {
    const setVisibility=(state:'hidden'|'visible')=>page.evaluate(value=>{
      Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>value});
      document.dispatchEvent(new Event('visibilitychange'));
    },state);
    const quiet=async(when:string,header=/^(Connecting…|Online)$/)=>{
      assert.doesNotMatch(await page.locator('#banners').textContent()??'',/not answering|has not refreshed/,when);
      assert.match(await page.locator('#updated').textContent()??'',header,when);
    };
    await setVisibility('hidden');
    // The phone suspends the page: every poll fails while it is away, here for ten minutes.
    await page.route('**/api/dashboard',route=>route.abort());
    await page.clock.runFor(10*60_000);
    await setVisibility('visible');
    await page.clock.runFor(100);
    await quiet('right after coming back',/^Connecting…$/);
    // The network takes a few seconds to wake up.
    await page.clock.runFor(8_000);
    await quiet('while the network wakes up',/^Connecting…$/);
    await page.unroute('**/api/dashboard');
    await page.clock.runFor(3_000);
    await page.waitForFunction(()=>document.getElementById('updated')!.textContent==='Online');
    await quiet('after reconnecting');
    // A server that really stopped answering after the return is still reported, once the quiet reconnect has had its time.
    await page.route('**/api/dashboard',route=>route.abort());
    await page.clock.runFor(2*60_000);
    await page.waitForFunction(()=>/not answering/.test(document.getElementById('banners')!.textContent!),undefined,{timeout:6000});
    // Coming back while the server is really down: quiet at first, then the header says Offline within 15 s instead of after another 30.
    await setVisibility('hidden');
    await page.clock.runFor(10*60_000);
    await setVisibility('visible');
    await page.clock.runFor(8_000);
    await quiet('coming back to a stopped server',/^Connecting…$/);
    await page.clock.runFor(8_000);
    await page.waitForFunction(()=>/^Offline/.test(document.getElementById('updated')!.textContent!),undefined,{timeout:6000});
    // The banner follows after the minute every passing warning waits (#958).
    await page.clock.runFor(61_000);
    await page.waitForFunction(()=>/not answering/.test(document.getElementById('banners')!.textContent!),undefined,{timeout:6000});
  } finally {await page.close();}
});

test('unavailable sources show a banner, and a project in the address shows only that project',async t=>{
  if (skip()) return t.skip(skip() as string);
  let page = await open('down');
  // A restart's Temporal and worker warnings clear within a minute: the page shows them once they last that long.
  assert.doesNotMatch(await page.locator('#banners').innerText(),/Temporal is not reachable/);
  await page.clock.runFor(61_000);
  await page.locator('#banners summary').click();
  assert.match(await page.locator('#banners').innerText(),/Temporal is not reachable/);
  await page.route('**/api/dashboard',route=>route.abort());
  await page.clock.runFor(5_000);
  assert.doesNotMatch(await page.locator('#banners').innerText(),/not answering/);
  await page.clock.runFor(61_000);
  await page.waitForFunction(()=>/not answering/.test(document.getElementById('banners')!.textContent!),undefined,{timeout:6000});
  assert.doesNotMatch(await page.locator('#banners').innerText(),/has not refreshed/,'one line for one problem');
  await page.close();
  page = await open('busy',{width:800,path:'/?project=rust-workbench'});
  await tab(page,'Now');
  assert.equal(await page.locator('#now-running [data-desk-row]').count(),0);
  await tab(page,'Projects');
  assert.equal(await page.getByRole('combobox',{name:'Project',exact:true}).inputValue(),'rust-workbench');
  assert.match(await page.locator('.desk-project-summary').innerText(),/rust-workbench[\s\S]*idle/);
  await page.goto(base+'/#running');
  await page.locator('.desk-metric.live').waitFor();
  assert.equal(Number(await page.locator('.desk-metric.live strong').innerText()),await page.locator('#now-running [data-desk-row]').count());
  await shot(page,'busy-narrow');
  await page.close();
});
