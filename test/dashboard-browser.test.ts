import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFileSync} from 'node:fs';
import {base,browser,detail,fixture,fixtureLink,fromMore,nextDashboardPoll,now,open,overflow,recorded,recordedAction,shot,signIn,skip,states,tab,use} from './dashboard-browser-fixture.ts';

test('a phone shows current work and keeps project and worker details reachable',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('phone-run',{width:390,height:844,mobile:true,dark:true,fixedTime:true});
  try {
    const block = page.locator('#panel-now .project-block').first();
    assert.equal(await block.locator('.project-line').innerText(),'1 goal · 2 tickets in progress · 3 waiting · nothing needs you');
    const goal = block.locator('.request-row');
    assert.match(await goal.locator('.row-state').innerText(),/Running$/);
    assert.equal(await goal.locator('.row-number').count(),0);
    assert.equal(await goal.locator('.row-figure').innerText(),'0 of 5 delivered');
    const tickets = block.locator('.rows .row-line[data-outcome]');
    assert.equal(await tickets.count(),5);
    assert.deepEqual(await tickets.locator('.tail-label').allInnerTexts(),['Verifier reviewing','Developer submitted candidate d26c6c4']);
    assert.match(await tickets.first().locator('.row-figure').innerText(),/Checks · .* running/);
    const waiting = (await tickets.locator('.row-state').allInnerTexts()).slice(2);
    assert.ok(waiting.every(state=>state.endsWith('Queued')));
    assert.doesNotMatch(await block.innerText(),/Get-ChildItem|CPU 95%|11 of 16/);
    assert.equal(await overflow(page),0);
    await shot(page,'crucible-phone-current-work');
    await tickets.first().click();
    const sheet = page.locator('#sheet-body .activity');
    await sheet.waitFor();
    assert.match(await sheet.innerText(),/Get-ChildItem.*C:\\fixture/);
    await page.keyboard.press('Escape');
    await fromMore(block,'Project graph');
    const project = page.locator('#project-view .wide');
    await project.waitFor();
    assert.match(await project.innerText(),/11 of 16 tickets delivered.*1 queued \(CPU 95%\)/);
    assert.equal(await overflow(page),0);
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
    assert.doesNotMatch(await page.locator('#panel-now').innerText(),/node --test/);
    const body = await detail(page,outcome.title);
    assert.deepEqual(await body.locator('.activity-list li').allInnerTexts(),['developer-report · '+command]);
  } finally {await page.close();}
});

test('the phone shows the current worker guard counts as status information',async t=>{
  if(skip())return t.skip(skip() as string);
  const guardInfo='Worker guard, 1.4.0 (2026.12.06.4): 2 refused · 41 observed';
  const page=await open('idle',{width:360,mobile:true,snapshot:{...states.idle!,guardInfo}});
  try{
    const guard=page.locator('#worker-guard');
    assert.equal(await guard.innerText(),guardInfo);
    assert.equal(await guard.getAttribute('role'),'status');
    assert.equal(await page.locator('#banners').getByText(/Worker guard/).count(),0);
    assert.equal(await overflow(page),0);
    use('idle');
    await nextDashboardPoll(page);
    await guard.waitFor({state:'hidden'});
  }finally{await page.close();}
});

test('parallel review shows a running Verifier, elapsed time and pass count on phone and desktop',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [390,1440]) {
    const phone = width===390;
    const page = await open('parallel-review',{width,height:900,mobile:phone,fixedTime:true});
    try {
      const body = phone ? await detail(page,'Keep the export header stable') : page.locator('#desk-detail');
      if (!phone) await page.locator('#desktop').getByRole('button',{name:/#53 Keep the export header stable/}).click();
      assert.match(await body.locator(phone?'.now-step':'.desk-current').innerText(),/Fast check \(clean checkout\) running/i);
      const pipeline = body.getByLabel('Pipeline',{exact:true});
      const verifier = pipeline.locator('[data-marker]',{hasText:'Verifier'});
      assert.equal(await verifier.getAttribute('data-marker'),'running');
      assert.equal(await verifier.locator('.elapsed').innerText(),'3 min 00 s');
      assert.equal(await verifier.getByText('1 of 2 passed',{exact:true}).isVisible(),true);
      assert.equal(await overflow(page),0);
    } finally {await page.close();}
  }
});

