import './require-harness.ts';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {test} from 'node:test';
import {superagentDashboardSnapshot} from './superagent-dashboard-fixture.ts';
import {superagentReach} from '../src/superagent/superagent-reach.ts';
import {base,browser,fixtureLink,fixture,nextDashboardPoll,now,open,overflow,shot,skip,states} from './dashboard-browser-fixture.ts';

for(const width of [390,1440])test(`Superagent page shows state read-only, and the hold decision, at ${width}px`,async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const identity=snapshot.superagent!.registrations[0]!.superagent!;
  identity.permissions.push('start');
  identity.startGrants=[{project:'approved-project',repo:'repo',target:'main',checksHash:'a'.repeat(64),permissionsHash:'b'.repeat(64)}];
  const page=await open('phone-hold-after-replan',{width,snapshot});
  try{
    await page.locator('#bell').click();
    const warnings=page.getByRole('dialog',{name:'Notifications'});
    await warnings.getByText('Superagent event unhandled: A ticket needs an owner decision.',{exact:false}).first().waitFor({timeout:5000});
    await warnings.getByText('Superagent escalation for lookout', {exact:false}).first().waitFor({timeout:5000});
    await warnings.getByRole('button',{name:'Close',exact:true}).click();
    const ticket=page.locator('#now-needs .desk-ticket').first();
    // What was answered earlier says nothing about the question that waits now.
    assert.equal(await page.locator('#now-needs .superagent-attribution').count(),0);
    await ticket.click();
    await page.locator('#desk-detail').waitFor();
    assert.equal(await page.locator('#desk-detail .superagent-attribution').count(),0);
    await page.goto(base+'/superagent?decision='+encodeURIComponent('event-answer:answer'));
    const section=page.getByRole('region',{name:'Superagent',exact:true});
    await section.getByRole('region',{name:'Superagent decision',exact:true})
      .getByText('Use JSON for the response.',{exact:true}).waitFor({timeout:5000});
    assert.equal(new URL(page.url()).pathname,'/superagent');
    const bareText=await section.evaluate(region=>Array.from(region.childNodes)
      .filter(node=>node.nodeType===Node.TEXT_NODE).map(node=>node.textContent?.trim()).filter(Boolean));
    assert.deepEqual(bareText,[]);
    await page.getByRole('navigation',{name:'Pages'}).getByRole('link',{name:'Superagent'}).waitFor({timeout:5000});
    for(const state of ['Listening','Not listening','Wakes automatically'])
      await section.locator(`[data-reach="${state}"]`).waitFor();
    if(width<1024){
      // The page keeps the same side margins as the other pages on a phone (#677).
      for(const box of [await page.locator('#superagent-title').boundingBox(),await page.locator('.superagent-detector').boundingBox(),
        await section.locator('.superagent-section').first().boundingBox()]){
        assert.ok(box!.x>=12,'left margin '+box!.x);
        assert.ok(box!.x+box!.width<=width-12,'right margin '+(width-box!.x-box!.width));
      }
    }
    await section.getByText('Daily check',{exact:true}).waitFor();
    await section.getByText('Claimed by lookout',{exact:false}).waitFor();
    // An event names its request with a link, keeps its IDs closed, and its escalation is not a second entry (portal faults 53 and 164).
    const claimed=section.locator('#superagent-event-event-claim'),goal=snapshot.needsYou[0]!;
    assert.equal(await claimed.getByRole('link',{name:goal.title,exact:true}).getAttribute('href'),'#detail='+goal.id);
    assert.equal(await claimed.getByText('event-claim',{exact:true}).isVisible(),false);
    // The request opens over this page, so its way back is this page.
    await claimed.getByRole('link',{name:goal.title,exact:true}).click();
    await page.locator('#desk-detail').waitFor();
    assert.equal((await page.locator('#sheet-close').innerText()).trim(),'‹ Superagent');
    await page.locator('#sheet-close').click();
    await claimed.getByRole('link',{name:goal.title,exact:true}).waitFor();
    assert.equal(new URL(page.url()).pathname,'/superagent');
    assert.match(await claimed.innerText(),/exceeded its maximum run duration and was stopped\. Escalated/);
    assert.equal(await section.locator('#superagent-event-event-escalation').count(),0);
    // The listener itself opens, and says in words what it is; the technical fields wait below (#1234).
    const listeners=section.getByRole('region',{name:'Listeners',exact:true}),first=listeners.getByRole('listitem').first();
    assert.equal(await first.locator('.superagent-story').isVisible(),false);
    await first.getByText('lookout',{exact:true}).click();
    assert.deepEqual(await first.locator('.superagent-story dt').allInnerTexts(),['What it is','Listens to','What it does for you','Now']);
    const story=await first.locator('.superagent-story').innerText();
    for(const text of [/Passes questions from Crucible to your superagent lookout \(Codex\)\./,/a ticket needs a decision or stands still/,
      /It may answer tickets that wait for you and start new work in approved-project\./,/It is listening now/])assert.match(story,text);
    await first.getByText('Technical details',{exact:true}).click();
    await section.getByText('Start grants',{exact:true}).waitFor({timeout:5000});
    // A schedule says what it is and when it runs, and opens to its text (#1321).
    const schedule=section.getByRole('region',{name:'Schedules',exact:true}).getByRole('listitem').first();
    await schedule.getByText('Daily check',{exact:true}).click();
    assert.deepEqual(await schedule.locator('.superagent-story dt').allInnerTexts(),['What it is','Its text','When']);
    assert.match(await schedule.innerText(),/^Daily check[\s\S]*Every day at \d\d:\d\d · for lookout[\s\S]*A reminder in plain text[\s\S]*Crucible never runs it as a script\./m);
    await section.getByText('approved-project',{exact:true}).waitFor({timeout:5000});
    assert.equal(await overflow(page),0);
    await shot(page,`superagent-${width}`);
    // The page shows the superagent's state and changes none of it (#976): the owner acts with the superagent commands.
    for(const name of ['Resume lookout','Release event-claim','Pause schedule Daily check','Reset standing session','Re-approve start for approved-project'])
      assert.equal(await section.getByRole('button',{name,exact:true}).count(),0,name);
    assert.equal(await section.getByText(/^Change (wake limits|permissions)$/).count(),0);
    assert.equal(await section.locator('input, textarea').count(),0);
    const listener=section.getByRole('listitem').filter({hasText:'11111111-1111-4111-8111-111111111111'});
    await listener.first().waitFor();
    await listener.first().getByText('Owner authority',{exact:true}).waitFor();
    // A recent decision opens the same way.
    const decision=section.getByRole('region',{name:'Recent decisions',exact:true}).getByRole('listitem').first();
    await decision.getByText('Answered a question',{exact:true}).click();
    const said=await decision.locator('.superagent-story').innerText();
    for(const text of ['Use JSON for the response.','A ticket needs an owner decision.','Your superagent lookout','The API reads JSON.','Done.'])assert.ok(said.includes(text),text+' in '+said);
    // A refresh that changes a listener keeps the decision open and the focus on it.
    assert.equal(await decision.locator('details').evaluate(node=>node.firstElementChild===document.activeElement),true);
    snapshot.superagent!.registrations[1]!.superagent!.lastHeartbeat=new Date(now).toISOString();
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    assert.equal(await decision.locator('details').evaluate(node=>(node as HTMLDetailsElement).open&&node.firstElementChild===document.activeElement),true);
    assert.match(await decision.getByRole('link',{name:'Open the work'}).getAttribute('href')??'',/^#detail=/);
    assert.match(await decision.getByRole('link',{name:'Full record'}).getAttribute('href')??'',/^\/superagent\?decision=/);
    assert.equal(await overflow(page),0);
    await shot(page,`superagent-open-${width}`);
    for (const row of snapshot.superagent!.events) row.status='handled';
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    assert.equal(await page.locator('#warnings li').count(),0);
    await section.locator('.superagent-handled > summary').click();
    assert.match(await section.locator('#superagent-event-event-escalation').innerText(),/Escalation[\s\S]*Handled/);
    if(width<=600)await page.locator('#help > summary').click();
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    await page.getByRole('heading',{name:'Superagent',exact:true}).waitFor();
  }finally{await page.close();}
});

