import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {dashboardView} from '../src/dashboard/dashboard-model.ts';
import {writeFileSync} from 'node:fs';
import {detail,fixture,now,offersInChat,open,overflow,shot,skip,states,tab} from './dashboard-browser-fixture.ts';

for (const width of [390,1440]) test(`Continue dependent tickets is listed for the superagent chat at ${width}px`,async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot=structuredClone(states.idle!);
  const delivered=snapshot.history[0]!;
  Object.assign(delivered,{title:'Count rows',needsYou:true,dependentContinuation:{id:'fixture-offer',count:2,
    source:{id:'original-goal',title:'Publish reports'},tickets:[{label:'#32',title:'Show the count on the panel'},
      {label:'#33',title:'Add the count to the export'}]},actions:['continue-dependants'],needs:[{
    kind:'dependent-continuation',attention:true,summary:'Count rows was delivered. Two dependent tickets are ready to continue.',
    suggestions:[{label:'Continue 2 dependent tickets',action:'continue-dependants',primary:true}],
  }]});
  snapshot.needsYou=[delivered];
  const page=await open('idle',{width,snapshot});
  try {
    await tab(page,'Needs you');
    await offersInChat(page.locator('.desk-case').first(),'Continue 2 dependent tickets');
    assert.equal(await overflow(page),0);
  } finally {await page.close();}
});

for (const [state,action] of [['sibling-recheck','Re-check'],['sibling-approval','Approve']] as const) {
  test(`round 2: ${action} is listed on its unlabelled ticket only`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const page = await open(state,{width:1440});
    const detail = page.locator('#desk-detail');
    try {
      await tab(page,'Now');
      // Work in progress names the goal; its one live ticket is the unlabelled sibling (#974).
      await page.locator('#now-running .desk-ticket').click();
      await detail.waitFor();
      assert.equal(await detail.locator('.need-options li',{hasText:action}).count(),0);
      await detail.getByRole('button',{name:'Open the whole goal'}).click();
      if (state==='sibling-approval') assert.match(await detail.locator('.approval').innerText(),/on Pin the uv bootstrap/);
      else await offersInChat(detail,action);
    } finally {await page.close();}
  });
}

for (const state of ['phone-hold','phone-hold-after-replan'] as const) {
  test(`phone Needs you labels and opens the ticket that Re-check targets (${state})`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const page = await open(state,{width:390});
    try {
      await tab(page,'Needs you');
      const item = page.locator('.desk-case');
      const row = item;
      assert.doesNotMatch(await item.innerText(),/#42/);
      assert.equal(await row.getByRole('heading',{level:3}).innerText(),'Enforce provider-wide capture limits');
      await row.getByRole('button',{name:/^View (ticket|goal)$/}).click();
      assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('ticket'),'capture');
      assert.doesNotMatch(await page.locator('#sheet-title').innerText(),/#42/);
      await offersInChat(page.locator('#sheet'),'Re-check');
    } finally {await page.close();}
  });
}

test('phone Needs you keeps two unlabelled holds of the same kind separate',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('two-holds',{width:390});
  try {
    await tab(page,'Needs you');
    const items = page.locator('.desk-case');
    assert.equal(await items.count(),2);
    for (const item of await items.all()) await offersInChat(item,'Re-check');
  } finally {await page.close();}
});

test('phone lists Open terminal on the split ticket card and sheet',async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot = structuredClone(states['sibling-approval']!);
  const goal = snapshot.needsYou[0]!, outcome = goal.outcomes[0]!;
  delete goal.needs;
  delete goal.approval;
  delete outcome.approval;
  delete outcome.need;
  outcome.step = 'Developer waiting at a terminal prompt';
  goal.need = {kind:'approval',outcome:outcome.key,summary:'Answer the prompt in the terminal.',
    suggestions:[{label:'Open terminal',action:'open',primary:true}]};
  const page = await open('sibling-approval',{width:390,snapshot});
  try {
    await tab(page,'Needs you');
    const card = page.locator('.desk-case');
    await offersInChat(card,'Open terminal');
    await card.locator('.desk-case-title button').click();
    await offersInChat(page.locator('#sheet-body'),'Open terminal');
  } finally {await page.close();}
});

