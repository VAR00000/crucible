import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {writeFileSync} from 'node:fs';
import {base,browser,detail,fixture,fixtureLink,nextDashboardPoll,now,offersInChat,open,openNeed,overflow,shot,signIn,skip,states,tab,use} from './dashboard-browser-fixture.ts';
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
    assert.deepEqual((await sections.allInnerTexts()).map(label=>label.replace(/\s+\d+$/,'')),['Now','Needs you','Projects','History','Drafts',...phone?[]:['Usage']]);
    assert.match(await sections.nth(1).innerText(),/^Needs you\s+3$/,'the menu counts what needs you, also on Now');
    assert.equal(await sections.nth(0).getAttribute('aria-current'),'page');
    const tiles = page.locator('.desk-metric');
    assert.deepEqual((await tiles.allInnerTexts()).map(label=>label.replace(/\s+\d+$/,'')),['Needs you','Work in progress','Up next','Delivered in the last 24 hours']);
    assert.equal(await page.getByRole('button',{name:'Start work',exact:true}).count(),0,'work starts in the superagent chat');
    const row = page.locator('[data-desk-row]',{has:page.getByRole('button',{name:/#8 Add --version/})});
    assert.equal(await row.locator('td').count(),7,'work in progress adds the Spend column');
    const ticket = row.locator('.desk-ticket');
    if (phone) {
      assert.equal(await row.locator('.desk-field-label').count(),0);
      assert.equal((await tiles.nth(0).boundingBox())!.y,(await tiles.nth(1).boundingBox())!.y);
      assert.ok((await tiles.nth(2).boundingBox())!.y>(await tiles.nth(0).boundingBox())!.y);
      for (const control of [...await sections.all(),row,...await tiles.all()]) {
        const bounds = (await control.boundingBox())!;
        assert.ok(bounds.width>=44&&bounds.height>=44);
      }
      assert.equal(await row.evaluate(node=>{node.scrollIntoView({block:'center'});const box = node.getBoundingClientRect();
        return [box.top+4,box.bottom-4].every(y=>document.elementFromPoint(box.right-6,y)?.closest('.desk-ticket'));}),true,'the whole row opens the ticket');
    }
    assert.equal(await overflow(page),0);
    if (width!==360) await shot(page,`dashboard-${width}-start`);
    await ticket.click();
    const tabs = page.getByRole('tablist',{name:'Ticket detail'});
    assert.deepEqual(await tabs.getByRole('tab').allInnerTexts(),['Pipeline','Event history','Evidence','Usage']);
    assert.equal(await page.getByRole('link',{name:/Technical log \(Temporal\)/}).isVisible(),true);
    assert.equal(await overflow(page),0);
    if (phone) {
      assert.equal(await nav.isVisible(),true,'the ticket is a page: the menu stays');
      assert.equal(await page.locator('#sheet-body').evaluate(node=>node.scrollWidth<=node.clientWidth),true);
      for (const control of await tabs.getByRole('tab').all()) assert.ok((await control.boundingBox())!.height>=44);
      assert.equal(await page.locator('#sheet-close').evaluate(node=>{const box = node.getBoundingClientRect();
        return [box.top-5,box.bottom+5].every(y=>document.elementFromPoint(box.left+box.width/2,y)===node);}),true,'the way back takes a finger 44 px high');
    }
    await page.locator('.desk-context-section > summary',{hasText:/^Spend/}).click();
    const spend = page.getByRole('list',{name:'Spend'});
    assert.deepEqual((await spend.getByRole('listitem').allInnerTexts()).map(line=>line.replace(/\s+/g,' ')),[
      'This ticket · 52,000 tokens / $0.31 (estimated)','Repair 1 · 12,000 tokens / $0.07 (estimated)','Repair 2 · 0 tokens / $0.00 (estimated) · 1 run not finished']);
    if (width!==360) await shot(page,`dashboard-${width}-detail`);
    await tabs.getByRole('tab',{name:'Event history'}).click();
    assert.equal(await page.getByRole('tabpanel',{name:'Event history'}).isVisible(),true);
    await tabs.getByRole('tab',{name:'Evidence'}).click();
    assert.equal(await page.getByRole('tabpanel',{name:'Evidence'}).isVisible(),true);
    await tabs.getByRole('tab',{name:'Pipeline'}).click();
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
    assert.equal(await block.locator('[data-desk-row]').count(),1,'one row for the running goal');
    assert.equal(await page.locator('#now-queued [data-desk-row]').count(),3);
    const goal = block.locator('[data-desk-row="phone-run"]');
    assert.match((await goal.locator('.desk-row-stages li').allInnerTexts()).join(' · '),/^#101 Fast check.* running · #102 Verifier reviewing$/);
    assert.equal(await goal.locator('.desk-cell-status .desk-chip').innerText(),'Running','the pill of several tickets says only the status (#1319)');
    assert.equal(await goal.locator('.desk-cell-role').innerText(),'#101 Runner · #102 Verifier');
    assert.doesNotMatch(await block.innerText(),/Get-ChildItem|CPU 95%|11 of 16/);
    assert.equal(await overflow(page),0);
    await shot(page,'crucible-phone-current-work');
    await goal.locator('button').click();
    assert.match(await page.locator('.desk-request-progress').innerText(),/0 of 5 delivered · 2 running · 3 not started/);
    await page.keyboard.press('Escape');
    await tab(page,'Projects');
    const project = page.locator('.desk-project-summary');
    await project.waitFor();
    assert.equal(await project.innerText(),'Parallelism auto: 1 ticket running · 1 queued (CPU 95%)','what the graph does not say');
    assert.match(await page.locator('.map-counts').innerText(),/11\s+Delivered/);
    assert.equal(await overflow(page),0);
  } finally {await page.close();}
});

for (const width of [390,1440]) test(`a running goal keeps one work-in-progress row while its tickets change at ${width}px`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const phone = width===390;
  const snapshot = structuredClone(states['phone-run']!);
  const goal = snapshot.running[0]!;
  const [first,second] = goal.outcomes;
  first!.tail!.at = new Date(now-1_000).toISOString();
  second!.tail!.at = new Date(now-2_000).toISOString();
  const page = await open('phone-run',{width,height:phone?844:900,mobile:phone,snapshot});
  const rows = page.locator('#now-running [data-desk-row]');
  const row = page.locator(`#now-running [data-desk-row="${goal.id}"]`);
  const ticket = row.locator('.desk-ticket');
  const refresh = async () => {
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
  };
  try {
    await tab(page,'Now');
    assert.equal(await rows.count(),1);
    await ticket.scrollIntoViewIfNeeded();
    const target = await ticket.boundingBox();
    assert.ok(target);

    second!.step = 'Waiting for CI';
    second!.state = 'waiting';
    second!.phase = 'external-wait';
    first!.since = new Date(now).toISOString();
    await refresh();
    await row.locator(`time[datetime="${first!.since}"]`).waitFor();
    assert.match((await row.locator('.desk-row-stages li').allInnerTexts()).join(' · '),/ · #102 Waiting for CI$/);
    assert.equal(await row.locator('.desk-cell-role').innerText(),'#101 Runner · #102 Nobody: it waits');
    assert.equal(await rows.count(),1);
    assert.deepEqual(await ticket.boundingBox(),target,'the row stays put');
    await shot(page,`running-goal-summary-${width}`);
    const click = phone ? page.touchscreen.tap.bind(page.touchscreen) : page.mouse.click.bind(page.mouse);
    await click(target.x+target.width/2,target.y+target.height/2);
    await page.locator('#desk-detail').waitFor();
    assert.equal(await page.locator('#desk-detail').getAttribute('aria-label'),goal.title,'the row opens the whole goal');
    await page.keyboard.press('Escape');

    // A ticket that turns to the owner leaves for Needs you; the goal keeps one row for the other.
    first!.state = 'waiting';
    first!.phase = 'needs-owner';
    first!.step = 'Waiting for your decision';
    await refresh();
    await row.locator('.desk-cell-status .desk-chip',{hasText:/^#102 Waiting for CI$/}).waitFor();
    assert.equal(await rows.count(),1);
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
    const warning = 'Agent spend is unavailable.';
    const snapshot = {...states.idle!,guardInfo,banners:[warning]};
    const page = await open('idle',{width,mobile:width===390,snapshot});
    try {
      await tab(page,'Now');
      const list = page.locator('#warnings');
      const count = page.locator('#bell-count');
      // The page itself starts right under the header; the warning is a number on the bell, and a screen reader hears it (#1104).
      assert.equal(await list.isVisible(),false);
      assert.equal(await page.evaluate(()=>Math.round(document.querySelector('main')!.getBoundingClientRect().top
        -document.querySelector('.top')!.getBoundingClientRect().bottom)),0);
      assert.equal(await page.getByRole('alert').textContent(),warning);
      assert.equal(await count.innerText(),'1');
      assert.equal(await count.getAttribute('data-serious'),'false');
      assert.equal(await page.locator('#updated').textContent(),'Online');
      await page.getByRole('button',{name:'Notifications, 1 warning',exact:true}).click();
      assert.deepEqual(await list.locator('.warning-message').allInnerTexts(),[warning]);
      const panel = page.getByRole('dialog',{name:'Notifications'});
      // The keyboard stays on a warning when the list changes, and the open panel reads out what is new.
      await list.getByRole('button',{name:'Hide'}).focus();
      writeFileSync(fixture,JSON.stringify({...snapshot,banners:['Fixture second warning',warning]}));
      await nextDashboardPoll(page);
      await list.getByText('Fixture second warning').waitFor();
      assert.equal(await page.evaluate(()=>document.activeElement?.closest('li')?.querySelector('.warning-message')?.textContent),warning);
      assert.equal(await panel.getByRole('alert').textContent(),'Fixture second warning');
      const [bell,box] = [await page.locator('#bell').boundingBox(),await panel.boundingBox()];
      await page.mouse.click(box!.x+4,box!.y+box!.height-4);
      assert.equal(await panel.isVisible(),true,'a tap on the panel itself keeps it open');
      assert.ok(box!.y>=bell!.y+bell!.height&&box!.y<bell!.y+bell!.height+40,'the panel hangs under the bell');
      assert.ok(box!.x>=0&&box!.x+box!.width<=width);
      assert.equal(await page.getByText(guardInfo,{exact:true}).count(),0);
      assert.equal(await overflow(page),0);
      await shot(page,`worker-guard-statistics-${width}`);
      use('idle');
      await nextDashboardPoll(page);
      assert.equal(await list.locator('li').count(),0);
      assert.equal(await count.isVisible(),false);
      assert.ok(await panel.getByText('No warnings.',{exact:true}).isVisible());
      await page.mouse.click(5,800);
      assert.equal(await panel.isVisible(),false,'a tap beside the panel closes it');
      assert.ok(await page.getByRole('button',{name:'Notifications',exact:true}).isVisible());
      writeFileSync(fixture,JSON.stringify(snapshot));
      await nextDashboardPoll(page);
      assert.equal(await page.getByRole('alert').textContent(),warning);
      // The answer takes longer than the page's one-second tick.
      let answer=()=>{};
      const waiting=new Promise<void>(resolve=>{answer=resolve;});
      await page.route('**/api/dashboard',async route=>{await waiting;await route.continue();});
      await page.reload();
      await page.clock.runFor(2_500);
      answer();
      await page.getByRole('button',{name:'Notifications, 1 warning',exact:true}).waitFor();
      assert.equal(await page.getByRole('alert').textContent(),'','a reload does not read it out again');
    } finally {await page.close();}
  });

  test(`a state that stops the work stays in the header at ${width}px, also when its warning is hidden`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const page = await open('down',{width,mobile:width===390});
    try {
      const status = page.locator('#updated');
      assert.equal(await status.textContent(),'Checking…','a restart passes within a minute (#958), and nobody says Online meanwhile (fault 76)');
      await page.clock.runFor(61_000);
      await page.waitForFunction(()=>!!document.querySelector('#updated button .status-long'));
      const words = await status.evaluate(node=>{
        const range = document.createRange();range.selectNodeContents(node);
        const text = range.getBoundingClientRect();
        return {size:parseFloat(getComputedStyle(node).fontSize),inside:text.width>30&&text.left>=0&&text.right<=innerWidth,colour:getComputedStyle(node).color};
      });
      assert.ok(words.size>=12&&words.inside,JSON.stringify(words));
      assert.equal(await page.locator('#bell-count').getAttribute('data-serious'),'true');
      assert.equal(await overflow(page),0);
      await shot(page,`bell-trouble-${width}`);
      await page.locator('#bell').click();
      if (width===390) {
        // Where the header needs two rows, the panel starts under both.
        await page.keyboard.press('Escape');
        await page.setViewportSize({width:320,height:640});
        await page.locator('#bell').click();
        const under = await page.evaluate(()=>document.getElementById('notifications')!.getBoundingClientRect().top-document.querySelector('.top')!.getBoundingClientRect().bottom);
        assert.ok(under>=0&&under<20,String(under));
      }
      const serious = page.locator('#warnings li').first();
      assert.match(await serious.innerText(),/^Temporal is not reachable/,'what stops the work comes first');
      const hide = page.locator('#warnings').getByRole('button',{name:'Hide'});
      for (let left=await hide.count();left>0;left--) {
        assert.equal(await page.locator('#bell-count').innerText(),String(left));
        await hide.first().click();
        assert.equal(await page.evaluate(()=>document.activeElement?.textContent),left>1?'Hide':'Close','the keyboard stays in the list');
      }
      assert.equal(await page.locator('#bell-count').isVisible(),false);
      await page.clock.runFor(5_000);
      assert.equal(await status.innerText(),width===390?'Stopped':'Work is stopped');
      use('idle');
      await nextDashboardPoll(page);
      await page.waitForFunction(()=>document.getElementById('updated')!.textContent==='Online');
    } finally {await page.close();}
  });
}

for (const [width,height] of [[1440,620],[1024,500],[844,390]] as const)
test(`the help stays on the screen, and closes on Escape, a click beside it and a change of page, at ${width}px`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('running',{width,height});
  try {
    const help = page.locator('#help'), panel = page.locator('.help-panel'), summary = page.locator('#help > summary');
    const isOpen = () => help.evaluate(node=>(node as HTMLDetailsElement).open);
    await summary.click();
    await panel.waitFor();
    const {bottom,hidden} = await panel.evaluate(node=>({bottom:node.getBoundingClientRect().bottom,hidden:node.scrollHeight-node.clientHeight}));
    assert.ok(bottom<=height,`the help ends at ${bottom} of ${height}`);
    assert.ok(hidden>0,'the rest of the help is reached by scrolling it');
    // Its title and its button stay in reach while it scrolls (#1321).
    await panel.evaluate(node=>node.scrollTo(0,node.scrollHeight));
    const inReach = await panel.evaluate(node=>['h2','#help-close'].every(name=>node.querySelector(name)!.getBoundingClientRect().top>=node.getBoundingClientRect().top));
    assert.ok(inReach);
    await page.locator('#help-close').click();
    assert.deepEqual([await isOpen(),await summary.evaluate(node=>node===document.activeElement)],[false,true]);
    // Escape closes the help first; the ticket under it stays for the next press.
    await page.locator('#now-running .desk-ticket').first().click();
    await page.locator('#desk-detail').waitFor();
    await summary.click();
    await page.keyboard.press('Escape');
    assert.equal(await isOpen(),false);
    assert.equal(await summary.evaluate(node=>node===document.activeElement),true,'the focus is back on the button');
    assert.equal(await page.locator('#sheet').isVisible(),true,'the ticket stays open');
    await page.keyboard.press('Escape');
    await page.locator('#sheet').waitFor({state:'hidden'});
    await summary.click();
    await panel.locator('dl').click({position:{x:5,y:5}});
    assert.equal(await isOpen(),true,'a click in the help keeps it');
    await page.locator('.brand').click({position:{x:2,y:2}});
    await page.locator('#desktop h1').first().waitFor();
    assert.equal(await isOpen(),false,'a click beside it closes it');
    await summary.click();
    await page.evaluate(()=>{history.pushState(null,'','/projects');dispatchEvent(new PopStateEvent('popstate'));});
    assert.equal(await isOpen(),false,'a change of page closes it');
  } finally {await page.close();}
});

test('on paper the page is dark text on white, without header, menus and floating bars',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [390,1440]) {
    const page = await open('running',{width});
    try {
      await page.emulateMedia({media:'print'});
      const printed = await page.evaluate(()=>{
        const light = (colour:string) => colour.match(/\d+/g)!.slice(0,3).reduce((sum,part)=>sum+Number(part),0)/3;
        const texts = [...document.querySelectorAll('#desktop h1,#desktop .desk-ticket *,#desktop .desk-chip')];
        return {paper:getComputedStyle(document.body).backgroundColor,palest:Math.max(...texts.map(node=>light(getComputedStyle(node).color))),
          bars:['.sticky-top','.desk-rail'].filter(name=>document.querySelector(name)!.getClientRects().length)};
      });
      assert.deepEqual(printed.bars,[]);
      assert.equal(printed.paper,'rgb(255, 255, 255)');
      assert.ok(printed.palest<80,'text colour '+printed.palest);
    } finally {await page.close();}
  }
});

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
        ['rgba(0, 0, 0, 0)','rgba(0, 0, 0, 0)'],'a step has no box of its own');
      assert.deepEqual(await running.locator('.desk-marker').evaluateAll(markers=>markers.map(marker=>getComputedStyle(marker,'::after').animationName)),
        ['desk-pulse','desk-pulse']);
      assert.deepEqual(await running.locator('.desk-step-current').allInnerTexts(),['Reviewing','Running']);
      // To the minute: a slow computer can start a second early or late.
      const shown=await running.locator('.desk-step-time .elapsed').allInnerTexts();
      assert.deepEqual(shown.map(text=>{const [,minutes,seconds]=/^(\d+) min (\d\d) s$/.exec(text)??assert.fail(text);return Math.round((Number(minutes)*60+Number(seconds))/60);}),[3,1]);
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
    assert.match(await detail.locator('.desk-current').innerText(),/A proposed ruling is being checked/);
    const current = detail.locator('[aria-current=step]');
    assert.equal(await current.getAttribute('data-marker'),'running');
    assert.match(await current.innerText(),/Ruling review/);
    await shot(page,'crucible-desktop-ticket');
    await page.keyboard.press('Escape');
    await detail.waitFor({state:'hidden'});
    use('desktop-owner');
    await nav.getByRole('button',{name:/^Needs you/}).click();
    await desk.locator('.desk-request').first().waitFor();
    await shot(page,'crucible-desktop-needs-you');
    await (await openNeed(page,page.locator('.desk-request',{hasText:'#24'}))).locator('.need-rule').waitFor();
    use('desktop');
    await nav.getByRole('button',{name:'Projects',exact:true}).click();
    await desk.locator('.map-ticket[data-node="#41"]').waitFor();
    await shot(page,'crucible-desktop-projects');
  } finally {await page.close();}

  const phone = await open('desktop-owner',{width:390,height:844,mobile:true});
  try {
    await tab(phone,'Needs you');
    await phone.locator('.desk-request').first().waitFor();
    await shot(phone,'crucible-phone-needs-you');
    await (await openNeed(phone,phone.locator('.desk-request',{hasText:'#24'}))).locator('.need-rule').waitFor();
  } finally {await phone.close();}
});

