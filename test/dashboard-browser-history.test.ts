import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {GoalView} from '../src/dashboard/dashboard-model.ts';
import {base,browser,detail,now,offersInChat,open,openNeed,overflow,shot,signIn,skip,states,tab,use} from './dashboard-browser-fixture.ts';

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
      reached = await page.evaluate(()=>!!document.activeElement?.matches('.desk-request-open'));
    }
    assert.ok(reached,'a Needs you case is reachable by keyboard');
    if (!dark) await shot(page,'busy-wide');
    else await shot(page,'busy-wide-dark');
    await page.close();
  }
});

test('what is active glows in its own colour, what is queued, a draft or empty does not, and the lit menu item stays readable (#1132)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const tones = ['live','attention','waiting','blocked','done'];
  for (const [state,width] of [['busy',390],['busy',1440],['idle',1440]] as const) {
    const page = await open(state,{width});
    try {
      const seen = await page.evaluate(tones=>{
        const pen = document.createElement('canvas').getContext('2d',{willReadFrequently:true})!;
        const paint = (...colours:string[]) => {pen.clearRect(0,0,1,1);for (const colour of colours) {pen.fillStyle = colour;pen.fillRect(0,0,1,1);}return [...pen.getImageData(0,0,1,1).data];};
        const luminance = (pixel:number[]) => {const [r,g,b] = pixel.map(part=>part/255).map(c=>c<=.03928?c/12.92:((c+.055)/1.055)**2.4);return .2126*r!+.7152*g!+.0722*b!;};
        const first = (value:string) => value.match(/(?:color|rgba?)\([^()]*\)/)?.[0];
        /** Whether a part casts a light, and whether that light has the part's own colour. */
        const light = (style:CSSStyleDeclaration,own:string) => {
          const colour = style.boxShadow==='none' ? undefined : first(style.boxShadow);
          return {lit:!!colour,own:!colour||paint(colour).slice(0,3).every((part,index)=>Math.abs(part-paint(own)[index]!)<=3)};
        };
        const shown = <T extends Element>(selector:string) => [...document.querySelectorAll<T & HTMLElement>(selector)].filter(node=>node.checkVisibility());
        const toned = (node:Element) => tones.some(tone=>node.classList.contains(tone));
        return {
          chips:shown('.desk-chip').filter(node=>node.querySelector('i')).map(node=>
            ({name:'chip '+node.textContent,active:toned(node),...light(getComputedStyle(node.querySelector('i')!),getComputedStyle(node).color)})),
          // A count's light is drawn (#1234): the dot its threads run to, beside its bright middle. What waits
          // has one too, in grey, so that the four belong together; an empty count has only a dim dot.
          counts:shown('.desk-metric').map(node=>{
            const canvas = node.querySelector('canvas')!, scale = canvas.width/canvas.getBoundingClientRect().width;
            const [r,g,b,a] = canvas.getContext('2d')!.getImageData(Math.round(canvas.width*193/220+2.6*scale),Math.round(canvas.height/2),1,1).data;
            const tone = paint(getComputedStyle(node).getPropertyValue('--tone'));
            return {name:'count '+node.textContent,active:node.querySelector('strong')!.textContent!=='0',lit:a!>=200,own:a!<200||[r,g,b].every((part,index)=>Math.abs(part!-tone[index]!)<=16)};}),
          marks:shown('.now-board h2').map(node=>{const mark = getComputedStyle(node,'::before'), section = node.closest('section')!;
            return {name:'mark '+node.textContent,active:section.id!=='now-queued'&&!!section.querySelector('tbody tr,.now-since-item'),...light(mark,mark.backgroundColor)};}),
          // On a phone the open page has a plain grey box in place of a light. The brightest spot the light can give: the first colour of the gradient over what is below it.
          menu:shown('.desk-rail nav .desk-nav').map(node=>{
            const style = getComputedStyle(node), glow = first(style.backgroundImage);
            const below = luminance(paint(getComputedStyle(node.closest('.desk-rail')!).backgroundColor,style.backgroundColor,glow??'transparent'));
            return {name:'menu '+node.textContent,active:node.getAttribute('aria-current')==='page',lit:!!glow||paint(style.backgroundColor)[3]!>0,own:true,ratio:(luminance(paint(style.color))+.05)/(below+.05)};
          }),
        };
      },tones);
      const parts = [...seen.chips,...seen.counts,...seen.marks,...seen.menu], where = state+' at '+width+' px';
      assert.deepEqual(parts.filter(part=>part.lit!==part.active).map(part=>part.name),[],where+': exactly the active parts glow');
      assert.deepEqual(parts.filter(part=>!part.own).map(part=>part.name),[],where+': each in its own colour');
      assert.ok(seen.menu.every(item=>item.ratio>=4.5),where+': the menu keeps at least 4.5:1 contrast: '+JSON.stringify(seen.menu));
      for (const group of state==='busy' ? [seen.chips,seen.marks] : [seen.counts,seen.marks]) assert.ok(group.some(part=>!part.active),where+': shows a part at rest');
      if (state==='busy') for (const group of [seen.chips,seen.counts,seen.marks]) assert.ok(group.some(part=>part.active),where+': shows an active part');
      if (width===1440) await shot(page,state+'-small-lights');
    } finally {await page.close();}
  }
});