test('desktop screenshots and live ruling review',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop-review',{width:1440,height:900});
  try {
    const desk = page.locator('#desktop'), nav = desk.getByRole('navigation',{name:'Dashboard',exact:true});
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
    await phone.locator('#panel-needs .need-rule').waitFor();
    await shot(phone,'crucible-phone-needs-you');
  } finally {await phone.close();}
});

test('a long proposed rule stays readable at phone width',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open('proposed-rule',{width:360,height:800,mobile:true});
  try{
    const card=page.locator('.panel:not([hidden]) .need-rule');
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

test('the main page has two tabs: Now groups live work under each project, Needs you says calmly when nothing waits',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running');
  try {
    assert.equal(await page.locator('h1').innerText(),'Crucible');
    const tabs = page.getByRole('tablist');
    assert.deepEqual((await tabs.getByRole('tab').allInnerTexts()).map(text=>text.replace(/\s+/g,' ')),['Now 1','Needs you 0']);
    assert.equal(await page.getByRole('tab',{name:/^Now/}).getAttribute('aria-selected'),'true','with nothing waiting, Now opens');
    const block = page.locator('#panel-now .project-block').first();
    assert.equal(await block.locator('.project-name').innerText(),'fixture-toolkit');
    assert.equal(await block.locator('.project-mark').innerText(),'FT');
    assert.equal(await block.locator('.project-line').innerText(),'1 goal · 1 ticket in progress · nothing needs you');
    const row = block.locator('.live-row').first();
    assert.match(await row.locator('.row-state').innerText(),/●\s*Running/);
    assert.equal(await row.locator('.row-number').innerText(),'#8');
    assert.match(await row.locator('.row-figure').innerText(),/^Developer · implementing · \d+ min \d\d s$/);
    assert.equal(await row.locator('.tail-label').innerText(),'Developer editing files');
    assert.doesNotMatch(await row.innerText(),/src\/report\.js/);
    // Finished work waits behind History; the main tabs carry no list of it.
    assert.equal(await block.locator('details.fold',{hasText:'History'}).evaluate(node=>(node as HTMLDetailsElement).open),false);
    // Keyboard: arrows move between the tabs.
    await page.getByRole('tab',{name:/^Now/}).focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.getByRole('tab',{name:/^Needs you/}).getAttribute('aria-selected'),'true');
    assert.equal(await page.evaluate(()=>document.activeElement?.id),'tab-needs');
    assert.equal(await page.locator('#panel-needs').getAttribute('role'),'tabpanel');
    assert.equal(await page.locator('#panel-needs').innerText(),'✓ Nothing needs you right now.');
    assert.equal(await page.locator('#panel-now').isVisible(),false);
    await shot(page,'main-calm');
  } finally {await page.close();}
});

test('a running line keeps its height while its time ticks and its worker activity changes',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running',{width:390});
  try {
    const row = page.locator('.live-row').first();
    const measure = () => row.evaluate(node=>({row:node.getBoundingClientRect().height,tail:node.querySelector('.row-tail')!.getBoundingClientRect().height,
      top:node.getBoundingClientRect().top}));
    const before = await measure();
    const elapsed = await row.locator('.row-figure .elapsed').innerText();
    await page.waitForFunction(previous=>document.querySelector('.live-row .row-figure .elapsed')?.textContent!==previous,elapsed,{timeout:5000});
    assert.deepEqual(await measure(),before,'a tick moves nothing');
    // A long command has the same compact layout as the previous activity.
    const changed = JSON.parse(JSON.stringify(states.running));
    changed.running[0].outcomes[0].tail = changed.running[0].tail = {role:'Developer',text:'Running rg -n -i "quota|reset|usage|threshold|window|limit" src/ledger_lab tests/integration --glob "!*.snap" '.repeat(3),at:new Date(now).toISOString()};
    writeFileSync(fixture,JSON.stringify(changed));
    await page.waitForFunction(()=>/working on the ticket/.test(document.querySelector('.live-row .tail-label')?.textContent??''),undefined,{timeout:6000});
    assert.deepEqual(await measure(),before,'new activity moves nothing');
    assert.doesNotMatch(await row.innerText(),/rg -n/);
    assert.equal(await overflow(page),0);
    await shot(page,'main-live-phone');
  } finally {await page.close();}
});