test('a long proposed rule stays readable at phone width',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open('proposed-rule',{width:360,height:800,mobile:true});
  try{
    await tab(page,'Needs you');
    const card=(await openNeed(page)).locator('.need-rule');
    assert.deepEqual(await card.locator('.need-summary').allInnerTexts(),[
      'Secrets in imported text kept getting through.','Check imported text for three supported forms.','Would refuse: files that contain a password.']);
    assert.deepEqual(await card.locator('.need-options li.primary strong').allInnerTexts(),['Use the proposed ruling']);
    assert.match(await card.innerText(),/concrete ruling[\s\S]*last ticket/);
    assert.doesNotMatch(await card.innerText(),/acceptance|finding class|boundary:|hold H1|End of rule/);
    const disclosure=card.getByText('Show the full ruling',{exact:true});
    await disclosure.click();
    assert.match(await card.locator('.full-rule').innerText(),/End of rule/);
    const textWidth=(await card.locator('.need-summary').first().boundingBox())!.width;
    assert.ok((await card.locator('.full-rule').boundingBox())!.width>=textWidth-2);
    assert.equal(await overflow(page),0);
    await offersInChat(card,'Use the proposed ruling');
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
    await page.waitForFunction(()=>document.getElementById('updated')!.textContent==='Connecting…');
    assert.equal(await page.locator('#boot').isVisible(),false,'a failed poll hides nothing');
    assert.equal(await page.locator('#desktop h1').first().isVisible(),true);
    assert.equal(await indicator.getAttribute('title'),lastUpdate);
    await page.clock.fastForward(31_000);
    await page.waitForFunction(()=>document.getElementById('updated')!.textContent!.startsWith('Offline:'));
    const offline = await indicator.innerText();
    assert.match(offline,/^Offline$/);
    // The page keeps what it last knew, under a card that says so.
    await page.locator('#boot').waitFor({state:'hidden'});
    await indicator.getByRole('button').click();
    assert.match(await page.locator('.stop-card:focus').innerText(),/The dashboard does not answer\s+This page has heard nothing from Crucible’s dashboard server since \d\d:\d\d/);
    assert.equal(await indicator.evaluate(element=>getComputedStyle(element).whiteSpace),'nowrap');
    assert.ok(await indicator.evaluate(element=>element.getBoundingClientRect().right<=innerWidth));
    await page.clock.fastForward(60_000);
    assert.equal(await indicator.innerText(),offline);
    failing = false;
    await page.waitForFunction(()=>document.getElementById('updated')!.textContent==='Online');
    assert.notEqual(await indicator.getAttribute('title'),lastUpdate);
  } finally {await page.close();}
});

