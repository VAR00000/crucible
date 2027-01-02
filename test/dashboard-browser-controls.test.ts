import './require-harness.ts';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {dashboardView} from '../src/dashboard/dashboard-model.ts';
import {writeFileSync} from 'node:fs';
import {base,detail,fixture,nextDashboardPoll,now,offersInChat,open,openNeed,overflow,shot,skip,states,tab,use} from './dashboard-browser-fixture.ts';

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
    assert.equal(await overflow(page),0);
    await offersInChat(await openNeed(page,page.locator('.desk-request[data-need=dependent-continuation]')),'Continue 2 dependent tickets');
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
      await openNeed(page,row);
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
    for (const item of await items.all()) {
      await offersInChat(await openNeed(page,item),'Re-check');
      await page.keyboard.press('Escape');
    }
  } finally {await page.close();}
});

test('phone lists Open terminal on the split ticket card and sheet',async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot = structuredClone(states['sibling-approval']!);
  const goal = snapshot.needsYou[0]!, outcome = goal.outcomes[0]!;
  delete goal.approval;
  delete outcome.approval;
  delete outcome.need;
  outcome.step = 'Developer waiting at a terminal prompt';
  goal.need = {kind:'approval',outcome:outcome.key,summary:'Answer the prompt in the terminal.',
    suggestions:[{label:'Open terminal',action:'open',primary:true}]};
  goal.needs = [goal.need];
  const page = await open('sibling-approval',{width:390,snapshot});
  try {
    await tab(page,'Needs you');
    const card = page.locator('.desk-case');
    await offersInChat(await openNeed(page,card),'Open terminal');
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
      const body=await openNeed(page);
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
      await offersInChat(body,'Re-check');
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
      const body = await openNeed(page,cards.first());
      await offersInChat(body,'Re-check');
      assert.ok(await body.getByText('Which format?',{exact:true}).first().isVisible());
      await page.keyboard.press('Escape');
      const question = goal.needs[1]!;
      question.answered = true;
      question.suggestions = [{label:'Use JSON',action:'reply',text:'JSON'}];
      await page.route('**/api/dashboard',route=>route.fulfill({json:{snapshot,signedIn:'session'}}));
      await page.clock.fastForward(2500);
      await cards.nth(1).locator('.desk-request-status',{hasText:'Waiting'}).waitFor({timeout:5000});
      assert.equal(await cards.first().locator('.desk-request-status').innerText(),'Needs you');
      await (await openNeed(page,cards.nth(1))).getByText(/Use JSON/).first().waitFor({timeout:5000});
    } finally {await page.close();}
  });

  test(`a goal question shows where to answer it when ticket details are unavailable at ${width}px`,async t=>{
    if (skip()) return t.skip(skip() as string);
    const snapshot = structuredClone(states.question!);
    Reflect.deleteProperty(snapshot.needsYou[0]!,'outcomes');
    const page = await open('question',{width,snapshot});
    try {
      await tab(page,'Needs you');
      await openNeed(page);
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
    assert.equal(await row.locator('.desk-request-status').innerText(),'Asks for approval');
    const body = await openNeed(page,row), state = page.locator('#sheet-state .desk-chip');
    assert.match(await state.innerText(),/Needs you/);
    assert.match(await body.locator('[aria-current="step"]').innerText(),/Waiting for you/);
    const snapshot = structuredClone(states.approval!);
    for (const goal of [...snapshot.needsYou,...snapshot.running]) {
      goal.approval!.answered = 'accept';
      goal.outcomes[0]!.approval!.answered = 'accept';
      for (const need of goal.needs??[]) need.answered = true;
    }
    await page.route('**/api/dashboard',route=>route.fulfill({json:{snapshot,signedIn:'session'}}));
    await page.clock.fastForward(2500);
    await page.waitForFunction(()=>document.querySelector('.desk-request-status')?.textContent==='Waiting');
    assert.match(await state.innerText(),/Waiting/);
    assert.match(await body.locator('[aria-current="step"] .desk-step-line strong').innerText(),/^Waiting/);
  } finally {await page.close();}
});

