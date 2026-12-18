import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {base,browser,detail,fromMore,open,overflow,recorded,recordedAction,shot,skip,tab,use} from './dashboard-browser-fixture.ts';

test('accessibility smoke: landmarks, one h1, labelled controls, keyboard reach and status colour contrast',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const dark of [false,true]) {
    const page = await open('busy',{dark});
    assert.equal(await page.locator('h1').count(),1);
    assert.equal(await page.getByRole('banner').count(),1);
    assert.equal(await page.locator('main').count(),1);
    assert.equal(await page.getByRole('navigation',{name:'Dashboard',exact:true}).count(),1);
    const unlabelled = await page.evaluate(()=>[...document.querySelectorAll('button,textarea,select')].filter(element=>{
      const control = element as HTMLButtonElement|HTMLTextAreaElement|HTMLSelectElement;
      const named = element.tagName==='BUTTON' ? !!element.textContent!.trim()||element.hasAttribute('aria-label') :
        !!(control as HTMLTextAreaElement).labels?.length||element.hasAttribute('aria-label');
      return !named;
    }).map(element=>element.outerHTML.slice(0,80)));
    assert.deepEqual(unlabelled,[]);
    const contrast = await page.evaluate(()=>{
      const rgb = (value:string) => value.match(/[\d.]+/g)!.slice(0,3).map(Number);
      const luminance = (value:string) => {const [r,g,b] = rgb(value).map(c=>{c/=255;return c<=0.03928?c/12.92:((c+0.055)/1.055)**2.4;});return 0.2126*r!+0.7152*g!+0.0722*b!;};
      return [...document.querySelectorAll('.desk-chip,.desk-count')].map(element=>{
        const style = getComputedStyle(element);
        const [a,b] = [luminance(style.color),luminance(style.backgroundColor)].sort((x,y)=>y-x);
        return {text:element.textContent,ratio:(a!+0.05)/(b!+0.05)};
      }).filter(item=>item.ratio<4.5);
    });
    assert.deepEqual(contrast,[],'status chips keep at least 4.5:1 contrast');
    assert.equal(await page.locator('#updated').getAttribute('role'),'status');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(()=>document.activeElement?.textContent),'Skip to content');
    const needs = page.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button',{name:/^Needs you/});
    await needs.focus();
    await page.keyboard.press('Enter');
    let reached = false;
    for (let index=0; index<60 && !reached; index++) {
      await page.keyboard.press('Tab');
      reached = await page.evaluate(()=>document.activeElement?.textContent==='Proceed');
    }
    assert.ok(reached,'the quick reply is reachable by keyboard');
    if (!dark) await shot(page,'busy-wide');
    else await shot(page,'busy-wide-dark');
    await page.close();
  }
});

test('actions read the same everywhere: one primary first, equal secondary buttons, the rare ones behind More',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [360,390,430,1016]) for (const state of ['busy','repair-cap','approval','question'] as const) {
    const page = await open(state,{width});
    try {
      await tab(page,'Needs you');
      const bars = await page.locator('.desk-case .action-bar').all();
      assert.ok(bars.length,state+' has actions');
      for (const bar of bars) {
        assert.ok(await bar.locator('.action-primary').count()<=1,'at most one primary');
        assert.equal(await bar.locator('button.primary').count(),1,'exactly one primary');
        const primary = await bar.locator('.action-primary > button').boundingBox(), whole = await bar.boundingBox();
        if (width<760) assert.ok(Math.abs(primary!.width-whole!.width)<1,'the primary spans the width on a phone');
        const boxes = await bar.locator('.action-secondary > button, .action-secondary > .more-menu > summary').evaluateAll(items=>items.map(item=>{
          const box = item.getBoundingClientRect();return {w:Math.round(box.width),h:Math.round(box.height),text:item.textContent};}));
        assert.equal(new Set(boxes.map(box=>box.w)).size<=1,true,`${state} at ${width}: equal widths ${JSON.stringify(boxes)}`);
        assert.equal(new Set(boxes.map(box=>box.h)).size<=1,true,`${state} at ${width}: equal heights ${JSON.stringify(boxes)}`);
        assert.ok(boxes.every(box=>box.h>=44),'44 px targets');
        assert.ok(boxes.filter(box=>!/More/.test(box.text??'')).length<=3,'at most three secondaries before More');
        const more = bar.locator('.more-menu');
        if (await more.count()) assert.ok(await more.evaluate(node=>!node.nextElementSibling),'More comes last');
        // Labels are never cut mid-word.
        assert.ok(await bar.locator('button, summary').evaluateAll(items=>items.every(item=>item.scrollWidth<=item.clientWidth+1)));
      }
      assert.equal(await overflow(page),0);
      if (state==='busy' && width===390) await shot(page,'needs-phone');
    } finally {await page.close();}
  }
});