test('ways out read the same everywhere: listed with their reasons, the primary first, and where to answer them',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [360,390,430,1016]) for (const state of ['busy','repair-cap','approval','question'] as const) {
    const page = await open(state,{width});
    try {
      await tab(page,'Needs you');
      const requests = await page.locator('.desk-case').count();
      assert.equal(await overflow(page),0);
      if (state==='busy' && width===390) await shot(page,'needs-phone');
      for (let index=0;index<requests;index++) {
        await openNeed(page,page.locator('.desk-case').nth(index));
        const list = page.locator('.desk-ticket-owner .answer-in-chat').first();
        assert.match(await list.innerText(),/(Answer in your superagent chat(: .+)?|No superagent chat connected( for .+)?\. .+, then answer there)\.(\s+Or do it without a chat, .+: crucible (?:retry|recheck) --intake .+)?(\s+((Write for example .+: .+|Begin your answer with .+:)\. )?It waits until you answer; other work goes on\.)?$/);
        const items = list.locator('.need-options li');
        if (await items.count()) assert.match(await list.locator('.need-choices').innerText(),/suggested answers?/i,'the list says that these are suggested answers');
        assert.ok(await list.locator('.need-options li.primary').count()<=1,'at most one primary');
        if (await list.locator('.need-options li.primary').count())
          assert.equal(await items.first().getAttribute('class'),'primary','the primary comes first');
        assert.equal(await page.locator('#sheet :is(.action-bar,.more-menu)').count(),0,'no action buttons');
        assert.equal(await overflow(page),0);
        await page.keyboard.press('Escape');
      }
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
  assert.match(await card.locator('.split-line').innerText(),/^1 goal · 3 tickets · 3 of 3 delivered/);
  assert.match(await card.locator('.split-more').evaluate(node=>node.textContent??''),/Route: grill-with-docs, then architecture/);
  const steps = (await card.locator('.desk-step-line > strong').allInnerTexts()).map(text=>text.split('\n')[0]!.split(' (')[0]);
  assert.deepEqual(steps,['Planning','Tickets filed','Tickets','Final review']);
  // The whole goal lists planning's choices and every ticket's, hard to undo first; a ticket lists its own, and none shows no heading.
  const chosen = card.locator('.chosen li');
  assert.deepEqual((await chosen.allInnerTexts()).map(text=>text.replace(/\s+/g,' ')),[
    'Budgets are saved as a CSV file with the columns category and amount Hard to undo Instead of: A JSON file',
    'A new month starts with its full budget Instead of: Carry what is left over into the next month',
    'An invalid budgets file stops the report with exit code 1 Instead of: Print the report without budgets']);
  const tickets = card.locator('.desk-request-tickets li');
  assert.deepEqual(await tickets.locator('.order').allInnerTexts(),['runs first','after #20','after #21']);
  await tickets.first().getByRole('button').click();
  assert.equal(await chosen.count(),0);
  assert.equal(await card.locator('.chosen-none').innerText(),'Chosen for you: no choices were recorded for this ticket. The whole goal lists some.');
  await card.getByRole('tab',{name:'Evidence'}).click();
  assert.match(await card.locator('.story-item').innerText(),/Passed: the module and the agreed documents are in place/);
  assert.equal(await card.locator('.acceptance li.met').count(),2);
  await card.getByRole('button',{name:'Open the whole goal'}).click();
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

test('a delivered request without choices made for the owner says so',async t=>{
  if (skip()) return t.skip(skip() as string);
  const said = async (change:(goal:GoalView)=>void)=>{
    const snapshot = structuredClone(states['multi-done']!), goal = snapshot.history.find(({id})=>id==='m2')!;
    delete goal.choices;
    for(const outcome of goal.outcomes)delete outcome.choices;
    change(goal);
    const page = await open('multi-done',{snapshot,path:'#detail=m2',width:390,mobile:true});
    try {
      await page.locator('#desk-detail .desk-lanes').waitFor();
      assert.equal(await page.locator('.chosen').count(),0);
      assert.equal(await overflow(page),0);
      return await page.locator('.chosen-none').allInnerTexts();
    } finally {await page.close();}
  };
  assert.deepEqual(await said(()=>{}),['Chosen for you: no choices were recorded.']);
  assert.deepEqual(await said(goal=>{goal.outcomes[0]!.pipeline[0]!.hosted={runner:'Claude cloud'};}),
    ['Chosen for you: no choices were recorded. A Developer that works in the cloud can’t report any yet.']);
  // While the work runs, its Developers have not reported yet.
  assert.deepEqual(await said(goal=>{goal.state='running';}),[]);
});

test('every pipeline step and the repair badge explain themselves, and the page has a legend',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy');
  // A ticket links to the whole request and its dependency order.
  await tab(page,'Now');
  await page.locator('#now-running .desk-ticket',{hasText:'Monthly budgets per category'}).click();
  await page.getByRole('button',{name:'Open the whole goal'}).click();
  const body = page.locator('#sheet-body');
  await body.locator('article').first().waitFor();
  const titles = await body.locator('.desk-step').evaluateAll(items=>items.map(item=>item.getAttribute('title')??''));
  assert.ok(titles.length>=4 && titles.every(title=>title.trim().length>20),'each step has a plain explanation on hover');
  const queued = body.locator('.desk-request-tickets li',{hasText:'Combine'});
  if (await queued.count()) assert.match(await queued.innerText(),/Waiting for/);
  await page.keyboard.press('Escape');
  await page.locator('#help > summary').click();
  assert.match(await page.locator('#help .help-panel').innerText(),
    /Now shows what needs you, what's running, what's next and what was delivered in the last 24 hours\.[\s\S]*Repair[\s\S]*Final review[\s\S]*Acceptance[\s\S]*Technical log \(Temporal\)/);
  await page.close();
});

test('a project shows its graph and its details, and nothing to start or change: that goes through the superagent chat',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('idle');
  await tab(page,'Projects');
  const content = page.locator('.desk-content'), projects = page.getByRole('navigation',{name:'Projects'});
  for (const id of ['fixture-toolkit','rust-workbench']) {
    await projects.getByRole('button',{name:new RegExp('^\\S*\\s*'+id)}).click();
    await projects.locator('[aria-current=page]',{hasText:id}).waitFor();
    assert.equal(await content.getByRole('region',{name:'Project graph',exact:true}).count(),1);
    assert.equal(await content.getByRole('link',{name:'Project details'}).getAttribute('href'),'/project?project='+id);
    assert.equal(await content.getByRole('button',{name:/Start work|Open Orchestrator|Archive/}).count(),0);
  }
  await shot(page,'project-menu');
  await page.close();
});