for (const width of [390,1440]) {
  test(`a triaged check hold shows the failure and Re-check at ${width}px`,async t=>{
    if(skip())return t.skip(skip() as string);
    const snapshot=structuredClone(states['phone-hold']!);
    const hold=snapshot.needsYou[0]!.need!;
    hold.summary='The Orchestrator asks: Can you restore the lint tool?';
    hold.recheckReason='Required check lint failed in a clean checkout (exit code 1). Last output: fixture-lint: command not found. Install the tool or correct the check command, then choose Re-check.';
    const page=await open('phone-hold',{width,snapshot});
    try{
      await tab(page,'Needs you');
      const reason=page.getByText(hold.recheckReason,{exact:true}).first();
      await reason.waitFor({timeout:5000});
      const excess=await overflow(page);
      if(excess){
        const detail=await page.evaluate(()=>({scrollX,innerWidth,clientWidth:document.documentElement.clientWidth,
          wide:[...document.querySelectorAll('body *')].map(node=>({node,rect:node.getBoundingClientRect()})).filter(({node,rect})=>
            rect.right+scrollX>document.documentElement.clientWidth+.5||rect.left+scrollX+node.scrollWidth>document.documentElement.clientWidth+.5)
            .slice(0,16).map(({node,rect})=>[node.tagName,node.id,node.getAttribute('class'),rect.right,node.clientWidth,node.scrollWidth,getComputedStyle(node).overflowX])}));
        assert.fail(JSON.stringify({excess,detail}));
      }
      await offersInChat(page.locator('.desk-case').first(),'Re-check');
    } finally {await page.close();}
  });

  test(`Re-check and a question on one ticket keep their own cards at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const snapshot = structuredClone(states['phone-hold-after-replan']!);
    const goal = snapshot.needsYou[0]!, outcome = goal.outcomes[0]!;
    const recheck = goal.need!;
    goal.question = 'Which format?';
    goal.actions.push('reply');
    goal.needs = [recheck,{id:'format',kind:'question',outcome:outcome.key,question:goal.question,
      summary:goal.question,suggestions:[{label:'Answer',action:'answer'}]}];
    const page = await open('phone-hold-after-replan',{width,snapshot});
    try {
      await tab(page,'Needs you');
      const cards = page.locator('.desk-case');
      assert.equal(await cards.count(),2);
      assert.ok(await cards.nth(1).getByText('Which format?',{exact:true}).first().isVisible());
      assert.equal(await page.getByRole('textbox').count(),0,'the page takes no reply');
      await cards.first().getByRole('button',{name:/View ticket/}).click();
      const body = page.locator('#sheet-body');
      await offersInChat(body,'Re-check');
      assert.ok(await body.getByText('Which format?',{exact:true}).first().isVisible());
      await page.keyboard.press('Escape');
      const question = goal.needs[1]!;
      question.answered = true;
      question.suggestions = [{label:'Use JSON',action:'reply',text:'JSON'}];
      await page.route('**/api/dashboard',route=>route.fulfill({json:{snapshot,signedIn:'session'}}));
      await page.clock.fastForward(2500);
      await cards.nth(1).getByText(/Use JSON/).first().waitFor({timeout:5000});
      assert.equal(await cards.first().locator('.desk-chip').innerText().then(text=>text.trim().endsWith('Needs you')),true);
      assert.equal(await cards.nth(1).locator('.desk-chip').innerText().then(text=>text.trim().endsWith('Waiting')),true);
    } finally {await page.close();}
  });

  test(`a goal question shows where to answer it when ticket details are unavailable at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const snapshot = structuredClone(states.question!);
    Reflect.deleteProperty(snapshot.needsYou[0]!,'outcomes');
    const page = await open('question',{width,snapshot});
    try {
      await tab(page,'Needs you');
      const card = page.locator('.desk-case').first();
      await card.locator('.desk-case-title button').click();
      await page.locator('#sheet-body .answer-in-chat').first().waitFor({timeout:5000});
      assert.equal(await page.locator('#sheet-body').getByRole('textbox').count(),0);
    } finally {await page.close();}
  });
}