test('a ticket page tells an ended run, its findings and its earlier runs apart',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('reruns',{width:1440});
  const sheet = page.locator('#desk-detail');
  const visit = async (state:'reruns'|'contribution'|'blocked',hash:string)=>{
    await page.goto('about:blank');
    use(state);
    await page.goto(new URL('#'+hash,base+'/').href);
    await sheet.waitFor();
  };
  try {
    await visit('reruns','detail=s3-cancel');
    assert.equal(await sheet.locator('.desk-step[data-marker="running"]').count(),0,'a cancelled goal has nothing running');
    assert.equal(await sheet.locator('.desk-detail-meta .live, .desk-detail-meta time').count(),0);
    const last = sheet.locator('.desk-step[aria-current="step"]');
    assert.equal(await last.getAttribute('data-marker'),'stopped');
    assert.equal(await last.locator('.desk-step-time').innerText(),'10 min','its time is how long it ran, and does not grow');
    await visit('reruns','detail=s3');
    await page.locator('#desk-tab-evidence').click();
    // One closed line says how often it was started before; open, it lists each run once, newest first, five at most (#1319).
    const earlier = sheet.locator('.desk-earlier'), runs = earlier.getByRole('list',{name:'Earlier runs'}).getByRole('button');
    assert.match(await earlier.locator('summary').innerText(),/^Started 2 times before\. Last: Cancelled, .*\d\d:\d\d$/);
    assert.equal(await runs.first().isVisible(),false);
    await earlier.locator('summary').click();
    const ended = await runs.allInnerTexts();
    assert.equal(ended.length,2);
    assert.match(ended.join('\n'),/^Cancelled, .*\nBlocked, /);
    const titles = async (state:'contribution'|'blocked',hash:string)=>{
      await visit(state,hash);
      await page.locator('#desk-tab-evidence').click();
      await sheet.locator('.story-item').first().waitFor();
      return sheet.locator('.story-item .callout-title').allTextContents();
    };
    assert.deepEqual(await titles('contribution','detail=b2'),['Findings'],'no repair followed');
    const blocked = await titles('blocked','detail=b1');
    assert.equal(blocked[0],'What the Developer received for the repair:');
    assert.equal(blocked.at(-1),'Findings','the last rejection got no repair');
  } finally {await page.close();}
});

test('a change of data keeps the keyboard focus on every control of an open ticket',async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot = structuredClone(states.busy!);
  const goal = snapshot.running.find(item=>item.outcomes.length>1)!;
  const page = await open('busy',{width:1440,snapshot});
  try {
    let change = 0;
    for (const hash of ['detail='+goal.id,'detail='+goal.id+'&ticket='+goal.outcomes[0]!.key]) {
      await page.evaluate(hash=>{location.hash=hash;},hash);
      await page.locator('#sheet:not([hidden]) #desk-detail').waitFor();
      const controls = page.locator('#sheet-body :is(a[href],button,summary,[tabindex="0"]):visible');
      const count = await controls.count();
      assert.ok(count>1);
      for (let index=0;index<count;index++) {
        const control = controls.nth(index);
        const words = () => page.evaluate(()=>{const at = document.activeElement!;return [at.localName,at.getAttribute('href'),at.id,at.textContent!.replace(/\d+/g,'')].join('|');});
        await control.focus();
        const was = await words(), node = await control.elementHandle();
        for (const outcome of goal.outcomes) outcome.next = 'Change '+(++change);
        writeFileSync(fixture,JSON.stringify(snapshot));
        await nextDashboardPoll(page);
        await page.waitForFunction(node=>!node!.isConnected,node);
        assert.equal(await words(),was);
      }
    }
  } finally {await page.close();}
});