function decisionSnapshot(){
  const snapshot=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const base=snapshot.superagent!.log[0]!,time=new Date(now).toISOString();
  // The decision sits far down a long log, so only an explicit scroll brings it into view.
  snapshot.superagent!.log=Array.from({length:60},(_,index)=>({...base,id:index+1,time,superagent:'lookout',action:'note',
    event:'filler-'+index,decision:'Filler '+index,result:'ok',goal:undefined,outcome:undefined}));
  snapshot.superagent!.log[40]={...base,id:41};
  snapshot.superagent!.answers=[{...base,id:41}];
  return snapshot;
}

async function assertSelectedDecision(page:Awaited<ReturnType<typeof open>>){
  const card=page.getByRole('region',{name:'Superagent decision',exact:true});
  await card.getByText('Use JSON for the response.',{exact:true}).waitFor({timeout:5000});
  assert.equal(await page.evaluate(()=>document.activeElement?.id),'superagent-decision','the decision card is focused');
  const box=await card.boundingBox();
  assert.ok(box!.y>=0&&box!.y<300,'the decision card is scrolled to the top: '+box!.y);
  assert.ok(await card.getByRole('link',{name:'Event event-answer'}).isVisible());
  assert.match(await card.getByRole('link',{name:/^Goal /}).getAttribute('href')??'',/^#detail=/);
  const entry=page.locator('.superagent-items > li[data-selected="true"]');
  assert.equal(await entry.count(),1);
  assert.equal(await entry.locator('details').evaluate(node=>(node as HTMLDetailsElement).open),true,'the matching log entry is expanded');
}

test('the Superagent decision link opens the decision signed in and keeps it when the log grows',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=decisionSnapshot();
  const page=await open('phone-hold-after-replan',{width:1016,snapshot});
  try{
    await page.goto(base+'/superagent?decision='+encodeURIComponent('event-answer:answer'));
    await page.locator('#superagent-decision').waitFor();
    await assertSelectedDecision(page);
    // The numeric id of an older link still opens it.
    await page.goto(base+'/superagent?decision=41');
    await assertSelectedDecision(page);
    // The link on the goal is the stable key, and survives a new log row.
    snapshot.superagent!.log.unshift({...snapshot.superagent!.log[0]!,id:200,event:'later',action:'note'});
    writeFileSync(fixture,JSON.stringify(snapshot));
    await page.goto(base+'/superagent?decision='+encodeURIComponent('event-answer:answer'));
    await assertSelectedDecision(page);
    // An id older than the log window says so instead of showing the general page.
    await page.goto(base+'/superagent?decision=7777');
    await page.getByText('Decision 7777 is not in the recent action log.',{exact:true}).waitFor({timeout:5000});
    // The event parameter survives alongside it.
    await page.goto(base+'/superagent?decision=41&event=event-claim');
    await page.locator('#superagent-event-event-claim').waitFor();
    await assertSelectedDecision(page);
  }finally{await page.close();}
});