test('phone approval row and chip say Needs you until its current step says Waiting',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('approval',{width:390});
  try {
    await tab(page,'Needs you');
    const row = page.locator('.desk-case');
    assert.match(await row.locator('.desk-chip').innerText(),/Needs you/);
    await row.getByRole('button',{name:/^View (ticket|goal)$/}).click();
    const body = page.locator('#sheet-body');
    assert.match(await body.locator('.desk-chip').first().innerText(),/Needs you/);
    assert.match(await body.locator('[aria-current="step"]').innerText(),/Waiting for you/);
    const snapshot = structuredClone(states.approval!);
    for (const goal of [...snapshot.needsYou,...snapshot.running]) {
      goal.approval!.answered = 'accept';
      goal.outcomes[0]!.approval!.answered = 'accept';
      for (const need of goal.needs??[]) need.answered = true;
    }
    await page.route('**/api/dashboard',route=>route.fulfill({json:{snapshot,signedIn:'session'}}));
    await page.clock.fastForward(2500);
    await page.waitForFunction(()=>document.querySelector('.desk-case .desk-chip')?.textContent?.endsWith('Waiting'));
    assert.match(await body.locator('.desk-chip').first().innerText(),/Waiting/);
    assert.match(await body.locator('[aria-current="step"] .desk-step-line strong').innerText(),/^Waiting/);
  } finally {await page.close();}
});

for (const width of [390,1440]) {
  test(`a running ticket offers no Pause button at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const page = await open('multi',{width});
    try {
      const goal = states.multi!.running.find(item=>item.id==='m1')!;
      const ticket = goal.outcomes[1]!;
      await page.evaluate(key=>{location.hash='detail=m1&ticket='+key;},ticket.key);
      await page.locator('#sheet-body').getByText(ticket.title,{exact:true}).first().waitFor();
      assert.equal(await page.locator('#sheet-body').getByRole('button',{name:/^(Pause|Resume|Cancel)$/}).count(),0);
    } finally {await page.close();}
  });
}

test('phone keeps a removed ticket need as a read-only card of the goal',async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot = structuredClone(states['phone-hold']!);
  const goal = snapshot.needsYou[0]!;
  goal.outcomes = goal.outcomes.filter(item=>item.key!==goal.need!.outcome);
  const page = await open('phone-hold',{width:390,snapshot});
  try {
    await tab(page,'Needs you');
    const card = page.locator('.desk-case');
    assert.equal(await card.count(),1);
    assert.equal(await card.getByRole('heading',{level:3}).innerText(),goal.title);
    assert.ok(await card.getByText('This ticket is no longer in the plan',{exact:true}).isVisible());
    assert.equal(await card.locator('.answer-in-chat').count(),0);
    await card.locator('.desk-case-title button').click();
    const body = page.locator('#sheet-body');
    assert.ok(await body.getByText('This ticket is no longer in the plan',{exact:true}).isVisible());
    assert.equal(await body.getByRole('button').count(),0);
  } finally {await page.close();}
});

for (const width of [390,1440]) {
  test(`Release C dashboard details at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const snapshot = structuredClone(states.blocked!);
    const delivered = structuredClone(states['multi-done']!.history.find(goal=>goal.id==='m2')!);
    const ticket = delivered.outcomes[0]!;
    ticket.codebaseMemoryUsage = {graphCalls:5,shellReads:20,nativeReads:0,graphToShellRatio:0.25};
    snapshot.history.unshift(delivered);
    const warnings = [
      'Automatically restarting the Crucible worker.',
      'Crucible worker restarts are failing: Herdr refused launch.',
      'Crucible worker was stopped on request. To start it, run crucible run --intake b1.',
    ];
    const health = (workerRecovery:string)=>dashboardView([],{...snapshot,
      health:{worker:'down',temporal:'up',workerRecovery,lastWorkerExit:'Last worker exited with code 1.',
        workerLogWarning:'Worker log unavailable.',watcherWarning:'Watcher hooks are disabled.'}}).banners;
    snapshot.banners = health(warnings[0]!);
    snapshot.release = {id:'2026.01.15.2',commit:'3fcb2e4a',activatedAt:'2026-01-15T11:40:00Z',previous:null,changes:[]};
    const page = await open('blocked',{width,snapshot});
    try {
      assert.equal(await page.locator('#state').isVisible(),true);
      assert.match(await page.locator('#state').innerText(),/Release 2026\.01\.15\.2 · stable channel · 3fcb2e4 · activated 11:40/);
      const list = page.locator('#warnings');
      // A stopped worker shows once it has lasted a minute (#958).
      await page.clock.runFor(61_000);
      await page.getByRole('button',{name:'Notifications, 3 warnings',exact:true}).click();
      for (const warning of snapshot.banners) assert.ok(await list.getByText(warning,{exact:false}).isVisible());
      await page.route('**/api/dashboard',route=>route.fulfill({json:{snapshot,signedIn:'session'}}));
      for (const warning of warnings.slice(1)) {
        snapshot.banners = health(warning);
        await page.clock.fastForward(2500);
        // The next poll brings the new worker warning, which shows once it has lasted a minute (#958).
        for (let waited=0;waited<120_000&&!await list.getByText(warning,{exact:false}).isVisible();waited+=5_000)
          await page.clock.runFor(5_000);
        await list.getByText(warning,{exact:false}).waitFor();
      }
      await page.getByRole('dialog',{name:'Notifications'}).getByRole('button',{name:'Close',exact:true}).click();
      await page.evaluate(key=>{location.hash='detail=m2&ticket='+key;},ticket.key);
      const body = page.locator('#sheet-body');
      await body.getByRole('tab',{name:'Evidence'}).click();
      await body.locator('.acceptance li.met').first().waitFor();
      assert.equal(await body.locator('.acceptance li.met').count(),2);
      assert.match(await body.innerText(),/5 graph calls[\s\S]*20 shell reads \(0\.25 per shell read\)/);
    } finally {await page.close();}
  });
}