test('a failed check reads as Checks rejected with its output, then the repair, in order',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('check-repair');
  const card = (await detail(page,/./,'History')).locator('#desk-detail');
  const names = (await card.locator('.desk-step-line > strong').allInnerTexts()).map(text=>text.split('\n')[0]!.split(' (')[0]);
  assert.deepEqual(names,['Planning','Ticket filed','Developer','Verifier','Checks','Repair','Verifier','Checks','Merged']);
  await card.getByRole('tab',{name:'Evidence'}).click();
  const failed = card.locator('.story-item.failed');
  assert.match(await failed.locator(':scope > summary').innerText(),/^✕\s*Checks\s+failed[\s\S]*check 1 of 2 failed/);
  await failed.locator(':scope > summary').click();
  assert.match(await failed.innerText(),/not ok 7 - top report golden/);
  await shot(page,'check-repair-wide');
  await page.close();
});

test('a split request says what it is, runs its tickets in order with their own verdicts, and ends with a final review',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('multi-done');
  const card = (await detail(page,/./,'History')).locator('#desk-detail');
  assert.match(await card.locator('.split-line').innerText(),/^1 request · 3 tickets · 3 of 3 delivered/);
  assert.match(await card.locator('.split-more').evaluate(node=>node.textContent??''),/Route: grill-with-docs, then architecture/);
  const steps = (await card.locator('.desk-step-line > strong').allInnerTexts()).map(text=>text.split('\n')[0]!.split(' (')[0]);
  assert.deepEqual(steps,['Planning','Tickets filed','Tickets','Final review']);
  const tickets = card.locator('.desk-request-tickets li');
  assert.deepEqual(await tickets.locator('.order').allInnerTexts(),['runs first','after #20','after #21']);
  await tickets.first().getByRole('button').click();
  await card.getByRole('tab',{name:'Evidence'}).click();
  assert.match(await card.locator('.story-item').innerText(),/Passed: the module and the agreed documents are in place/);
  assert.equal(await card.locator('.acceptance li.met').count(),2);
  await card.getByRole('button',{name:'Open the whole request'}).click();
  await card.getByRole('tab',{name:'Evidence'}).click();
  assert.match(await card.locator('.story-item').innerText(),/Final review[\s\S]*the three tickets together deliver/);
  await card.getByRole('tab',{name:'Pipeline'}).click();
  await card.getByRole('button',{name:'What was asked and agreed'}).click();
  const talk = card.locator('details.talk');
  assert.equal(await talk.evaluate(element=>(element as HTMLDetailsElement).open),true,'Planning opens what was asked and agreed');
  assert.match(await talk.innerText(),/Agreed\. Go: build it\./);
  await shot(page,'multi-done-wide');
  await page.close();
});