test('a ticket whose question a superagent answered lists that decision (portal fault 99)',async t=>{
  if(skip())return t.skip(skip() as string);
  const {superagent}=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now),snapshot={...structuredClone(states.busy!),superagent:superagent!},goal=snapshot.running.find(item=>item.outcomes.length===1)!;
  const answer={...snapshot.superagent!.log[0]!,id:300,goal:goal.id,outcome:goal.outcomes[0]!.key,superagent:'scout',action:'answer',decision:'Keep the error.',reason:'The owner said: (a)',result:'ok'};
  goal.superagentAnswer=answer as never;goal.outcomes[0]!.superagentAnswer=answer as never;
  delete goal.need;goal.needs=[];delete goal.outcomes[0]!.need;delete goal.outcomes[0]!.decisions;delete goal.outcomes[0]!.decided;
  const page=await open('busy',{width:1440,snapshot,path:'/#detail='+goal.id});
  try{
    await page.locator('#desk-detail .superagent-attribution').waitFor();
    const context=await page.locator('#desk-detail .desk-context').textContent()??'';
    assert.match(context,/You decided, passed on by scout at .*: Keep the error\./);
    assert.doesNotMatch(context,/No decisions recorded/);
  }finally{await page.close();}
});

test('the Superagent page keeps the keyboard on a link when a listener reports',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const page=await open('phone-hold-after-replan',{width:1440,snapshot,path:'/superagent'});
  try{
    const link=page.locator('#superagent-page a[href]:visible').first();
    await link.focus();
    const was=await link.getAttribute('href'),node=await link.elementHandle();
    snapshot.superagent!.registrations[0]!.superagent!.name+=' again';
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    await page.waitForFunction(node=>!node!.isConnected,node);
    assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('href')),was);
  }finally{await page.close();}
});

test('a ticket opened from the Superagent page leads back to it',async t=>{
  if(skip())return t.skip(skip() as string);
  const page=await open('phone-hold-after-replan',{width:1016,snapshot:decisionSnapshot()});
  try{
    await page.goto(base+'/superagent?decision=41');
    await page.locator('#superagent-decision').getByRole('link',{name:/^Goal /}).click();
    await page.locator('#desk-detail').waitFor();
    assert.equal((await page.locator('#sheet-close').innerText()).trim(),'‹ Superagent');
    await page.locator('#sheet-close').click();
    await page.locator('#superagent-decision').waitFor();
    assert.equal(await page.locator('#sheet').isHidden(),true);
    assert.equal(new URL(page.url()).pathname+new URL(page.url()).search,'/superagent?decision=41');
  }finally{await page.close();}
});

test('the Superagent decision link survives the sign-in redirect and the owner proof',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=decisionSnapshot();
  const page=await open('phone-hold-after-replan',{width:1016,snapshot});
  const fresh=await browser!.newPage({viewport:{width:1016,height:900}});
  await fresh.setExtraHTTPHeaders({'x-forwarded-for':'192.0.2.2'});
  try{
    // Signed out, the link shows the sign-in page; signing in with the printed link comes back to the decision.
    await fresh.goto(base+'/superagent?decision=event-answer%3Aanswer');
    await fresh.getByRole('heading',{name:'You are signed out'}).waitFor({timeout:5000});
    await fresh.goto(fixtureLink());
    await fresh.locator('#superagent-decision').waitFor({timeout:8000});
    assert.equal(new URL(fresh.url()).pathname,'/superagent');
    assert.equal(new URL(fresh.url()).search,'?decision=event-answer%3Aanswer');
    await assertSelectedDecision(fresh);
    // A sign-in link opened on the page itself lands on it with the query kept.
    const other=await browser!.newPage({viewport:{width:1016,height:900}});
    try{
      const link=new URL(fixtureLink());
      await other.goto(base+'/superagent?decision=41&'+link.searchParams);
      await other.locator('#superagent-decision').waitFor({timeout:8000});
      assert.equal(new URL(other.url()).search,'?decision=41');
      assert.equal(other.url().includes('bootstrap'),false);
      await assertSelectedDecision(other);
    }finally{await other.close();}
  }finally{await fresh.close();await page.close();}
});