test('an invariant rejection reads plainly, and a slow or flaky delivery shows its check time against the budget with the trend',async t=>{
  if (skip()) return t.skip(skip() as string);
  let page = await open('repair');
  const body = await detail(page,'Summary statistics');
  await body.getByRole('tab',{name:'Evidence'}).click();
  assert.match(await body.locator('.story-item.failed').innerText(),/Rejected by Crucible: architecture invariant 1 violated/,'a Verifier pass the Factory overruled reads as the rejection');
  assert.match(await body.locator('.invariants').innerText(),/Architecture invariants[\s\S]*Invariant 1\s+violated[\s\S]*Invariant 6\s+held/i);
  await body.locator('details.invariant > summary').first().click();
  assert.match(await body.locator('.invariant-body').first().innerText(),/Evidence: src\/summary\.js:42[\s\S]*invariant text this review received was not retained/);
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
  const body = await detail(page,/./,'Needs you');
  const item = page.locator('.desk-ticket-owner');
  assert.deepEqual(await item.locator('.need-options li.primary strong').allInnerTexts(),['Re-plan'],'the same rule six times: re-plan, not another run');
  assert.equal(await item.locator('.need-findings li').count(),2);
  const card = body.locator('article').first();
  await card.getByRole('tab',{name:'Evidence'}).click();
  const banner = card.locator('.desk-evidence');
  assert.match(await banner.innerText(),/^Blocked after 5 repair rounds: all 6 reviews found the same rule broken, Invariant 3 \(Availability controls every decision\)\. Last finding: registry_capture\.py:292 emits returned=false/);
  assert.match(await banner.innerText(),/Before it runs again: Amend the accepted requirement/);
  const reviews = card.locator('details.review');
  assert.equal(await reviews.count(),6);
  const heads = await reviews.locator(':scope > summary').allInnerTexts();
  heads.forEach((text,index)=>assert.match(text,new RegExp('^✕\\s*Review '+(index+1)+'\\s+rejected\\s+\\d\\d:\\d\\d')));
  assert.match(heads[1]!,/Repair 1.5 min · review.3 min/);
  assert.match(heads[5]!,/revalidating a legacy receipt still backdates/);
  assert.match(await card.locator('.repeated').innerText(),/Same invariant rejected 6 times in a row: Invariant 3: Availability controls every decision/);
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
  assert.match(await reviews.nth(5).innerText(),/Rejected for: Invariant 3: Availability controls every decision[\s\S]*Evidence: registry_capture\.py:292/);
  assert.match(await card.locator('.acceptance .who').first().innerText(),/^ACCEPTANCE AS OF THE LAST REVIEW \(\d\d:\d\d\)$/i);
  assert.match(await card.locator('.invariants .who').innerText(),/AS OF THE LAST REVIEW/i);
  await shot(page,'repair-cap');
  await page.close();
});