test('every pipeline step and the repair badge explain themselves, and the page has a legend',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy');
  // A ticket links to the whole request and its dependency order.
  await tab(page,'Now');
  await page.locator('#now-running .desk-ticket',{hasText:'Budgets file parser'}).click();
  await page.getByRole('button',{name:'Open the whole request'}).click();
  const body = page.locator('#sheet-body');
  await body.locator('article').first().waitFor();
  const titles = await body.locator('.desk-step').evaluateAll(items=>items.map(item=>item.getAttribute('title')??''));
  assert.ok(titles.length>=4 && titles.every(title=>title.trim().length>20),'each step has a plain explanation on hover');
  const queued = body.locator('.desk-request-tickets li',{hasText:'Combine'});
  if (await queued.count()) assert.match(await queued.innerText(),/Waiting for/);
  await page.keyboard.press('Escape');
  await page.locator('#help > summary').click();
  assert.match(await page.locator('#help .help-panel').innerText(),
    /Now shows what needs you, what's running, what's next and what was delivered in the last 24 hours\.[\s\S]*Repair[\s\S]*Final review[\s\S]*Acceptance[\s\S]*Temporal run/);
  await page.close();
});

test('each project offers Start work, its Orchestrator and its graph from the project menu, and says why the Orchestrator cannot open',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle');
  await tab(page,'Projects');
  const block = page.locator('.desk-project-summary');
  const project = page.getByRole('combobox',{name:'Project',exact:true});
  await fromMore(block,'Open Orchestrator');
  await page.waitForFunction(()=>document.getElementById('toast')!.classList.contains('show'));
  assert.deepEqual(recorded().at(-1),{kind:'orchestrator',project:'fixture-toolkit'});
  await project.selectOption('rust-workbench');
  const rust = block;
  await rust.locator('details.more-menu > summary').click();
  assert.match(await rust.getByRole('menuitem',{name:/^Open Orchestrator/}).innerText(),/claude CLI is not signed in/);
  await rust.getByRole('menuitem',{name:/^Open Orchestrator/}).click();
  await page.waitForFunction(()=>/claude CLI is not signed in/.test(document.getElementById('toast')!.textContent!));
  const toast = page.locator('#toast[data-tone="error"]');
  assert.deepEqual(await toast.evaluate(node=>getComputedStyle(node).transitionProperty.split(/,\s*/)),['opacity','transform']);
  const contrast = await toast.evaluate(async node=>{
    await Promise.all(node.getAnimations().map(animation=>animation.finished));
    const luminance = (color:string) => color.match(/[\d.]+/g)!.slice(0,3).map(Number)
      .map(value=>value/255).map(value=>value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4)
      .reduce((sum,value,index)=>sum+value*[0.2126,0.7152,0.0722][index]!,0);
    const style = getComputedStyle(node);
    const values = [luminance(style.color),luminance(style.backgroundColor)];
    return (Math.max(...values)+0.05)/(Math.min(...values)+0.05);
  });
  assert.ok(contrast>=4.5,`error toast contrast is ${contrast.toFixed(2)}:1`);
  assert.equal(recorded().at(-1).project,'fixture-toolkit','nothing was sent for the blocked one');
  // Start work opens in the sheet for that project and sends to its Orchestrator.
  await project.selectOption('fixture-toolkit');
  await fromMore(block,'Start work');
  await page.locator('#start-text').waitFor();
  assert.equal(await page.locator('#start-project').inputValue(),'fixture-toolkit');
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'start-text');
  await page.locator('#start-text').fill('Add a --since option to the report');
  await page.getByRole('button',{name:'Send to the Orchestrator'}).click();
  await recordedAction('new');
  assert.deepEqual(recorded().at(-1),{kind:'new',project:'fixture-toolkit',text:'Add a --since option to the report'});
  await page.locator('#sheet').waitFor({state:'hidden'});
  await tab(page,'Now');
  assert.match(await page.locator('.desk-sending').innerText(),/Handing the goal to the Orchestrator[\s\S]*Add a --since option/);
  await shot(page,'orchestrator-menu');
  await page.close();
});