function longSnapshot(){
  const snapshot=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const sa=snapshot.superagent!,template=sa.events[0]!,answer=sa.log[0]!;
  const events=[...sa.events.filter(row=>row.status!=='handled')];
  for(let index=0;index<200;index++)events.push({...structuredClone(sa.events[3]!),status:'handled',
    event:{...sa.events[3]!.event,id:'bulk-'+index,time:new Date(now-index*60_000).toISOString(),reason:'Bulk event '+index}});
  sa.events=events;
  // 500 log rows: reads that fold, then decisions on several days.
  const log=[] as typeof sa.log;
  for(let index=0;index<500;index++){
    const read=index<150||index%3===0;
    log.push({...answer,id:500-index,time:new Date(now-index*3_600_000).toISOString(),superagent:'lookout',
      action:read?'watch list':'note',event:read?null:'log-'+index,decision:read?null:'Note '+index,reason:null,result:read?'ok':'ok',goal:undefined,outcome:undefined});
  }
  log[3]={...log[3]!,action:'claim',result:'refused',decision:null};
  sa.log=log;
  void template;
  return snapshot;
}

for(const width of [390,1440])test(`Superagent events and action log stay short at ${width}px with 200 events and 500 log entries`,async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=longSnapshot();
  const page=await open('phone-hold-after-replan',{width,snapshot});
  try{
    await page.goto(base+'/superagent');
    const section=page.getByRole('region',{name:'Superagent',exact:true});
    await section.locator('.superagent-events').waitFor();
    // Only the two open events are expanded cards, the escalation of one stands on it (portal fault 53); handled ones and the log are one line each.
    assert.equal(await section.locator('.superagent-events > ul > li').count(),2);
    assert.equal(await section.locator('.superagent-events details[open]').count(),0);
    const handled=section.locator('.superagent-handled');
    assert.match(await handled.locator('> summary').innerText(),/^Handled \(200\)$/);
    assert.equal(await handled.evaluate(node=>(node as HTMLDetailsElement).open),false);
    const log=section.locator('.superagent-log');
    assert.equal(await log.evaluate(node=>(node as HTMLDetailsElement).open),false);
    assert.match(await log.locator('> summary').innerText(),/Action log[\s\S]*500 entries[\s\S]*latest/);
    assert.equal(await section.locator('.superagent-log li:visible').count(),0);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    // Opening Handled lists one line per event, each opening to the full card.
    await handled.locator('> summary').click();
    assert.equal(await handled.locator('> ul > li').count(),200);
    const line=handled.locator('> ul > li').first();
    assert.ok((await line.boundingBox())!.height<80);
    await line.locator('summary').first().click();
    await line.getByText('Detected',{exact:true}).waitFor();
    // The log opens to 20 grouped entries, folds repeats and hides reads by default.
    await log.locator('> summary').click();
    await log.locator('.superagent-log-entry').nth(19).waitFor();
    assert.equal(await log.locator('.superagent-log-entry').count(),20);
    assert.ok(await log.locator('.superagent-day').count()>=1);
    assert.equal(await log.getByText('watch list',{exact:false}).count(),0);
    await log.getByRole('combobox',{name:'Show'}).selectOption({label:'Everything'});
    await log.getByText(/watch list × \d+/).first().waitFor();
    assert.equal(await log.locator('.superagent-log-entry').count(),20);
    await log.getByRole('button',{name:'Show 20 more'}).click();
    await log.locator('.superagent-log-entry').nth(39).waitFor();
    assert.equal(await log.locator('.superagent-log-entry').count(),40);
    // Refusals stay in the default view.
    await log.getByRole('combobox',{name:'Show'}).selectOption({label:'Decisions and changes'});
    await log.getByText('claim',{exact:false}).first().waitFor();
    assert.ok(await log.getByText('refused',{exact:false}).count()>=1);
    // Sections, filter and scroll survive a live refresh and a reload.
    await log.getByRole('combobox',{name:'Show'}).selectOption({label:'Everything'});
    await page.evaluate(()=>scrollTo(0,400));
    snapshot.superagent!.detectorHeartbeat=new Date(now+1000).toISOString();
    snapshot.superagent!.log.unshift({...snapshot.superagent!.log[0]!,id:900,action:'note',decision:'New'});
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    assert.equal(await log.evaluate(node=>(node as HTMLDetailsElement).open),true);
    assert.equal(await log.getByRole('combobox',{name:'Show'}).inputValue(),'all');
    assert.equal(await handled.evaluate(node=>(node as HTMLDetailsElement).open),true);
    assert.ok(Math.abs(await page.evaluate(()=>scrollY)-400)<=40);
    await page.reload();
    await section.locator('.superagent-events').waitFor();
    assert.equal(await page.locator('.superagent-log').evaluate(node=>(node as HTMLDetailsElement).open),true);
    assert.equal(await page.locator('.superagent-handled').evaluate(node=>(node as HTMLDetailsElement).open),true);
    assert.equal(await page.getByRole('combobox',{name:'Show'}).inputValue(),'all');
    assert.ok(Math.abs(await page.evaluate(()=>scrollY)-400)<=60,'scroll restored after reload');
    // Keyboard: the summaries are focusable and toggle with Enter.
    await page.locator('.superagent-handled > summary').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.superagent-handled').evaluate(node=>(node as HTMLDetailsElement).open),false);
  }finally{await page.close();}
});

