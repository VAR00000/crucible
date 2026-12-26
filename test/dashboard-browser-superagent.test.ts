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
    await ticket.click();
    await page.locator('#desk-detail').getByRole('link',{name:'Superagent decision'}).first().click();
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
    await section.getByText('Start grants',{exact:true}).waitFor({timeout:5000});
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
    await listener.first().getByText(/^Owner authority: /).waitFor();
    for (const row of snapshot.superagent!.events) row.status='handled';
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    assert.equal(await page.locator('#warnings li').count(),0);
    await section.locator('.superagent-handled > summary').click();
    assert.match(await section.locator('#superagent-event-event-escalation').innerText(),/Escalation[\s\S]*Handled/);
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
  assert.match(await card.getByRole('link',{name:/^Goal /}).getAttribute('href')??'',/^\/#detail=/);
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
    // Only the three open events are expanded cards; handled ones and the log are one line each.
    assert.equal(await section.locator('.superagent-events > ul > li').count(),3);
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
    await line.locator('summary').click();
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
    assert.equal(await events.locator('> ul > li').count(),3);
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
    const body=JSON.parse(await (await shipped).text()).snapshot.superagent;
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
    // The shell hides its content behind "Loading…" while the server is gone, so the mark is read from the page, not its pixels.
    await page.locator('.superagent-reach-age[data-stale="true"]').waitFor({state:'attached'});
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
 * Crucible, what may it do and what did it do last. A superagent that is down puts that one line on top of the main page.
 */
for(const width of [1440,390])test(`the Superagent panel answers who answers for the owner, and a superagent that is down goes on top, at ${width}px (#978)`,async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const lookout=snapshot.superagent!.registrations[0]!;
  lookout.chat={session:'Crucible owner chat',failure:null};
  lookout.reach=superagentReach(lookout);
  lookout.superagent!.ownerProjects=['sample'];
  const page=await open('phone-hold-after-replan',{width,snapshot});
  try{
    // Up: nothing on top of the main page.
    assert.equal(await page.locator('#superagent-down').isHidden(),true);
    await page.goto(base+'/superagent');
    const panel=page.getByRole('region',{name:'Who answers for you',exact:true});
    await panel.getByText('Superagent: connected.',{exact:false}).waitFor();
    const row=panel.getByRole('listitem').filter({hasText:'lookout'}).first();
    for(const [label,value] of [['Chat','Crucible owner chat'],['Backend','Codex'],['Permissions','watch, answer'],['Owner authority','sample']] as const){
      await row.getByText(label,{exact:true}).waitFor();
      await row.getByText(value,{exact:true}).waitFor();
    }
    await row.getByText('Connected',{exact:true}).waitFor();
    assert.match(await row.locator('dt:text-is("Last reached Crucible") + dd').innerText(),/\d\d:\d\d/);
    // Its last actions come from the identity's action log and link to each decision.
    await row.getByRole('link',{name:'answer',exact:true}).waitFor();
    assert.equal(await panel.locator('button, input, select, textarea').count(),0,'the panel only reads');
    assert.equal(await overflow(page),0);
    await shot(page,`superagent-panel-${width}`);
    // A superagent that only listens has no chat to answer in, so it does not read "Connected" beside "No chat connected" (#1123).
    lookout.chat=undefined;lookout.superagent!.listening=true;lookout.reach=superagentReach(lookout);
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    await row.getByText('No chat connected',{exact:true}).waitFor();
    await row.getByText('Listening',{exact:true}).waitFor();
    await panel.getByText('Superagent: connected.',{exact:true}).waitFor();
    assert.equal(await row.getByText('Connected',{exact:true}).count(),0);
    // Down: no superagent is connected. The one line moves to the top of the main page, above everything else.
    for(const entry of snapshot.superagent!.registrations){
      entry.chat=undefined;entry.superagent!.listening=false;delete entry.superagent!.waking;entry.reach=superagentReach(entry);
    }
    writeFileSync(fixture,JSON.stringify(snapshot));
    await page.goto(base+'/');
    const line=page.locator('#superagent-down');
    await line.getByText('Superagent: not connected.',{exact:false}).waitFor();
    await line.getByRole('link',{name:'Superagent page',exact:true}).waitFor();
    const top=(await line.boundingBox())!,content=(await page.locator('#desktop').boundingBox())!;
    assert.ok(top.y+top.height<=content.y,'the line sits above the page content');
    assert.equal(await overflow(page),0);
    // Down: connected, but it has not reached Crucible for over a day.
    lookout.chat={session:'Crucible owner chat',failure:null};
    lookout.reach=superagentReach(lookout);
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    await line.getByText(/^Superagent: not seen recently\. lookout last reached Crucible .+ ago\./).waitFor();
    await shot(page,`superagent-down-${width}`);
  }finally{await page.close();}
});