test('an invariant rejection reads plainly, and a slow or flaky delivery shows its check time against the budget with the trend',async t=>{
  if (skip()) return t.skip(skip() as string);
  let page = await open('repair');
  const body = await detail(page,'Summary statistics');
  await body.getByRole('tab',{name:'Evidence'}).click();
  assert.match(await body.locator('.story-item.failed').innerText(),/Rejected by the Factory: architecture invariant 1 violated/,'a Verifier pass the Factory overruled reads as the rejection');
  assert.match(await body.locator('.invariants').innerText(),/Architecture invariants[\s\S]*Invariant 1\s+violated[\s\S]*Invariant 6\s+held/i);
  await body.locator('details.invariant > summary').first().click();
  assert.match(await body.locator('.invariant-body').first().innerText(),/Evidence: src\/summary\.js:42[\s\S]*rule text this review received was not retained/);
  await shot(page,'invariant-rejection');
  await page.close();
  page = await open('idle');
  const delivered = await detail(page,/./,'History');
  const time = await delivered.locator('.check-time').innerText();
  assert.equal(await delivered.locator('.check-total').innerText(),'Total check time: 1 min 42 s');
  assert.match(time,/over budget: fast checks 3 min 10 s \(budget 2 min\)/);
  assert.match(time,/flaky: npm test failed, then passed on the identical candidate/);
  assert.match(time,/Recent delivery check times \(fast \/ full, oldest first\): 48 s \/ 5 min · 1 min 1 s \/ 5 min 10 s · 1 min 35 s \/ 5 min 30 s · 3 min 10 s \/ 5 min 40 s/);
  await shot(page,'check-budget');
  await page.close();
});

test('on a phone, invariants read by number and title, broken first, all-held folds to one line, and a row opens to its evidence and rule',async t=>{
  if (skip()) return t.skip(skip() as string);
  let page = await open('invariants-held',{width:390});
  let body = await detail(page,'Owner capture command');
  await body.getByRole('tab',{name:'Evidence'}).click();
  const section = body.locator('.invariants');
  const all = section.locator('.invariant-all > summary');
  assert.match(await all.innerText(),/^All 9 invariants held ✓ \(as of the last review \d\d:\d\d\)$/);
  assert.equal(await section.locator('details.invariant').first().isVisible(),false,'the list stays folded');
  await all.click();
  const rows = section.locator('details.invariant');
  assert.equal(await rows.count(),9);
  assert.match(await rows.nth(2).locator('summary').innerText(),/^✓\s*Invariant 3 · Availability controls every decision\s*held$/);
  await rows.nth(0).locator('summary').click();
  const evidence = await rows.nth(0).locator('.invariant-body').innerText();
  assert.match(evidence,/Evidence: adapter\.py:88 is still the only publisher of EUR equity\./);
  assert.equal(evidence.split('Copy positions and quantities').length-1,1);
  assert.doesNotMatch(await section.innerText(),/\*\*/);
  await page.close();
  page = await open('invariants-broken',{width:390});
  body = await detail(page,'Owner capture command');
  await body.getByRole('tab',{name:'Evidence'}).click();
  const broken = body.locator('.invariants');
  assert.equal(await broken.locator('.invariant-all').count(),0,'a broken invariant never folds');
  const names = (await broken.locator('details.invariant > summary').allInnerTexts()).map(text=>text.replace(/\s+/g,' ').trim());
  assert.deepEqual(names.slice(0,3),['✕ Invariant 6 · One committed business effect per operation key violated',
    '↻ Invariant 7 · Workflows and financial decisions are deterministic changed','✓ Invariant 1 · One boundary publishes the financial result held']);
  await broken.locator('details.invariant > summary').first().click();
  assert.match(await broken.locator('.invariant-body').first().innerText(),/Evidence: store\.py:156 commits the receipt in a second transaction/);
  assert.equal(await overflow(page),0);
  for (const height of await broken.locator('details.invariant > summary').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().height))) assert.ok(height>=44,'tap target '+height);
  const sizes = await broken.locator('.invariant-name, .invariant-status, .invariant-body p').evaluateAll(nodes=>nodes.filter(node=>(node as HTMLElement).offsetParent).map(node=>parseFloat(getComputedStyle(node).fontSize)));
  assert.ok(sizes.length && sizes.every(size=>size>=15),'text sizes '+sizes.join(','));
  await shot(page,'invariants-phone');
  await page.close();
});