for (const [width,state,goalId,action] of [[390,'sibling-recheck','t1','Re-check'],[1440,'sibling-approval','a1','Approve']] as const) {
  test(`a stale ticket link cannot reach ${action} at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const page = await open(state,{width});
    const body = page.locator('#sheet-body');
    try {
      await page.evaluate(id=>{location.hash=`detail=${id}&ticket=removed`;},goalId);
      await body.locator(':scope > *').first().waitFor();
      assert.equal(await body.getByRole('button',{name:action,exact:true}).count(),0);
      assert.match(await body.innerText(),/This ticket is no longer active/i);
      assert.equal(await body.getByRole('button').count(),0);
      await page.evaluate(id=>{location.hash=`detail=${id}&ticket=sibling`;},goalId);
      await body.getByText('Unlabelled sibling',{exact:true}).first().waitFor();
      const next = structuredClone(states[state]!);
      for (const goal of [...next.needsYou,...next.running].filter(goal=>goal.id===goalId)) {
        goal.outcomes = goal.outcomes.filter(outcome=>outcome.key!=='sibling');
      }
      await page.route('**/api/dashboard',route=>route.fulfill({json:{snapshot:next,signedIn:'session'}}));
      await page.clock.fastForward(2500);
      await body.getByText(/This ticket is no longer active/i).waitFor();
      assert.equal(await body.getByRole('button').count(),0);
    } finally {await page.close();}
  });
}

test('a phone worker refresh preserves focus and both disclosure states',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop-owner',{width:390,fixedTime:true});
  try {
    const body = await detail(page,/Enforce provider-wide/,'Needs you');
    const rejections = body.locator('.desk-rejection');
    const first = rejections.first().locator('summary');
    await first.click();
    await first.focus();
    assert.equal(await body.locator('.desk-rejection[open]').count(),1);
    const next = structuredClone(states['desktop-owner']!);
    for (const goal of [...next.needsYou,...next.running].filter(goal=>goal.id==='t1')) {
      goal.outcomes[0]!.tail = {role:'Verifier',text:'Worker update during phone hold',at:new Date(now).toISOString()};
    }
    next.banners = [...next.banners,'Fixture phone worker update received'];
    await page.route('**/api/dashboard',route=>route.fulfill({json:{snapshot:next,signedIn:'session'}}));
    await page.clock.fastForward(2500);
    await page.locator('#warnings',{hasText:'Fixture phone worker update received'}).waitFor({state:'attached'});
    assert.equal(await first.evaluate(node=>document.activeElement===node),true);
    assert.equal(await rejections.first().getAttribute('open'),'');
    assert.equal(await rejections.nth(1).getAttribute('open'),null);
  } finally {await page.close();}
});

test('phone hold elapsed time advances without replacing the current step',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop-owner',{width:390,fixedTime:true});
  try {
    const body = await detail(page,/Enforce provider-wide/,'Needs you');
    const time = body.locator('[aria-current=step][data-marker=owner] .desk-step-time');
    const node = await time.elementHandle();
    assert.equal(await time.innerText(),'20 min 00 s');
    await page.clock.setFixedTime(now+2_000);
    await page.clock.runFor(2_000);
    assert.equal(await time.innerText(),'20 min 02 s');
    assert.equal(await time.evaluate((current,previous)=>current===previous,node),true);
  } finally {await page.close();}
});

for (const width of [1440,390]) {
  test(`round 2: expiring on Needs you clears the owner DOM at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const page = await open('desktop-owner',{width});
    const ruling = /Secrets in imported text kept getting through/;
    try {
      await tab(page,'Needs you');
      await page.getByText(ruling).first().waitFor();
      await page.route('**/api/dashboard',route=>route.fulfill({status:401,json:{signedOut:true}}));
      await page.clock.fastForward(2500);
      await page.getByRole('heading',{name:'You are signed out'}).waitFor();
      assert.equal(await page.getByText(ruling).count(),0);
      assert.equal(await page.locator('#desktop').isVisible(),false);
      assert.equal(await page.locator('.desk-case, .row-line, .map-card > *, .map-stage button, #sheet-body > *').count(),0);
    } finally {await page.close();}
  });
}