test('folds with a command and earlier CI attempts stay open when the ticket refreshes',async t=>{
  if (skip()) return t.skip(skip() as string);
  const snapshot = structuredClone(states.repair!);
  const goal = snapshot.running.find(item=>item.id==='r2')!;
  const outcome = goal.outcomes[0]!;
  outcome.tail = {role:'Developer',text:'Run the tests',command:'npm test',at:new Date(now).toISOString()};
  outcome.activity = [outcome.tail];
  for (const pipeline of [goal.pipeline,outcome.pipeline])
    pipeline.find(step=>step.name==='Developer')!.earlierCiRuns = [{note:'failed',url:'https://github.com/a/b/actions/runs/1'}];
  const page = await open('repair',{width:1440,snapshot});
  try {
    await page.evaluate(()=>{location.hash='detail=r2';});
    const sheet = page.locator('#desk-detail');
    const command = sheet.locator('.activity-command'), earlier = sheet.locator('details',{has:page.getByText('Earlier CI attempts',{exact:true})});
    await sheet.getByText('Earlier CI attempts',{exact:true}).click();
    await command.locator('summary').click();
    outcome.tail = {...outcome.tail!,text:'Run the tests again'};
    outcome.activity = [outcome.tail];
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    await sheet.locator('.activity-latest',{hasText:'Run the tests again'}).waitFor();
    for (const fold of [command,earlier]) assert.equal(await fold.evaluate(node=>(node as HTMLDetailsElement).open),true);
  } finally {await page.close();}
});

test('on a narrow phone the state of a ticket stands beside its number, not over it',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('split-graph',{width:320,height:640,mobile:true});
  try {
    await page.evaluate(()=>{location.hash='detail=g7';});
    await page.locator('#sheet-state .desk-chip').waitFor();
    const at = await page.evaluate(()=>{
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('#sheet-title')!);
      const text = range.getBoundingClientRect(), box = (selector:string)=>document.querySelector(selector)!.getBoundingClientRect();
      return {back:box('#sheet-close').right,from:text.left,to:text.right,state:box('#sheet-state .desk-chip').left};
    });
    assert.ok(at.from>=at.back && at.to<=at.state,JSON.stringify(at));
    assert.equal(await overflow(page),0);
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
    const body = await openNeed(page,card);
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
    // A slow computer can start a second late, so what counts is that two seconds add two seconds.
    const seconds=async()=>{const shown=/^(\d+) min (\d\d) s$/.exec(await time.innerText());assert.ok(shown,await time.innerText());return Number(shown[1])*60+Number(shown[2]);};
    const start=await seconds();
    assert.ok(Math.abs(start-20*60)<60,String(start));
    await page.clock.setFixedTime(now+2_000);
    await page.clock.runFor(2_000);
    assert.equal(await seconds(),start+2);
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
      assert.equal(await page.locator('#as-of').isVisible(),false,'a signed-out page shows no time of a snapshot');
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

test('round 2: a request keeps the scroll inside an expanded ruling on a worker poll',async t=>{
  if (skip()) return t.skip(skip() as string);
  const page = await open('desktop-owner',{width:1280});
  try {
    await page.getByRole('navigation',{name:'Dashboard',exact:true}).getByRole('button',{name:/^Needs you/}).click();
    await openNeed(page);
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
    assert.equal((await page.locator('#sheet-state .desk-chip').innerText()).trim(),'Ruling review');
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
    assert.equal(await merged.evaluate(node=>getComputedStyle(node,'::before').content),'none');
    const failed = flow.locator('[data-marker=failed]');
    assert.ok(await failed.count()>=3);
    assert.equal(await failed.locator('summary').count(),await failed.count());
    for (const reason of await failed.locator('summary').allTextContents()) assert.ok(reason.trim().length>12);
    // One straight line from step to step, which takes the colour of the next one.
    const connectors = await flow.locator('.desk-step:has(+ .connected)').evaluateAll(nodes=>nodes.map(node=>{
      const line = getComputedStyle(node,'::before');
      return {width:line.width,image:line.backgroundImage,from:getComputedStyle(node).getPropertyValue('--tone').trim(),
        to:getComputedStyle(node).getPropertyValue('--next').trim(),next:getComputedStyle(node.nextElementSibling!).getPropertyValue('--tone').trim()};
    }));
    assert.ok(connectors.length>0);
    for (const line of connectors) {
      assert.equal(line.width,'1.5px');
      assert.match(line.image,/^linear-gradient/);
      assert.equal(line.to,line.next);
    }
    assert.equal(await overflow(page),0);
    await shot(page,'crucible-phone-three-round-ticket');
  } finally {await page.close();}
});