test('Clear handled hides handled events from the page, never an open one, and Show cleared brings them back',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=longSnapshot();
  const page=await open('phone-hold-after-replan',{width:1016,snapshot});
  try{
    await page.goto(base+'/superagent');
    const events=page.locator('.superagent-events');
    await events.locator('.superagent-handled').waitFor();
    await events.getByRole('button',{name:'Clear handled',exact:true}).click();
    assert.equal(await events.locator('.superagent-handled').count(),0);
    assert.equal(await events.locator('> ul > li').count(),2);
    await page.reload();
    await events.getByRole('button',{name:'Show cleared',exact:true}).waitFor();
    assert.equal(await events.locator('.superagent-handled').count(),0);
    // A cleared event that is still linked opens, and an event that reopens shows again.
    await page.goto(base+'/superagent?event=bulk-5');
    await page.locator('#superagent-event-bulk-5').waitFor();
    await page.goto(base+'/superagent');
    await events.getByRole('button',{name:'Show cleared',exact:true}).click();
    assert.match(await events.locator('.superagent-handled > summary').innerText(),/^Handled \(200\)$/);
  }finally{await page.close();}
});

test('a decision link opens the collapsed, filtered action log at its entry',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=longSnapshot();
  const sa=snapshot.superagent!;
  // An old read-only entry the default filter hides and the first 20 do not reach.
  sa.log[400]={...sa.log[400]!,id:7001,action:'heartbeat',event:'old-read'};
  const page=await open('phone-hold-after-replan',{width:1016,snapshot});
  try{
    await page.goto(base+'/superagent?decision=7001');
    const entry=page.locator('.superagent-log li[data-selected="true"]');
    await entry.waitFor();
    assert.equal(await entry.locator('details').evaluate(node=>(node as HTMLDetailsElement).open),true);
    assert.equal(await entry.isVisible(),true);
  }finally{await page.close();}
});

test('the action log asks the server for each page and filter instead of holding the whole log (#926)',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=longSnapshot();
  const page=await open('phone-hold-after-replan',{width:1016,snapshot});
  const asked:string[]=[];
  page.on('request',request=>{if(request.url().includes('/api/superagent-log'))asked.push(new URL(request.url()).search);});
  try{
    const shipped=page.waitForResponse(response=>response.url().endsWith('/api/dashboard')&&response.ok());
    await page.goto(base+'/superagent');
    const body=JSON.parse(await (await shipped).text()).parts.core.value.superagent;
    assert.equal(body.log.length,50,'a poll carries only the newest rows of the 500');
    assert.equal(body.logTotal,500);
    const log=page.locator('.superagent-log');
    await log.waitFor();
    assert.deepEqual(asked,[],'a closed log asks for nothing');
    await log.locator('> summary').click();
    await log.locator('.superagent-log-entry').nth(19).waitFor();
    assert.match(asked.at(-1)!,/filter=changes/);
    await log.getByRole('combobox',{name:'Show'}).selectOption({label:'Everything'});
    await log.getByText(/watch list × \d+/).first().waitFor();
    assert.match(asked.at(-1)!,/filter=all/);
    await log.getByRole('button',{name:'Show 20 more'}).click();
    await log.locator('.superagent-log-entry').nth(39).waitFor();
    assert.match(asked.at(-1)!,/before=\d+/);
    assert.match(asked.at(-1)!,/limit=20/);
  }finally{await page.close();}
});