test('round 2: the page has no Start work form or Pause button',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop',{width:1440});
  try {
    await tab(page,'Now');
    assert.equal(await page.getByRole('button',{name:'Start work',exact:true}).count(),0);
    assert.equal(await page.locator('#start-text').count(),0);
    await page.getByRole('button',{name:/#8 Add --version/}).click();
    const detail = page.locator('#desk-detail');
    await detail.getByRole('tab',{name:'Evidence'}).waitFor();
    assert.equal(await detail.getByRole('button',{name:'Pause',exact:true}).count(),0);
  } finally {await page.close();}
});

test('round 2: a worker update patches its row without replacing its neighbors',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop',{width:1440});
  const rows = page.locator('[data-desk-row]');
  try {
    await tab(page,'Now');
    const before = await rows.elementHandles();
    const buttons = await rows.locator('.desk-ticket').elementHandles();
    const next = structuredClone(states.desktop!);
    const goal = next.running.find(goal=>goal.id==='r1')!;
    goal.outcomes[0]!.tail = {role:'Developer',text:'Said: Submitted candidate b32e706',at:new Date(now).toISOString()};
    writeFileSync(fixture,JSON.stringify(next));
    await page.clock.fastForward(2500);
    await page.getByText('Developer submitted candidate b32e706',{exact:true}).waitFor();
    assert.ok((await Promise.all([...before,...buttons].map(handle=>handle.evaluate(node=>node.isConnected)))).every(Boolean));
  } finally {await page.close();}
});

test('round 2: Needs you keeps the scroll inside an expanded ruling on a worker poll',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop-owner',{width:1280});
  try {
    await page.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button',{name:/^Needs you/}).click();
    await page.getByText('Show the full ruling',{exact:true}).click();
    const ruling = page.locator('.full-rule > div');
    const scroll = await ruling.evaluate(node=>{node.scrollTop=180;return node.scrollTop;});
    assert.ok(scroll>0,'the expanded ruling can scroll');
    const next = structuredClone(states['desktop-owner']!);
    const worker = next.running.find(goal=>goal.id==='t2')!.outcomes[0]!;
    worker.tail = {role:'Developer',text:'Worker update during ruling',at:new Date(now).toISOString()};
    next.banners = [...next.banners,'Fixture worker update received'];
    await page.route('**/api/dashboard',route=>route.fulfill({json:{snapshot:next,signedIn:'session'}}));
    await page.clock.fastForward(2500);
    await page.locator('#warnings',{hasText:'Fixture worker update received'}).waitFor({state:'attached'});
    assert.ok(await ruling.isVisible());
    assert.equal(await ruling.evaluate(node=>node.scrollTop),scroll);
  } finally {await page.close();}
});