test('how long a split request has been going counts on while its page is open (P64)',async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot = structuredClone(states['split-blocked']!);
  for (const goal of [...snapshot.needsYou,...snapshot.running,...snapshot.history]) delete goal.endedAt;
  const page = await open('split-blocked',{snapshot});
  try {
    const body = await detail(page,/./,'Needs you');
    await body.getByRole('button',{name:'Open the whole goal'}).click();
    const line = body.locator('article .split-line');
    const before = await line.innerText();
    assert.match(before,/ · for\s\d/);
    await page.clock.fastForward(2*3600_000);
    await page.waitForFunction(before=>document.querySelector('article .split-line')?.textContent!==before,before);
    assert.match(await line.innerText(),/ · for\s\d+ h/);
  } finally {await page.close();}
});

test('a blocked ticket and the tickets that only wait for it read differently, and each ticket names what it waits for',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-blocked');
  await tab(page,'Needs you');
  assert.equal(await page.locator('.desk-nav .desk-count').innerText(),'1','one root cause, not three');
  assert.equal(await page.locator('.desk-case').count(),1);
  const body = await detail(page,/./,'Needs you');
  assert.match(await body.locator('.need-options li',{hasText:'Runs #31 again'}).innerText(),
    /Runs #31 again unchanged\. The same rule was broken 6 times in a row\. Once it is delivered, the new request offers to go on with the tickets that wait for it\.$/);
  await body.getByRole('button',{name:'Open the whole goal'}).click();
  const card = body.locator('article');
  await card.getByRole('tab',{name:'Evidence'}).click();
  assert.match(await card.locator('.desk-evidence-result').first().innerText(),/Blocked at #31 \(no repairs left, Invariant 3\)\. #33 and #34 did not start\./);
  assert.match(await card.locator('.split-line').innerText(),/1 goal · 5 tickets · 2 of 5 delivered · 1 needs you · 2 not started/);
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

test('waiting on a running prerequisite, on something outside Crucible and on a stopped ticket are three different states',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-partly');
  const body = await detail(page,'Deliver the Stage 2 data path');
  await body.getByRole('button',{name:'Open the whole goal'}).click();
  const rows = body.locator('article .desk-request-tickets li');
  assert.match(await rows.nth(1).locator('.desk-chip').first().innerText(),/Repairing/);
  assert.match(await rows.nth(3).locator('.desk-chip').first().innerText(),/Queued/);
  assert.match(await rows.nth(3).locator('p.muted').innerText(),/^Waiting for #31 Registry adapter/);
  await page.keyboard.press('Escape');
  const external = page.locator('[data-desk-row]',{hasText:'Validated dataset from the owner capture'});
  assert.match(await external.locator('.desk-chip').innerText(),/Needs you/);
  assert.match(await external.locator('.desk-row-wants').innerText(),/waiting for the owner's capture/i);
  assert.doesNotMatch(await external.locator('.desk-chip').innerText(),/Queued|Not started|Blocked/);
  await shot(page,'split-partly');
  await page.close();
  const blocked = await open('split-blocked');
  const blockedBody = await detail(blocked,/./,'Needs you');
  await blockedBody.getByRole('button',{name:'Open the whole goal'}).click();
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

test('Back, Forward and reload show the page that was on screen, also with a ticket open',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:1440});
  const title = () => page.locator('.desk-content h1:visible, #superagent-title:visible').first().innerText();
  const shows = async (name:string) => {
    await page.waitForFunction(name=>document.querySelector('.desk-content h1')?.textContent===name,name);
    assert.equal(await title(),name);
  };
  const way = () => page.locator('#sheet-close').innerText();
  const reload = async () => {await page.reload();await page.locator('#boot').waitFor({state:'hidden'});};
  try {
    for (const name of ['History','Projects','Drafts'] as const) await tab(page,name);
    await page.goBack();await shows('Projects');
    await page.goBack();await shows('History');
    await page.goForward();await shows('Projects');
    await page.goForward();await shows('Drafts');
    for (const name of ['Needs you','History','Drafts','Now'] as const) {
      await tab(page,name);
      await reload();await shows(name);
    }
    // A ticket opened on History: reload, Back and Forward keep both, and the way back names the page.
    await tab(page,'History');
    await page.locator('.desk-ticket').first().click();
    await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
    await reload();
    await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
    assert.equal(await way(),'‹ History');
    await page.goBack();await page.locator('#sheet').waitFor({state:'hidden'});await shows('History');
    await page.goForward();await page.locator('#sheet:not([hidden])').waitFor();
    assert.equal(await way(),'‹ History');
    // Another menu entry leaves the ticket; Back returns through the pages to the ticket over History.
    await tab(page,'Projects');
    await tab(page,'Drafts');
    await page.goBack();await shows('Projects');
    await page.goBack();await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
    assert.equal(await way(),'‹ History');
    await page.goBack();await page.locator('#sheet').waitFor({state:'hidden'});await shows('History');
    // A skip to the content changes no address, so the open ticket stays.
    await page.locator('.desk-ticket').first().click();
    await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
    const address = page.url();
    await page.locator('.skip').focus();
    await page.keyboard.press('Enter');
    assert.equal(page.url(),address);
    assert.ok(await page.locator('#sheet').isVisible(),'the ticket stays open');
    assert.ok(await page.evaluate(()=>!!document.activeElement?.closest('#sheet')),'the keyboard is in the ticket');
    // The old hash addresses still name their page.
    await page.goto(base+'/#drafts');await shows('Drafts');
  } finally {await page.close();}
});

for (const [path,heading] of [['/usage?project=fixture-toolkit','Usage'],['/#history','History']] as const)
test('signing in again returns to '+heading,async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('busy',{width:1440,path});
  try {
    await page.route('**/api/dashboard',route=>route.fulfill({status:401,json:{signedOut:true,problem:'Open the dashboard',canonicalOrigin:base,originConfigured:false,remote:false,tailscale:false,tailscaleLogin:false}}));
    await page.clock.fastForward(2500);
    await page.locator('#signedout').waitFor();
    await page.unroute('**/api/dashboard');
    await signIn(page);
    await page.getByRole('heading',{name:heading,level:1,exact:true}).waitFor();
    assert.equal(new URL(page.url()).pathname+new URL(page.url()).search,path.replace('/#history','/'));
  } finally {await page.close();}
});

test('the status filter of History stays across pages and hides nothing on Drafts, whose questions follow its filters',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('question',{width:1440,path:'/#history'});
  try {
    const status = page.getByLabel('Filter by status'), rows = page.locator('[data-desk-row]');
    await status.selectOption('Delivered');
    const delivered = await rows.count();
    await tab(page,'Drafts');
    assert.ok(await rows.count()>0,'Drafts has no status filter, so none applies');
    const questions = page.locator('.desk-questions');
    assert.ok(await questions.isVisible());
    await page.getByRole('searchbox',{name:'Search drafts'}).fill('nothing matches this');
    assert.equal(await rows.count(),0);
    assert.equal(await questions.isVisible(),false,'no question is listed for tickets the search hides');
    await page.getByRole('searchbox',{name:'Search drafts'}).fill('');
    assert.ok(await questions.isVisible());
    for (const name of ['Now','Needs you','Projects','History'] as const) await tab(page,name);
    assert.equal(await status.inputValue(),'Delivered');
    await page.reload();await page.locator('#boot').waitFor({state:'hidden'});
    assert.equal(await status.inputValue(),'Delivered');
    assert.equal(await rows.count(),delivered);
  } finally {await page.close();}
});

test('on a phone the sort box of History is wide enough for every order and its arrow, also in a wide font',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [320,390]) {
    const page = await open('busy',{width,mobile:true,path:'/#history'});
    try {
      for (const font of ['','monospace']) {
        if (font) await page.locator('.desk-sort-select').evaluate((select,font)=>{(select as HTMLElement).style.fontFamily=font;(select as HTMLElement).style.letterSpacing='1px';},font);
        const short = await page.locator('.desk-sort-select').evaluate(select=>{
          const free = select.cloneNode(true) as HTMLSelectElement;
          free.style.width = 'max-content';free.style.position = 'absolute';free.style.visibility = 'hidden';
          select.parentElement!.append(free);
          const missing = free.getBoundingClientRect().width-select.getBoundingClientRect().width;
          free.remove();
          return missing;
        });
        assert.ok(short<=1,width+' px: the box is '+short+' px too narrow');
        assert.equal(await overflow(page),0);
      }
      // Beside it, the filters show what is chosen in full.
      for (const name of ['Filter by project','Filter by status']) {
        const short = await page.getByLabel(name).evaluate(element=>{
          const select = element as HTMLSelectElement, free = select.cloneNode() as HTMLSelectElement;
          free.append(select.selectedOptions[0]!.cloneNode(true));
          free.style.width = 'max-content';free.style.position = 'absolute';free.style.visibility = 'hidden';
          select.parentElement!.append(free);
          const missing = free.getBoundingClientRect().width-select.getBoundingClientRect().width;
          free.remove();
          return missing;
        });
        assert.ok(short<=1,width+' px: '+name+' is '+short+' px too narrow');
      }
    } finally {await page.close();}
  }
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
        .filter(item=>parseFloat(getComputedStyle(item).fontSize)<11).map(item=>item.textContent?.trim()));
      assert.deepEqual(smallText,[],`${state} ${name} at ${width} px has body text below 11 px`);
    }
    const first = page.locator('.desk-request-open').first();
    if (await first.count()) {
      await first.click();
      await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
      assert.equal(await overflow(page),0,`${state} detail at ${width} px overflows`);
      await page.keyboard.press('Escape');
    }
    if (state==='split-partly') {
      await tab(page,'Now');
      await page.locator('#now-running .desk-ticket',{hasText:'Deliver the Stage 2 data path'}).click();
      await page.locator('#sheet-body').getByRole('button',{name:'Open the whole goal'}).click();
      const summarySize = await page.locator('#sheet-body .split-line').evaluate(node=>parseFloat(getComputedStyle(node).fontSize));
      assert.ok(summarySize>=14,`split-request summary at ${width} px has body text at ${summarySize} px`);
      const text = await page.locator('#sheet-body article').innerText();
      assert.equal(text.split('Developer repairing (repair 1)').length-1,1,'the repairing ticket says so once');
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
    assert.doesNotMatch(await page.locator('#warnings').innerText(),/crucible dashboard prints/);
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

test('a page first opened at 127.0.0.1 moves to the owner origin, where the session works, and a page without a session says how to sign in (#53)',async t=>{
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
  await offersInChat(await openNeed(page,page.locator('.desk-case',{hasText:'Show entry count'})),'Proceed');
  await page.close();

  // A browser with no owner session: readable, and it says how to sign in.
  const bare = await browser!.newPage({viewport:{width:1200,height:900}});
  await bare.goto(base+'/');
  await tab(bare,'Needs you');
  const note = bare.locator('#readonly');
  await note.waitFor();
  assert.match(await note.innerText(),/not signed in/i);
  assert.match(await note.innerText(),/run crucible dashboard and open/);
  assert.doesNotMatch(await note.innerText(),/null/);
  await bare.locator('#desktop .desk-heading').first().waitFor();
  await bare.close();
});

test('a poll that finds no session shows the sign-in text without placeholders, at the origin the session lives on',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('question',{width:1200});
  await tab(page,'Needs you');
  await page.context().clearCookies();
  await page.evaluate(()=>localStorage.clear());
  await page.route('**/api/dashboard',route=>route.fulfill({status:401,json:{signedOut:true,problem:'Open the dashboard',canonicalOrigin:base,originConfigured:false,remote:false,tailscale:false,tailscaleLogin:false}}));
  await page.clock.fastForward(2500);
  const box = page.locator('#signedout');
  await box.waitFor();
  const text = await box.innerText();
  assert.doesNotMatch(text,/null|undefined/);
  assert.match(text,/run crucible dashboard and open/);
  await page.close();
});