test('the Superagent page shows how old the reach answer is and marks it stale when old, when the page stopped polling, or when the server is gone (#928)',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const page=await open('phone-hold-after-replan',{width:1016,snapshot});
  try{
    await page.goto(base+'/superagent');
    const age=page.locator('.superagent-reach-age');
    await age.waitFor();
    await page.locator('.superagent-state[data-reach]').first().waitFor();
    assert.match(await age.innerText(),/^Reach checked \d+ s ago\.$/);
    assert.equal(await age.getAttribute('data-stale'),'false');
    assert.doesNotMatch(await page.locator('.superagent-state[data-reach]').first().innerText(),/as of/);
    // The server's answer is old: the page says so and no longer shows each state as current. (The page runs on the test clock.)
    snapshot.superagent!.reachCheckedAt=new Date(now-10*60_000).toISOString();
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    await page.locator('.superagent-reach-age[data-stale="true"]').waitFor();
    assert.match(await age.innerText(),/Reach checked 10 min \d\d s ago\. Out of date: The server last checked this/);
    assert.match(await page.locator('.superagent-state[data-reach]').first().innerText(),/\(as of 10 min/);
    assert.equal(await page.locator('.superagent-state.stale').count(),await page.locator('.superagent-state[data-reach]').count());
    // A fresh answer clears it.
    snapshot.superagent!.reachCheckedAt=new Date(now).toISOString();
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    await page.locator('.superagent-reach-age[data-stale="false"]').waitFor();
    // The page stops hearing from the server: the last answer stays but is marked stale, and its age keeps counting.
    await page.route('**/api/dashboard',route=>route.abort());
    await page.clock.runFor(5_000);
    assert.equal(await age.getAttribute('data-stale'),'false','one failed poll is not an outage: the connection indicator waits 30 s too');
    await page.clock.runFor(30_000);
    // The page stays on screen while the server is gone (only a return to the tab hides it), so the owner reads the mark.
    await page.locator('.superagent-reach-age[data-stale="true"]').waitFor();
    assert.match(await age.textContent()??'',/not answering/);
    assert.match(await page.locator('.superagent-state[data-reach]').first().textContent()??'',/\(as of /);
  }finally{await page.close();}
});

test('an old snapshot served again with a problem still reads as stale: the page ages the reach answer by the response time (#928)',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const page=await open('phone-hold-after-replan',{width:1016,snapshot});
  try{
    await page.goto(base+'/superagent');
    await page.locator('.superagent-reach-age[data-stale="false"]').waitFor();
    // What a server that failed its last refreshes sends: the old snapshot, a problem, and a response stamped now.
    snapshot.superagent!.reachCheckedAt=new Date(now-10*60_000).toISOString();
    // A stamp cached inside the old snapshot (as the server once wrote it) would make it read fresh; the response's own time wins.
    (snapshot.superagent as {reachServedAt?:string}).reachServedAt=snapshot.superagent!.reachCheckedAt;
    writeFileSync(fixture,JSON.stringify(snapshot));
    await page.route('**/api/dashboard',async route=>{
      // The test process cannot resolve the page's *.localhost name: ask the loopback address under the same Host.
      const request=route.request(),url=new URL(request.url()),
        response=await route.fetch({url:'http://127.0.0.1:'+url.port+url.pathname,headers:{...request.headers(),host:url.host}}),body=await response.json();
      await route.fulfill({status:200,body:JSON.stringify({...body,problem:'The dashboard could not read Crucible state; showing the last snapshot.'}),
        headers:{'content-type':'application/json; charset=utf-8','x-served-at':new Date(now).toISOString(),'cache-control':'no-store'}});
    });
    await nextDashboardPoll(page);
    await page.locator('.superagent-reach-age[data-stale="true"]').waitFor();
    assert.match(await page.locator('.superagent-reach-age').innerText(),/Out of date: The server last checked this 10 min/);
  }finally{await page.close();}
});

test('a failed action log read is tried again with the next refresh, and so is a failed decision lookup (#926)',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=longSnapshot();
  snapshot.superagent!.log[400]={...snapshot.superagent!.log[400]!,id:7002,action:'note',event:'old-note',decision:'Old note'};
  const page=await open('phone-hold-after-replan',{width:1016,snapshot});
  try{
    let failing=true;
    await page.route('**/api/superagent-log*',route=>failing?route.fulfill({status:500,body:'{}'}):route.continue());
    await page.goto(base+'/superagent');
    const log=page.locator('.superagent-log');
    await log.locator('> summary').click();
    await log.getByText('The action log could not be read. It is tried again with the next refresh.').waitFor();
    failing=false;
    await nextDashboardPoll(page);
    await log.locator('.superagent-log-entry').nth(5).waitFor();
    // A decision link whose lookup failed on the first read is looked up again, with a quiet log.
    failing=true;
    await page.goto(base+'/superagent?decision=7002');
    await page.locator('#superagent-decision').waitFor();
    await page.getByText('Decision 7002 is not in the recent action log.').waitFor();
    failing=false;
    await nextDashboardPoll(page);
    await page.locator('#superagent-decision pre',{hasText:'Old note'}).waitFor();
  }finally{await page.close();}
});

test('the action log keeps the rows it has shown and the open entry when new entries arrive and after a reload',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=longSnapshot();
  const page=await open('phone-hold-after-replan',{width:1016,snapshot});
  try{
    await page.goto(base+'/superagent');
    const log=page.locator('.superagent-log'),entries=log.locator('.superagent-log-entry');
    await log.locator('> summary').click();
    for(let shown=20;shown<140;shown+=20){
      await entries.nth(shown-1).waitFor();
      await log.getByRole('button',{name:'Show 20 more'}).click();
    }
    await entries.nth(139).waitFor();
    const last=await entries.nth(139).locator('summary').innerText(),opened=entries.nth(130).locator('details');
    await opened.locator('summary').click();
    const openedText=await opened.locator('pre').innerText();
    const newest=snapshot.superagent!.log[0]!;
    snapshot.superagent!.log.unshift({...newest,id:9001,event:'brand-new',action:'note',decision:'Brand new'});
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    await log.getByText('Brand new',{exact:true}).waitFor({state:'attached'});
    const check=async(when:string)=>{
      assert.ok(await entries.count()>=141,when+': '+await entries.count()+' entries');
      assert.ok((await entries.locator('summary').allInnerTexts()).includes(last),when+': the oldest shown row is still there');
      assert.equal(await log.locator('details[open] pre',{hasText:openedText}).count(),1,when+': the entry stays open');
    };
    await check('after a new entry');
    await page.reload();
    await log.getByText('Brand new',{exact:true}).waitFor({state:'attached'});
    await check('after a reload');
  }finally{await page.close();}
});