test('a detail opens in a sheet with the existing content, keeps focus inside, and closes with Close, Esc or Back',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [390,1016]) {
    const page = await open('running',{width});
    try {
      const row = page.locator('.live-row').first();
      await row.click();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      assert.equal(await dialog.getAttribute('aria-modal'),'true');
      assert.match(await dialog.getAttribute('aria-labelledby') ?? '',/sheet-title/);
      assert.equal(await page.locator('#sheet-title').innerText(),'fixture-toolkit · #8');
      assert.equal(await page.evaluate(()=>document.activeElement?.id),'sheet-close');
      assert.equal(await page.locator('#sheet-body .stepper').count(),1,'the existing detail: its pipeline');
      const box = await page.locator('.sheet-panel').boundingBox();
      if (width<1000) assert.ok(box!.width===width && box!.y>0,'a bottom sheet on a phone');
      else assert.ok(box!.x>width/3 && box!.height>=880,'a side drawer on a desktop');
      for (let index=0; index<30; index++) await page.keyboard.press('Tab');
      assert.ok(await page.evaluate(()=>document.getElementById('sheet')!.contains(document.activeElement)),'focus stays in the sheet');
      await page.keyboard.press('Escape');
      await dialog.waitFor({state:'hidden'});
      assert.equal(await page.evaluate(()=>document.activeElement?.classList.contains('row-line')),true,'focus returns to the line');
      await row.click();await dialog.waitFor();
      assert.match(page.url(),/#detail=r1&ticket=outcome$/);
      await page.goBack();
      await dialog.waitFor({state:'hidden'});
      await row.click();await dialog.waitFor();
      await page.locator('#sheet-close').click();
      await dialog.waitFor({state:'hidden'});
      if (width<1000) {await row.click();await dialog.waitFor();await shot(page,'sheet-phone');}
    } finally {await page.close();}
  }
});

test('a cold open shows each project at rest and keeps recent work behind History, with its pipeline, ticket and commit',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle');
  assert.match(await page.locator('#panel-now .project-block').first().innerText(),/fixture-toolkit[\s\S]*idle[\s\S]*History/);
  assert.equal(await page.locator('#panel-now').getByText('Nothing running.').count(),0,'an idle project is one compact line');
  await tab(page,'Now');
  const fold = page.locator('#panel-now details.fold',{hasText:'History'}).first();
  await fold.locator(':scope > summary').click();
  const rows = fold.locator('.row-line');
  assert.equal(await rows.count(),4);
  assert.match(await rows.nth(3).innerText(),/café, naïve, 日本語…/,'non-ASCII titles arrive intact');
  assert.match(await rows.first().innerText(),/✓\s*Delivered[\s\S]*Add --quiet option/);
  await rows.nth(1).click();
  const card = page.locator('#sheet-body article.card');
  // A repair reads in order in the pipeline: Developer, Verifier rejected, Repair 1, Verifier passed, Checks, Merged.
  const names = (await card.locator(':scope > .stepper .step-name').allInnerTexts()).map(text=>text.split('\n')[0]!.split(' (')[0]);
  assert.deepEqual(names,['Planning','Ticket filed','Developer','Verifier','Repair 1','Verifier','Checks','Merged']);
  assert.match(await card.locator('.step.failed').innerText(),/rejected: README sample (?:output )?duplicates/);
  const badge = card.locator('a.badge');
  assert.match(await badge.getAttribute('title') ?? '',/same Developer got the findings/);
  await badge.click();
  const rejection = card.locator('.story-item.failed');
  assert.equal(await rejection.evaluate(element=>(element as HTMLDetailsElement).open),true);
  assert.match(await rejection.innerText(),/What the Developer received for the repair:[\s\S]*README sample output duplicates/);
  const passed = card.locator('.story-item.passed').last();
  await passed.locator(':scope > summary').click();
  assert.match(await passed.locator(':scope > summary').innerText(),/Passed: all three acceptance criteria hold/);
  assert.match(await passed.innerText(),/Follow-ups \(not blocking\)/i);
  assert.equal(await passed.locator('details.method').evaluate(element=>(element as HTMLDetailsElement).open),false,'method details are folded');
  assert.equal(await card.locator('.acceptance li.met').count(),3);
  await page.locator('#sheet-close').click();
  await rows.first().click();
  assert.equal(await page.locator('#sheet-body a.ticket').first().getAttribute('href'),'https://github.com/example-owner/fixture-toolkit/issues/16');
  await page.locator('#sheet-close').click();
  assert.equal(await page.locator('#panel-now details.fold',{hasText:'Drafts'}).count(),1,'the unanswered draft stays in the Drafts fold');
  assert.equal(await page.locator('#count-needs').innerText(),'1');
  await shot(page,'idle-wide');
  await page.close();
});

