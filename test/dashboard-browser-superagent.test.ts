import './require-harness.ts';
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {test} from 'node:test';
import {superagentDashboardSnapshot} from './superagent-dashboard-fixture.ts';
import {base,browser,fixtureLink,fixture,nextDashboardPoll,now,open,overflow,recorded,recordedAction,shot,skip,states,tab} from './dashboard-browser-fixture.ts';

for(const width of [390,1440])test(`Superagent page and hold decision at ${width}px`,async t=>{
  if(skip())return t.skip(skip() as string);
  const snapshot=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const identity=snapshot.superagent!.registrations[0]!.superagent!;
  identity.permissions.push('start');
  identity.startGrants=[{project:'approved-project',repo:'repo',target:'main',checksHash:'a'.repeat(64),permissionsHash:'b'.repeat(64)}];
  const page=await open('phone-hold-after-replan',{width,snapshot});
  try{
    await page.locator('#banners .banner-fold > summary').click();
    await page.getByText('Superagent event unhandled: A ticket needs an owner decision.',{exact:false}).first().waitFor({timeout:5000});
    await page.getByText('Superagent escalation for lookout', {exact:false}).first().waitFor({timeout:5000});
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
    await section.getByText('Listening',{exact:true}).waitFor();
    await section.getByText('Not listening',{exact:true}).waitFor();
    await section.getByText('Wakes automatically',{exact:true}).waitFor();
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
    await section.getByRole('button',{name:'Resume lookout',exact:true}).click();
    await recordedAction('superagent-pause');
    assert.deepEqual(recorded().at(-1),{kind:'superagent-pause',name:'lookout',paused:false});
    await section.getByRole('button',{name:'Release event-claim',exact:true}).click();
    await recordedAction('superagent-release');
    assert.deepEqual(recorded().at(-1),{kind:'superagent-release',event:'event-claim'});
    const listener=section.getByRole('listitem').filter({has:page.getByRole('button',{name:'Resume lookout',exact:true})});
    await listener.getByText('11111111-1111-4111-8111-111111111111',{exact:true}).waitFor();
    await listener.getByText('Change wake limits',{exact:true}).click();
    await listener.getByRole('spinbutton',{name:'Runs per day'}).fill('4');
    await listener.getByRole('button',{name:'Save wake limits'}).click();
    await recordedAction('superagent-limits');
    assert.deepEqual(recorded().at(-1),{kind:'superagent-limits',name:'lookout',limits:{minIntervalMs:60_000,runsPerHour:6,runsPerDay:4,maxRunMs:900_000}});
    await listener.getByRole('button',{name:'Reset standing session'}).click();
    await recordedAction('superagent-reset-session');
    assert.deepEqual(recorded().at(-1),{kind:'superagent-reset-session',name:'lookout'});
    // The owner re-approves a start grant, or grants one for another project, with one click and no command (#42).
    page.once('dialog',dialog=>void dialog.accept());
    await listener.getByRole('button',{name:'Re-approve start for approved-project',exact:true}).click();
    await recordedAction('superagent-start-grant');
    assert.deepEqual(recorded().at(-1),{kind:'superagent-start-grant',name:'lookout',project:'approved-project'});
    await listener.getByText('Change permissions',{exact:true}).click();
    assert.equal(await listener.getByRole('checkbox',{name:/^(start|configure)$/}).count(),0);
    await listener.getByRole('checkbox',{name:'cancel',exact:true}).check();
    await listener.getByRole('button',{name:'Save permissions',exact:true}).click();
    await recordedAction('superagent-permissions');
    assert.deepEqual(recorded().at(-1),{kind:'superagent-permissions',name:'lookout',grant:['cancel'],revoke:[]});
    // Owner authority is a per-project choice (#828), separate from where lookout listens: every project and all projects are offered (public #84).
    assert.equal(await listener.getByRole('checkbox',{name:'owner',exact:true}).count(),0);
    const ownerChoices=listener.getByRole('group',{name:'Owner authority'}).getByRole('checkbox');
    const offered=await ownerChoices.evaluateAll(inputs=>inputs.map(input=>(input as HTMLInputElement).value));
    assert.ok(offered.includes(snapshot.superagent!.registrations[0]!.project!)&&offered.includes('*'),offered.join(', '));
    await listener.locator(`input[name="owner-project"][value="${snapshot.superagent!.registrations[0]!.project}"]`).check();
    const sent=recorded().length;
    await listener.getByRole('button',{name:'Save permissions',exact:true}).click();
    for(let attempt=0;attempt<100&&recorded().length===sent;attempt++)await new Promise(resolve=>setTimeout(resolve,50));
    assert.deepEqual(recorded().at(-1)?.ownerProjects,[snapshot.superagent!.registrations[0]!.project]);
    await section.getByRole('button',{name:'Pause schedule Daily check',exact:true}).click();
    await recordedAction('superagent-schedule-pause');
    assert.deepEqual(recorded().at(-1),{kind:'superagent-schedule-pause',name:'Daily check',paused:true});
    for (const row of snapshot.superagent!.events) row.status='handled';
    writeFileSync(fixture,JSON.stringify(snapshot));
    await nextDashboardPoll(page);
    assert.equal(await page.locator('#banners .superagent-warning').count(),0);
    await section.locator('.superagent-handled > summary').click();
    assert.match(await section.locator('#superagent-event-event-escalation').innerText(),/Escalation[\s\S]*Handled/);
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    await page.getByRole('button',{name:'Resume lookout',exact:true}).waitFor({state:'hidden',timeout:5000});
    await page.getByRole('heading',{name:'Superagent',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Resume lookout',exact:true}).count(),0);
    assert.equal(await page.getByText('Change wake limits',{exact:true}).count(),0);
    const unsigned=await page.evaluate(async()=>{
      const response=await fetch('/api/action',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({kind:'superagent-remove',name:'lookout'})});
      return response.status;
    });
    assert.equal(unsigned,401);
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

function startSnapshot(state:keyof typeof states,chat:{session:string;failure:string|null}|null={session:'chat',failure:null}){
  const snapshot=superagentDashboardSnapshot(structuredClone(states[state]!),now);
  const registration=snapshot.superagent!.registrations[0]!;
  registration.superagent!.permissions.push('start');
  registration.superagent!.startGrants=[{project:registration.project!,repo:'repo',target:'main',checksHash:'a'.repeat(64),permissionsHash:'b'.repeat(64)}];
  if(chat)registration.chat=chat;
  return {snapshot,project:registration.project!};
}

test('Start work goes to the connected superagent, or directly to the Orchestrator, with the reason shown',async t=>{
  if(skip())return t.skip(skip() as string);
  const {snapshot,project}=startSnapshot('phone-hold-after-replan');
  const page=await open('phone-hold-after-replan',{width:1016,snapshot});
  try{
    await page.goto(base+'/#start='+encodeURIComponent(project));
    await page.locator('#start-text').waitFor();
    await page.locator('#start-text').fill('Plan the remaining tickets');
    assert.deepEqual(await page.locator('#start-form button').allInnerTexts(),['Send to lookout','Send to the Orchestrator directly']);
    assert.match(await page.locator('#start-hint').innerText(),/lookout shapes the request/);
    await page.getByRole('button',{name:'Send to lookout',exact:true}).click();
    await recordedAction('start-request');
    assert.deepEqual(recorded().at(-1),{kind:'start-request',project,name:'lookout',text:'Plan the remaining tickets'});
    await page.locator('#sheet').waitFor({state:'hidden'});
    // The secondary button always creates an owner intake.
    await page.goto(base+'/#start='+encodeURIComponent(project));
    await page.locator('#start-text').fill('Plan it directly');
    await page.getByRole('button',{name:'Send to the Orchestrator directly',exact:true}).click();
    await recordedAction('new');
    assert.deepEqual(recorded().at(-1),{kind:'new',project,text:'Plan it directly'});
  }finally{await page.close();}
});

test('Start work without a connected superagent says why and sends to the Orchestrator as before',async t=>{
  if(skip())return t.skip(skip() as string);
  const unreachable=startSnapshot('phone-hold-after-replan',{session:'chat',failure:'Claude Code session chat not found.'});
  const page=await open('phone-hold-after-replan',{width:1016,snapshot:unreachable.snapshot});
  try{
    await page.goto(base+'/#start='+encodeURIComponent(unreachable.project));
    await page.locator('#start-text').fill('Plan the remaining tickets');
    assert.match(await page.locator('#start-hint').innerText(),/^lookout is unreachable: sending to the Orchestrator directly\./);
    assert.deepEqual(await page.locator('#start-form button:visible').allInnerTexts(),['Send to the Orchestrator']);
    await page.getByRole('button',{name:'Send to the Orchestrator',exact:true}).click();
    await recordedAction('new');
    assert.deepEqual(recorded().at(-1),{kind:'new',project:unreachable.project,text:'Plan the remaining tickets'});
  }finally{await page.close();}
  // No start grant at all: the composer is as it was.
  const plain=superagentDashboardSnapshot(structuredClone(states['phone-hold-after-replan']!),now);
  const other=await open('phone-hold-after-replan',{width:1016,snapshot:plain});
  try{
    await other.goto(base+'/#start='+encodeURIComponent(plain.superagent!.registrations[0]!.project!));
    await other.locator('#start-text').waitFor();
    assert.deepEqual(await other.locator('#start-form button:visible').allInnerTexts(),['Send to the Orchestrator']);
    assert.doesNotMatch(await other.locator('#start-hint').innerText(),/lookout/);
  }finally{await other.close();}
});

test('a compose suggestion on a ticket carries the ticket and goal into the superagent request',async t=>{
  if(skip())return t.skip(skip() as string);
  const {snapshot}=startSnapshot('final-review-rejected');
  const page=await open('final-review-rejected',{width:390,mobile:true,snapshot});
  try{
    await tab(page,'Needs you');
    await page.locator('.desk-case .desk-case-title button').click();
    await page.locator('#sheet').getByRole('button',{name:'Ask the Orchestrator'}).click();
    await page.locator('#start-source').waitFor();
    assert.match(await page.locator('#start-source').innerText(),/goal /);
    await page.getByRole('button',{name:/^Send to lookout$/}).click();
    await recordedAction('start-request');
    const sent=recorded().at(-1);
    assert.equal(sent.kind,'start-request');
    assert.equal(typeof sent.goal,'string');
    assert.match(sent.text,/Make reports consistent/);
  }finally{await page.close();}
});

test('a start request nobody picks up offers the same text to the Orchestrator directly, and a started goal links back',async t=>{
  if(skip())return t.skip(skip() as string);
  const {snapshot,project}=startSnapshot('phone-hold-after-replan');
  const time=new Date(now).toISOString();
  const request={id:'start-1',time,kind:'start-request' as const,project,goal:null,ticket:null,reason:'The owner asks to start work: Plan it',
    startRequest:{text:'Plan it with the whole story'}};
  snapshot.superagent!.events=[{event:request,status:'unhandled',escalatedAt:time,escalation:'Pick-up deadline missed.',registrations:['lookout']},
    {event:{...request,id:'start-2',startRequest:{text:'Done already',intake:'goal-77'}},status:'handled',registrations:['lookout']},
    {event:{...request,id:'escalation-1',kind:'escalation',relatedEvent:'start-1',superagent:'lookout',startRequest:undefined,
      reason:'Pick-up deadline missed.'},status:'pending',registrations:['owner-watch']}];
  const page=await open('phone-hold-after-replan',{width:1016,snapshot});
  try{
    const banner=page.locator('#banners .superagent-warning',{hasText:'Pick-up deadline missed.'}).first();
    await banner.waitFor();
    await banner.getByRole('button',{name:'Send to the Orchestrator directly'}).click();
    await recordedAction('new');
    assert.deepEqual(recorded().filter(item=>item.kind==='new').at(-1),{kind:'new',project,text:'Plan it with the whole story'});
    await recordedAction('superagent-handle-warning');
    await page.goto(base+'/superagent?event=start-2');
    const row=page.locator('#superagent-event-start-2');
    await row.waitFor();
    assert.match(await row.innerText(),/Request[\s\S]*Done already[\s\S]*Started goal[\s\S]*goal-77/);
    assert.equal(await row.getByRole('link',{name:'goal-77'}).getAttribute('href'),'/#detail=goal-77');
  }finally{await page.close();}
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
    assert.equal(recorded().length,0,'clearing deletes nothing on the server');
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
      await route.fulfill({status:200,body:JSON.stringify({...body,problem:'The dashboard could not read Factory state; showing the last snapshot.'}),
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