test('round 2: rotating Projects keeps one graph, laid out for the new size with its card open',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop',{width:820,path:'/projects?project=fixture-toolkit'});
  const graph = page.getByRole('region',{name:'Project graph',exact:true});
  const outside = () => graph.evaluate(root=>{const view = root.querySelector('.map-stage')!.getBoundingClientRect();
    return [...root.querySelectorAll('.map-request, .map-line')].filter(node=>{const box = node.getBoundingClientRect();return box.left<view.left-1||box.right>view.right+1;}).length;});
  try {
    await graph.locator('.map-ticket').first().waitFor();
    const first = await graph.elementHandle();
    await graph.locator('.map-line').first().click();
    await graph.locator('.map-card').waitFor();
    for (const size of [{width:1440,height:900},{width:390,height:844},{width:820,height:900}]) {
      await page.setViewportSize(size);
      await page.waitForFunction(width=>{const canvas = document.querySelector('.map-stage canvas') as HTMLCanvasElement;
        return canvas.width===canvas.parentElement!.clientWidth*devicePixelRatio&&canvas.parentElement!.clientWidth<=width;},size.width);
      assert.equal(await graph.count(),1);
      assert.equal(await first!.evaluate(node=>node.isConnected),true,'the same graph');
      assert.equal(await graph.locator('.map-card').isVisible(),true);
      await graph.getByRole('button',{name:'Whole project'}).or(graph.locator('.map-stage')).first().waitFor();
      await page.waitForTimeout(700);
      assert.equal(await outside(),0,'nothing is cut off at '+size.width);
    }
  } finally {await page.close();}
});

test('round 2: a three-round phone ticket shows its stopped repairs and ruling pipeline',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop-review',{width:390,height:844,mobile:true});
  try {
    const sheet = await detail(page,/Enforce provider-wide/);
    assert.match(await sheet.innerText(),/Stopped repairing: the same problem came back 3 times\. A proposed ruling is being checked; you may be asked to decide\./);
    assert.equal(await sheet.locator('.desk-chip').first().innerText(),'Ruling review');
    const flow = sheet.getByLabel('Pipeline',{exact:true});
    const names = (marker:string) => flow.locator(`[data-marker="${marker}"] .desk-step-line strong`).allTextContents();
    assert.deepEqual(await flow.getByRole('heading').allTextContents(),['Round 1 · initial attempt','Round 2 · repair 1','Round 3 · repair 2']);
    assert.ok((await names('neutral')).some(name=>name.startsWith('Orchestrator triage')));
    assert.ok((await names('failed')).some(name=>name.startsWith('Checks')));
    assert.ok((await names('unreached')).some(name=>name.startsWith('Waiting for you')));
    const current = flow.locator('[aria-current=step]');
    assert.equal(await current.count(),1);
    assert.equal(await current.getAttribute('data-marker'),'running');
    assert.match(await current.innerText(),/Ruling review/);
    const merged = flow.locator('[data-marker=unreached]',{hasText:'Merged'});
    assert.equal(await merged.evaluate(node=>getComputedStyle(node,'::before').display),'none');
    const failed = flow.locator('[data-marker=failed]');
    assert.ok(await failed.count()>=3);
    assert.equal(await failed.locator('summary').count(),await failed.count());
    for (const reason of await failed.locator('summary').allTextContents()) assert.ok(reason.trim().length>12);
    const connectors = await flow.locator('.desk-step:has(+ .connected)').evaluateAll(nodes=>nodes.map(node=>{
      const sample = document.createElement('span');
      sample.style.color='var(--pipeline-connector)';
      node.append(sample);
      const neutral = getComputedStyle(sample).color;
      sample.remove();
      const line = getComputedStyle(node,'::before');
      return {color:line.backgroundColor,image:line.backgroundImage,neutral};
    }));
    assert.ok(connectors.length>0);
    assert.ok(connectors.every(line=>line.color===line.neutral&&line.image==='none'));
    assert.equal(await overflow(page),0);
    await shot(page,'crucible-phone-three-round-ticket');
  } finally {await page.close();}
});