test('a route question is answered with one tap from Needs you and a typed answer survives the live refresh',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('question');
  assert.equal(await page.getByRole('tab',{name:/^Needs you/}).getAttribute('aria-selected'),'true','something waits: Needs you opens');
  const route = page.locator('#panel-needs .need-item',{hasText:'Show entry count'});
  assert.match(await route.locator('.need-summary').innerText(),/^The Orchestrator asks: Suggested route/);
  await route.getByRole('button',{name:'Proceed'}).click();
  await recordedAction('reply');
  assert.deepEqual(recorded().map(item=>[item.kind,item.intake,item.text]),[['reply','q1','proceed']]);
  const grilling = page.locator('#panel-needs .need-item',{hasText:'Export the report as CSV'});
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
  const settled = page.locator('#panel-needs .need-item',{hasText:'Category totals'});
  await settled.getByRole('button',{name:'Start delivery'}).click();
  await recordedAction('start');
  assert.deepEqual(recorded().at(-1),{kind:'start',intake:'q3',revision:7});
  page.once('dialog',dialog=>void dialog.accept());
  await detail(page,/./,'History');
  await page.locator('#sheet-close').click();
  await tab(page,'Now');
  const drafts = page.locator('#panel-now details.fold',{hasText:'Drafts'});
  await drafts.locator(':scope > summary').click();
  await drafts.locator('.row-line').first().click();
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
  assert.match(await card.locator('.tail').innerText(),/Developer\s*Editing src\/report\.js/);
  assert.equal(await card.locator('.step[aria-current=step] .step-name').innerText().then(text=>text.split('\n')[0]),'Developer');
  const elapsed = card.locator('.now .elapsed');
  const first = await elapsed.innerText();
  await page.waitForFunction(previous=>{
    const current=document.querySelector('#sheet-body .now .elapsed')?.textContent;
    return !!current&&current!==previous;
  },first,{timeout:5000});
  assert.notEqual(await elapsed.innerText(),first,'durations tick');
  await card.getByRole('button',{name:'Pause'}).click();
  await recordedAction('pause');
  await Promise.all([
    page.waitForEvent('dialog').then(dialog=>dialog.dismiss()),
    fromMore(card.locator('.card-foot'),'Cancel goal'),
  ]);
  assert.deepEqual(recorded().map(item=>item.kind),['pause'],'a dismissed confirmation cancels nothing');
  page.once('dialog',dialog=>void dialog.accept());
  await fromMore(card.locator('.card-foot'),'Cancel goal');
  await recordedAction('cancel');
  assert.deepEqual(recorded().map(item=>item.kind),['pause','cancel']);
  await shot(page,'running-wide');
  await page.close();
});