test('a decision says what was done, and Back from its full record returns to the same place',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const page=await open('phone-hold-after-replan',{width:390,height:500,snapshot});
  try{
    await page.goto(base+'/superagent');
    const decision=page.getByRole('region',{name:'Recent decisions',exact:true}).getByRole('listitem').first();
    await decision.locator('summary').click();
    const link=decision.getByRole('link',{name:'Full record'});
    await link.scrollIntoViewIfNeeded();
    const place=await page.evaluate(()=>scrollY);
    assert.ok(place>50,'the decision is below the first screen: '+place);
    await link.click();
    const card=page.locator('#superagent-decision');
    await card.waitFor();
    assert.match(await card.locator('dl').innerText(),/Action\s+answer/);
    await page.evaluate(()=>scrollTo(0,0));
    await page.goBack();
    await page.waitForFunction(place=>Math.abs(scrollY-place)<5,place);
  }finally{await page.close();}
});

test('two escalations in the bell say which work each is about',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const events=snapshot.superagent!.events,goals=[...snapshot.running,...snapshot.needsYou];
  const goal=goals[0]!,time=new Date(now).toISOString();
  snapshot.superagent!.events=['A cost budget is used up.','A ticket needs an owner decision.'].flatMap((reason,index)=>[
    {...events[0]!,status:'pending' as const,handledAt:undefined,event:{id:'source-'+index,time,kind:'needs-owner' as const,project:'sample',goal:goal.id,ticket:null,reason}},
    {...events[0]!,status:'pending' as const,handledAt:undefined,escalationOpen:undefined,event:{id:'late-'+index,time,kind:'escalation' as const,project:'sample',
      goal:goal.id,ticket:null,reason:'Pick-up deadline missed.',relatedEvent:'source-'+index}},
  ]);
  const page=await open('phone-hold-after-replan',{width:1016,snapshot});
  try{
    await page.locator('#bell').click();
    const lines=await page.locator('#warnings .warning-message').allInnerTexts();
    const escalations=lines.filter(line=>line.startsWith('Superagent escalation'));
    assert.equal(new Set(escalations).size,2,escalations.join('\n'));
    for(const line of escalations)assert.ok(line.includes('“'+goal.title.slice(0,30))&&/Pick-up deadline missed\./.test(line),line);
  }finally{await page.close();}
});

test('a handled event keeps its outcome after its rows leave the log window, and a link resolved through answers still opens the log (#926)',async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=longSnapshot();
  const sa=snapshot.superagent!;
  sa.log[300]={...sa.log[300]!,id:7003,action:'escalate',result:'escalated',event:'bulk-5',decision:'Escalated it'};
  const handled=sa.events.find(row=>row.event.id==='bulk-5')!;
  handled.handledBy=undefined;
  // The row a link names is in `answers` and far outside the 50-row window of the log.
  sa.log[301]={...sa.log[301]!,id:7004,action:'note',event:'answered',decision:'Answered row'};
  sa.answers=[sa.log[301]!];
  const page=await open('phone-hold-after-replan',{width:1016,snapshot});
  try{
    await page.goto(base+'/superagent?decision=7004');
    await page.locator('.superagent-log li[data-selected="true"]').waitFor();
    await page.locator('.superagent-handled > summary').click();
    assert.match(await page.locator('#superagent-event-bulk-5 > details > summary').innerText(),/Handled \(escalated\)/);
  }finally{await page.close();}
});

/**
 * Shift left of the portal walk's superagent question (#974, #978): is it connected, on which chat and backend, when did it last reach
 * Crucible, what may it do and what did it do last. While something waits for the owner, a superagent that is down is the first card under Needs you.
 */