test('a ticket stopped by the repair cap leads with its verdict and shows one row per review, the rule once',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('repair-cap');
  await tab(page,'Needs you');
  const item = page.locator('.desk-case').first();
  assert.deepEqual(await item.locator('.action-bar button.primary').allInnerTexts(),['Re-plan'],'the same rule six times: re-plan, not another run');
  assert.equal(await item.locator('.need-findings li').count(),2);
  const body = await detail(page,/./,'Needs you');
  const card = body.locator('article').first();
  await card.getByRole('tab',{name:'Evidence'}).click();
  const banner = card.locator('.desk-evidence');
  assert.match(await banner.innerText(),/^Blocked after 5 repair rounds: the Verifier rejected all 6 reviews for the same rule, Invariant 3 \(Availability controls every decision\)\. Last finding: registry_capture\.py:292 emits returned=false/);
  assert.match(await banner.innerText(),/Next: Amend the accepted requirement/);
  const reviews = card.locator('details.review');
  assert.equal(await reviews.count(),6);
  const heads = await reviews.locator(':scope > summary').allInnerTexts();
  heads.forEach((text,index)=>assert.match(text,new RegExp('^✕\\s*Review '+(index+1)+'\\s+rejected\\s+· \\d\\d:\\d\\d')));
  assert.match(heads[1]!,/Repair 1.5 min 00 s · review.3 min 00 s/);
  assert.match(heads[5]!,/revalidating a legacy receipt still backdates/);
  assert.match(await card.locator('.repeated').innerText(),/Same rule rejected 6 times in a row: Invariant 3: Availability controls every decision/);
  await card.getByRole('tab',{name:'Pipeline'}).click();
  const notes = await card.locator('[data-marker=failed] .desk-rejection > summary').allInnerTexts();
  assert.equal(notes.length,6);
  assert.equal(new Set(notes).size,6);
  for (const note of notes) assert.doesNotMatch(note,/\*\*|Every decision pins/);
  await card.getByRole('tab',{name:'Evidence'}).click();
  const text = await card.innerText();
  assert.doesNotMatch(text,/\*\*/);
  assert.equal(text.split('Every decision pins').length-1,0,'the full rule text is folded away');
  await card.locator('details.rule > summary').click();
  assert.equal((await card.innerText()).split('Every decision pins').length-1,1,'and shown once on demand');
  await reviews.nth(5).locator(':scope > summary').click();
  assert.match(await reviews.nth(5).innerText(),/Rule: Invariant 3: Availability controls every decision[\s\S]*Evidence: registry_capture\.py:292/);
  assert.match(await card.locator('.acceptance .who').first().innerText(),/^ACCEPTANCE AS OF THE LAST REVIEW \(\d\d:\d\d\)$/i);
  assert.match(await card.locator('.invariants .who').innerText(),/AS OF THE LAST REVIEW/i);
  await shot(page,'repair-cap');
  await page.close();
});