// Shift left (#974, #980): the portal walk asks "what was delivered, what failed and what was decided for you since you last looked?".
// The answer sits right below Needs you, from this browser's own last look, and reading it changes nothing.
for (const width of [1440,390]) test(`Since you last looked, below Needs you, says what was delivered, failed and decided for you, at ${width}px`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const ago = (minutes:number) => new Date(now-minutes*60_000).toISOString();
  const snapshot = structuredClone(states.blocked!);
  snapshot.at = ago(0);
  snapshot.superagent = {detectorHeartbeat:null,registrations:[],schedules:[],events:[],answers:[],log:[
    {id:2,time:ago(10),superagent:'lookout',event:null,action:'act as owner',decision:'crucible pause b1',reason:'Project fixture-toolkit',result:'ok',authority:'owner'},
    {id:1,time:ago(300),superagent:'lookout',event:null,action:'act as owner',decision:'crucible resume h3',reason:'Project fixture-toolkit',result:'ok',authority:'owner'}]};
  const page = await open('blocked',{width,snapshot});
  const writes:string[] = [];
  page.on('request',request=>{if (request.method()!=='GET') writes.push(request.method()+' '+request.url());});
  try {
    const feed = page.getByRole('region',{name:'Since you last looked',exact:true});
    // A first look from this browser covers the last 24 hours.
    await feed.getByText(/^First look from this browser: the last 24 hours/).waitFor();
    // A reload is the same first visit: it keeps the last 24 hours.
    await page.waitForFunction(()=>localStorage.getItem('hf-last-looked'));
    await page.reload();
    await feed.getByText(/^First look from this browser: the last 24 hours/).waitFor();
    // This browser last looked two hours ago (a new visit in this tab): only what happened since.
    await page.evaluate(time=>{localStorage.setItem('hf-last-looked',time);sessionStorage.removeItem('hf-looked-since');},ago(120));
    await page.reload();
    await feed.locator('.now-since-item').first().waitFor();
    const order = await page.evaluate(()=>{
      const [needs,since,running] = ['now-needs','now-since','now-running'].map(id=>document.getElementById(id)) as HTMLElement[];
      return [needs!.compareDocumentPosition(since!),since!.compareDocumentPosition(running!)].map(value=>!!(value&Node.DOCUMENT_POSITION_FOLLOWING));
    });
    assert.deepEqual(order,[true,true],'the feed sits directly below Needs you');
    assert.match(await feed.locator('.now-since-when').innerText(),/1 delivered · 1 waiting for you · 1 decided for you/);
    const items = feed.locator('.now-since-item');
    assert.deepEqual(await items.evaluateAll(nodes=>nodes.map(node=>(node as HTMLElement).dataset.sinceKind)),['decided','yours','delivered']);
    const [decided,failed,delivered] = [items.nth(0),items.nth(1),items.nth(2)];
    assert.match(await decided.innerText(),/Decided for you[\s\S]*crucible pause b1[\s\S]*for you by lookout/);
    assert.match(await decided.getByRole('link',{name:'crucible pause b1'}).getAttribute('href')??'',/^\/superagent\?decision=2$/);
    assert.match(await failed.innerText(),/Needs you[\s\S]*#18 Add --format json to the report/);
    assert.match(await delivered.innerText(),/Delivered[\s\S]*#16 Add --quiet option to suppress skipped-row warnings/);
    assert.doesNotMatch(await feed.innerText(),/Median expense|crucible resume h3/,'what was seen before the last look stays out');
    // An item opens what it is about; nothing in the feed changes the Factory.
    await failed.getByRole('button',{name:/Add --format json to the report/}).click();
    await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await overflow(page),0);
    await shot(page,'since-last-looked-'+width);
    // A reload, like Back from the action log, is the same visit; coming back from another tab or app is the next look.
    await page.reload();
    await feed.locator('.now-since-item[data-since-kind="decided"]').waitFor();
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await feed.getByText('Nothing new since you last looked.',{exact:true}).waitFor();
    assert.deepEqual(writes,[]);
  } finally {await page.close();}
});