test('Now shows live work in Work in progress and Needs you shows its empty state',async t=>{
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
    assert.equal(await row.locator('.desk-cell-status .desk-chip').innerText(),'Developer working');
    assert.equal(await row.locator('.desk-ticket-number').innerText(),'#8');
    assert.equal(await row.locator('.desk-cell-role').innerText(),'Developer');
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

test('a ticket opens as a page with the existing content, and closes with its way back, Esc or Back',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [390,1440]) {
    const page = await open('running',{width});
    try {
      const row = page.locator('[data-desk-row]').first();
      await row.locator('.desk-ticket').click();
      const dialog = page.locator('#sheet');
      await dialog.waitFor();
      assert.equal(await page.getByRole('dialog').count(),0,'it covers nothing and traps no focus');
      assert.equal(await dialog.getAttribute('aria-label'),await page.locator('#desk-detail').getAttribute('aria-label'),'a region with the name of the ticket');
      assert.equal(await page.locator('#sheet-title').innerText(),'fixture-toolkit · #8');
      assert.equal(await page.evaluate(()=>document.activeElement?.id),'sheet-close');
      assert.equal(await page.locator('#sheet-body .desk-lanes').count(),1,'the existing detail: its pipeline');
      const box = (await dialog.boundingBox())!, rail = (await page.locator('.desk-rail').boundingBox())!, top = (await page.locator('.top').boundingBox())!;
      assert.ok(box.y>=top.y+top.height-1,'it starts under the header');
      if (width>=1000) assert.ok(box.x>=rail.x+rail.width-1,'it stands beside the menu');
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
    assert.match(await page.getByRole('navigation',{name:'Projects'}).locator('[aria-current=page]').getAttribute('title')??'',/^idle/);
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
    const tracker = card.locator('.desk-evidence a[href$="/issues/16"]');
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
    const count = Number(await needs.locator('.desk-count').innerText());
    await needs.click();
    assert.equal(Number(await needs.locator('.desk-count').innerText()),count,'the same count on every page');
    assert.ok(count>0);
    assert.equal(await page.getByRole('region',{name:'Action required'}).locator('.desk-case').count(),count);
    await tab(page,'Now');
    assert.equal(await page.locator('#now-needs').isVisible(),true);
  } finally {await page.close();}
});

test('a planner that failed at its own answer says so, and folds what was wrong (#100)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('planning-refused',{width:390,mobile:true});
  try {
    const said = /The planner's own answer was incomplete three times\. That is no fault of yours\. Say “plan it again”, or discard the request\./;
    await tab(page,'Needs you');
    const listed = page.locator('.desk-request',{hasText:'Show entry count'});
    assert.match(await listed.innerText(),said);
    assert.doesNotMatch(await listed.innerText(),/signals/);
    const need = await openNeed(page,listed);
    assert.match(await need.locator('.need-summary').innerText(),said);
    assert.doesNotMatch(await need.innerText(),/signals/,'the raw words stay folded');
    await offersInChat(need,'Plan it again');
    await need.getByText('What was wrong with the planner’s answer').click();
    assert.match(await need.innerText(),/security needs \{signals/);
    assert.equal(await overflow(page),0);
  } finally {await page.close();}
});

test('route questions, a grilling round and a settled plan list their answers for the superagent chat',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('question');
  await tab(page,'Needs you');
  const listed = page.locator('.desk-request',{hasText:'Show entry count'});
  assert.match(await listed.innerText(),/The Orchestrator suggests to /);
  const route = await openNeed(page,listed);
  assert.match(await route.locator('.need-summary').first().innerText(),/^The Orchestrator suggests to /);
  for (const [text,answer] of [['Show entry count','Proceed'],['Export the report as CSV','Accept all'],['Category totals','Start delivery']] as const) {
    await tab(page,'Needs you');
    await offersInChat(await openNeed(page,page.locator('.desk-request',{hasText:text})),answer);
  }
  assert.equal(await page.getByRole('textbox').count(),0,'the page takes no reply');
  await tab(page,'Drafts');
  await page.locator('.desk-ticket').first().click();
  await page.locator('#sheet-body .need').waitFor();
  assert.equal(await page.locator('#sheet-body').getByRole('button',{name:'Discard'}).count(),0);
  await shot(page,'question-wide');
  await page.close();
});