test('a blocked ticket and the tickets that only wait for it read differently, and each ticket names what it waits for',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-blocked');
  await tab(page,'Needs you');
  assert.equal(await page.locator('.desk-nav .desk-count').innerText(),'1','one root cause, not three');
  assert.equal(await page.locator('.desk-case').count(),1);
  const item = page.locator('.desk-case');
  assert.equal(await item.locator('.more-menu .more-why').first().textContent(),
    'Runs #31 again unchanged. The same rule failed 6 times in a row. After delivery, look for the continuation on the rerun.');
  const body = await detail(page,/./,'Needs you');
  await body.getByRole('button',{name:'Open the whole request'}).click();
  const card = body.locator('article');
  await card.getByRole('tab',{name:'Evidence'}).click();
  assert.match(await card.locator('.desk-evidence-result').first().innerText(),/Blocked at #31 \(repair cap, Invariant 3\)\. #33 and #34 did not start\./);
  assert.match(await card.locator('.split-line').innerText(),/1 request · 5 tickets · 2 of 5 delivered · 1 blocked · 2 not started/);
  const children = card.locator('.desk-request-tickets li');
  assert.equal(await children.count(),5);
  assert.deepEqual(await card.locator('.desk-request-tickets .order').allInnerTexts(),['runs first','after #30','after #30','after #31 and #32','after #33']);
  const chip = (index:number) => children.nth(index).locator('.desk-chip').first();
  assert.match(await chip(1).innerText(),/Needs you/);
  for (const index of [3,4]) {
    assert.match(await chip(index).innerText(),/Not started/);
    assert.match(await children.nth(index).locator('p.muted').innerText(),/^Not started: waits for #31/);
    assert.notEqual(await chip(index).evaluate(node=>getComputedStyle(node).borderStyle),await chip(1).evaluate(node=>getComputedStyle(node).borderStyle));
  }
  assert.match(await children.nth(3).innerText(),/Not started: waits for #31, which is blocked\. Nothing is wrong with this ticket\./);
  await shot(page,'split-blocked');
  await page.close();
});

test('waiting on a running prerequisite, on something outside the Factory and on a stopped ticket are three different states',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-partly');
  const body = await detail(page,'Registry adapter');
  await body.getByRole('button',{name:'Open the whole request'}).click();
  const rows = body.locator('article .desk-request-tickets li');
  assert.match(await rows.nth(1).locator('.desk-chip').first().innerText(),/Repairing/);
  assert.match(await rows.nth(3).locator('.desk-chip').first().innerText(),/Queued/);
  assert.match(await rows.nth(3).locator('p.muted').innerText(),/^Waiting for #31 Registry adapter/);
  await page.keyboard.press('Escape');
  const external = page.locator('[data-desk-row]',{hasText:'Validated dataset from the owner capture'});
  assert.match(await external.locator('.desk-chip').innerText(),/Needs you/);
  assert.match(await external.locator('.desk-cell-role .desk-cell-value').innerText(),/waiting for the owner's capture/i);
  assert.doesNotMatch(await external.locator('.desk-chip').innerText(),/Queued|Not started|Blocked/);
  await shot(page,'split-partly');
  await page.close();
  const blocked = await open('split-blocked');
  const blockedBody = await detail(blocked,/./,'Needs you');
  await blockedBody.getByRole('button',{name:'Open the whole request'}).click();
  assert.match(await blockedBody.locator('.desk-request-tickets [data-phase="not-started"]').first().innerText(),/Not started/);
  await blocked.close();
});

test('History lists the newest run and its earlier attempts, each still openable',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('reruns');
  await tab(page,'History');
  // Each run is a goal row named by its tickets (#677).
  const runs = page.locator('.desk-ticket',{hasText:'Dataset foundation · Registry adapter'});
  assert.equal(await runs.count(),3);
  for (const run of await runs.all()) assert.equal(await run.locator('.desk-ticket-number').innerText(),'Goal');
  for (const run of await runs.all()) {
    await run.click();
    await page.locator('#desk-detail').waitFor();
    await page.keyboard.press('Escape');
  }
  await shot(page,'reruns');
  await page.close();
});

test('at phone widths nothing is wider than the screen, on the tabs and in a detail, and a split ticket states its step once',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [360,390,430]) for (const state of ['repair-cap','split-partly','split-blocked','busy','approval','question'] as const) {
    const page = await open(state,{width,dark:width===390});
    for (const name of ['Now','Needs you'] as const) {
      await tab(page,name);
      for (const fold of await page.locator('.desk-content details:not(.more-menu)').all()) await fold.evaluate(node=>{(node as HTMLDetailsElement).open=true;});
      assert.equal(await overflow(page),0,`${state} ${name} at ${width} px overflows`);
      const smallText = await page.locator('.desk-content').evaluate(root=>[...root.querySelectorAll('*')]
        .filter(item=>!item.closest('.desk-chip,.desk-count,.desk-mark,.mode,.elapsed,time,.visually-hidden,thead')&&
          [...item.childNodes].some(child=>child.nodeType===3&&child.textContent!.trim())&&(item as HTMLElement).offsetParent)
        .filter(item=>parseFloat(getComputedStyle(item).fontSize)<15).map(item=>item.textContent?.trim()));
      assert.deepEqual(smallText,[],`${state} ${name} at ${width} px has body text below 15 px`);
    }
    const first = page.locator('.desk-case-title button').first();
    if (await first.count()) {
      await first.click();
      await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
      assert.equal(await overflow(page),0,`${state} detail at ${width} px overflows`);
      await page.keyboard.press('Escape');
    }
    if (state==='split-partly') {
      await tab(page,'Now');
      await page.locator('.desk-ticket',{hasText:'Registry adapter'}).click();
      await page.locator('#sheet-body').getByRole('button',{name:'Open the whole request'}).click();
      const summarySize = await page.locator('#sheet-body .split-line').evaluate(node=>parseFloat(getComputedStyle(node).fontSize));
      assert.ok(summarySize>=15,`split-request summary at ${width} px has body text at ${summarySize} px`);
      const text = await page.locator('#sheet-body article').innerText();
      assert.equal(text.split('Developer repairing (round 1)').length-1,1,'the repairing ticket says so once');
      assert.ok(await page.locator('#sheet-body .desk-step-time').evaluateAll(items=>items.every(item=>getComputedStyle(item).whiteSpace==='nowrap')));
      if (width===390) await shot(page,'split-partly-phone');
    }
    if (state==='repair-cap' && width===390) await shot(page,'repair-cap-phone');
    await page.close();
  }
});