test('an older run that a later one delivered is quiet in History and opens the newer run, on a phone and a desktop',async t=>{
  if (skip()) return t.skip(skip() as string);
  for (const width of [390,1440]) {
    const snapshot = structuredClone(states.busy)!, [newer,older] = snapshot.history;
    assert.ok(newer&&older);
    const again = {id:newer.id,at:new Date(now-3600_000).toISOString()};
    Object.assign(older,{runAgain:again,result:'blocked',state:'blocked'});
    for (const outcome of older.outcomes) Object.assign(outcome,{runAgain:again,state:'blocked',phase:'blocked'});
    const page = await open('busy',{width,snapshot});
    try {
      await tab(page,'History');
      const row = page.locator(`[data-desk-row^="${older.id}/"]`).first();
      assert.equal((await row.locator('.desk-cell-status').textContent())?.trim(),'Run again');
      assert.equal(await overflow(page),0);
      await row.getByRole('button',{name:/^Run again, delivered .*\d\d:\d\d$/}).click();
      await page.locator('#desk-detail').waitFor();
      assert.equal(await page.locator('#desk-detail').getByRole('button',{name:'Open the newer run'}).count(),0,'this is the newer run');
      await page.goBack();
      await row.locator('.desk-ticket').click();
      await page.locator('#desk-detail').getByRole('button',{name:'Open the newer run'}).click();
      await page.locator('#desk-detail').getByRole('button',{name:'Open the newer run'}).waitFor({state:'detached'});
    } finally {await page.close();}
  }
});