for(const width of [1440,390])test(`the Superagent panel answers who answers for the owner, and a superagent that is down stands under Needs you, at ${width}px (#978)`,async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const lookout=snapshot.superagent!.registrations[0]!;
  lookout.chat={session:'Crucible owner chat',failure:null};
  lookout.reach=superagentReach(lookout);
  lookout.superagent!.ownerProjects=['sample'];
  const page=await open('phone-hold-after-replan',{width,snapshot});
  try{
    // Up: no card under Needs you.
    assert.equal(await page.locator('.stop-card').count(),0);
    await page.goto(base+'/superagent');
    const panel=page.getByRole('region',{name:'Who answers for you',exact:true});
    const state=page.locator('.superagent-heading .desk-chip');
    assert.equal((await state.innerText()).trim(),'Connected');
    const row=panel.getByRole('listitem').filter({hasText:'lookout'}).first();
    for(const text of ['Codex chat “Crucible owner chat”','watch, answer'])await row.getByText(text,{exact:true}).waitFor();
    await row.getByText('Connected',{exact:true}).waitFor();
    await row.getByText(/^Owner authority: sample · Last reached Crucible .*\d\d:\d\d/).waitFor();
    // Its last actions come from the identity's action log and link to each decision.
    await page.getByRole('region',{name:'Recent decisions'}).getByText('Answered a question',{exact:true}).first().waitFor();
    assert.equal(await panel.locator('button, input, select, textarea').count(),0,'the panel only reads');
    assert.equal(await overflow(page),0);
    await shot(page,`superagent-panel-${width}`);
    // A superagent that only listens has no chat to answer in, so it does not read "Connected" beside "No chat connected" (#1123).
    lookout.chat=undefined;lookout.superagent!.listening=true;lookout.reach=superagentReach(lookout);
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    await row.getByText('Codex · No chat connected',{exact:true}).waitFor();
    await row.getByText('Listening',{exact:true}).waitFor();
    assert.equal((await state.innerText()).trim(),'Connected');
    assert.equal(await row.getByText('Connected',{exact:true}).count(),0);
    // Down: no superagent is connected, and a question waits.
    for(const entry of snapshot.superagent!.registrations){
      entry.chat=undefined;entry.superagent!.listening=false;delete entry.superagent!.waking;entry.reach=superagentReach(entry);
    }
    writeFileSync(fixture,JSON.stringify(snapshot));
    await page.goto(base+'/');
    const card=page.locator('#now-needs .stop-card');
    await card.getByText('Superagent: not connected.',{exact:false}).waitFor();
    assert.equal(await page.locator('#updated button').innerText(),width===390?'No chat':'Chat not reachable');
    assert.equal(await page.locator('.answer-where:visible').count(),0,'the card already says that no chat takes the answer');
    await shot(page,`superagent-down-${width}`);
    assert.equal(await overflow(page),0);
    // Connected, but it has not reached Crucible for over a day: its chat still takes the answer, so only the bell says it.
    lookout.chat={session:'Crucible owner chat',failure:null};
    lookout.reach=superagentReach(lookout);
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    await page.locator('#warnings').getByText(/^Superagent: not seen recently\. lookout last reached Crucible .+ ago\./).waitFor({state:'attached'});
    assert.equal(await card.count(),0);
  }finally{await page.close();}
});

for(const width of [1440,390])test(`the Superagent page calls no waiting question, ended goal or new start a fault, at ${width}px`,async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now),superagent=snapshot.superagent!;
  const [lookout,backup]=superagent.registrations;
  lookout!.chat={session:'Crucible owner chat',failure:null};lookout!.reach=superagentReach(lookout!);
  const waiting=superagent.events[0]!;
  superagent.events=[waiting,{...structuredClone(waiting),event:{...waiting.event,id:'event-ended',kind:'goal-ended',state:'cancelled',reason:'Goal cancelled.'},
    status:'pending',escalatedAt:undefined,escalation:undefined}];
  const page=await open('phone-hold-after-replan',{width,snapshot});
  try{
    await page.goto(base+'/superagent');
    const question=page.locator('#superagent-event-event-unhandled'),ended=page.locator('#superagent-event-event-ended');
    await question.getByText(/^Waits for you since .*\d\d:\d\d$/).waitFor();
    assert.match(await question.innerText(),/^Needs you/);
    assert.doesNotMatch(await question.innerText(),/Unhandled|deadline|Owner hold|Escalated/);
    assert.match(await ended.innerText(),/^Goal cancelled\s+Nothing to do/);
    assert.doesNotMatch(await ended.innerText(),/finished|Pending|cancelled[\s\S]*Goal cancelled/);
    const panel=page.getByRole('region',{name:'Who answers for you',exact:true});
    assert.equal(await panel.getByRole('listitem').filter({hasText:backup!.name}).first().getAttribute('data-marker'),'neutral','another superagent has a chat');
    assert.match(await page.getByRole('region',{name:'Recent decisions'}).innerText(),/Answered a question\s+(?:\S+\s+)?“Use JSON for the response\.” ·/);
    assert.equal(await overflow(page),0);
    await shot(page,`superagent-calm-${width}`);
    // A new owner without any work: a hint, not a fault.
    superagent.registrations=[];superagent.events=[];superagent.log=[];
    Object.assign(snapshot,{running:[],needsYou:[],drafts:[],history:[]});
    writeFileSync(fixture,JSON.stringify(snapshot));
    await page.goto(base+'/superagent');
    const state=page.locator('.superagent-heading .desk-chip');
    await state.getByText('Not connected yet').waitFor();
    assert.doesNotMatch(await state.getAttribute('class')??'',/blocked|failed/);
    await shot(page,`superagent-new-${width}`);
  }finally{await page.context().close();}
});