test('a browser without a session is told plainly that it is signed out and how to get back in, at phone width',async t=>{
  if (skip()) return t.skip(skip() as string);
  use('busy');
  for (const query of ['','?signin=expired']) {
    const page = await browser!.newPage({viewport:{width:390,height:844},colorScheme:'dark'});
    await page.setExtraHTTPHeaders({'x-forwarded-for':'192.0.2.2'});
    await page.goto(base+'/'+query);
    const box = page.locator('#signedout');
    await box.waitFor();
    assert.match(await box.innerText(),/^You are signed out/);
    assert.match(await box.innerText(),query?/link was already used or has expired/:/no owner session for http:\/\/hf-[0-9a-f]{16}\.localhost:\d+: it expired after 30 days unused/);
    assert.match(await box.innerText(),/run crucible dashboard and open the printed link/,'the sign-in command is one the CLI accepts: no --origin for the local address');
    assert.doesNotMatch(await box.innerText(),/null|--origin/);
    assert.equal(await page.locator('#home').isVisible(),false,'no empty tabs');
    assert.equal(await page.locator('#updated').innerText(),'Signed out');
    assert.doesNotMatch(await page.locator('#banners').innerText(),/crucible dashboard prints/);
    assert.equal(await overflow(page),0);
    if (!query) await shot(page,'signed-out-phone');
    await page.close();
  }
});

test('the owner signs out on this device from the header',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:1200});
  const button = page.locator('#signout');
  await button.waitFor({state:'visible'});
  await button.click();
  await page.setExtraHTTPHeaders({'x-forwarded-for':'192.0.2.2'});
  await page.locator('#signedout').waitFor();
  await page.close();
});