test('a multi-ticket goal shows a line per live ticket and, opened, each ticket with its own step and what it waits for',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('multi');
  assert.match(await page.locator('#panel-now .live-row').first().innerText(),/#21[\s\S]*Checks · check 2 of 3 running/);
  await page.locator('#panel-now .live-row').first().click();
  assert.match(await page.locator('#sheet-body .in-request').innerText(),/In request:/);
  await page.locator('#sheet-body').getByRole('button',{name:'Open the whole request'}).click();
  const card = page.locator('#sheet-body article.card');
  assert.match(await card.locator('.now').innerText(),/^1 of 3 delivered · 1 running · 1 queued/);
  assert.match(await card.locator('.outcome').nth(1).locator('.outcome-step').innerText(),/^Check 2 of 3 running/);
  const outcomes = card.locator('.outcome');
  assert.equal(await outcomes.count(),3);
  assert.match(await outcomes.nth(2).innerText(),/Queued[\s\S]*#22[\s\S]*Waiting for #21 Budgets file parser/);
  await shot(page,'multi-wide');
  await page.close();
});

test('repair, blocked and provider-limit states say what happened and what comes next',async t=>{
  if (skip()) return t.skip(skip() as string);
  let page = await open('repair');
  let body = await detail(page,'Summary statistics');
  assert.match(await body.locator('article').innerText(),/Developer repairing \(round 1\)[\s\S]*Verifier[\s\S]*Repair 1/);
  assert.match(await body.locator('.story-item.failed').innerText(),/Rejected by the Factory: architecture invariant 1 violated/);
  await shot(page,'repair-wide');
  await page.close();
  page = await open('blocked');
  const item = page.locator('#panel-needs .need-item').first();
  assert.match(await item.locator('.need-summary').innerText(),/^The last review rejected it/);
  page.once('dialog',dialog=>void dialog.accept());
  await fromMore(item,'Dismiss');
  await page.locator('#toast button',{hasText:'Undo'}).waitFor();
  await page.clock.fastForward(10_000);
  await recordedAction('dismiss');
  assert.equal(recorded().at(-1).kind,'dismiss');
  body = await detail(page,'format json','Needs you');
  assert.match(await body.locator('.verdict-banner').innerText(),/^✕\s*Blocked after \d+ repair rounds?: the last review rejected it[\s\S]*Next:/);
  await shot(page,'blocked-wide');
  await page.close();
  page = await open('limit',{dark:true});
  const row = page.locator('#panel-now .live-row').first();
  assert.match(await row.locator('.row-state').innerText(),/Waiting/);
  body = await detail(page,/./);
  assert.match(await body.innerText(),/Waiting for provider limit, resumes ~\d\d:\d\d[\s\S]*Nothing to do: it resumes by itself\.[\s\S]*Provider limit[\s\S]*Factory resumes it automatically/);
  const pipeline = body.getByLabel('Pipeline',{exact:true});
  const current = pipeline.locator('[aria-current=step]');
  assert.equal(await current.count(),1);
  assert.equal(await current.getAttribute('data-marker'),'neutral');
  assert.match(await current.locator('.step-name').innerText(),/^Waiting for provider limit, resumes ~\d\d:\d\d/);
  assert.equal(await pipeline.locator('[data-marker=owner]').count(),0);
  assert.equal(await body.locator('.need .action-bar').count(),0,'nothing to press for a wait outside the Factory');
  await shot(page,'limit-wide-dark');
  await page.close();
});

test('a blocked ticket names the finding and the contribution it concerns, not a generic aggregate sentence',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('contribution');
  const text = await (await detail(page,/./,'Needs you')).innerText();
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
  const item = page.locator('#panel-needs .need-item').first();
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
  assert.match(await page.locator('#panel-now .live-row').first().innerText(),/Developer · waits for your approval/,'the goal no longer reads as busy');
  await page.locator('#panel-now .live-row').first().click();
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
  assert.equal(await (await detail(running,/./)).locator('.mode.yolo').innerText(),'full access');
  await running.close();
});

test('unavailable sources show a banner, and a project in the address shows only that project',async t=>{
  if (skip()) return t.skip(skip() as string);
  let page = await open('down');
  assert.match(await page.locator('#banners').innerText(),/Temporal is not reachable/);
  await page.route('**/api/dashboard',route=>route.abort());
  await page.waitForFunction(()=>/not answering/.test(document.getElementById('banners')!.textContent!),undefined,{timeout:6000});
  await page.close();
  page = await open('busy',{width:800,path:'/?project=rust-workbench'});
  await tab(page,'Now');
  assert.equal(await page.locator('#panel-now .project-block').count(),1);
  assert.match(await page.locator('#panel-now').innerText(),/rust-workbench[\s\S]*idle/);
  assert.equal(await page.locator('#nav-page').getAttribute('href'),'/projects?project=rust-workbench','the Projects link keeps the project');
  await page.goto(base+'/');
  await page.locator('.panel:not([hidden]) > *').first().waitFor();
  assert.equal(await page.locator('#count-now').innerText(),'4');
  await shot(page,'busy-narrow');
  await page.close();
});