test('a running goal shows its live step and worker, and ticks without reload',async t=>{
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
  assert.equal(await card.getByRole('button',{name:/^(Pause|Cancel goal)$/}).count(),0);
  await shot(page,'running-wide');
  await page.close();
});

test('a multi-ticket goal shows a line per live ticket and, opened, each ticket with its own step and what it waits for',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('multi');
  // The row names the goal; its live ticket goes with the stage (#974).
  const liveTicket = page.locator('#now-running [data-desk-row]',{hasText:'Monthly budgets per category'});
  assert.match(await liveTicket.innerText(),/#21 check 2 of 3 running/i);
  await liveTicket.locator('.desk-ticket').click();
  assert.match(await page.locator('#sheet-body .in-request').innerText(),/In goal:/);
  await page.locator('#sheet-body').getByRole('button',{name:'Open the whole goal'}).click();
  const card = page.locator('#desk-detail');
  assert.match(await card.locator('.desk-request-progress').innerText(),/1 of 3 delivered · 1 running · 1 not started/);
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
  assert.match(await body.locator('article').innerText(),/Developer repairing \(repair 1\)[\s\S]*Verifier[\s\S]*Repair/);
  await activityCommand(body);
  await body.getByRole('tab',{name:'Evidence'}).click();
  assert.match(await body.locator('.story-item.failed').innerText(),/Rejected by Crucible: architecture invariant 1 violated/);
  await shot(page,'repair-wide');
  await page.close();
  page = await open('blocked');
  await tab(page,'Needs you');
  const item = await openNeed(page);
  assert.match(await item.locator('.need-summary').first().innerText(),/^The last review rejected it/);
  await offersInChat(item,'Dismiss');
  body = await detail(page,'format json','Needs you');
  await body.getByRole('tab',{name:'Evidence'}).click();
  assert.match(await body.innerText(),/Blocked after \d+ repair rounds?: the last review rejected it[\s\S]*Before it runs again:/i);
  await shot(page,'blocked-wide');
  await page.close();
  page = await open('limit',{dark:true});
  const row = page.locator('#now-running [data-desk-row]').first();
  assert.match(await row.locator('.desk-row-stages').innerText(),/^Waiting for provider limit, resumes ~\d\d:\d\d/);
  body = await detail(page,'Rates file accepts comments');
  assert.match(await body.innerText(),/Waiting for provider limit, resumes ~\d\d:\d\d[\s\S]*Nothing to do: it resumes by itself\.[\s\S]*Provider usage limit/);
  const pipeline = body.getByLabel('Pipeline',{exact:true});
  const current = pipeline.locator('[aria-current=step]');
  assert.equal(await current.count(),1);
  assert.equal(await current.getAttribute('data-marker'),'neutral');
  assert.match(await current.locator('strong').innerText(),/^Waiting for provider limit, resumes ~\d\d:\d\d/);
  assert.match(await current.getAttribute('title')??'',/resumes this ticket automatically/);
  assert.equal(await pipeline.locator('[data-marker=owner]').count(),0);
  assert.equal(await body.locator('.need .action-bar').count(),0,'nothing to press for a wait outside Crucible');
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

test('a worker waiting for approval says what it asks under Needs you and shows the whole command',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('approval');
  await tab(page,'Needs you');
  const item = page.locator('.desk-request').first();
  assert.match(await item.innerText(),/Developer on #24 asks to run a command\./);
  assert.equal(await item.getByRole('button',{name:'Approve'}).count(),0,'the line never approves blind');
  const body = await openNeed(page,item);
  const command = body.locator('.approval .command').first();
  await command.waitFor();
  // The exact command, whole: monospace, wrapped, not clipped. It is answered in the superagent chat or the worker terminal.
  assert.equal(await command.innerText(),`python -c "import urllib.request,json; urllib.request.urlopen('https://pypi.org/pypi/uv/0.10.12/json')"`);
  assert.ok(await command.evaluate(node=>getComputedStyle(node).fontFamily.toLowerCase().includes('mono') && node.scrollHeight<=node.clientHeight+1 && node.scrollWidth<=node.clientWidth+1));
  assert.equal(await body.getByRole('button',{name:/^(Approve|Decline)$/}).count(),0);
  const text = await body.innerText();
  assert.match(text,/Developer on #24 asks for approval[\s\S]*urlopen\('https:\/\/pypi\.org\/pypi\/uv\/0\.10\.12\/json'\)[\s\S]*Reason: May I retrieve the official PyPI artifact metadata/);
  assert.match(text,/Declined automatically at \d\d:\d\d if nobody answers/);
  await page.keyboard.press('Escape');
  await tab(page,'Now');
  const approvalRow=page.locator('#now-needs [data-desk-row="a1/outcome"]');
  assert.equal(await approvalRow.locator('.desk-chip').innerText(),'Needs you');
  await approvalRow.locator('.desk-ticket').click();
  assert.equal(await body.locator('.mode.sandboxed').innerText(),'sandboxed');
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
      assert.doesNotMatch(await page.locator('#warnings').textContent()??'',/not answering|has not refreshed/,when);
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
    await page.waitForFunction(()=>/not answering/.test(document.getElementById('warnings')!.textContent!),undefined,{timeout:6000});
    // Coming back while the server is really down: quiet at first, then the header says Offline within 15 s instead of after another 30.
    await setVisibility('hidden');
    await page.clock.runFor(10*60_000);
    await setVisibility('visible');
    await page.clock.runFor(8_000);
    await quiet('coming back to a stopped server',/^Connecting…$/);
    await page.clock.runFor(8_000);
    await page.waitForFunction(()=>/^Offline/.test(document.getElementById('updated')!.textContent!),undefined,{timeout:6000});
    // The warning follows after the minute every passing warning waits (#958).
    await page.clock.runFor(61_000);
    await page.waitForFunction(()=>/not answering/.test(document.getElementById('warnings')!.textContent!),undefined,{timeout:6000});
  } finally {await page.close();}
});

test('unavailable sources show a warning, and a project in the address shows only that project',async t=>{
  if (skip()) return t.skip(skip() as string);
  let page = await open('down');
  // A restart's Temporal and worker warnings clear within a minute: the page shows them once they last that long.
  assert.doesNotMatch(await page.locator('#warnings').innerText(),/Temporal is not reachable/);
  await page.clock.runFor(61_000);
  await page.locator('#bell').click();
  assert.match(await page.locator('#warnings').innerText(),/Temporal is not reachable/);
  await page.route('**/api/dashboard',route=>route.abort());
  await page.clock.runFor(5_000);
  assert.doesNotMatch(await page.locator('#warnings').innerText(),/not answering/);
  await page.clock.runFor(61_000);
  await page.waitForFunction(()=>/not answering/.test(document.getElementById('warnings')!.textContent!),undefined,{timeout:6000});
  assert.doesNotMatch(await page.locator('#warnings').innerText(),/has not refreshed/,'one line for one problem');
  await page.close();
  page = await open('busy',{width:800,path:'/?project=rust-workbench'});
  await tab(page,'Now');
  assert.equal(await page.locator('#now-running [data-desk-row]').count(),0);
  await tab(page,'Projects');
  assert.match(await page.getByRole('navigation',{name:'Projects'}).locator('[aria-current=page]').innerText(),/^rust-workbench$/);
  await page.goto(base+'/#running');
  await page.locator('.desk-metric.live').waitFor();
  assert.equal(Number(await page.locator('.desk-metric.live strong').innerText()),await page.locator('#now-running [data-desk-row]').count());
  await shot(page,'busy-narrow');
  await page.close();
});

// Shift left for the portal walk (#974): its work-in-progress question, per running goal "which ticket, which step, which
// agent, for how long", plus spend so far (#979), is answered by the page on every PR, on desktop first and on a phone.
for (const width of [1440,390]) test(`work in progress answers, per running goal, ticket, stage, who, time in stage and spend at ${width}px`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const phone = width===390;
  const snapshot = structuredClone(states.busy!);
  const total = (usd:number) => ({tokens:usd*100_000,input:0,output:0,cached:0,cacheCreation:0,unknown:0,unreported:0,inFlight:1,usd,
    unknownCost:0,unpriced:0,unpricedModels:[],usageStatus:'complete' as const,costStatus:'complete' as const});
  const goals = new Map(snapshot.running.map(goal=>[goal.id,goal]));
  goals.get('r1')!.spend = total(0.42);
  goals.get('r1')!.workers = [{id:'w',role:'developer',cli:'codex',model:'gpt-6.2-sol'}];
  goals.get('r2')!.spend = total(1.5);
  const page = await open('busy',{width,height:phone?844:900,mobile:phone,snapshot});
  try {
    const section = page.locator('#now-running');
    assert.equal(await section.getByRole('heading').innerText(),'Work in progress');
    if (!phone) assert.deepEqual(await section.getByRole('columnheader').allInnerTexts(),['Goal or ticket','Project','Stage','Who','Latest activity','In stage','Spend']);
    const rows = section.locator('[data-desk-row]');
    assert.deepEqual((await rows.evaluateAll(items=>items.map(row=>row.getAttribute('data-desk-row')))).sort(),['m1','p1','r1','r2','w1'],
      'one row per running goal');
    const read = async (id:string) => {
      const row = section.locator(`[data-desk-row="${id}"]`);
      return {ticket:await row.locator('.desk-ticket-number').innerText(),stage:await row.locator('.desk-row-stages').or(row.locator('.desk-cell-status .desk-chip')).first().innerText(),
        who:await row.locator('.desk-cell-role').innerText(),time:await row.locator('.desk-cell-updated time').innerText(),
        spend:await row.locator('.desk-cell-spend').innerText()};
    };
    const r1 = await read('r1');
    assert.deepEqual({...r1,time:undefined},{ticket:'#8',stage:'Developer working',who:'Developer · gpt-6.2-sol',time:undefined,spend:'$0.42'});
    assert.match(r1.time,/^\d+ min/);
    assert.deepEqual({...await read('r2'),time:undefined},{ticket:'#17',stage:'Developer repairing (repair 1)',who:'Developer',time:undefined,spend:'$1.50'});
    const multi = await read('m1');
    assert.deepEqual([multi.ticket,multi.stage,multi.who,multi.spend],['Goal','#21 Check 2 of 3 running','#21 Runner','None recorded']);
    assert.match((await read('w1')).stage,/^Waiting for provider limit, resumes ~\d\d:\d\d$/);
    assert.equal((await read('w1')).who,'Nobody: it waits');
    assert.equal(await section.locator('[data-desk-row="r1"] .desk-cell-spend .desk-cell-value').getAttribute('title'),
      '42,000 tokens / $0.42 (estimated) · 1 run not finished');
    assert.equal(await overflow(page),0);
    await shot(page,`work-in-progress-${width}`);
    if (phone) return;
    // A phone on its side gets this layout 1024 px wide: a heading that is cut there stands over a column that says nothing.
    await page.setViewportSize({width:1024,height:473});
    assert.deepEqual(await section.getByRole('columnheader').allInnerTexts(),['Goal or ticket','Project','Stage','Who','In stage','Spend']);
    assert.deepEqual(await page.locator('#now-running,#now-queued,#now-delivered').getByRole('columnheader').evaluateAll(cells=>
      cells.filter(cell=>[cell,...cell.querySelectorAll('*')].some(part=>part.scrollWidth>part.clientWidth+1&&getComputedStyle(part).overflowX==='hidden')).map(cell=>cell.textContent)),[]);
    assert.equal(await overflow(page),0);
  } finally {await page.close();}
});

for (const width of [390,1440]) test(`a ticket's page says why its spend differs from the one on Now at ${width}px`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const spent = (tokens:number,usd:number) => ({tokens,input:tokens,output:0,cached:0,cacheCreation:0,unknown:0,unreported:0,inFlight:0,usd,
    unknownCost:0,unpriced:0,unpricedModels:[],usageStatus:'complete' as const,costStatus:'complete' as const});
  const snapshot = structuredClone(states['phone-run']!), goal = snapshot.running.find(item=>item.id==='phone-run')!, started = goal.outcomes.find(item=>item.ticket?.label==='#101')!;
  const only = {...structuredClone(goal),id:'only',title:'One ticket',outcomes:[structuredClone(goal.outcomes.find(item=>item.ticket?.label==='#102')!)]};
  const fresh = {...structuredClone(only),id:'fresh',title:'Nothing yet'};
  goal.spend = spent(90_000,0.9);started.spend = {spend:spent(50_000,0.5),repairs:[]};
  only.spend = spent(70_000,0.7);delete only.outcomes[0]!.spend;delete fresh.spend;delete fresh.outcomes[0]!.spend;
  snapshot.running.push(only,fresh);
  const page = await open('phone-run',{width,height:900,mobile:width<1024,snapshot});
  try {
    const read = async(id:string,ticket?:string) => {
      await page.goto(base+'/?'+new URLSearchParams({fresh:id+ticket})+'#detail='+id+(ticket?'&ticket='+encodeURIComponent(ticket):''));
      const section = page.locator('.desk-context-section',{has:page.locator('summary',{hasText:/^Spend/})});
      await section.waitFor();
      if (await section.getAttribute('open')===null) await section.locator('summary').click();
      assert.equal(await overflow(page),0);
      if (id==='phone-run'&&ticket) await shot(page,`dashboard-${width}-ticket-spend`);
      return [...await section.locator('li').allInnerTexts(),...await section.locator('p').allInnerTexts()].map(line=>line.replace(/\s+/g,' '));
    };
    assert.match(await page.locator('[data-desk-row="phone-run"]').innerText(),/\$0\.90/);
    assert.deepEqual(await read('phone-run',started.key),['Whole goal · 90,000 tokens / $0.90 (estimated)','This ticket · 50,000 tokens / $0.50 (estimated)',
      'The spend on the page Now is that of the whole goal, which also counts planning, the other tickets and the final review.']);
    assert.deepEqual(await read('phone-run',goal.outcomes.find(item=>!item.spend)!.key),['Whole goal · 90,000 tokens / $0.90 (estimated)',
      'Nothing recorded for this ticket itself yet. The spend on the page Now is that of the whole goal, which also counts planning, the other tickets and the final review.']);
    assert.deepEqual(await read('phone-run'),['Whole goal · 90,000 tokens / $0.90 (estimated)','#101 · 50,000 tokens / $0.50 (estimated)',
      'The whole goal also counts planning and the final review, which belong to no ticket.']);
    assert.deepEqual(await read('only'),['Whole goal · 70,000 tokens / $0.70 (estimated)',
      'Nothing recorded for this ticket itself yet. The spend on the page Now is that of the whole goal, which also counts planning and the final review.']);
    assert.deepEqual(await read('fresh'),['No spend recorded for this goal yet. A daily budget also counts the other work of that day.']);
  } finally {await page.close();}
});