test('session expiry after a successful poll stays signed out through later ticks and a failed poll',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy');
  try {
    const indicator = page.locator('#updated');
    assert.equal(await indicator.innerText(),'Online');
    let expired = false;
    await page.route('**/api/dashboard',route=>expired
      ? route.fulfill({status:503,json:{problem:'Temporarily unavailable'}})
      : route.fulfill({status:401,json:{signedOut:true}}));
    await page.waitForFunction(()=>document.getElementById('updated')?.textContent==='Signed out');
    await page.clock.runFor(2_000);
    assert.equal(await indicator.innerText(),'Signed out');
    expired = true;
    const failed = page.waitForResponse(response=>response.url().endsWith('/api/dashboard')&&response.status()===503);
    await page.clock.fastForward(5_000);
    await (await failed).finished();
    await page.clock.fastForward(30_000);
    assert.equal(await indicator.innerText(),'Signed out');
  } finally {await page.close();}
});

/** Arrows that pass behind a ticket they do not belong to, sampled along each path. */

test('a page first opened at 127.0.0.1 moves to the owner origin, where the session works, and a page without a session says so before any action (#53)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('question',{width:1200});
  const port = new URL(base).port;
  for (const host of ['127.0.0.1','localhost']) {
    await page.goto('http://'+host+':'+port+'/?probe=1');
    assert.equal(new URL(page.url()).origin,base,host+' redirects to the owner origin');
    assert.equal(new URL(page.url()).search,'?probe=1','the query survives');
    await page.locator('#desktop .desk-heading').first().waitFor();
    assert.equal(await page.locator('#readonly').isVisible(),false,'the session from the owner origin is the one in use');
    assert.equal(await page.locator('#signedout').isVisible(),false);
  }
  await tab(page,'Needs you');
  const button = page.locator('.desk-case',{hasText:'Show entry count'}).getByRole('button',{name:'Proceed'});
  await button.waitFor();
  assert.equal(await button.isDisabled(),false);
  await button.click();
  await recordedAction('reply');
  assert.equal(recorded().at(-1)?.kind,'reply','an action from a page first opened at 127.0.0.1 reaches the Factory');
  await page.close();

  // A browser with no owner session: readable, but it says so first and its owner actions are off.
  const bare = await browser!.newPage({viewport:{width:1200,height:900}});
  await bare.goto(base+'/');
  await tab(bare,'Needs you');
  const note = bare.locator('#readonly');
  await note.waitFor();
  assert.match(await note.innerText(),/not signed in/i);
  assert.match(await note.innerText(),/run crucible dashboard and open/);
  assert.doesNotMatch(await note.innerText(),/null/);
  await bare.locator('#desktop .desk-heading').first().waitFor();
  const enabled = await bare.evaluate(()=>[...document.querySelectorAll('button[data-action-key]:not(#signout)')].filter(item=>!(item as HTMLButtonElement).disabled).map(item=>item.textContent));
  assert.deepEqual(enabled,[],'no owner action is enabled without a session');
  assert.ok(await bare.locator('button[data-action-key]:not(#signout)').count()>0,'the owner actions are still shown, labelled');
  assert.match(await bare.locator('button[data-action-key]:not(#signout)').first().getAttribute('title') ?? '',/Sign in to act: crucible dashboard/);
  await bare.close();
});

test('a click that finds no session shows the sign-in text without placeholders, at the origin the session lives on',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('question',{width:1200});
  await tab(page,'Needs you');
  const button = page.locator('.desk-case',{hasText:'Show entry count'}).getByRole('button',{name:'Proceed'});
  await button.waitFor();
  await page.context().clearCookies();
  await page.evaluate(()=>localStorage.clear());
  await page.route('**/api/action',route=>route.fulfill({status:401,json:{ok:false,message:'Open the dashboard',signedOut:true,canonicalOrigin:base,originConfigured:false,remote:false,tailscale:false,tailscaleLogin:false}}));
  await button.click();
  const box = page.locator('#signedout');
  await box.waitFor();
  const text = await box.innerText();
  assert.doesNotMatch(text,/null|undefined/);
  assert.match(text,/run crucible dashboard and open/);
  await page.close();
});
